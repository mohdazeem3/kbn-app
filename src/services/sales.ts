import { supabase } from '@/lib/supabase';
import { appCache, TTL, invalidateOnSale } from './cache';
import { calculateUnitLineTotal, normalizeInventoryUnit, TRAY_WEIGHT_KG } from './unitHelpers';
import type {
  BillBalance,
  BillBatchAllocationDetail,
  BillDetail,
  BillDiscountAllocationDetail,
  BillItemDetail,
  BillPaymentAllocationDetail,
  BillReturn,
  BillReturnItem,
  CancelBillInput,
  CreateBillInput,
  CustomerRefundRecord,
  PaymentMode,
  ProcessBillReturnInput,
  ProcessBillReturnResult,
} from '@/types/database';

interface PostgrestErrorLike {
  code?: string;
  message?: string;
}

function formatSalesError(error: PostgrestErrorLike | null, fallback: string): Error {
  if (!error) return new Error(fallback);

  const code = error.code ?? '';
  const msg = error.message ?? '';

  if (
    code === 'PGRST202' ||
    code === 'PGRST205' ||
    code === '42P01' ||
    code === '42883' ||
    code === '42703' ||
    msg.includes('schema cache') ||
    msg.includes('does not exist')
  ) {
    return new Error(
      'The sales and billing database tables or RPCs are not ready yet. Apply the prepared Supabase migrations first, then tap Retry.'
    );
  }

  if (code === '42501') {
    return new Error('You do not have permission to perform this action. Please sign in again.');
  }

  return new Error(msg || fallback);
}

/**
 * Atomically saves a bill, its commercial lines, manual batch allocations,
 * stock deductions, and unified Cash/UPI customer_payments via create_bill RPC.
 * Returns the created BillBalance (including generated unique bill_no).
 */
export async function createBill(input: CreateBillInput): Promise<BillBalance> {
  if (!input.bill_date) {
    throw new Error('Please choose the bill date.');
  }
  if (!input.items.length) {
    throw new Error('Add at least one fruit item with stock batch allocations.');
  }

  let computedSubtotal = 0;
  const payloadItems = input.items.map((item, idx) => {
    const lineNum = idx + 1;
    const unit = normalizeInventoryUnit(item.unit);
    const unitLabel = unit === 'tray' ? 'trays' : 'boxes';
    const rateLabel = unit === 'tray' ? 'per kg' : 'per box';
    if (!item.fruit_id || !item.variety_id) {
      throw new Error(`Select a fruit and variety on item ${lineNum}.`);
    }
    if (!item.allocations.length) {
      throw new Error(`Allocate at least one stock batch on item ${lineNum}.`);
    }
    if (!Number.isInteger(item.boxes) || item.boxes <= 0) {
      throw new Error(`Total ${unitLabel} on item ${lineNum} must be a whole number greater than zero.`);
    }
    if (!Number.isFinite(item.sell_rate) || item.sell_rate <= 0) {
      throw new Error(`Selling rate ${rateLabel} on item ${lineNum} must be greater than zero.`);
    }

    let allocSum = 0;
    const seenBatches = new Set<string>();
    const cleanAllocs = item.allocations.map((alloc) => {
      if (!alloc.batch_id) {
        throw new Error(`Invalid stock batch on item ${lineNum}.`);
      }
      if (seenBatches.has(alloc.batch_id)) {
        throw new Error(`Duplicate stock batch selected on item ${lineNum}.`);
      }
      seenBatches.add(alloc.batch_id);
      if (!Number.isInteger(alloc.boxes) || alloc.boxes <= 0) {
        throw new Error(`Allocated ${unitLabel} on item ${lineNum} must be whole numbers greater than zero.`);
      }
      allocSum += alloc.boxes;
      return {
        batch_id: alloc.batch_id,
        boxes: alloc.boxes,
      };
    });

    if (allocSum !== item.boxes) {
      throw new Error(`Allocated batch ${unitLabel} (${allocSum}) must equal item ${unitLabel} (${item.boxes}) on item ${lineNum}.`);
    }

    const rate = Math.round(item.sell_rate * 100) / 100;
    let kgPerTray: number | null = null;
    if (unit === 'tray' && item.kg_per_tray != null) {
      if (!Number.isInteger(item.kg_per_tray) || item.kg_per_tray < 1 || item.kg_per_tray > 500) {
        throw new Error(`Kg per tray on item ${lineNum} must be a whole number between 1 and 500.`);
      }
      kgPerTray = item.kg_per_tray;
    }
    computedSubtotal += calculateUnitLineTotal(item.boxes, rate, unit, kgPerTray);

    return {
      fruit_id: item.fruit_id,
      variety_id: item.variety_id,
      unit,
      ...(kgPerTray !== null ? { kg_per_tray: kgPerTray } : {}),
      boxes: item.boxes,
      sell_rate: rate,
      allocations: cleanAllocs,
    };
  });

  const paidCash = Math.round(Math.max(0, input.paid_cash) * 100) / 100;
  const paidUpi = Math.round(Math.max(0, input.paid_upi) * 100) / 100;
  const subtotal = Math.round(computedSubtotal * 100) / 100;
  const discount = Math.round(Math.max(0, input.discount ?? 0) * 100) / 100;

  if (discount > subtotal) {
    throw new Error(
      `Discount (₹${discount.toLocaleString('en-IN')}) cannot exceed subtotal (₹${subtotal.toLocaleString('en-IN')}).`
    );
  }

  const finalTotal = Math.round((subtotal - discount) * 100) / 100;
  const totalPaid = Math.round((paidCash + paidUpi) * 100) / 100;

  if (Math.round(totalPaid * 100) > Math.round(finalTotal * 100)) {
    throw new Error(
      `Total payment (₹${totalPaid.toLocaleString('en-IN')}) cannot exceed final bill total (₹${finalTotal.toLocaleString('en-IN')}).`
    );
  }

  if (input.customer_id === null && Math.round(totalPaid * 100) !== Math.round(finalTotal * 100)) {
    throw new Error(
      `Cash Customer sales must be paid in full (₹${finalTotal.toLocaleString('en-IN')}). Choose a registered customer for credit.`
    );
  }

  const { data: billId, error } = await supabase.rpc('create_bill', {
    p_customer_id: input.customer_id,
    p_bill_date: input.bill_date,
    p_items: payloadItems,
    p_paid_cash: paidCash,
    p_paid_upi: paidUpi,
    p_note: input.note?.trim() || null,
    p_idempotency_key: input.idempotency_key,
    p_discount: discount,
  });

  if (error) {
    throw formatSalesError(error, 'Could not save bill. Please try again.');
  }

  const createdId = billId as string;
  const { data: billRow, error: fetchError } = await supabase
    .from('bill_balances')
    .select(
      'bill_id, bill_no, customer_id, is_cash_customer, customer_name_snapshot, bill_date, subtotal, discount, final_total, amount_paid, outstanding_amount, payment_status, status, cancelled_at, cancel_reason, note, created_at'
    )
    .eq('bill_id', createdId)
    .single();

  if (fetchError || !billRow) {
    invalidateOnSale(input.customer_id);
    return {
      bill_id: createdId,
      bill_no: 'Saved',
      customer_id: input.customer_id,
      is_cash_customer: input.customer_id === null,
      customer_name_snapshot: input.customer_id === null ? 'Cash Customer' : 'Customer',
      bill_date: input.bill_date,
      subtotal,
      discount,
      final_total: finalTotal,
      amount_paid: totalPaid,
      outstanding_amount: Math.round((finalTotal - totalPaid) * 100) / 100,
      payment_status:
        totalPaid >= finalTotal ? 'paid' : totalPaid === 0 ? 'unpaid' : 'partial',
      status: 'active',
      cancelled_at: null,
      cancel_reason: null,
      note: input.note?.trim() || null,
      created_at: new Date().toISOString(),
    };
  }

  invalidateOnSale(input.customer_id);
  return normalizeBillBalance(billRow as BillBalance);
}

