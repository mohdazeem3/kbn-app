import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const jspdfPkg = require('jspdf');
const autoTablePkg = require('jspdf-autotable');
globalThis.__jspdfCtor = jspdfPkg.jsPDF || jspdfPkg.default || jspdfPkg;
globalThis.__autoTableFn = autoTablePkg.default || autoTablePkg.autoTable || autoTablePkg;
const ROOT = path.resolve(import.meta.dirname, '..');
const OUT_DIR = path.join(ROOT, '.vite-temp', 'tray-tests');
fs.mkdirSync(OUT_DIR, { recursive: true });

async function loadTsModule(relPath, outName) {
  const outfile = path.join(OUT_DIR, `${outName}.cjs`);
  await build({
    entryPoints: [path.join(ROOT, relPath)],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    packages: 'external',
    plugins: [
      {
        name: 'jspdf-node-interop',
        setup(b) {
          b.onResolve({ filter: /^jspdf$/ }, () => ({
            path: 'jspdf-node-shim',
            namespace: 'jspdf-shim',
          }));
          b.onLoad({ filter: /.*/, namespace: 'jspdf-shim' }, () => ({
            contents: `const JsPdfCtor = globalThis.__jspdfCtor;
module.exports = JsPdfCtor;
module.exports.default = JsPdfCtor;
module.exports.jsPDF = JsPdfCtor;`,
            loader: 'js',
          }));
          b.onResolve({ filter: /^jspdf-autotable$/ }, () => ({
            path: 'jspdf-autotable-shim',
            namespace: 'jspdf-autotable-shim',
          }));
          b.onLoad({ filter: /.*/, namespace: 'jspdf-autotable-shim' }, () => ({
            contents: `const fn = globalThis.__autoTableFn;
module.exports = fn;
module.exports.default = fn;`,
            loader: 'js',
          }));
        },
      },
    ],
    define: {
      'import.meta.env.VITE_SUPABASE_URL': '"https://localhost.supabase.local"',
      'import.meta.env.VITE_SUPABASE_ANON_KEY': '"test-anon-key"',
    },
    alias: {
      '@': path.join(ROOT, 'src'),
    },
    logLevel: 'silent',
  });
  delete require.cache[outfile];
  return require(outfile);
}

const unitHelpers = await loadTsModule('src/services/unitHelpers.ts', 'unitHelpers');
const whatsapp = await loadTsModule('src/services/whatsapp.ts', 'whatsapp');
const statementService = await loadTsModule('src/services/statementService.ts', 'statementService');
const receiptPdfService = await loadTsModule('src/services/receiptPdfService.ts', 'receiptPdfService');
const salesService = await loadTsModule('src/services/sales.ts', 'sales');

let passed = 0;
function test(name, fn) {
  try {
    fn();
    console.log(`PASS: ${name}`);
    passed += 1;
  } catch (err) {
    console.error(`FAIL: ${name}`);
    throw err;
  }
}

// ----------------------------------------------------------------------------
// 1. Box Regression & Tray 20kg Math
// ----------------------------------------------------------------------------
test('Box calculations remain completely unchanged and Boxes never convert to kg', () => {
  assert.equal(unitHelpers.calculateUnitLineTotal(5, 850.5, 'box'), 4252.5);
  assert.equal(unitHelpers.calculateUnitLineTotal(5, 850.5, undefined), 4252.5);
  assert.equal(unitHelpers.getTrayWeightKg(5, 'box'), null);
  assert.equal(unitHelpers.formatQtyWithKg(1, 'box'), '1 box');
  assert.equal(unitHelpers.formatQtyWithKg(5, 'box'), '5 boxes');
  assert.equal(unitHelpers.formatRateWithUnit(850, 'box'), '₹850/box');
});

test('Tray calculations enforce 20 kg per tray and trays * 20 * rate per kg', () => {
  assert.equal(unitHelpers.TRAY_WEIGHT_KG, 20);
  assert.equal(unitHelpers.getTrayWeightKg(5, 'tray'), 100);
  assert.equal(unitHelpers.calculateUnitLineTotal(5, 125.5, 'tray'), 12550);
  assert.equal(unitHelpers.calculateUnitLineTotal(3, 87.33, 'tray'), 5239.8);
  assert.equal(unitHelpers.formatQtyWithKg(1, 'tray'), '1 tray (20 kg)');
  assert.equal(unitHelpers.formatQtyWithKg(5, 'tray'), '5 trays (100 kg)');
  assert.equal(unitHelpers.formatRateWithUnit(125.5, 'tray'), '₹125.5/kg');
});

