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
const OUT_DIR = path.join(ROOT, '.vite-temp', 'opening-balance-tests');
fs.mkdirSync(OUT_DIR, { recursive: true });

async function loadTsModule(relPath, outName) {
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
            namespace: 'autotable-shim',
          }));
          b.onLoad({ filter: /.*/, namespace: 'autotable-shim' }, () => ({
            contents: `module.exports = globalThis.__autoTableFn;
module.exports.default = globalThis.__autoTableFn;`,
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

const accountsService = await loadTsModule('src/services/accounts.ts', 'accounts');
const statementService = await loadTsModule('src/services/statementService.ts', 'statementService');
const modalModule = await loadTsModule(
  'src/components/accounts/EditOpeningBalanceModal.tsx',
  'EditOpeningBalanceModal'
);
const { EditOpeningBalanceModal } = modalModule;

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

const round2 = (n) => Math.round(n * 100) / 100;

/**
 * Mirrors PostgreSQL `public.edit_customer_opening_balance` + `public.customer_balances`
 * view behavior on an in-memory CustomerAccountDetail snapshot so tests verify both
 * DB-level state invariants and statement recalculation end-to-end without touching Supabase.
 */
function simulateEditCustomerOpeningBalance(detail, newAmountInput, options = {}) {
  const settledPaid = round2(detail.balance.opening_balance_paid);
  const settledDiscount = round2(detail.balance.opening_balance_discount ?? 0);
  const settledTotal = round2(settledPaid + settledDiscount);

  const validation = accountsService.validateCustomerOpeningBalanceAmount(newAmountInput, {
    settledAmount: settledTotal,
  });
  if (!validation.valid || validation.amount === null) {
    throw new Error(validation.error);
  }
  const nextAmount = validation.amount;

  const activeObs = detail.openingBalances.filter((o) => o.status === 'active');
  assert.ok(activeObs.length <= 1, 'Invariant: at most 1 active opening balance per customer');

  const nextOpeningBalances = detail.openingBalances.map((o) => ({ ...o }));
  if (activeObs.length === 1) {
    const idx = nextOpeningBalances.findIndex((o) => o.id === activeObs[0].id);
    nextOpeningBalances[idx] = {
      ...nextOpeningBalances[idx],
      amount: nextAmount,
      note:
        options.note === undefined
          ? nextOpeningBalances[idx].note
          : options.note.trim() || null,
    };
  } else if (nextAmount > 0) {
    nextOpeningBalances.unshift({
      id: 'ob-new-1',
      customer_id: detail.balance.customer_id,
      amount: nextAmount,
      as_of_date: options.asOfDate ?? '2026-12-01',
      note: options.note?.trim() || null,
      status: 'active',
      cancelled_at: null,
      cancel_reason: null,
      created_at: '2026-12-01T09:00:00Z',
    });
  }

  const activeAfter = nextOpeningBalances.filter((o) => o.status === 'active');
  assert.ok(activeAfter.length <= 1, 'Must never create duplicate active opening balance entries');

  const obId = activeAfter[0]?.id ?? null;
  const obAmount = activeAfter[0]?.amount ?? 0;
  const preview = accountsService.calculateOpeningBalanceImpactPreview({
    currentAmount: detail.balance.opening_balance,
    newAmount: obAmount,
    settledAmount: settledTotal,
    billsOutstanding: detail.balance.bills_outstanding,
  });

  return {
    ...detail,
    openingBalances: nextOpeningBalances,
    balance: {
      ...detail.balance,
      opening_balance_id: obId,
      opening_balance: obAmount,
      opening_balance_outstanding: preview.newOpeningOutstanding,
      outstanding_balance: preview.newTotalOutstanding,
    },
  };
}

function makeCustomerFixture(overrides = {}) {
  const obId = 'ob-1';
  const billId = 'bill-1';
  return {
    balance: {
      customer_id: 'cust-1',
      name: 'Sri Lakshmi Fruits',
      phone: '9876543210',
      active: true,
      opening_balance_id: obId,
      opening_balance: 5000,
      opening_balance_paid: 1000,
      opening_balance_discount: 200,
      opening_balance_outstanding: 3800,
      active_bills_count: 1,
      bills_total: 4000,
      bills_paid: 1500,
      bills_discount: 0,
      bills_outstanding: 2500,
      outstanding_balance: 6300,
      ...(overrides.balance ?? {}),
    },
    openingBalances: overrides.openingBalances ?? [
      {
        id: obId,
        customer_id: 'cust-1',
        amount: 5000,
        as_of_date: '2026-12-01',
        note: 'Carried forward from notebook',
        status: 'active',
        cancelled_at: null,
        cancel_reason: null,
        created_at: '2026-12-01T08:00:00Z',
      },
    ],
    bills: overrides.bills ?? [
      {
        bill_id: billId,
        bill_no: 'INV-2026-000101',
        customer_id: 'cust-1',
        is_cash_customer: false,
        customer_name_snapshot: 'Sri Lakshmi Fruits',
        bill_date: '2026-12-05',
        subtotal: 4000,
        discount: 0,
        final_total: 4000,
        total_returned: 0,
        net_subtotal: 4000,
        amount_paid: 1500,
        settlement_discount: 0,
        outstanding_amount: 2500,
        payment_status: 'partial',
        status: 'active',
        cancelled_at: null,
        cancel_reason: null,
        note: null,
        created_at: '2026-12-05T10:00:00Z',
      },
    ],
    payments: overrides.payments ?? [
      {
        id: 'pay-1',
        customer_id: 'cust-1',
        customer_name_snapshot: 'Sri Lakshmi Fruits',
        payment_origin: 'collection',
        amount: 2500,
        mode: 'cash',
        payment_date: '2026-12-10',
        note: 'Partial settlement',
        status: 'active',
        cancelled_at: null,
        cancel_reason: null,
        created_at: '2026-12-10T11:00:00Z',
        allocations: [
          {
            id: 'cpa-1',
            customer_payment_id: 'pay-1',
            bill_id: billId,
            opening_balance_id: null,
            target_label: 'INV-2026-000101',
            target_date: '2026-12-05',
            amount: 1500,
            status: 'active',
            refund_id: null,
            reversed_at: null,
            reversal_reason: null,
          },
          {
            id: 'cpa-2',
            customer_payment_id: 'pay-1',
            bill_id: null,
            opening_balance_id: obId,
            target_label: 'Opening Balance',
            target_date: '2026-12-01',
            amount: 1000,
            status: 'active',
            refund_id: null,
            reversed_at: null,
            reversal_reason: null,
          },
        ],
      },
    ],
    discounts: overrides.discounts ?? [
      {
        id: 'disc-1',
        customer_id: 'cust-1',
        customer_name_snapshot: 'Sri Lakshmi Fruits',
        customer_payment_id: 'pay-1',
        amount: 200,
        discount_date: '2026-12-10',
        note: 'Rounding discount',
        status: 'active',
        cancelled_at: null,
        cancel_reason: null,
        created_at: '2026-12-10T11:00:00Z',
        allocations: [
          {
            id: 'cpda-1',
            customer_payment_discount_id: 'disc-1',
            bill_id: null,
            opening_balance_id: obId,
            target_label: 'Opening Balance',
            target_date: '2026-12-01',
            amount: 200,
            status: 'active',
            return_id: null,
            reversed_at: null,
            reversal_reason: null,
          },
        ],
      },
    ],
    refunds: overrides.refunds ?? [],
    returns: overrides.returns ?? [],
  };
}

// 1. Validation & Decimal Precision Tests
test('Validation enforces non-negative numbers, 2-decimal precision, and settled floor', () => {
  assert.deepEqual(accountsService.validateCustomerOpeningBalanceAmount('0'), {
    valid: true,
    amount: 0,
    error: null,
  });
  assert.deepEqual(accountsService.validateCustomerOpeningBalanceAmount('0.00'), {
    valid: true,
    amount: 0,
    error: null,
  });
  assert.deepEqual(accountsService.validateCustomerOpeningBalanceAmount('1234.55'), {
    valid: true,
    amount: 1234.55,
    error: null,
  });

  const neg = accountsService.validateCustomerOpeningBalanceAmount('-50');
  assert.equal(neg.valid, false);
  assert.match(neg.error, /negative/i);

  const tooManyDecimals = accountsService.validateCustomerOpeningBalanceAmount('100.123');
  assert.equal(tooManyDecimals.valid, false);
  assert.match(tooManyDecimals.error, /2 decimal places/);

  const empty = accountsService.validateCustomerOpeningBalanceAmount('   ');
  assert.equal(empty.valid, false);

  // Guard: cannot lower opening balance below already paid (1000) + discounted (200) = 1200
  const belowSettled = accountsService.validateCustomerOpeningBalanceAmount('1199.99', {
    settledAmount: 1200,
  });
  assert.equal(belowSettled.valid, false);
  assert.match(belowSettled.error, /1,200/);

  const exactSettled = accountsService.validateCustomerOpeningBalanceAmount('1200', {
    settledAmount: 1200,
  });
  assert.equal(exactSettled.valid, true);
  assert.equal(exactSettled.amount, 1200);
});

// 2. Correcting an existing opening balance with existing bills & payments
test('Correcting existing opening balance updates record in place without altering bills or payments', () => {
  const before = makeCustomerFixture();
  const billsSnap = JSON.stringify(before.bills);
  const paymentsSnap = JSON.stringify(before.payments);
  const discountsSnap = JSON.stringify(before.discounts);

  // Decrease 5000 -> 3500.50 (1200 already settled => 2300.50 opening due + 2500 bills = 4800.50 total)
  const afterDown = simulateEditCustomerOpeningBalance(before, '3500.50');
  assert.equal(afterDown.openingBalances.length, 1);
  assert.equal(afterDown.openingBalances[0].id, 'ob-1');
  assert.equal(afterDown.openingBalances[0].amount, 3500.5);
  assert.equal(afterDown.openingBalances[0].note, 'Carried forward from notebook');
  assert.equal(afterDown.balance.opening_balance, 3500.5);
  assert.equal(afterDown.balance.opening_balance_outstanding, 2300.5);
  assert.equal(afterDown.balance.outstanding_balance, 4800.5);

  // Bills, payments, and discounts untouched
  assert.equal(JSON.stringify(afterDown.bills), billsSnap);
  assert.equal(JSON.stringify(afterDown.payments), paymentsSnap);
  assert.equal(JSON.stringify(afterDown.discounts), discountsSnap);

  // Increase 3500.50 -> 6200 (1200 settled => 5000 opening due + 2500 bills = 7500 total)
  const afterUp = simulateEditCustomerOpeningBalance(afterDown, '6200');
  assert.equal(afterUp.openingBalances.length, 1);
  assert.equal(afterUp.openingBalances[0].id, 'ob-1');
  assert.equal(afterUp.balance.opening_balance, 6200);
  assert.equal(afterUp.balance.opening_balance_outstanding, 5000);
  assert.equal(afterUp.balance.outstanding_balance, 7500);

  // Statement closing balance must match outstanding_balance exactly
  const stmtAll = statementService.buildCustomerStatementData(afterUp, 'all_time');
  assert.equal(stmtAll.closingBalance, afterUp.balance.outstanding_balance);
  assert.equal(stmtAll.totalDebit, 10200); // 6200 opening + 4000 bill
  assert.equal(stmtAll.totalCredit, 2700); // 2500 payment + 200 discount

  // Period statement starting after opening balance carries corrected opening balance forward
  const stmtCustom = statementService.buildCustomerStatementData(
    afterUp,
    'custom',
    '2026-12-06',
    '2026-12-20'
  );
  assert.equal(stmtCustom.openingBalance, 10200); // 6200 OB + 4000 Dec-05 bill
  assert.equal(stmtCustom.closingBalance, 7500);
});

// 3. Changing an opening balance to zero
test('Changing an unpaid opening balance to 0 recalculates due to bills-only without duplicating rows', () => {
  const unpaidObCustomer = makeCustomerFixture({
    balance: {
      opening_balance_id: 'ob-1',
      opening_balance: 5000,
      opening_balance_paid: 0,
      opening_balance_discount: 0,
      opening_balance_outstanding: 5000,
      bills_total: 4000,
      bills_paid: 1500,
      bills_discount: 0,
      bills_outstanding: 2500,
      outstanding_balance: 7500,
    },
    payments: [
      {
        id: 'pay-bill-only',
        customer_id: 'cust-1',
        customer_name_snapshot: 'Sri Lakshmi Fruits',
        payment_origin: 'collection',
        amount: 1500,
        mode: 'upi',
        payment_date: '2026-12-10',
        note: null,
        status: 'active',
        cancelled_at: null,
        cancel_reason: null,
        created_at: '2026-12-10T11:00:00Z',
        allocations: [
          {
            id: 'cpa-1',
            customer_payment_id: 'pay-bill-only',
            bill_id: 'bill-1',
            opening_balance_id: null,
            target_label: 'INV-2026-000101',
            target_date: '2026-12-05',
            amount: 1500,
            status: 'active',
            refund_id: null,
            reversed_at: null,
            reversal_reason: null,
          },
        ],
      },
    ],
    discounts: [],
  });

  const afterZero = simulateEditCustomerOpeningBalance(unpaidObCustomer, '0');
  assert.equal(afterZero.openingBalances.length, 1);
  assert.equal(afterZero.openingBalances[0].id, 'ob-1');
  assert.equal(afterZero.openingBalances[0].amount, 0);
  assert.equal(afterZero.openingBalances[0].status, 'active');
  assert.equal(afterZero.balance.opening_balance, 0);
  assert.equal(afterZero.balance.opening_balance_outstanding, 0);
  assert.equal(afterZero.balance.outstanding_balance, 2500);

  const stmt = statementService.buildCustomerStatementData(afterZero, 'all_time');
  assert.equal(stmt.closingBalance, 2500);
});

// 4. Customer with no opening balance preserves existing behavior
test('Customer with no opening balance creates no record at 0 and one active record when positive', () => {
  const noObCustomer = makeCustomerFixture({
    balance: {
      opening_balance_id: null,
      opening_balance: 0,
      opening_balance_paid: 0,
      opening_balance_discount: 0,
      opening_balance_outstanding: 0,
      bills_total: 4000,
      bills_paid: 1500,
      bills_discount: 0,
      bills_outstanding: 2500,
      outstanding_balance: 2500,
    },
    openingBalances: [],
    payments: [
      {
        id: 'pay-bill-only',
        customer_id: 'cust-1',
        customer_name_snapshot: 'Sri Lakshmi Fruits',
        payment_origin: 'collection',
        amount: 1500,
        mode: 'cash',
        payment_date: '2026-12-10',
        note: null,
        status: 'active',
        cancelled_at: null,
        cancel_reason: null,
        created_at: '2026-12-10T11:00:00Z',
        allocations: [],
      },
    ],
    discounts: [],
  });

  // Saving 0 when customer has no opening balance leaves openingBalances empty
  const stayedZero = simulateEditCustomerOpeningBalance(noObCustomer, 0);
  assert.equal(stayedZero.openingBalances.length, 0);
  assert.equal(stayedZero.balance.opening_balance_id, null);
  assert.equal(stayedZero.balance.outstanding_balance, 2500);

  // Saving positive amount creates one active record cleanly
  const added = simulateEditCustomerOpeningBalance(noObCustomer, 1800);
  assert.equal(added.openingBalances.length, 1);
  assert.equal(added.openingBalances[0].amount, 1800);
  assert.equal(added.balance.outstanding_balance, 4300);

  const stmt = statementService.buildCustomerStatementData(added, 'all_time');
  assert.equal(stmt.closingBalance, 4300);
});

// 5. Modal SSR & UI wiring checks
test('EditOpeningBalanceModal renders customer name, current balance, confirmation, and zero shortcut cleanly', () => {
  const htmlWithSettled = renderToStaticMarkup(
    React.createElement(EditOpeningBalanceModal, {
      open: true,
      customerName: 'Sri Lakshmi Fruits',
      hasActiveOpeningBalance: true,
      currentAmount: 5000,
      paidAmount: 1000,
      discountAmount: 200,
      billsOutstanding: 2500,
      currentNote: 'Carried forward',
      onClose: () => {},
      onSubmit: async () => {},
    })
  );

  assert.ok(htmlWithSettled.includes('Edit Opening Balance'));
  assert.ok(htmlWithSettled.includes('Sri Lakshmi Fruits'));
  assert.ok(htmlWithSettled.includes('5,000'));
  assert.ok(htmlWithSettled.includes('1,200')); // minimum allowed shown
  assert.ok(!htmlWithSettled.includes('Set to ₹0')); // blocked when 1200 already settled
  assert.ok(htmlWithSettled.includes('Review &amp; Save'));

  const htmlZeroAllowed = renderToStaticMarkup(
    React.createElement(EditOpeningBalanceModal, {
      open: true,
      customerName: 'Fresh Mart',
      hasActiveOpeningBalance: true,
      currentAmount: 3000,
      paidAmount: 0,
      discountAmount: 0,
      billsOutstanding: 1000,
      onClose: () => {},
      onSubmit: async () => {},
    })
  );
  assert.ok(htmlZeroAllowed.includes('Set to ₹0'));
});

// 6. SQL migration & UI isolation checks
test('Migration 019 and frontend integration preserve supplier balances and unrelated customer flows', () => {
  const mig019 = fs.readFileSync(
    path.join(ROOT, 'supabase', 'migrations', '019_edit_customer_opening_balance.sql'),
    'utf8'
  );
  assert.match(mig019, /ALTER TABLE public\.customer_opening_balances/);
  assert.match(mig019, /CHECK \(amount >= 0\)/);
  assert.match(mig019, /CREATE OR REPLACE FUNCTION public\.edit_customer_opening_balance\(/);
  assert.match(mig019, /SECURITY DEFINER/);
  assert.match(mig019, /SET search_path TO 'public', 'pg_temp'/);
  assert.match(mig019, /UPDATE public\.customer_opening_balances/);
  assert.match(mig019, /REVOKE ALL ON FUNCTION public\.edit_customer_opening_balance\(uuid, numeric, date, text\) FROM PUBLIC, anon/);
  assert.match(mig019, /GRANT EXECUTE ON FUNCTION public\.edit_customer_opening_balance\(uuid, numeric, date, text\) TO authenticated/);
  assert.doesNotMatch(mig019, /ALTER TABLE public\.supplier_opening_balances/);
  assert.doesNotMatch(mig019, /UPDATE public\.bills/);
  assert.doesNotMatch(mig019, /UPDATE public\.customer_payments/);

  const accountViewSrc = fs.readFileSync(
    path.join(ROOT, 'src', 'components', 'accounts', 'CustomerAccountView.tsx'),
    'utf8'
  );
  assert.match(accountViewSrc, /EditOpeningBalanceModal/);
  assert.match(accountViewSrc, /editCustomerOpeningBalance/);
  assert.match(accountViewSrc, /Edit Opening Balance/);

  const customersPageSrc = fs.readFileSync(
    path.join(ROOT, 'src', 'pages', 'CustomersPage.tsx'),
    'utf8'
  );
  assert.match(customersPageSrc, /EditOpeningBalanceModal/);
  assert.match(customersPageSrc, /Edit Opening Balance/);

  const supplierViewSrc = fs.readFileSync(
    path.join(ROOT, 'src', 'components', 'accounts', 'SupplierAccountView.tsx'),
    'utf8'
  );
  assert.doesNotMatch(supplierViewSrc, /EditOpeningBalanceModal/);
});

fs.rmSync(OUT_DIR, { recursive: true, force: true });
console.log(`\nAll ${passed} Customer Opening Balance tests passed.`);