function normalizeBillBalance(row: BillBalance): BillBalance {
  const subtotal = Number(row.subtotal);
  const discount = row.discount != null ? Number(row.discount) : 0;
  const finalTotal = row.final_total != null ? Number(row.final_total) : Math.max(0, subtotal - discount);
  const totalReturned = row.total_returned != null ? Number(row.total_returned) : 0;
  const netSubtotal =
    row.net_subtotal != null
      ? Number(row.net_subtotal)
      : Math.max(0, Math.round((finalTotal - totalReturned) * 100) / 100);
  return {
    ...row,
    subtotal,
    discount,
    final_total: finalTotal,
    total_returned: totalReturned,
    net_subtotal: netSubtotal,
    amount_paid: Number(row.amount_paid),
    settlement_discount: row.settlement_discount != null ? Number(row.settlement_discount) : 0,
    outstanding_amount: Number(row.outstanding_amount),
  };
}

async function fetchAllSalesPages<T>(
  queryFn: (
    from: number,
    to: number
  ) => PromiseLike<{ data: T[] | null; error: PostgrestErrorLike | null }>
): Promise<{ data: T[] | null; error: PostgrestErrorLike | null }> {
  const pageSize = 1000;
  let all: T[] = [];
  let from = 0;
  while (true) {
    const res = await queryFn(from, from + pageSize - 1);
    if (res.error) return res;
    const batch = res.data ?? [];
    all = all.concat(batch);
    if (batch.length < pageSize) break;
    from += pageSize;
  }
  return { data: all, error: null };
}

export interface NewSalePaymentResolutionInput {
  buyerKind: 'cash_customer' | 'registered';
  paymentChoice: 'cash' | 'upi' | 'credit' | 'split';
  finalTotal: number;
  paidCashInput: string;
  paidUpiInput: string;
  openingBalance?: number;
}

export interface NewSalePaymentResolution {
  isAutoWalkInCash: boolean;
  paidCashInput: string;
  paidUpiInput: string;
  cashNum: number;
  upiNum: number;
  paymentNumbersValid: boolean;
  totalPaid: number;
  closingBalance: number;
  creditAmount: number;
  isOverpaid: boolean;
  isCashCustomerWithCredit: boolean;
}

function parseNonNegativeSaleMoney(raw: string): number {
  const trimmed = raw.trim();
  if (!trimmed) return 0;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0) return NaN;
  return Math.round(num * 100) / 100;
}

/**
 * Resolves Cash/UPI amounts, totals, and closing balance for New Sale.
 * For walk-in Cash Customer sales in Cash mode, Cash always equals finalTotal
 * and UPI stays empty/0; registered customers and non-cash modes keep manual entries.
 */