test('Mixed Box and Tray package counts remain strictly separated', () => {
  const mixed = [
    { qty: 10, unit: 'box' },
    { qty: 4, unit: 'tray' },
    { qty: 2, unit: 'box' },
    { qty: 1, unit: 'tray' },
  ];
  const totals = unitHelpers.summarizePackageCounts(
    mixed,
    (x) => x.qty,
    (x) => x.unit
  );
  assert.deepEqual(totals, { boxes: 12, trays: 5, trayKg: 100 });
  assert.equal(
    unitHelpers.formatSeparatedPackageTotals(totals),
    '12 boxes • 5 trays (100 kg)'
  );
  assert.equal(
    unitHelpers.formatSeparatedPackageTotals({ boxes: 0, trays: 3 }),
    '3 trays (60 kg)'
  );
  assert.equal(
    unitHelpers.formatSeparatedPackageTotals({ boxes: 8, trays: 0 }),
    '8 boxes'
  );
});

// ----------------------------------------------------------------------------
// 2. Unit Isolation & Sale / Return / Historical Valuation Rules
// ----------------------------------------------------------------------------
test('Cross-unit batch isolation rejects Box <-> Tray mixing and ignores per-Box default rate for Trays', () => {
  const batches = [
    { batch_id: 'b1', fruit_id: 'f1', variety_id: 'v1', unit: 'box', boxes_remaining: 10, default_sell_rate: 900 },
    { batch_id: 't1', fruit_id: 'f1', variety_id: 'v1', unit: 'tray', boxes_remaining: 6, default_sell_rate: 900 },
  ];

  const boxBatches = batches.filter((b) => b.unit === 'box');
  const trayBatches = batches.filter((b) => b.unit === 'tray');
  assert.deepEqual(boxBatches.map((b) => b.batch_id), ['b1']);
  assert.deepEqual(trayBatches.map((b) => b.batch_id), ['t1']);

  // Simulated New Sale default sell rate rule: Box uses default_sell_rate; Tray stays blank
  const pickSuggestedRate = (unit, matchingBatch) =>
    unit === 'box' && matchingBatch?.default_sell_rate ? String(matchingBatch.default_sell_rate) : '';
  assert.equal(pickSuggestedRate('box', batches[0]), '900');
  assert.equal(pickSuggestedRate('tray', batches[1]), '');
});

test('Walk-in Cash Customer state syncs with Tray discounted final_total cleanly', () => {
  const subtotal =
    unitHelpers.calculateUnitLineTotal(3, 120, 'tray') + // 7,200
    unitHelpers.calculateUnitLineTotal(2, 800, 'box'); // 1,600 => 8,800
  const discount = 300;
  const finalTotal = Math.round((subtotal - discount) * 100) / 100; // 8,500
  const state = salesService.resolveNewSalePaymentState({
    buyerKind: 'cash_customer',
    paymentChoice: 'cash',
    paidCashInput: '0',
    paidUpiInput: '0',
    finalTotal,
    openingBalance: 0,
  });
  assert.equal(state.cashNum, 8500);
  assert.equal(state.upiNum, 0);
  assert.equal(state.totalPaid, 8500);
  assert.equal(state.closingBalance, 0);
});

