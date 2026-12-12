import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..');
const OUT_DIR = path.join(ROOT, '.vite-temp', 'sales-history-status-tests');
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

const salesService = await loadTsModule('src/services/sales.ts', 'sales');
const receiptPdfService = await loadTsModule('src/services/receiptPdfService.ts', 'receiptPdfService');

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

function makeBill(overrides) {
  return {
    bill_id: 'b-1',
    bill_no: 'INV-2026-000001',
    customer_id: 'c-1',
    is_cash_customer: false,
    customer_name_snapshot: 'Test Customer',
    bill_date: '2026-12-12',
    subtotal: 10000,
    discount: 0,
    final_total: 10000,
    amount_paid: 0,
    outstanding_amount: 10000,
    payment_status: 'unpaid',
    status: 'active',
    cancelled_at: null,
    cancel_reason: null,
    note: null,
    created_at: '2026-12-12T10:00:00Z',
    ...overrides,
  };
}

test('Fully paid active bill classifies as paid only when outstanding balance is zero', () => {
  const paidBill = makeBill({
    bill_id: 'b-paid',
    bill_no: 'INV-2026-000001',
    amount_paid: 10000,
    outstanding_amount: 0,
    payment_status: 'paid',
  });
  assert.equal(salesService.getBillDisplayPaymentStatus(paidBill), 'paid');
  assert.equal(salesService.getCreditBillDisplayStatus(paidBill), 'paid');

  // Active bill settled via settlement discount reaches 0 outstanding => paid
  const settledWithDiscount = makeBill({
    bill_id: 'b-disc-settled',
    amount_paid: 9500,
    settlement_discount: 500,
    outstanding_amount: 0,
    payment_status: 'paid',
  });
  assert.equal(salesService.getBillDisplayPaymentStatus(settledWithDiscount), 'paid');
});

test('Partially paid bill with DB payment_status="partial" displays as unpaid', () => {
  const partialBill = makeBill({
    bill_id: 'b-partial',
    bill_no: 'INV-2026-000002',
    amount_paid: 7000,
    outstanding_amount: 3000,
    payment_status: 'partial',
  });
  assert.equal(salesService.getBillDisplayPaymentStatus(partialBill), 'unpaid');
  assert.equal(salesService.getCreditBillDisplayStatus(partialBill), 'unpaid');

  // Even a 1-paise remaining balance remains unpaid
  const onePaiseDue = makeBill({
    bill_id: 'b-paise',
    amount_paid: 9999.99,
    outstanding_amount: 0.01,
    payment_status: 'partial',
  });
  assert.equal(salesService.getBillDisplayPaymentStatus(onePaiseDue), 'unpaid');
});

test('Zero-paid unpaid bill classifies as unpaid and cancelled bill stays cancelled', () => {
  const unpaidBill = makeBill({
    bill_id: 'b-unpaid',
    bill_no: 'INV-2026-000003',
    amount_paid: 0,
    outstanding_amount: 2500,
    final_total: 2500,
    subtotal: 2500,
    payment_status: 'unpaid',
  });
  assert.equal(salesService.getBillDisplayPaymentStatus(unpaidBill), 'unpaid');

  const cancelledBill = makeBill({
    bill_id: 'b-cancelled',
    bill_no: 'INV-2026-000004',
    status: 'cancelled',
    amount_paid: 0,
    outstanding_amount: 0,
    payment_status: 'cancelled',
    cancelled_at: '2026-12-12T11:00:00Z',
  });
  assert.equal(salesService.getBillDisplayPaymentStatus(cancelledBill), 'cancelled');
});

test('Sales History filters classify partial under unpaid and compute exact totals', () => {
  const paidBill = makeBill({
    bill_id: 'b-paid',
    bill_no: 'INV-1',
    subtotal: 1800,
    final_total: 1800,
    amount_paid: 1800,
    outstanding_amount: 0,
    payment_status: 'paid',
  });
  const partialBill = makeBill({
    bill_id: 'b-partial',
    bill_no: 'INV-2',
    subtotal: 10800,
    discount: 800,
    final_total: 10000,
    amount_paid: 7000,
    outstanding_amount: 3000,
    payment_status: 'partial',
  });
  const unpaidBill = makeBill({
    bill_id: 'b-unpaid',
    bill_no: 'INV-3',
    subtotal: 2500,
    final_total: 2500,
    amount_paid: 0,
    outstanding_amount: 2500,
    payment_status: 'unpaid',
  });
  const cancelledBill = makeBill({
    bill_id: 'b-cancel',
    bill_no: 'INV-4',
    subtotal: 5000,
    final_total: 5000,
    amount_paid: 0,
    outstanding_amount: 0,
    status: 'cancelled',
    payment_status: 'cancelled',
  });

  const allBills = [paidBill, partialBill, unpaidBill, cancelledBill];

  // Unpaid filter includes BOTH partial and untouched unpaid bills
  const unpaidFiltered = salesService.filterSalesHistoryBills(allBills, {
    statusFilter: 'active',
    paymentFilter: 'unpaid',
    customerFilter: 'all',
  });
  assert.deepEqual(
    unpaidFiltered.map((b) => b.bill_id),
    ['b-partial', 'b-unpaid']
  );

  // Paid filter includes ONLY 0-outstanding active bills
  const paidFiltered = salesService.filterSalesHistoryBills(allBills, {
    statusFilter: 'active',
    paymentFilter: 'paid',
    customerFilter: 'all',
  });
  assert.deepEqual(
    paidFiltered.map((b) => b.bill_id),
    ['b-paid']
  );

  // Cancelled filter shows only cancelled bills and excludes from active totals
  const cancelledFiltered = salesService.filterSalesHistoryBills(allBills, {
    statusFilter: 'all',
    paymentFilter: 'cancelled',
    customerFilter: 'all',
  });
  assert.deepEqual(
    cancelledFiltered.map((b) => b.bill_id),
    ['b-cancel']
  );
  assert.deepEqual(salesService.computeSalesHistoryTotals(cancelledFiltered), {
    activeSales: 0,
    activePaid: 0,
    activeOutstanding: 0,
  });

  // Active all preserves exact sales, paid, and due sums
  const activeAll = salesService.filterSalesHistoryBills(allBills, {
    statusFilter: 'active',
    paymentFilter: 'all',
    customerFilter: 'all',
  });
  assert.deepEqual(salesService.computeSalesHistoryTotals(activeAll), {
    activeSales: 14300,
    activePaid: 8800,
    activeOutstanding: 5500,
  });
});

test('Sales History UI and BillDetailModal contain zero Partial status options or badges, while printed bills stay unchanged', () => {
  const billsPageSrc = fs.readFileSync(path.join(ROOT, 'src/pages/BillsPage.tsx'), 'utf8');
  const billDetailSrc = fs.readFileSync(path.join(ROOT, 'src/components/sales/BillDetailModal.tsx'), 'utf8');

  assert.equal(/partial/i.test(billsPageSrc), false);
  assert.equal(/partial/i.test(billDetailSrc), false);

  // Printed bill still distinguishes partially paid receipts unchanged
  assert.equal(
    receiptPdfService.resolvePrintedBillTypeLabel({
      status: 'active',
      isCashCustomer: false,
      paymentStatus: 'partial',
      amountPaid: 7000,
      outstandingAmount: 3000,
      cashPaid: 4000,
      upiPaid: 3000,
    }),
    'PARTIAL CREDIT BILL'
  );
});

console.log(`All ${passed} Sales History status tests passed.`);