export function resolveNewSalePaymentState(
  input: NewSalePaymentResolutionInput
): NewSalePaymentResolution {
  const safeFinalTotal = Math.max(0, Math.round(input.finalTotal * 100) / 100);
  const safeOpeningBalance = Math.round((input.openingBalance ?? 0) * 100) / 100;
  const isAutoWalkInCash =
    input.buyerKind === 'cash_customer' && input.paymentChoice === 'cash';

  const resolvedCashInput = isAutoWalkInCash
    ? safeFinalTotal > 0
      ? String(safeFinalTotal)
      : ''
    : input.paidCashInput;
  const resolvedUpiInput = isAutoWalkInCash ? '' : input.paidUpiInput;

  const cashNum = isAutoWalkInCash ? safeFinalTotal : parseNonNegativeSaleMoney(resolvedCashInput);
  const upiNum = isAutoWalkInCash ? 0 : parseNonNegativeSaleMoney(resolvedUpiInput);
  const paymentNumbersValid = !Number.isNaN(cashNum) && !Number.isNaN(upiNum);
  const totalPaid = paymentNumbersValid ? Math.round((cashNum + upiNum) * 100) / 100 : 0;

  const closingBalance =
    input.buyerKind === 'cash_customer'
      ? 0
      : Math.round((safeOpeningBalance + safeFinalTotal - totalPaid) * 100) / 100;

  const creditAmount = Math.round((safeFinalTotal - totalPaid) * 100) / 100;
  const isOverpaid =
    paymentNumbersValid && Math.round(totalPaid * 100) > Math.round(safeFinalTotal * 100);
  const isCashCustomerWithCredit =
    input.buyerKind === 'cash_customer' && safeFinalTotal > 0 && Math.round(creditAmount * 100) > 0;

  return {
    isAutoWalkInCash,
    paidCashInput: resolvedCashInput,
    paidUpiInput: resolvedUpiInput,
    cashNum,
    upiNum,
    paymentNumbersValid,
    totalPaid,
    closingBalance,
    creditAmount,
    isOverpaid,
    isCashCustomerWithCredit,
  };
}

export function getEffectiveBillTotal(bill: BillBalance): number {
  const baseTotal =
    bill.final_total ?? (bill.discount ? bill.subtotal - bill.discount : bill.subtotal);
  if (bill.net_subtotal != null) return Number(bill.net_subtotal);
  if (bill.total_returned != null && bill.total_returned > 0) {
    return Math.max(0, Math.round((baseTotal - Number(bill.total_returned)) * 100) / 100);
  }
  return baseTotal;
}

export function filterCreditBills(
  bills: BillBalance[],
  billSalePaidByBillId: ReadonlyMap<string, number>
): BillBalance[] {
  return bills.filter((bill) => {
    if (bill.status !== 'active') return false;
    if (bill.is_cash_customer) return false;
    const finalAtIssue =
      bill.final_total ?? (bill.discount ? bill.subtotal - bill.discount : bill.subtotal);
    const paidAtIssue = billSalePaidByBillId.get(bill.bill_id) ?? 0;
    return Math.round((finalAtIssue - paidAtIssue) * 100) > 0;
  });
}

export type BillDisplayPaymentStatus = 'paid' | 'unpaid' | 'cancelled';
export type SalesHistoryPaymentFilter = 'all' | 'paid' | 'unpaid' | 'cancelled';
export type SalesHistoryStatusFilter = 'active' | 'cancelled' | 'all';

export type CreditBillStatusFilter = 'all' | 'paid' | 'unpaid';
export type CreditBillDisplayStatus = BillDisplayPaymentStatus;

/**
 * Classifies a bill using the strict two-status payment rule:
 * - Cancelled bills remain 'cancelled'
 * - Active bills with outstanding balance > ₹0 show as 'unpaid' (even if partially paid)
 * - Active bills with ₹0 outstanding balance show as 'paid'
 */
export function getBillDisplayPaymentStatus(
  bill: Pick<BillBalance, 'status' | 'outstanding_amount'>
): BillDisplayPaymentStatus {
  if (bill.status === 'cancelled') return 'cancelled';
  return Math.round((Number(bill.outstanding_amount) || 0) * 100) > 0 ? 'unpaid' : 'paid';
}

export function getCreditBillDisplayStatus(
  bill: Pick<BillBalance, 'status' | 'outstanding_amount'>
): CreditBillDisplayStatus {
  return getBillDisplayPaymentStatus(bill);
}

export interface SalesHistoryFilterOptions {
  statusFilter: SalesHistoryStatusFilter;
  paymentFilter: SalesHistoryPaymentFilter;
  customerFilter: string;
  dateFrom?: string;
  dateTo?: string;
  query?: string;
}

export function filterSalesHistoryBills(
  bills: BillBalance[],
  options: SalesHistoryFilterOptions
): BillBalance[] {
  const q = (options.query ?? '').trim().toLowerCase();
  return bills.filter((b) => {
    if (options.statusFilter !== 'all' && b.status !== options.statusFilter) return false;
    if (options.paymentFilter !== 'all') {
      if (getBillDisplayPaymentStatus(b) !== options.paymentFilter) return false;
    }
    if (options.customerFilter === 'cash_customer' && !b.is_cash_customer) return false;
    if (
      options.customerFilter !== 'all' &&
      options.customerFilter !== 'cash_customer' &&
      b.customer_id !== options.customerFilter
    ) {
      return false;
    }
    if (options.dateFrom && b.bill_date < options.dateFrom) return false;
    if (options.dateTo && b.bill_date > options.dateTo) return false;
    if (!q) return true;
    return (
      b.bill_no.toLowerCase().includes(q) ||
      b.customer_name_snapshot.toLowerCase().includes(q) ||
      (b.note ?? '').toLowerCase().includes(q)
    );
  });
}