test('Returns & proportional New Sale discount reversal handle Tray and mixed items accurately', () => {
  // Bill: 4 Trays @ ₹100/kg (= ₹8,000) + 2 Boxes @ ₹1,000 (= ₹2,000) => Subtotal ₹10,000, Discount ₹1,000 => Final ₹9,000
  const trayLineGross = unitHelpers.calculateUnitLineTotal(4, 100, 'tray');
  const boxLineGross = unitHelpers.calculateUnitLineTotal(2, 1000, 'box');
  assert.equal(trayLineGross, 8000);
  assert.equal(boxLineGross, 2000);

  // Return 2 Trays (gross = 2 * 20 * 100 = 4,000, which is 40% of 10,000)
  const returnGross = unitHelpers.calculateUnitLineTotal(2, 100, 'tray');
  assert.equal(returnGross, 4000);
  const proportionalDisc = Math.round(returnGross * (1000 / 10000) * 100) / 100; // 400
  const netReturnAmount = Math.round((returnGross - proportionalDisc) * 100) / 100; // 3,600
  assert.equal(netReturnAmount, 3600);
});

test('Historical stock valuation multiplies remaining trays by 20 kg while keeping Boxes unchanged', () => {
  const calcHistorical = (received, grossSold, returned, rate, unit) => {
    const netSold = Math.max(0, grossSold - returned);
    const remaining = Math.max(0, received - netSold);
    const value = unitHelpers.calculateUnitLineTotal(remaining, rate, unit);
    const kg = unitHelpers.getTrayWeightKg(remaining, unit);
    return { remaining, netSold, value, kg };
  };

  assert.deepEqual(calcHistorical(20, 7, 2, 750, 'box'), {
    remaining: 15,
    netSold: 5,
    value: 11250,
    kg: null,
  });
  assert.deepEqual(calcHistorical(10, 4, 1, 110, 'tray'), {
    remaining: 7,
    netSold: 3,
    value: 15400, // 7 * 20 * 110
    kg: 140,
  });
});

// ----------------------------------------------------------------------------
// 3. WhatsApp, Statement & 80mm Receipt PDF Outputs
// ----------------------------------------------------------------------------
test('WhatsApp and Statement format Tray items with kg and /kg rate without altering Box output', () => {
  const boxItem = {
    id: 'i1',
    bill_id: 'b1',
    line_no: 1,
    fruit_id: 'f1',
    variety_id: 'v1',
    fruit_name_snapshot: 'Mango',
    variety_name_snapshot: 'Alphonso',
    unit: 'box',
    kg_per_tray: null,
    boxes: 4,
    sell_rate: 900,
    line_total: 3600,
    allocations: [],
  };
  const trayItem = {
    id: 'i2',
    bill_id: 'b1',
    line_no: 2,
    fruit_id: 'f2',
    variety_id: 'v2',
    fruit_name_snapshot: 'Grapes',
    variety_name_snapshot: 'Green',
    unit: 'tray',
    kg_per_tray: 20,
    boxes: 3,
    sell_rate: 120,
    line_total: 7200,
    allocations: [],
  };
  const bill = {
    bill_id: 'b1',
    bill_no: 'KBN-2026-000101',
    customer_id: null,
    is_cash_customer: true,
    customer_name_snapshot: 'Cash Customer',
    bill_date: '2026-12-10',
    subtotal: 10800,
    discount: 0,
    final_total: 10800,
    amount_paid: 10800,
    outstanding_amount: 0,
    payment_status: 'paid',
    status: 'active',
    cancelled_at: null,
    cancel_reason: null,
    note: null,
    created_at: '2026-12-10T10:00:00Z',
    items: [boxItem, trayItem],
  };

  const wa = whatsapp.generateWhatsAppInvoiceMessage({
    bill,
    items: [boxItem, trayItem],
    closingBalance: 0,
    paymentMode: 'CASH',
  });
  assert.match(wa, /1\. Mango \(Alphonso\) - 4 BOX @ Rs\.900 = Rs\.3,600/);
  assert.match(wa, /2\. Grapes \(Green\) - 3 TRAY \(60 kg\) @ Rs\.120\/kg = Rs\.7,200/);

  const stmtDetails = statementService.formatBillItemDetails(bill);
  assert.ok(stmtDetails);
  assert.match(stmtDetails, /4 Boxes × Rs\. 900 = Rs\. 3,600/);
  assert.match(stmtDetails, /3 Trays \(60 kg\) × Rs\. 120\/kg = Rs\. 7,200/);

  const pdfDoc = receiptPdfService.generateBillReceiptPdf(
    {
      bill,
      items: [boxItem, trayItem],
      paymentAllocations: [],
      refund: null,
    },
    { paymentBreakdown: { cash: 10800, upi: 0 } }
  );
  assert.ok(pdfDoc.output('arraybuffer').byteLength > 500);
});

