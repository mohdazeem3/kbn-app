import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { build } from 'esbuild';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const require = createRequire(import.meta.url);
const jspdfPkg = require('jspdf');
const autoTablePkg = require('jspdf-autotable');
globalThis.__jspdfCtor = jspdfPkg.jsPDF || jspdfPkg.default || jspdfPkg;
globalThis.__autoTableFn = autoTablePkg.default || autoTablePkg.autoTable || autoTablePkg;

const ROOT = path.resolve(import.meta.dirname, '..');
const OUT_DIR = path.join(ROOT, '.vite-temp', 'printed-bill-tests');
fs.mkdirSync(OUT_DIR, { recursive: true });

async function loadTsModule(relPath, outName, extraPlugins = []) {
  const outfile = path.join(OUT_DIR, `${outName}.cjs`);
  await build({
    entryPoints: [path.join(ROOT, relPath)],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    jsx: 'automatic',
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
      ...extraPlugins,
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

const uiStubPlugin = {
  name: 'ui-and-modal-stubs',
  setup(b) {
    b.onResolve({ filter: /^@\/components\/ui$/ }, () => ({
      path: 'ui-stub',
      namespace: 'ui-stub',
    }));
    b.onLoad({ filter: /.*/, namespace: 'ui-stub' }, () => ({
      contents: `const React = require('react');
exports.Modal = ({ open, children }) => (open ? React.createElement('div', { 'data-modal': '1' }, children) : null);
exports.Button = ({ children, ...props }) => React.createElement('button', props, children);`,
      loader: 'js',
      resolveDir: ROOT,
    }));
    b.onResolve({ filter: /^@\/components\/sales\/WhatsAppShareModal$/ }, () => ({
      path: 'wa-stub',
      namespace: 'wa-stub',
    }));
    b.onLoad({ filter: /.*/, namespace: 'wa-stub' }, () => ({
      contents: `exports.WhatsAppShareModal = () => null;`,
      loader: 'js',
    }));
    b.onResolve({ filter: /^@\/components\/common\/ThermalPrintBar$/ }, () => ({
      path: 'bar-stub',
      namespace: 'bar-stub',
    }));
    b.onLoad({ filter: /.*/, namespace: 'bar-stub' }, () => ({
      contents: `exports.ThermalPrintBar = () => null;`,
      loader: 'js',
    }));
  },
};

const receiptPdfService = await loadTsModule('src/services/receiptPdfService.ts', 'receiptPdfService');
const qzService = await loadTsModule('src/services/qzService.ts', 'qzService');
const whatsapp = await loadTsModule('src/services/whatsapp.ts', 'whatsapp');
const { PrintableBillModal } = await loadTsModule(
  'src/components/sales/PrintableBillModal.tsx',
  'PrintableBillModal',
  [uiStubPlugin]
);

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

function extractPdfText(doc) {
  // jsPDF stores uncompressed page PDF operators in internal.pages[1..n]
  const pages = doc.internal?.pages ?? [];
  return pages
    .filter(Array.isArray)
    .map((lines) => lines.join('\n'))
    .join('\n');
}

function makeItem(overrides) {
  return {
    id: 'item-1',
    bill_id: 'bill-1',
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
    ...overrides,
  };
}

function makeDetail({ billOverrides = {}, items = [makeItem()], paymentAllocations = [] } = {}) {
  const bill = {
    bill_id: 'bill-1',
    bill_no: 'INV-2026-000101',
    customer_id: 'cust-1',
    is_cash_customer: false,
    customer_name_snapshot: 'Sri Murugan Fruits',
    bill_date: '2026-12-12',
    subtotal: 3600,
    discount: 0,
    final_total: 3600,
    amount_paid: 3600,
    outstanding_amount: 0,
    payment_status: 'paid',
    status: 'active',
    cancelled_at: null,
    cancel_reason: null,
    note: null,
    created_at: '2026-12-12T06:00:00Z', // 11:30 AM IST
    ...billOverrides,
  };
  return {
    bill,
    items,
    paymentAllocations,
    discountAllocations: [],
    refund: null,
    returns: [],
  };
}

function makeAlloc(mode, amount, id = `pa-${mode}`) {
  return {
    id,
    customer_payment_id: `cp-${mode}`,
    amount,
    status: 'active',
    refund_id: null,
    reversed_at: null,
    reversal_reason: null,
    payment_origin: 'bill_sale',
    mode,
    payment_date: '2026-12-12',
    payment_note: null,
    payment_status: 'active',
  };
}

// 1. Dynamic bill type / status (never labels all bills CREDIT BILL)
test('Dynamic bill type resolves Cash, UPI, Split, Paid, Partial Credit, Credit, and Cancelled accurately', () => {
  assert.equal(
    receiptPdfService.resolvePrintedBillTypeLabel({
      status: 'active',
      isCashCustomer: true,
      paymentStatus: 'paid',
      amountPaid: 1000,
      outstandingAmount: 0,
      cashPaid: 1000,
      upiPaid: 0,
    }),
    'CASH BILL'
  );
  assert.equal(
    receiptPdfService.resolvePrintedBillTypeLabel({
      status: 'active',
      isCashCustomer: false,
      paymentStatus: 'paid',
      amountPaid: 1000,
      outstandingAmount: 0,
      cashPaid: 0,
      upiPaid: 1000,
    }),
    'UPI BILL'
  );
  assert.equal(
    receiptPdfService.resolvePrintedBillTypeLabel({
      status: 'active',
      isCashCustomer: false,
      paymentStatus: 'paid',
      amountPaid: 1000,
      outstandingAmount: 0,
      cashPaid: 600,
      upiPaid: 400,
    }),
    'CASH + UPI BILL'
  );
  assert.equal(
    receiptPdfService.resolvePrintedBillTypeLabel({
      status: 'active',
      isCashCustomer: false,
      paymentStatus: 'paid',
      amountPaid: 1000,
      outstandingAmount: 0,
      cashPaid: 0,
      upiPaid: 0,
    }),
    'PAID BILL'
  );
  assert.equal(
    receiptPdfService.resolvePrintedBillTypeLabel({
      status: 'active',
      isCashCustomer: false,
      paymentStatus: 'partial',
      amountPaid: 500,
      outstandingAmount: 500,
      cashPaid: 500,
      upiPaid: 0,
    }),
    'PARTIAL CREDIT BILL'
  );
  assert.equal(
    receiptPdfService.resolvePrintedBillTypeLabel({
      status: 'active',
      isCashCustomer: false,
      paymentStatus: 'unpaid',
      amountPaid: 0,
      outstandingAmount: 1000,
      cashPaid: 0,
      upiPaid: 0,
    }),
    'CREDIT BILL'
  );
  assert.equal(
    receiptPdfService.resolvePrintedBillTypeLabel({
      status: 'cancelled',
      isCashCustomer: false,
      paymentStatus: 'cancelled',
      amountPaid: 0,
      outstandingAmount: 0,
      cashPaid: 0,
      upiPaid: 0,
    }),
    'CANCELLED BILL'
  );
});

// 2. Box-only bill across HTML, QZ HTML, and PDF
test('Box-only bill renders header logo, 4 columns, totals, balance summary, footer, and no GST', () => {
  const detail = makeDetail({
    billOverrides: {
      is_cash_customer: true,
      customer_id: null,
      customer_name_snapshot: 'Cash Customer',
      subtotal: 3600,
      final_total: 3600,
      amount_paid: 3600,
      outstanding_amount: 0,
    },
    items: [makeItem()],
    paymentAllocations: [makeAlloc('cash', 3600)],
  });

  const html = renderToStaticMarkup(
    React.createElement(PrintableBillModal, {
      billId: 'bill-1',
      initialBillDetail: detail,
      balanceSummary: { openingBalance: 0, billAmount: 3600, paidAmount: 3600, closingBalance: 0 },
      onClose: () => {},
    })
  );

  // Header: Logo removed, standalone KBN heading above KBN FRUITS, clean font, no GST
  assert.ok(!html.includes('<img'));
  assert.ok(!html.includes('data:image/jpeg'));
  assert.ok(html.includes('kbn-bill-receipt'));
  assert.ok(html.includes('>KBN<'));
  assert.ok(html.includes('>KBN FRUITS<'));
  assert.ok(html.indexOf('>KBN<') < html.indexOf('>KBN FRUITS<'));
  assert.ok(html.includes('T/B 43, ANNA FRUITS MARKET, KOYAMBEDU, CHENNAI - 600092'));
  assert.ok(html.includes('Phone: +91-6383842405'));
  assert.ok(!/GST/i.test(html));
  // Italic used sparingly ONLY on decorative address and thank-you message (only 2 italic elements)
  assert.equal((html.match(/\bitalic\b/g) ?? []).length, 2);

  // Metadata & dynamic type + secondary font-normal checks
  assert.ok(html.includes('CASH BILL'));
  assert.ok(!html.includes('CREDIT BILL'));
  assert.ok(html.includes('INV-2026-000101'));
  assert.ok(html.includes('<span class="font-normal">12 Dec 2026</span>'));
  assert.ok(html.includes('<span class="font-normal">11:30 AM</span>'));
  assert.ok(html.includes('<span class="font-normal">Customer:</span>'));
  assert.ok(html.includes('font-normal max-w-[175px] text-right break-words">Cash Customer</span>'));

  // 4-column table headers & item cells (Description, Qty, Rate, Amount heading = font-normal; item Amount = font-black)
  assert.ok(html.includes('<th class="py-1 text-left font-normal">Description</th>'));
  assert.ok(html.includes('<th class="py-1 text-center w-12 font-normal">Qty</th>'));
  assert.ok(html.includes('<th class="py-1 text-right w-14 font-normal">Rate</th>'));
  assert.ok(html.includes('<th class="py-1 text-right w-16 font-normal">Amount</th>'));
  assert.ok(html.includes('<div class="text-[13px] font-normal leading-snug">Mango</div>'));
  assert.ok(html.includes('<td class="py-1 text-center text-[13px] font-normal whitespace-nowrap">4 Bx</td>'));
  assert.ok(html.includes('<td class="py-1 text-right text-[12.5px] font-normal tabular-nums whitespace-nowrap">900</td>'));
  assert.ok(html.includes('<td class="py-1 text-right text-[13px] font-black tabular-nums whitespace-nowrap">3,600</td>'));
  assert.ok(!html.includes('>#<'));
  assert.ok(!html.includes('/kg'));

  // Totals (renamed Amount / Discount / Total; removed payment breakdown lines)
  assert.ok(html.includes('>Amount:<'));
  assert.ok(html.includes('>Total:<'));
  assert.ok(!html.includes('Gross Amount:'));
  assert.ok(!html.includes('Net Amount:'));
  assert.ok(!html.includes('Discount:'));
  assert.ok(!html.includes('Paid by Cash:'));
  assert.ok(!html.includes('Paid by UPI:'));
  assert.ok(!html.includes('Total Paid:'));
  assert.ok(!html.includes('Balance Due:'));

  // 4 mandatory balance lines (Opening, Bill Amount, Paid Amount = font-normal; Closing Balance & heading = bold)
  assert.ok(html.includes('CUSTOMER BALANCE SUMMARY'));
  assert.ok(html.includes('<span class="font-normal">Opening Balance:</span>'));
  assert.ok(html.includes('<span class="font-normal">Bill Amount:</span>'));
  assert.ok(html.includes('<span class="font-normal">Paid Amount:</span>'));
  assert.ok(html.includes('<span>Closing Balance:</span>'));

  // Footer (policy & sign-off kept; Note, Items, Total Qty removed)
  assert.ok(!html.includes('Items:'));
  assert.ok(!html.includes('Total Qty:'));
  assert.ok(!html.includes('4 Boxes'));
  assert.ok(html.includes('NO RETURN, NO EXCHANGE'));
  assert.ok(html.includes('Thank you! Visit Again!'));

  // QZ HTML wrapper check
  const qzHtml = qzService.buildThermalReceiptHtml(html);
  assert.ok(qzHtml.includes('width: 72mm'));
  assert.ok(qzHtml.includes('#printable-thermal-receipt.kbn-bill-receipt'));
  assert.ok(!qzHtml.includes('<img'));
  assert.ok(qzHtml.includes('NO RETURN, NO EXCHANGE'));

  // PDF check
  const pdf = receiptPdfService.generateBillReceiptPdf(detail, {
    balanceSummary: { openingBalance: 0, billAmount: 3600, paidAmount: 3600, closingBalance: 0 },
    paymentBreakdown: { cash: 3600, upi: 0 },
  });
  const pdfBytes = Buffer.from(pdf.output('arraybuffer'));
  assert.ok(pdfBytes.subarray(0, 5).toString('ascii').startsWith('%PDF-'));
  // Compact 80mm PDF height for a 1-item bill (avoids extra logo height / empty space)
  assert.equal(Math.round(pdf.internal.pageSize.getWidth()), 80);
  const pdfHeight = pdf.internal.pageSize.getHeight();
  assert.ok(pdfHeight >= 95 && pdfHeight <= 145, `Unexpected 1-item PDF height: ${pdfHeight}`);
  const pdfText = extractPdfText(pdf);
  assert.ok(!pdfBytes.includes(Buffer.from('/Subtype /Image'))); // no logo image embedded
  assert.ok(pdfText.includes('(KBN) Tj'));
  assert.ok(pdfText.includes('(KBN FRUITS) Tj'));
  assert.ok(pdfText.includes('CASH BILL'));
  assert.ok(pdfText.includes('Description'));
  assert.ok(pdfText.includes('Amount:'));
  assert.ok(pdfText.includes('Total:'));
  assert.ok(!pdfText.includes('Gross Amount:'));
  assert.ok(!pdfText.includes('Net Amount:'));
  assert.ok(!pdfText.includes('Paid by Cash:'));
  assert.ok(!pdfText.includes('Paid by UPI:'));
  assert.ok(!pdfText.includes('Total Paid:'));
  assert.ok(!pdfText.includes('Balance Due:'));
  assert.ok(!pdfText.includes('Items:'));
  assert.ok(!pdfText.includes('Total Qty:'));
  assert.ok(pdfText.includes('4 Bx'));
  assert.ok(pdfText.includes('NO RETURN, NO EXCHANGE'));
  assert.ok(pdfText.includes('Thank you! Visit Again!'));
  assert.ok(pdfText.includes('CUSTOMER BALANCE SUMMARY'));
});

// 3. Tray-only bill: no kg weight in Qty or footer, rate retains /kg
test('Tray-only bill shows tray counts without kg weight while preserving /kg rate', () => {
  const trayItem = makeItem({
    id: 't1',
    fruit_name_snapshot: 'Grapes',
    variety_name_snapshot: 'Green',
    unit: 'tray',
    kg_per_tray: 20,
    boxes: 3,
    sell_rate: 120,
    line_total: 7200,
  });
  const detail = makeDetail({
    billOverrides: {
      subtotal: 7200,
      final_total: 7200,
      amount_paid: 7200,
      outstanding_amount: 0,
      payment_status: 'paid',
    },
    items: [trayItem],
    paymentAllocations: [makeAlloc('upi', 7200)],
  });

  const html = renderToStaticMarkup(
    React.createElement(PrintableBillModal, {
      billId: 'bill-1',
      initialBillDetail: detail,
      customerPhone: '9876543210',
      balanceSummary: { openingBalance: 500, billAmount: 7200, paidAmount: 7200, closingBalance: 500 },
      onClose: () => {},
    })
  );

  assert.ok(html.includes('UPI BILL'));
  assert.ok(html.includes('<span class="font-normal">9876543210</span>'));
  assert.ok(html.includes('3 Tr'));
  assert.ok(html.includes('120/kg'));
  assert.ok(!html.includes('60 kg'));
  assert.ok(!html.includes('60kg'));
  assert.ok(!html.includes('Paid by UPI:'));
  assert.ok(!html.includes('Paid by Cash:'));

  const pdf = receiptPdfService.generateBillReceiptPdf(detail, {
    customerPhone: '9876543210',
    balanceSummary: { openingBalance: 500, billAmount: 7200, paidAmount: 7200, closingBalance: 500 },
    paymentBreakdown: { cash: 0, upi: 7200 },
  });
  const pdfText = extractPdfText(pdf);
  assert.ok(pdfText.includes('UPI BILL'));
  assert.ok(pdfText.includes('3 Tr'));
  assert.ok(pdfText.includes('120/kg'));
  assert.ok(!pdfText.includes('3 Trays'));
  assert.ok(!pdfText.includes('60 kg'));
  assert.ok(!pdfText.includes('60kg'));
});

// 4. Mixed Box + Tray bill, Split payment, Discount, and Balance equation
test('Mixed Box+Tray discounted split-payment bill separates units and maintains accounting equation', () => {
  const items = [
    makeItem({ id: 'b1', fruit_name_snapshot: 'Mango', variety_name_snapshot: 'Alphonso', unit: 'box', boxes: 4, sell_rate: 900, line_total: 3600 }),
    makeItem({ id: 't1', fruit_name_snapshot: 'Grapes', variety_name_snapshot: 'Green', unit: 'tray', kg_per_tray: 20, boxes: 3, sell_rate: 120, line_total: 7200 }),
  ];
  // Gross 10,800 - Discount 800 = Net 10,000; Cash 4,000 + UPI 3,000 = Paid 7,000; Balance Due = 3,000
  // Opening 2,500 + Bill 10,000 - Paid 7,000 = Closing 5,500
  const detail = makeDetail({
    billOverrides: {
      subtotal: 10800,
      discount: 800,
      final_total: 10000,
      amount_paid: 7000,
      outstanding_amount: 3000,
      payment_status: 'partial',
      note: 'Send crate back tomorrow',
    },
    items,
    paymentAllocations: [makeAlloc('cash', 4000, 'pa1'), makeAlloc('upi', 3000, 'pa2')],
  });

  const balanceSummary = {
    openingBalance: 2500,
    billAmount: 10000,
    paidAmount: 7000,
    closingBalance: 5500,
  };
  assert.equal(
    balanceSummary.openingBalance + balanceSummary.billAmount - balanceSummary.paidAmount,
    balanceSummary.closingBalance
  );

  const vm = receiptPdfService.buildPrintedBillViewModel(detail, {
    balanceSummary,
    customerPhone: '9123456789',
  });
  assert.equal(vm.billTypeLabel, 'PARTIAL CREDIT BILL');
  assert.equal(vm.itemCount, 2);
  assert.equal(vm.totalQtyText, '4 Boxes, 3 Trays');
  assert.equal(vm.grossAmount, 10800);
  assert.equal(vm.discountAmount, 800);
  assert.equal(vm.netAmount, 10000);
  assert.equal(vm.cashPaid, 4000);
  assert.equal(vm.upiPaid, 3000);
  assert.equal(vm.totalPaid, 7000);
  assert.equal(vm.balanceDue, 3000);
  assert.equal(vm.openingBalance + vm.billAmount - vm.paidAmount, vm.closingBalance);

  const html = renderToStaticMarkup(
    React.createElement(PrintableBillModal, {
      billId: 'bill-1',
      initialBillDetail: detail,
      balanceSummary,
      customerPhone: '9123456789',
      onClose: () => {},
    })
  );
  assert.ok(html.includes('PARTIAL CREDIT BILL'));
  assert.ok(html.includes('4 Bx'));
  assert.ok(html.includes('3 Tr'));
  assert.ok(html.includes('120/kg'));
  assert.ok(html.includes('>Amount:<'));
  assert.ok(html.includes('10,800'));
  assert.ok(html.includes('Discount:'));
  assert.ok(html.includes('>Total:<'));
  assert.ok(html.includes('10,000'));
  assert.ok(!html.includes('Paid by Cash:'));
  assert.ok(!html.includes('Paid by UPI:'));
  assert.ok(!html.includes('Total Paid:'));
  assert.ok(!html.includes('Balance Due:'));
  assert.ok(!html.includes('Send crate back tomorrow'));
  assert.ok(!html.includes('4 Boxes, 3 Trays'));
  assert.ok(html.includes('5,500'));
  assert.ok(!html.includes('60 kg'));

  const pdf = receiptPdfService.generateBillReceiptPdf(detail, {
    balanceSummary,
    customerPhone: '9123456789',
  });
  const pdfText = extractPdfText(pdf);
  assert.ok(pdfText.includes('Amount:'));
  assert.ok(pdfText.includes('Discount:'));
  assert.ok(pdfText.includes('Total:'));
  assert.ok(!pdfText.includes('Send crate back tomorrow'));
  assert.ok(!pdfText.includes('Gross Amount:'));
  assert.ok(!pdfText.includes('Net Amount:'));
});

// 5. Unpaid credit bill & missing optional time/phone never invent fake data
test('Unpaid credit bill without phone or valid timestamp omits missing data cleanly', () => {
  const detail = makeDetail({
    billOverrides: {
      subtotal: 2000,
      discount: 0,
      final_total: 2000,
      amount_paid: 0,
      outstanding_amount: 2000,
      payment_status: 'unpaid',
      created_at: '',
    },
    items: [makeItem({ boxes: 2, sell_rate: 1000, line_total: 2000 })],
    paymentAllocations: [],
  });

  const vm = receiptPdfService.buildPrintedBillViewModel(detail, {
    balanceSummary: { openingBalance: 1000, billAmount: 2000, paidAmount: 0, closingBalance: 3000 },
  });
  assert.equal(vm.billTypeLabel, 'CREDIT BILL');
  assert.equal(vm.timeText, '');
  assert.equal(vm.customerPhone, null);
  assert.equal(vm.openingBalance + vm.billAmount - vm.paidAmount, vm.closingBalance);

  const html = renderToStaticMarkup(
    React.createElement(PrintableBillModal, {
      billId: 'bill-1',
      initialBillDetail: detail,
      balanceSummary: { openingBalance: 1000, billAmount: 2000, paidAmount: 0, closingBalance: 3000 },
      onClose: () => {},
    })
  );
  assert.ok(html.includes('CREDIT BILL'));
  assert.ok(!html.includes('>Time:<'));
  assert.ok(!html.includes('>Phone:<')); // Customer phone row omitted (shop header has "Phone: +91-6383842405")
  assert.ok(!html.includes('Paid by Cash:'));
  assert.ok(!html.includes('Paid by UPI:'));
  assert.ok(!html.includes('Total Paid:'));
  assert.ok(!html.includes('Balance Due:'));
  assert.ok(html.includes('Opening Balance:'));
  assert.ok(html.includes('Closing Balance:'));
});

// 6. WhatsApp output remains completely unchanged
test('WhatsApp message generation still keeps kg weights and existing format unchanged', () => {
  const trayItem = makeItem({
    id: 't1',
    fruit_name_snapshot: 'Grapes',
    variety_name_snapshot: 'Green',
    unit: 'tray',
    kg_per_tray: 20,
    boxes: 3,
    sell_rate: 120,
    line_total: 7200,
  });
  const detail = makeDetail({
    billOverrides: { subtotal: 7200, final_total: 7200, amount_paid: 7200, is_cash_customer: true },
    items: [trayItem],
  });
  const msg = whatsapp.generateWhatsAppInvoiceMessage({
    bill: detail.bill,
    items: detail.items,
    closingBalance: 0,
    paymentMode: 'CASH',
  });
  assert.match(msg, /3 TRAY \(60 kg\) @ Rs\.120\/kg = Rs\.7,200/);
  assert.match(msg, /Thank you for your business!/);
});

// 7. Print Tax Receipt data-fetching routes through disambiguated getBillDetail query
test('Print Tax Receipt routes loading through getBillDetail with explicit FK hints', () => {
  const modalSource = fs.readFileSync(
    path.join(ROOT, 'src', 'components', 'sales', 'PrintableBillModal.tsx'),
    'utf8'
  );
  const receiptServiceSource = fs.readFileSync(
    path.join(ROOT, 'src', 'services', 'receiptPdfService.ts'),
    'utf8'
  );
  const salesServiceSource = fs.readFileSync(
    path.join(ROOT, 'src', 'services', 'sales.ts'),
    'utf8'
  );

  assert.match(modalSource, /title="Print Tax Receipt"/);
  assert.match(modalSource, /import\s*\{\s*getBillDetail\s*\}\s*from\s*'@\/services\/sales'/);
  assert.match(modalSource, /initialBillDetail\s*\?\?\s*\(await getBillDetail\(billId!\)\)/);
  assert.doesNotMatch(modalSource, /\.from\(\s*['"](?:bill_items|bill_item_batch_allocations)['"]\s*\)/);
  assert.doesNotMatch(receiptServiceSource, /\.from\(/);

  assert.match(salesServiceSource, /bill_item_batch_allocations!biba_item_fkey\(/);
  assert.match(salesServiceSource, /stock_batches!biba_batch_fkey\(/);
  assert.doesNotMatch(salesServiceSource, /bill_item_batch_allocations\(/);
  assert.doesNotMatch(salesServiceSource, /bill_item_batch_allocations!biba_item_fkey\([^)]*stock_batches\(/);
});

console.log(`All ${passed} printed bill tests passed.`);