export interface SalesHistoryTotals {
  activeSales: number;
  activePaid: number;
  activeOutstanding: number;
}

export function computeSalesHistoryTotals(bills: BillBalance[]): SalesHistoryTotals {
  let activeSales = 0;
  let activePaid = 0;
  let activeOutstanding = 0;
  for (const b of bills) {
    if (b.status !== 'active') continue;
    const finalAmt = b.final_total ?? (b.discount ? b.subtotal - b.discount : b.subtotal);
    activeSales += finalAmt;
    activePaid += b.amount_paid;
    activeOutstanding += b.outstanding_amount;
  }
  return {
    activeSales: Math.round(activeSales * 100) / 100,
    activePaid: Math.round(activePaid * 100) / 100,
    activeOutstanding: Math.round(activeOutstanding * 100) / 100,
  };
}

export interface CreditBillsFilterOptions {
  dateMode: 'single' | 'range' | 'all';
  selectedDate?: string;
  dateFrom?: string;
  dateTo?: string;
  statusFilter: CreditBillStatusFilter;
  query?: string;
}

export function filterCreditBillsByDateAndStatus(
  creditBills: BillBalance[],
  options: CreditBillsFilterOptions
): BillBalance[] {
  const q = (options.query ?? '').trim().toLowerCase();
  return creditBills.filter((bill) => {
    if (bill.status !== 'active') return false;

    if (options.dateMode === 'single' && options.selectedDate) {
      if (bill.bill_date !== options.selectedDate) return false;
    } else if (options.dateMode === 'range') {
      if (options.dateFrom && bill.bill_date < options.dateFrom) return false;
      if (options.dateTo && bill.bill_date > options.dateTo) return false;
    }

    if (options.statusFilter !== 'all') {
      if (getCreditBillDisplayStatus(bill) !== options.statusFilter) return false;
    }

    if (!q) return true;
    return (
      bill.bill_no.toLowerCase().includes(q) ||
      bill.customer_name_snapshot.toLowerCase().includes(q) ||
      (bill.note ?? '').toLowerCase().includes(q)
    );
  });
}

export interface CreditBillsSummary {
  totalBills: number;
  totalBillValue: number;
  totalReceived: number;
  totalOutstanding: number;
}

export function computeCreditBillsSummary(bills: BillBalance[]): CreditBillsSummary {
  let totalBillValuePaise = 0;
  let totalReceivedPaise = 0;
  let totalOutstandingPaise = 0;

  for (const bill of bills) {
    if (bill.status !== 'active') continue;
    totalBillValuePaise += Math.round(getEffectiveBillTotal(bill) * 100);
    totalReceivedPaise += Math.round(bill.amount_paid * 100);
    totalOutstandingPaise += Math.round(bill.outstanding_amount * 100);
  }

  return {
    totalBills: bills.length,
    totalBillValue: totalBillValuePaise / 100,
    totalReceived: totalReceivedPaise / 100,
    totalOutstanding: totalOutstandingPaise / 100,
  };
}

interface RawBillSaleAllocRow {
  bill_id: string | null;
  amount: number | string;
}

export async function listCreditBills(options?: { forceRefresh?: boolean }): Promise<BillBalance[]> {
  return appCache.fetch(
    'bills:credit',
    async () => {
      const [billsRes, saleAllocRes] = await Promise.all([
        fetchAllSalesPages<BillBalance>((from, to) =>
          supabase
            .from('bill_balances')
            .select(
              'bill_id, bill_no, customer_id, is_cash_customer, customer_name_snapshot, bill_date, subtotal, discount, final_total, total_returned, net_subtotal, amount_paid, outstanding_amount, payment_status, status, cancelled_at, cancel_reason, note, created_at'
            )
            .eq('status', 'active')
            .eq('is_cash_customer', false)
            .order('bill_date', { ascending: false })
            .order('created_at', { ascending: false })
            .range(from, to)
        ),
        fetchAllSalesPages<RawBillSaleAllocRow>((from, to) =>
          supabase
            .from('customer_payment_allocations')
            .select('bill_id, amount, customer_payments!inner(payment_origin, status)')
            .not('bill_id', 'is', null)
            .in('status', ['active', 'refunded'])
            .eq('customer_payments.payment_origin', 'bill_sale')
            .eq('customer_payments.status', 'active')
            .range(from, to)
        ),
      ]);

      if (billsRes.error) {
        throw formatSalesError(billsRes.error, 'Could not load credit bills.');
      }
      if (saleAllocRes.error) {
        throw formatSalesError(saleAllocRes.error, 'Could not load credit bill payment history.');
      }

      const billSalePaidByBillId = new Map<string, number>();
      for (const row of saleAllocRes.data ?? []) {
        if (!row.bill_id) continue;
        const amt = Number(row.amount) || 0;
        const prev = billSalePaidByBillId.get(row.bill_id) ?? 0;
        billSalePaidByBillId.set(row.bill_id, Math.round((prev + amt) * 100) / 100);
      }

      const normalizedBills = (billsRes.data ?? []).map(normalizeBillBalance);
      return filterCreditBills(normalizedBills, billSalePaidByBillId);
    },
    { ttlMs: TTL.BILLS, tags: ['bills'], forceRefresh: options?.forceRefresh }
  );
}