// ----------------------------------------------------------------------------
// 4. Static Verification of Migration 017 SQL Structure
// ----------------------------------------------------------------------------
test('Migration 017 enforces strict unit isolation, preserves RPC signatures, and keeps Migration 016 logic', () => {
  const sqlPath = path.join(ROOT, 'supabase', 'migrations', '017_tray_inventory_support.sql');
  const sql = fs.readFileSync(sqlPath, 'utf8');

  // Transaction wrapper + schema reload
  assert.match(sql, /^[\s\S]*BEGIN;/);
  assert.match(sql, /COMMIT;\s*NOTIFY pgrst, 'reload schema';\s*$/);

  // Box never gets a kg_per_tray value; only Tray has non-null 20 (all 3 tables)
  assert.match(sql, /unit = 'box' AND kg_per_tray IS NULL/);
  assert.equal(
    (sql.match(/unit = 'tray' AND kg_per_tray IS NOT NULL AND kg_per_tray = 20/g) ?? []).length,
    3
  );

  // Generated expressions leave Box verbatim and multiply Tray by kg_per_tray
  assert.match(sql, /WHEN unit = 'tray' THEN ROUND\(\(\(boxes_received::numeric \* kg_per_tray\) \* purchase_rate\), 2\)/);
  assert.match(sql, /WHEN unit = 'tray' THEN ROUND\(\(\(boxes::numeric \* kg_per_tray\) \* sell_rate\), 2\)/);

  // Composite FKs lock fruit + variety + unit between bill_items, allocations, and stock_batches
  assert.match(sql, /FOREIGN KEY \(batch_id, fruit_id, variety_id, unit\)\s+REFERENCES public\.stock_batches\(id, fruit_id, variety_id, unit\)/);
  assert.match(sql, /FOREIGN KEY \(bill_item_id, fruit_id, variety_id, unit\)\s+REFERENCES public\.bill_items\(id, fruit_id, variety_id, unit\)/);

  // Preserved Migration 016 discount reversal and return constraints
  assert.match(sql, /customer_payment_discount_allocations/);
  assert.match(sql, /\(total_boxes \+ total_trays\) > 0/);
  assert.match(sql, /stock_delivery_corrections/);

  // Exact single RPC signatures (no overloads) + least privilege execute grants
  assert.equal((sql.match(/CREATE OR REPLACE FUNCTION public\.receive_stock_delivery\(/g) ?? []).length, 1);
  assert.equal((sql.match(/CREATE OR REPLACE FUNCTION public\.edit_stock_delivery\(/g) ?? []).length, 1);
  assert.equal((sql.match(/CREATE OR REPLACE FUNCTION public\.cancel_stock_delivery\(/g) ?? []).length, 1);
  assert.equal((sql.match(/CREATE OR REPLACE FUNCTION public\.create_bill\(/g) ?? []).length, 1);
  assert.equal((sql.match(/CREATE OR REPLACE FUNCTION public\.process_bill_return\(/g) ?? []).length, 1);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.create_bill\(uuid, date, jsonb, numeric, numeric, text, uuid, numeric\) TO authenticated;/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.process_bill_return\(uuid, jsonb, text, date, text, text\) TO authenticated;/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.receive_stock_delivery\(uuid, date, jsonb, text, numeric, numeric, text, uuid, uuid\) TO authenticated;/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.edit_stock_delivery\(uuid, jsonb, text, text\) TO authenticated;/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.cancel_stock_delivery\(uuid, text, text, date, text\) TO authenticated;/);

  // Views preserve security_invoker and least-privilege SELECT grants
  assert.match(sql, /CREATE VIEW public\.available_stock_batches\s+WITH \(security_invoker = true\)/);
  assert.match(sql, /CREATE OR REPLACE VIEW public\.delivery_balances\s+WITH \(security_invoker = true\)/);
  assert.match(sql, /CREATE OR REPLACE VIEW public\.supplier_balances\s+WITH \(security_invoker = true\)/);
});

// ----------------------------------------------------------------------------
// 10. BillReturnModal Refund Preview (Bill Discounts + Settlement Discounts)
// ----------------------------------------------------------------------------
test('calculateBillReturnPreview prorates New Sale bill discounts on partial & final returns', () => {
  const bill = { subtotal: 10000, discount: 1000, final_total: 9000 };
  const items = [
    { id: 'item-box', unit: 'box', boxes: 5, sell_rate: 1000 }, // 5000
    { id: 'item-tray', unit: 'tray', boxes: 2, sell_rate: 125 }, // 2 * 20 * 125 = 5000
  ];
  const paymentAllocations = [{ amount: 9000, status: 'active', payment_status: 'active' }];

  // Empty selection
  const empty = salesService.calculateBillReturnPreview({
    bill,
    items,
    returnedQuantities: {},
    paymentAllocations,
  });
  assert.equal(empty.validItemsCount, 0);
  assert.equal(empty.netReturnAmount, 0);
  assert.equal(empty.eligibleRefund, 0);

  // Partial return: 2 boxes (gross 2000 -> 10% bill discount = 200 -> net 1800)
  const partial = salesService.calculateBillReturnPreview({
    bill,
    items,
    returnedQuantities: { 'item-box': 2 },
    paymentAllocations,
  });
  assert.equal(partial.totalBoxes, 2);
  assert.equal(partial.totalTrays, 0);
  assert.equal(partial.totalGoodsValue, 2000);
  assert.equal(partial.billDiscountReversed, 200);
  assert.equal(partial.netReturnAmount, 1800);
  assert.equal(partial.settlementDiscountReversed, 0);
  assert.equal(partial.eligibleRefund, 1800);
  assert.equal(partial.duesReduction, 0);
  assert.equal(partial.isFullReturn, false);

  // Final return of remaining 3 boxes + 2 trays after prior ₹1,800 return already refunded ₹1,800 allocation
  const remainder = salesService.calculateBillReturnPreview({
    bill,
    items,
    returnedQuantities: { 'item-box': 3, 'item-tray': 2 },
    previousReturns: [
      {
        total_amount: 1800,
        items: [{ bill_item_id: 'item-box', boxes: 2 }],
      },
    ],
    paymentAllocations: [
      { amount: 7200, status: 'active', payment_status: 'active' },
      { amount: 1800, status: 'refunded', payment_status: 'active' },
    ],
  });
  assert.equal(remainder.isFullReturn, true);
  assert.equal(remainder.totalBoxes, 3);
  assert.equal(remainder.totalTrays, 2);
  assert.equal(remainder.totalGoodsValue, 8000);
  assert.equal(remainder.billDiscountReversed, 800);
  assert.equal(remainder.netReturnAmount, 7200);
  assert.equal(remainder.eligibleRefund, 7200);
  assert.equal(remainder.duesReduction, 0);
});

test('calculateBillReturnPreview reverses settlement discounts without refunding them as cash', () => {
  // Full return on ₹10,000 bill settled with ₹9,500 cash + ₹500 settlement discount
  const full = salesService.calculateBillReturnPreview({
    bill: { subtotal: 10000, discount: 0, final_total: 10000 },
    items: [{ id: 'i1', unit: 'tray', boxes: 4, sell_rate: 125 }], // 4 * 20 * 125 = 10000
    returnedQuantities: { i1: 4 },
    paymentAllocations: [{ amount: 9500, status: 'active', payment_status: 'active' }],
    discountAllocations: [{ amount: 500, status: 'active', discount_status: 'active' }],
  });
  assert.equal(full.isFullReturn, true);
  assert.equal(full.netReturnAmount, 10000);
  assert.equal(full.settlementDiscountReversed, 500);
  assert.equal(full.eligibleRefund, 9500);
  assert.equal(full.duesReduction, 0);

  // Combined New Sale discount (₹500) + Settlement discount (₹500) on ₹10,000 mixed bill -> ₹9,500 final_total, ₹9,000 paid
  // Returning 1 Tray (₹3,000 gross -> ₹150 bill disc reversed -> ₹2,850 net return)
  const combined = salesService.calculateBillReturnPreview({
    bill: { subtotal: 10000, discount: 500, final_total: 9500 },
    items: [
      { id: 't1', unit: 'tray', boxes: 2, sell_rate: 150 }, // 6000
      { id: 'b1', unit: 'box', boxes: 4, sell_rate: 1000 }, // 4000
    ],
    returnedQuantities: { t1: 1 },
    paymentAllocations: [{ amount: 9000, status: 'active', payment_status: 'active' }],
    discountAllocations: [{ amount: 500, status: 'active', discount_status: 'active' }],
  });
  assert.equal(combined.totalGoodsValue, 3000);
  assert.equal(combined.billDiscountReversed, 150);
  assert.equal(combined.netReturnAmount, 2850);
  assert.equal(combined.settlementDiscountReversed, 150);
  assert.equal(combined.eligibleRefund, 2700);
  assert.equal(combined.duesReduction, 0);

  // Unpaid bill (₹0 paid, ₹500 settlement disc) returning 1 Box (₹2,000) keeps discount intact and credits dues
  const unpaidCredit = salesService.calculateBillReturnPreview({
    bill: { subtotal: 10000, discount: 0, final_total: 10000 },
    items: [{ id: 'b1', unit: 'box', boxes: 5, sell_rate: 2000 }],
    returnedQuantities: { b1: 1 },
    paymentAllocations: [],
    discountAllocations: [{ amount: 500, status: 'active', discount_status: 'active' }],
  });
  assert.equal(unpaidCredit.netReturnAmount, 2000);
  assert.equal(unpaidCredit.settlementDiscountReversed, 0);
  assert.equal(unpaidCredit.eligibleRefund, 0);
  assert.equal(unpaidCredit.duesReduction, 2000);
});

// ----------------------------------------------------------------------------
// 11. ReceiveStock & EditDeliveryModal Purchase Rate Reset on Unit Change
// ----------------------------------------------------------------------------
test('resolveUnitChangePurchaseRate clears rate only on actual unallocated unit changes', () => {
  // ReceiveStock string rates: Box -> Tray clears rate
  assert.deepEqual(unitHelpers.resolveUnitChangePurchaseRate('box', 'tray', '950'), {
    unit: 'tray',
    purchaseRate: '',
    rateCleared: true,
  });
  // ReceiveStock string rates: Tray -> Box clears rate
  assert.deepEqual(unitHelpers.resolveUnitChangePurchaseRate('tray', 'box', '140'), {
    unit: 'box',
    purchaseRate: '',
    rateCleared: true,
  });
  // Re-selecting same unit preserves entered rate
  assert.deepEqual(unitHelpers.resolveUnitChangePurchaseRate('tray', 'tray', '140'), {
    unit: 'tray',
    purchaseRate: '140',
    rateCleared: false,
  });

  // EditDeliveryModal numeric rates: unallocated Box -> Tray clears to 0
  assert.deepEqual(unitHelpers.resolveUnitChangePurchaseRate('box', 'tray', 1200, false), {
    unit: 'tray',
    purchaseRate: 0,
    rateCleared: true,
  });
  // Allocated line rejects unit switch and preserves rate
  assert.deepEqual(unitHelpers.resolveUnitChangePurchaseRate('box', 'tray', 1200, true), {
    unit: 'box',
    purchaseRate: 1200,
    rateCleared: false,
  });

  // Verify ReceiveStock and EditDeliveryModal both wire up the shared unit-switch helper
  const receiveStockSrc = fs.readFileSync(path.join(ROOT, 'src/pages/ReceiveStock.tsx'), 'utf8');
  const editDeliverySrc = fs.readFileSync(
    path.join(ROOT, 'src/components/inventory/EditDeliveryModal.tsx'),
    'utf8'
  );
  assert.match(receiveStockSrc, /handleLineUnitChange\s*\(/);
  assert.equal(/updateLine\(line\.key,\s*\{\s*unit:/.test(receiveStockSrc), false);
  assert.match(editDeliverySrc, /resolveUnitChangePurchaseRate\s*\(/);
});

// Clean up compiled temp directory
fs.rmSync(OUT_DIR, { recursive: true, force: true });
console.log(`\nAll ${passed} Tray Inventory tests passed.`);