export async function listBills(options?: { forceRefresh?: boolean; limit?: number }): Promise<BillBalance[]> {
  const cacheKey = options?.limit ? `bills:limit:${options.limit}` : 'bills:all';
  return appCache.fetch(
    cacheKey,
    async () => {
      let query = supabase
        .from('bill_balances')
        .select(
          'bill_id, bill_no, customer_id, is_cash_customer, customer_name_snapshot, bill_date, subtotal, discount, final_total, amount_paid, outstanding_amount, payment_status, status, cancelled_at, cancel_reason, note, created_at'
        )
        .order('bill_date', { ascending: false })
        .order('created_at', { ascending: false });

      if (options?.limit) {
        query = query.limit(options.limit);
      }

      const { data, error } = await query;

      if (error) {
        throw formatSalesError(error, 'Could not load sales history.');
      }

      return ((data ?? []) as BillBalance[]).map(normalizeBillBalance);
    },
    { ttlMs: TTL.BILLS, tags: ['bills'], forceRefresh: options?.forceRefresh }
  );
}

interface RawBatchAllocRow {
  id: string;
  bill_item_id: string;
  batch_id: string;
  boxes: number;
  stock_batches:
    | {
        purchase_rate: number;
        kg_per_tray?: number | null;
        stock_deliveries:
          | {
              delivery_no: string;
              received_date: string;
              suppliers: { name: string } | { name: string }[] | null;
            }
          | {
              delivery_no: string;
              received_date: string;
              suppliers: { name: string } | { name: string }[] | null;
            }[]
          | null;
      }
    | {
        purchase_rate: number;
        kg_per_tray?: number | null;
        stock_deliveries:
          | {
              delivery_no: string;
              received_date: string;
              suppliers: { name: string } | { name: string }[] | null;
            }
          | {
              delivery_no: string;
              received_date: string;
              suppliers: { name: string } | { name: string }[] | null;
            }[]
          | null;
      }[]
    | null;
}

interface RawBillItemRow {
  id: string;
  bill_id: string;
  line_no: number;
  fruit_id: string;
  variety_id: string;
  fruit_name_snapshot: string;
  variety_name_snapshot: string;
  unit?: string | null;
  kg_per_tray?: number | null;
  boxes: number;
  sell_rate: number;
  line_total: number;
  bill_item_batch_allocations: RawBatchAllocRow[] | null;
}

interface RawPaymentAllocRow {
  id: string;
  customer_payment_id: string;
  amount: number;
  status: 'active' | 'cancelled' | 'refunded';
  refund_id: string | null;
  reversed_at: string | null;
  reversal_reason: string | null;
  customer_payments:
    | {
        payment_origin: 'bill_sale' | 'collection';
        mode: PaymentMode;
        payment_date: string;
        note: string | null;
        status: 'active' | 'cancelled';
      }
    | {
        payment_origin: 'bill_sale' | 'collection';
        mode: PaymentMode;
        payment_date: string;
        note: string | null;
        status: 'active' | 'cancelled';
      }[]
    | null;
}

interface RawBillDiscountAllocRow {
  id: string;
  customer_payment_discount_id: string;
  amount: number;
  status: 'active' | 'cancelled' | 'reversed';
  return_id: string | null;
  reversed_at: string | null;
  reversal_reason: string | null;
  customer_payment_discounts:
    | {
        customer_payment_id: string | null;
        discount_date: string;
        note: string | null;
        status: 'active' | 'cancelled';
      }
    | {
        customer_payment_id: string | null;
        discount_date: string;
        note: string | null;
        status: 'active' | 'cancelled';
      }[]
    | null;
}

function unwrapSingle<T>(value: T | T[] | null | undefined): T | null {
  if (!value) return null;
  return Array.isArray(value) ? (value[0] ?? null) : value;
}

export async function getBillReturns(billId: string): Promise<BillReturn[]> {
  try {
    const { data, error } = await supabase
      .from('bill_returns')
      .select(
        'id, bill_id, return_no, customer_id, customer_name_snapshot, return_date, total_boxes, total_trays, total_amount, refund_amount, refund_mode, refund_id, reason, created_at, bill_return_items(id, return_id, bill_item_id, batch_id, fruit_id, variety_id, fruit_name_snapshot, variety_name_snapshot, unit, kg_per_tray, boxes, sell_rate, line_total, created_at)'
      )
      .eq('bill_id', billId)
      .order('created_at', { ascending: false });

    if (error || !data) return [];
    return (data as unknown as Array<BillReturn & { bill_return_items?: BillReturnItem[] }>).map((r) => ({
      ...r,
      total_boxes: Number(r.total_boxes),
      total_trays: Number(r.total_trays ?? 0),
      total_amount: Number(r.total_amount),
      refund_amount: Number(r.refund_amount),
      items: (r.bill_return_items ?? []).map((i) => {
        const unit = normalizeInventoryUnit(i.unit);
        return {
          ...i,
          unit,
          kg_per_tray: unit === 'tray' ? (i.kg_per_tray ?? 20) : null,
          boxes: Number(i.boxes),
          sell_rate: Number(i.sell_rate),
          line_total: Number(i.line_total),
        };
      }),
    }));
  } catch {
    return [];
  }
}

export async function processBillReturn(
  input: ProcessBillReturnInput
): Promise<ProcessBillReturnResult> {
  const { data, error } = await supabase.rpc('process_bill_return', {
    p_bill_id: input.bill_id,
    p_items: input.items,
    p_refund_mode: input.refund_mode,
    p_refund_date: input.refund_date || null,
    p_reason: input.reason?.trim() || null,
    p_idempotency_key: input.idempotency_key || null,
  });

  if (error) {
    throw formatSalesError(error, 'Could not process bill return.');
  }

  invalidateOnSale();
  return data as ProcessBillReturnResult;
}

export async function getBillDetail(billId: string): Promise<BillDetail> {
  const [billRes, itemsRes, payRes, refundRes, returns, discRes] = await Promise.all([
    supabase
      .from('bill_balances')
      .select(
        'bill_id, bill_no, customer_id, is_cash_customer, customer_name_snapshot, bill_date, subtotal, discount, final_total, amount_paid, outstanding_amount, payment_status, status, cancelled_at, cancel_reason, note, created_at'
      )
      .eq('bill_id', billId)
      .single(),
    supabase
      .from('bill_items')
      .select(
        'id, bill_id, line_no, fruit_id, variety_id, fruit_name_snapshot, variety_name_snapshot, unit, kg_per_tray, boxes, sell_rate, line_total, bill_item_batch_allocations!biba_item_fkey(id, bill_item_id, batch_id, boxes, stock_batches!biba_batch_fkey(purchase_rate, kg_per_tray, stock_deliveries(delivery_no, received_date, suppliers(name))))'
      )
      .eq('bill_id', billId)
      .order('line_no', { ascending: true }),
    supabase
      .from('customer_payment_allocations')
      .select(
        'id, customer_payment_id, amount, status, refund_id, reversed_at, reversal_reason, customer_payments(payment_origin, mode, payment_date, note, status)'
      )
      .eq('bill_id', billId)
      .order('created_at', { ascending: true }),
    supabase
      .from('customer_refunds')
      .select('id, bill_id, customer_id, customer_name_snapshot, amount, mode, refund_date, note, created_at')
      .eq('bill_id', billId)
      .maybeSingle(),
    getBillReturns(billId),
    supabase
      .from('customer_payment_discount_allocations')
      .select(
        'id, customer_payment_discount_id, amount, status, return_id, reversed_at, reversal_reason, customer_payment_discounts(customer_payment_id, discount_date, note, status)'
      )
      .eq('bill_id', billId)
      .order('created_at', { ascending: true }),
  ]);

  if (billRes.error) throw formatSalesError(billRes.error, 'Could not load bill summary.');
  if (itemsRes.error) throw formatSalesError(itemsRes.error, 'Could not load bill items.');
  if (payRes.error) throw formatSalesError(payRes.error, 'Could not load bill payment allocations.');
  if (refundRes.error) throw formatSalesError(refundRes.error, 'Could not load bill refund record.');
  if (discRes.error) {
    console.warn('Bill settlement discounts not available (migration 016 pending):', discRes.error.message);
  }

  const items: BillItemDetail[] = ((itemsRes.data ?? []) as RawBillItemRow[]).map((row) => {
    const allocations: BillBatchAllocationDetail[] = (row.bill_item_batch_allocations ?? []).map(
      (alloc) => {
        const batch = unwrapSingle(alloc.stock_batches);
        const delivery = unwrapSingle(batch?.stock_deliveries);
        const supplier = unwrapSingle(delivery?.suppliers);
        return {
          id: alloc.id,
          bill_item_id: alloc.bill_item_id,
          batch_id: alloc.batch_id,
          boxes: Number(alloc.boxes),
          kg_per_tray: batch?.kg_per_tray ?? null,
          delivery_no: delivery?.delivery_no ?? 'Delivery',
          received_date: delivery?.received_date ?? '',
          supplier_name: supplier?.name ?? 'Supplier',
          purchase_rate: Number(batch?.purchase_rate ?? 0),
        };
      }
    );

    const unit = normalizeInventoryUnit(row.unit);
    return {
      id: row.id,
      bill_id: row.bill_id,
      line_no: Number(row.line_no),
      fruit_id: row.fruit_id,
      variety_id: row.variety_id,
      fruit_name_snapshot: row.fruit_name_snapshot,
      variety_name_snapshot: row.variety_name_snapshot,
      unit,
      kg_per_tray: unit === 'tray' ? (row.kg_per_tray ?? 20) : null,
      boxes: Number(row.boxes),
      sell_rate: Number(row.sell_rate),
      line_total: Number(row.line_total),
      allocations,
    };
  });

  const paymentAllocations: BillPaymentAllocationDetail[] = (
    (payRes.data ?? []) as RawPaymentAllocRow[]
  ).map((row) => {
    const cp = unwrapSingle(row.customer_payments);
    return {
      id: row.id,
      customer_payment_id: row.customer_payment_id,
      amount: Number(row.amount),
      status: row.status,
      refund_id: row.refund_id,
      reversed_at: row.reversed_at,
      reversal_reason: row.reversal_reason,
      payment_origin: cp?.payment_origin ?? 'collection',
      mode: cp?.mode ?? 'cash',
      payment_date: cp?.payment_date ?? '',
      payment_note: cp?.note ?? null,
      payment_status: cp?.status ?? 'active',
    };
  });

  const refundRow = refundRes.data as CustomerRefundRecord | null;
  const refund: CustomerRefundRecord | null = refundRow
    ? { ...refundRow, amount: Number(refundRow.amount) }
    : null;

  const discountAllocations: BillDiscountAllocationDetail[] = discRes.error
    ? []
    : ((discRes.data ?? []) as RawBillDiscountAllocRow[]).map((row) => {
        const cpd = unwrapSingle(row.customer_payment_discounts);
        return {
          id: row.id,
          customer_payment_discount_id: row.customer_payment_discount_id,
          customer_payment_id: cpd?.customer_payment_id ?? null,
          amount: Number(row.amount),
          status: row.status,
          return_id: row.return_id,
          reversed_at: row.reversed_at,
          reversal_reason: row.reversal_reason,
          discount_date: cpd?.discount_date ?? '',
          discount_note: cpd?.note ?? null,
          discount_status: cpd?.status ?? 'active',
        };
      });

  const activeSettlementDiscount = discountAllocations.reduce((sum, da) => {
    if (da.status === 'active' && da.discount_status === 'active') {
      return Math.round((sum + da.amount) * 100) / 100;
    }
    return sum;
  }, 0);

  const normalizedBill = normalizeBillBalance(billRes.data as BillBalance);
  normalizedBill.settlement_discount = activeSettlementDiscount;

  return {
    bill: normalizedBill,
    items,
    paymentAllocations,
    discountAllocations,
    refund,
    returns,
  };
}

function roundSaleMoney(value: number): number {
  return Math.round((value + (value >= 0 ? Number.EPSILON : -Number.EPSILON)) * 100) / 100;
}

export interface BillReturnPreviewItemInput {
  id: string;
  unit?: string | null;
  kg_per_tray?: number | null;
  boxes: number;
  sell_rate: number;
}

export interface BillReturnPreviewInput {
  bill: {
    subtotal: number;
    discount?: number | null;
    final_total?: number | null;
  };
  items: readonly BillReturnPreviewItemInput[];
  returnedQuantities: Readonly<Record<string, number>>;
  previousReturns?: readonly Pick<BillReturn, 'total_amount' | 'items'>[];
  paymentAllocations?: readonly Pick<
    BillPaymentAllocationDetail,
    'amount' | 'status' | 'payment_status'
  >[];
  discountAllocations?: readonly Pick<
    BillDiscountAllocationDetail,
    'amount' | 'status' | 'discount_status'
  >[];
}

export interface BillReturnPreview {
  totalBoxes: number;
  totalTrays: number;
  totalTrayKg: number;
  totalGoodsValue: number;
  billDiscountReversed: number;
  netReturnAmount: number;
  settlementDiscountReversed: number;
  eligibleRefund: number;
  duesReduction: number;
  validItemsCount: number;
  isFullReturn: boolean;
}

/**
 * Mirrors Migration 017 `process_bill_return` so the return modal preview accounts for
 * both New Sale bill discounts and Record Payment settlement discounts without treating
 * either discount as refundable cash/UPI.
 */
export function calculateBillReturnPreview(input: BillReturnPreviewInput): BillReturnPreview {
  const previouslyReturnedByItem = new Map<string, number>();
  let prevReturnAmount = 0;

  for (const ret of input.previousReturns ?? []) {
    prevReturnAmount = roundSaleMoney(prevReturnAmount + (Number(ret.total_amount) || 0));
    for (const retItem of ret.items ?? []) {
      previouslyReturnedByItem.set(
        retItem.bill_item_id,
        (previouslyReturnedByItem.get(retItem.bill_item_id) ?? 0) + (Number(retItem.boxes) || 0)
      );
    }
  }

  let totalOriginalBoxes = 0;
  let totalOriginalTrays = 0;
  let alreadyReturnedBoxes = 0;
  let alreadyReturnedTrays = 0;
  let totalBoxes = 0;
  let totalTrays = 0;
  let totalTrayKg = 0;
  let totalGoodsValue = 0;
  let validItemsCount = 0;

  for (const item of input.items) {
    const unit = normalizeInventoryUnit(item.unit);
    const origQty = Number(item.boxes) || 0;
    const prevQty = previouslyReturnedByItem.get(item.id) ?? 0;

    if (unit === 'tray') {
      totalOriginalTrays += origQty;
      alreadyReturnedTrays += prevQty;
    } else {
      totalOriginalBoxes += origQty;
      alreadyReturnedBoxes += prevQty;
    }

    const rawQty = Number(input.returnedQuantities[item.id] ?? 0);
    const qty = Number.isFinite(rawQty) && rawQty > 0 ? rawQty : 0;
    if (qty > 0) {
      const itemKgPerTray = unit === 'tray' ? (item.kg_per_tray ?? TRAY_WEIGHT_KG) : null;
      if (unit === 'tray') {
        totalTrays += qty;
        totalTrayKg += qty * (itemKgPerTray ?? TRAY_WEIGHT_KG);
      } else {
        totalBoxes += qty;
      }
      totalGoodsValue = roundSaleMoney(
        totalGoodsValue + calculateUnitLineTotal(qty, Number(item.sell_rate) || 0, unit, itemKgPerTray)
      );
      validItemsCount += 1;
    }
  }

  if (validItemsCount === 0) {
    return {
      totalBoxes: 0,
      totalTrays: 0,
      totalTrayKg: 0,
      totalGoodsValue: 0,
      billDiscountReversed: 0,
      netReturnAmount: 0,
      settlementDiscountReversed: 0,
      eligibleRefund: 0,
      duesReduction: 0,
      validItemsCount: 0,
      isFullReturn: false,
    };
  }

  const isFullReturn =
    alreadyReturnedBoxes + totalBoxes >= totalOriginalBoxes &&
    alreadyReturnedTrays + totalTrays >= totalOriginalTrays;

  const billSubtotal = Math.max(0, roundSaleMoney(Number(input.bill.subtotal) || 0));
  const billDiscount = Math.max(0, roundSaleMoney(Number(input.bill.discount ?? 0) || 0));
  const billFinalTotal = Math.max(
    0,
    roundSaleMoney(
      input.bill.final_total != null
        ? Number(input.bill.final_total)
        : billSubtotal - billDiscount
    )
  );
  const billValBeforeReturn = Math.max(0, roundSaleMoney(billFinalTotal - prevReturnAmount));

  let billDiscountReversed = 0;
  let netReturnAmount = 0;

  if (isFullReturn) {
    netReturnAmount = billValBeforeReturn;
    billDiscountReversed = Math.max(0, roundSaleMoney(totalGoodsValue - netReturnAmount));
  } else if (billSubtotal > 0 && billDiscount > 0) {
    billDiscountReversed = roundSaleMoney(totalGoodsValue * (billDiscount / billSubtotal));
    netReturnAmount = Math.max(0, roundSaleMoney(totalGoodsValue - billDiscountReversed));
    if (roundSaleMoney(prevReturnAmount + netReturnAmount) > billFinalTotal) {
      netReturnAmount = billValBeforeReturn;
      billDiscountReversed = Math.max(0, roundSaleMoney(totalGoodsValue - netReturnAmount));
    }
  } else {
    netReturnAmount = Math.min(totalGoodsValue, billValBeforeReturn);
    billDiscountReversed = Math.max(0, roundSaleMoney(totalGoodsValue - netReturnAmount));
  }

  let activePaid = 0;
  for (const pa of input.paymentAllocations ?? []) {
    if (pa.status === 'active' && (pa.payment_status ?? 'active') === 'active') {
      activePaid = roundSaleMoney(activePaid + (Number(pa.amount) || 0));
    }
  }

  let activeSettleDisc = 0;
  for (const da of input.discountAllocations ?? []) {
    if (da.status === 'active' && (da.discount_status ?? 'active') === 'active') {
      activeSettleDisc = roundSaleMoney(activeSettleDisc + (Number(da.amount) || 0));
    }
  }

  const newNetSubtotal = Math.max(
    0,
    roundSaleMoney(billFinalTotal - (prevReturnAmount + netReturnAmount))
  );

  let settlementDiscountReversed = 0;
  if (activeSettleDisc > 0) {
    if (isFullReturn || newNetSubtotal <= 0) {
      settlementDiscountReversed = activeSettleDisc;
    } else if (roundSaleMoney(activePaid + activeSettleDisc) > newNetSubtotal) {
      const propDiscReverse =
        billValBeforeReturn > 0
          ? roundSaleMoney(activeSettleDisc * (netReturnAmount / billValBeforeReturn))
          : 0;
      const minDiscReverse = Math.max(0, roundSaleMoney(activeSettleDisc - newNetSubtotal));
      settlementDiscountReversed = Math.min(
        activeSettleDisc,
        Math.max(minDiscReverse, propDiscReverse)
      );
    }
  }

  const remainingSettleDisc = Math.max(
    0,
    roundSaleMoney(activeSettleDisc - settlementDiscountReversed)
  );
  const eligibleRefund = Math.max(
    0,
    roundSaleMoney(activePaid - Math.max(0, roundSaleMoney(newNetSubtotal - remainingSettleDisc)))
  );
  const duesReduction = Math.max(
    0,
    roundSaleMoney(netReturnAmount - eligibleRefund - settlementDiscountReversed)
  );

  return {
    totalBoxes,
    totalTrays,
    totalTrayKg,
    totalGoodsValue,
    billDiscountReversed,
    netReturnAmount,
    settlementDiscountReversed,
    eligibleRefund,
    duesReduction,
    validItemsCount,
    isFullReturn,
  };
}

/**
 * Cancels an active bill via cancel_bill RPC (never deletes bill or payment history).
 * Restores stock to exact batches; requires explicit refund_mode if money was received.
 */
export async function cancelBill(input: CancelBillInput): Promise<void> {
  const { error } = await supabase.rpc('cancel_bill', {
    p_bill_id: input.bill_id,
    p_reason: input.reason?.trim() || null,
    p_refund_mode: input.refund_mode,
    p_refund_date: input.refund_date || null,
    p_refund_note: input.refund_note?.trim() || null,
  });

  if (error) {
    throw formatSalesError(error, 'Could not cancel bill.');
  }

  invalidateOnSale();
}
