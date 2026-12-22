import { supabase } from '@/lib/supabase';
import {
  appCache,
  TTL,
  invalidateOnCustomerPayment,
  invalidateOnSupplierPayment,
  invalidateOnStockDelivery,
} from './cache';
import { normalizeInventoryUnit } from './unitHelpers';
import type {
  AddCustomerPaymentInput,
  AddSupplierPaymentInput,
  BillBalance,
  CancelDeliveryInput,
  CustomerAccountDetail,
  CustomerBalance,
  CustomerBillItemRecord,
  CustomerOpeningBalance,
  CustomerPaymentAllocationInput,
  CustomerPaymentAllocationItem,
  CustomerPaymentDiscountAllocationItem,
  CustomerPaymentDiscountRecord,
  CustomerPaymentRecord,
  CustomerRefundWithBill,
  CustomerReturnRecord,
  DeliveryBalance,
  PaymentMode,
  ReallocateSupplierAllocationInput,
  SupplierAccountDetail,
  SupplierBalance,
  SupplierOpeningBalance,
  SupplierPaymentAllocationItem,
  SupplierPaymentRecord,
  SupplierRefundRecord,
} from '@/types/database';

interface PostgrestErrorLike {
  code?: string;
  message?: string;
}

function formatAccountsError(error: PostgrestErrorLike | null, fallback: string): Error {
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
      'The account ledger views or RPCs are not ready yet. Apply the prepared Supabase migrations first, then tap Retry.'
    );
  }

  if (code === '42501') {
    return new Error('You do not have permission to perform this action. Please sign in again.');
  }

  return new Error(msg || fallback);
}

function unwrapSingle<T>(value: T | T[] | null | undefined): T | null {
  if (!value) return null;
  return Array.isArray(value) ? (value[0] ?? null) : value;
}

function normalizeCustomerBalance(row: CustomerBalance): CustomerBalance {
  return {
    ...row,
    opening_balance: Number(row.opening_balance),
    opening_balance_paid: Number(row.opening_balance_paid),
    opening_balance_discount: Number(row.opening_balance_discount ?? 0),
    opening_balance_outstanding: Number(row.opening_balance_outstanding),
    active_bills_count: Number(row.active_bills_count),
    bills_total: Number(row.bills_total),
    bills_paid: Number(row.bills_paid),
    bills_discount: Number(row.bills_discount ?? 0),
    bills_outstanding: Number(row.bills_outstanding),
    outstanding_balance: Number(row.outstanding_balance),
  };
}

function normalizeSupplierBalance(row: SupplierBalance): SupplierBalance {
  return {
    ...row,
    fruit_ids: Array.isArray(row.fruit_ids)
      ? row.fruit_ids
      : row.fruit_id
        ? [row.fruit_id]
        : [],
    fruit_count: Number(row.fruit_count ?? (row.fruit_ids?.length ?? (row.fruit_id ? 1 : 0))),
    opening_balance: Number(row.opening_balance),
    opening_balance_paid: Number(row.opening_balance_paid),
    opening_balance_outstanding: Number(row.opening_balance_outstanding),
    active_deliveries_count: Number(row.active_deliveries_count),
    total_boxes_received: Number(row.total_boxes_received),
    total_trays_received: Number(row.total_trays_received ?? 0),
    deliveries_total: Number(row.deliveries_total),
    deliveries_paid: Number(row.deliveries_paid),
    deliveries_outstanding: Number(row.deliveries_outstanding),
    outstanding_balance: Number(row.outstanding_balance),
  };
}

// ============================================================================
// Customer Accounts & Payments
// ============================================================================

export async function listCustomerBalances(options?: { forceRefresh?: boolean }): Promise<CustomerBalance[]> {
  return appCache.fetch(
    'customer_balances',
    async () => {
      const { data, error } = await supabase
        .from('customer_balances')
        .select(
          'customer_id, name, phone, active, opening_balance_id, opening_balance, opening_balance_paid, opening_balance_outstanding, active_bills_count, bills_total, bills_paid, bills_outstanding, outstanding_balance'
        )
        .order('active', { ascending: false })
        .order('outstanding_balance', { ascending: false })
        .order('name', { ascending: true });

      if (error) throw formatAccountsError(error, 'Could not load customer balances.');
      return ((data ?? []) as CustomerBalance[]).map(normalizeCustomerBalance);
    },
    { ttlMs: TTL.BALANCES, tags: ['customer_balances'], forceRefresh: options?.forceRefresh }
  );
}

interface RawCustomerPaymentAllocRow {
  id: string;
  customer_payment_id: string;
  bill_id: string | null;
  opening_balance_id: string | null;
  amount: number;
  status: 'active' | 'cancelled' | 'refunded';
  refund_id: string | null;
  reversed_at: string | null;
  reversal_reason: string | null;
  bills: { bill_no: string; bill_date: string } | { bill_no: string; bill_date: string }[] | null;
  customer_opening_balances:
    | { as_of_date: string }
    | { as_of_date: string }[]
    | null;
}

interface RawCustomerPaymentRow {
  id: string;
  customer_id: string | null;
  customer_name_snapshot: string;
  payment_origin: 'bill_sale' | 'collection';
  amount: number;
  mode: PaymentMode;
  payment_date: string;
  note: string | null;
  status: 'active' | 'cancelled';
  cancelled_at: string | null;
  cancel_reason: string | null;
  created_at: string;
  customer_payment_allocations: RawCustomerPaymentAllocRow[] | null;
}

interface RawCustomerDiscountAllocRow {
  id: string;
  customer_payment_discount_id: string;
  bill_id: string | null;
  opening_balance_id: string | null;
  amount: number;
  status: 'active' | 'cancelled' | 'reversed';
  return_id: string | null;
  reversed_at: string | null;
  reversal_reason: string | null;
  bills: { bill_no: string; bill_date: string } | { bill_no: string; bill_date: string }[] | null;
  customer_opening_balances:
    | { as_of_date: string }
    | { as_of_date: string }[]
    | null;
}

interface RawCustomerDiscountRow {
  id: string;
  customer_id: string | null;
  customer_name_snapshot: string;
  customer_payment_id: string | null;
  amount: number;
  discount_date: string;
  note: string | null;
  status: 'active' | 'cancelled';
  cancelled_at: string | null;
  cancel_reason: string | null;
  created_at: string;
  customer_payment_discount_allocations: RawCustomerDiscountAllocRow[] | null;
}

interface RawCustomerRefundRow {
  id: string;
  bill_id: string;
  customer_id: string | null;
  customer_name_snapshot: string;
  amount: number;
  mode: PaymentMode;
  refund_date: string;
  note: string | null;
  created_at: string;
  bills: { bill_no: string } | { bill_no: string }[] | null;
}

interface RawCustomerReturnItemRow {
  boxes: number;
  unit?: string | null;
  kg_per_tray?: number | null;
}

interface RawCustomerReturnRow {
  id: string;
  bill_id: string;
  return_no: string;
  customer_id: string | null;
  customer_name_snapshot: string;
  return_date: string;
  total_boxes: number;
  total_trays?: number | null;
  total_amount: number;
  refund_amount: number;
  refund_mode: PaymentMode | null;
  refund_id: string | null;
  reason: string | null;
  created_at: string;
  bills: { bill_no: string } | { bill_no: string }[] | null;
  bill_return_items?: RawCustomerReturnItemRow[] | null;
}

interface PagedQueryResult<T> {
  data: T[] | null;
  error: PostgrestErrorLike | null;
}

async function fetchAllPages<T>(
  queryFn: (from: number, to: number) => PromiseLike<PagedQueryResult<T>>
): Promise<PagedQueryResult<T>> {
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

export async function getCustomerAccountDetail(
  customerId: string,
  options?: { forceRefresh?: boolean }
): Promise<CustomerAccountDetail> {
  return appCache.fetch(
    `customer_ledger:${customerId}`,
    async () => {
      const [balRes, obRes, billsRes, payRes, refundRes, returnRes, discountRes] = await Promise.all([
        supabase
          .from('customer_balances')
          .select(
            'customer_id, name, phone, active, opening_balance_id, opening_balance, opening_balance_paid, opening_balance_outstanding, active_bills_count, bills_total, bills_paid, bills_outstanding, outstanding_balance'
          )
          .eq('customer_id', customerId)
          .single(),
        supabase
          .from('customer_opening_balances')
          .select('id, customer_id, amount, as_of_date, note, status, cancelled_at, cancel_reason, created_at')
          .eq('customer_id', customerId)
          .order('created_at', { ascending: false }),
        fetchAllPages<BillBalance>((from, to) =>
          supabase
            .from('bill_balances')
            .select(
              'bill_id, bill_no, customer_id, is_cash_customer, customer_name_snapshot, bill_date, subtotal, discount, final_total, total_returned, net_subtotal, amount_paid, outstanding_amount, payment_status, status, cancelled_at, cancel_reason, note, created_at'
            )
            .eq('customer_id', customerId)
            .order('bill_date', { ascending: false })
            .order('created_at', { ascending: false })
            .range(from, to)
        ),
        fetchAllPages<RawCustomerPaymentRow>((from, to) =>
          supabase
            .from('customer_payments')
            .select(
              'id, customer_id, customer_name_snapshot, payment_origin, amount, mode, payment_date, note, status, cancelled_at, cancel_reason, created_at, customer_payment_allocations(id, customer_payment_id, bill_id, opening_balance_id, amount, status, refund_id, reversed_at, reversal_reason, bills(bill_no, bill_date), customer_opening_balances(as_of_date))'
            )
            .eq('customer_id', customerId)
            .order('payment_date', { ascending: false })
            .order('created_at', { ascending: false })
            .range(from, to)
        ),
        fetchAllPages<RawCustomerRefundRow>((from, to) =>
          supabase
            .from('customer_refunds')
            .select(
              'id, bill_id, customer_id, customer_name_snapshot, amount, mode, refund_date, note, created_at, bills(bill_no)'
            )
            .eq('customer_id', customerId)
            .order('refund_date', { ascending: false })
            .order('created_at', { ascending: false })
            .range(from, to)
        ),
        fetchAllPages<RawCustomerReturnRow>((from, to) =>
          supabase
            .from('bill_returns')
            .select(
              'id, bill_id, return_no, customer_id, customer_name_snapshot, return_date, total_boxes, total_trays, total_amount, refund_amount, refund_mode, refund_id, reason, created_at, bills(bill_no), bill_return_items(boxes, unit, kg_per_tray)'
            )
            .eq('customer_id', customerId)
            .order('return_date', { ascending: false })
            .order('created_at', { ascending: false })
            .range(from, to)
        ),
        fetchAllPages<RawCustomerDiscountRow>((from, to) =>
          supabase
            .from('customer_payment_discounts')
            .select(
              'id, customer_id, customer_name_snapshot, customer_payment_id, amount, discount_date, note, status, cancelled_at, cancel_reason, created_at, customer_payment_discount_allocations(id, customer_payment_discount_id, bill_id, opening_balance_id, amount, status, return_id, reversed_at, reversal_reason, bills(bill_no, bill_date), customer_opening_balances(as_of_date))'
            )
            .eq('customer_id', customerId)
            .order('discount_date', { ascending: false })
            .order('created_at', { ascending: false })
            .range(from, to)
        ),
      ]);

      if (balRes.error) throw formatAccountsError(balRes.error, 'Could not load customer account.');
      if (obRes.error) throw formatAccountsError(obRes.error, 'Could not load opening balances.');
      if (billsRes.error) throw formatAccountsError(billsRes.error, 'Could not load customer bills.');
      if (payRes.error) throw formatAccountsError(payRes.error, 'Could not load customer payments.');
      if (refundRes.error) throw formatAccountsError(refundRes.error, 'Could not load customer refunds.');
      // Graceful fallback for customer returns if migration 012 has not yet been applied:
      if (returnRes.error) {
        console.warn('Customer returns not available (migration 012 pending):', returnRes.error.message);
      }
      // Graceful fallback for settlement discounts if migration 016 has not yet been applied:
      if (discountRes.error) {
        console.warn(
          'Customer payment discounts not available (migration 016 pending):',
          discountRes.error.message
        );
      }

      const openingBalances: CustomerOpeningBalance[] = (
        (obRes.data ?? []) as CustomerOpeningBalance[]
      ).map((o) => ({ ...o, amount: Number(o.amount) }));

      // Fetch bill items for customer's bills
      const rawBills = ((billsRes.data ?? []) as BillBalance[]);
      const billIds = rawBills.map((b) => b.bill_id);
      let billItems: CustomerBillItemRecord[] = [];

      if (billIds.length > 0) {
        try {
          const { data: itemData, error: itemError } = await supabase
            .from('bill_items')
            .select(
              'id, bill_id, line_no, fruit_name_snapshot, variety_name_snapshot, unit, kg_per_tray, boxes, sell_rate, line_total, bills!inner(customer_id)'
            )
            .eq('bills.customer_id', customerId)
            .order('line_no', { ascending: true });

          if (!itemError && itemData) {
            billItems = (itemData as unknown as Array<{
              id: string;
              bill_id: string;
              line_no: number;
              fruit_name_snapshot: string;
              variety_name_snapshot: string;
              unit?: string | null;
              kg_per_tray?: number | null;
              boxes: number;
              sell_rate: number;
              line_total: number;
            }>).map((i) => {
              const unit = normalizeInventoryUnit(i.unit);
              return {
                id: i.id,
                bill_id: i.bill_id,
                line_no: Number(i.line_no),
                fruit_name_snapshot: i.fruit_name_snapshot,
                variety_name_snapshot: i.variety_name_snapshot,
                unit,
                kg_per_tray: unit === 'tray' ? (i.kg_per_tray ?? 20) : null,
                boxes: Number(i.boxes),
                sell_rate: Number(i.sell_rate),
                line_total: Number(i.line_total),
              };
            });
          }
        } catch {
          // fallback below
        }

        if (billItems.length === 0) {
          const chunkSize = 100;
          for (let i = 0; i < billIds.length; i += chunkSize) {
            const chunk = billIds.slice(i, i + chunkSize);
            const { data: chunkData } = await supabase
              .from('bill_items')
              .select(
                'id, bill_id, line_no, fruit_name_snapshot, variety_name_snapshot, unit, kg_per_tray, boxes, sell_rate, line_total'
              )
              .in('bill_id', chunk)
              .order('line_no', { ascending: true });

            if (chunkData) {
              billItems.push(
                ...chunkData.map((i) => {
                  const unit = normalizeInventoryUnit((i as { unit?: string | null }).unit);
                  const rawKg = (i as { kg_per_tray?: number | null }).kg_per_tray;
                  return {
                    id: i.id,
                    bill_id: i.bill_id,
                    line_no: Number(i.line_no),
                    fruit_name_snapshot: i.fruit_name_snapshot,
                    variety_name_snapshot: i.variety_name_snapshot,
                    unit,
                    kg_per_tray: unit === 'tray' ? (rawKg ?? 20) : null,
                    boxes: Number(i.boxes),
                    sell_rate: Number(i.sell_rate),
                    line_total: Number(i.line_total),
                  };
                })
              );
            }
          }
        }
      }

      const itemsByBillId = new Map<string, CustomerBillItemRecord[]>();
      for (const item of billItems) {
        const existing = itemsByBillId.get(item.bill_id) || [];
        existing.push(item);
        itemsByBillId.set(item.bill_id, existing);
      }

      const bills: BillBalance[] = rawBills.map((b) => ({
        ...b,
        subtotal: Number(b.subtotal),
        total_returned: b.total_returned ? Number(b.total_returned) : 0,
        net_subtotal: b.net_subtotal ? Number(b.net_subtotal) : Number(b.subtotal),
        amount_paid: Number(b.amount_paid),
        outstanding_amount: Number(b.outstanding_amount),
        items: itemsByBillId.get(b.bill_id) || [],
      }));

      const payments: CustomerPaymentRecord[] = ((payRes.data ?? []) as RawCustomerPaymentRow[]).map(
        (p) => {
          const allocations: CustomerPaymentAllocationItem[] = (
            p.customer_payment_allocations ?? []
          ).map((a) => {
            const bill = unwrapSingle(a.bills);
            const ob = unwrapSingle(a.customer_opening_balances);
            return {
              id: a.id,
              customer_payment_id: a.customer_payment_id,
              bill_id: a.bill_id,
              opening_balance_id: a.opening_balance_id,
              target_label: a.bill_id ? (bill?.bill_no ?? 'Bill') : 'Opening Balance',
              target_date: a.bill_id ? (bill?.bill_date ?? null) : (ob?.as_of_date ?? null),
              amount: Number(a.amount),
              status: a.status,
              refund_id: a.refund_id,
              reversed_at: a.reversed_at,
              reversal_reason: a.reversal_reason,
            };
          });

          return {
            id: p.id,
            customer_id: p.customer_id,
            customer_name_snapshot: p.customer_name_snapshot,
            payment_origin: p.payment_origin,
            amount: Number(p.amount),
            mode: p.mode,
            payment_date: p.payment_date,
            note: p.note,
            status: p.status,
            cancelled_at: p.cancelled_at,
            cancel_reason: p.cancel_reason,
            created_at: p.created_at,
            allocations,
          };
        }
      );

      const refunds: CustomerRefundWithBill[] = ((refundRes.data ?? []) as RawCustomerRefundRow[]).map(
        (r) => {
          const bill = unwrapSingle(r.bills);
          return {
            id: r.id,
            bill_id: r.bill_id,
            bill_no: bill?.bill_no ?? 'Bill',
            customer_id: r.customer_id,
            customer_name_snapshot: r.customer_name_snapshot,
            amount: Number(r.amount),
            mode: r.mode,
            refund_date: r.refund_date,
            note: r.note,
            created_at: r.created_at,
          };
        }
      );

      const returns: CustomerReturnRecord[] = ((returnRes.data ?? []) as RawCustomerReturnRow[]).map(
        (r) => {
          const bill = unwrapSingle(r.bills);
          const returnItems = r.bill_return_items ?? [];
          const totalTrayKg =
            returnItems.length > 0
              ? returnItems.reduce(
                  (sum, ri) =>
                    ri.unit === 'tray'
                      ? sum + (Number(ri.boxes) || 0) * (ri.kg_per_tray ?? 20)
                      : sum,
                  0
                )
              : undefined;
          return {
            id: r.id,
            bill_id: r.bill_id,
            bill_no: bill?.bill_no ?? 'Bill',
            customer_id: r.customer_id,
            customer_name_snapshot: r.customer_name_snapshot,
            return_no: r.return_no,
            return_date: r.return_date,
            total_boxes: Number(r.total_boxes),
            total_trays: Number(r.total_trays ?? 0),
            total_tray_kg: totalTrayKg,
            total_amount: Number(r.total_amount),
            refund_amount: Number(r.refund_amount),
            refund_mode: r.refund_mode,
            refund_id: r.refund_id,
            reason: r.reason,
            created_at: r.created_at,
          };
        }
      );

      const discounts: CustomerPaymentDiscountRecord[] = discountRes.error
        ? []
        : ((discountRes.data ?? []) as RawCustomerDiscountRow[]).map((d) => {
            const allocations: CustomerPaymentDiscountAllocationItem[] = (
              d.customer_payment_discount_allocations ?? []
            ).map((a) => {
              const bill = unwrapSingle(a.bills);
              const ob = unwrapSingle(a.customer_opening_balances);
              return {
                id: a.id,
                customer_payment_discount_id: a.customer_payment_discount_id,
                bill_id: a.bill_id,
                opening_balance_id: a.opening_balance_id,
                target_label: a.bill_id ? (bill?.bill_no ?? 'Bill') : 'Opening Balance',
                target_date: a.bill_id ? (bill?.bill_date ?? null) : (ob?.as_of_date ?? null),
                amount: Number(a.amount),
                status: a.status,
                return_id: a.return_id,
                reversed_at: a.reversed_at,
                reversal_reason: a.reversal_reason,
              };
            });

            return {
              id: d.id,
              customer_id: d.customer_id,
              customer_name_snapshot: d.customer_name_snapshot,
              customer_payment_id: d.customer_payment_id,
              amount: Number(d.amount),
              discount_date: d.discount_date,
              note: d.note,
              status: d.status,
              cancelled_at: d.cancelled_at,
              cancel_reason: d.cancel_reason,
              created_at: d.created_at,
              allocations,
            };
          });

      const billDiscountById = new Map<string, number>();
      let openingBalanceDiscount = 0;
      let billsDiscountTotal = 0;
      for (const disc of discounts) {
        if (disc.status !== 'active') continue;
        for (const alloc of disc.allocations) {
          if (alloc.status !== 'active') continue;
          if (alloc.bill_id) {
            billDiscountById.set(
              alloc.bill_id,
              Math.round(((billDiscountById.get(alloc.bill_id) ?? 0) + alloc.amount) * 100) / 100
            );
            billsDiscountTotal = Math.round((billsDiscountTotal + alloc.amount) * 100) / 100;
          } else if (alloc.opening_balance_id) {
            openingBalanceDiscount = Math.round((openingBalanceDiscount + alloc.amount) * 100) / 100;
          }
        }
      }

      const enrichedBills = bills.map((b) => ({
        ...b,
        settlement_discount: billDiscountById.get(b.bill_id) ?? 0,
      }));

      const normalizedBalance = normalizeCustomerBalance(balRes.data as CustomerBalance);
      normalizedBalance.opening_balance_discount = openingBalanceDiscount;
      normalizedBalance.bills_discount = billsDiscountTotal;

      return {
        balance: normalizedBalance,
        openingBalances,
        bills: enrichedBills,
        payments,
        discounts,
        refunds,
        returns,
      };
    },
    {
      ttlMs: TTL.LEDGER,
      tags: ['customer_ledger', `customer_ledger:${customerId}`],
      forceRefresh: options?.forceRefresh,
    }
  );
}

export interface SortableBill {
  bill_id: string;
  bill_date: string;
  created_at: string;
}

/**
 * Sorts active unpaid bills oldest-to-newest matching PostgreSQL `add_customer_payment`:
 * `bill_date ASC, created_at ASC, id ASC`.
 */
export function sortBillsOldestFirst<T extends SortableBill>(bills: readonly T[]): T[] {
  return [...bills].sort((a, b) => {
    const dateCmp = a.bill_date.localeCompare(b.bill_date);
    if (dateCmp !== 0) return dateCmp;

    const aCreated = Date.parse(a.created_at);
    const bCreated = Date.parse(b.created_at);
    if (Number.isFinite(aCreated) && Number.isFinite(bCreated)) {
      if (aCreated !== bCreated) return aCreated - bCreated;
    } else {
      const createdCmp = a.created_at.localeCompare(b.created_at);
      if (createdCmp !== 0) return createdCmp;
    }

    const aId = a.bill_id.toLowerCase();
    const bId = b.bill_id.toLowerCase();
    if (aId < bId) return -1;
    if (aId > bId) return 1;
    return 0;
  });
}

export interface SequentialSettlementBillInput {
  key?: string;
  bill_id: string;
  bill_date: string;
  created_at: string;
  outstanding: number;
}

export interface SequentialSettlementOpeningBalanceInput {
  key?: string;
  id: string;
  outstanding: number;
}

export interface SequentialSettlementInput {
  bills: readonly SequentialSettlementBillInput[];
  openingBalance?: SequentialSettlementOpeningBalanceInput | null;
  paymentAmount: number;
  discountAmount?: number;
}

export interface SequentialSettlementBreakdownItem {
  appliedAmount: number;
  paidAmount: number;
  discountAmount: number;
  remainingAfter: number;
}

export interface SequentialSettlementResult {
  totalEligibleOutstanding: number;
  totalApplied: number;
  paymentAmount: number;
  discountAmount: number;
  selectedCount: number;
  orderedTargetKeys: string[];
  allocatedByKey: Record<string, number>;
  paymentAllocations: CustomerPaymentAllocationInput[];
  discountAllocations: CustomerPaymentAllocationInput[];
  targetBreakdown: Record<string, SequentialSettlementBreakdownItem>;
}

/**
 * Deterministically allocates settlement discount and cash/UPI payment sequentially
 * in integer paise, matching PostgreSQL `add_customer_payment` 1-to-1:
 *   1. Discount           -> unpaid bills oldest-to-newest (`bill_date ASC, created_at ASC, id ASC`)
 *   2. Payment (cash/UPI) -> remaining unpaid bills oldest-to-newest
 *   3. Leftover discount  -> opening balance (only after all bills reach 0 due)
 *   4. Leftover payment   -> opening balance (only after all bills reach 0 due)
 */
export function allocateSequentialSettlement(
  input: SequentialSettlementInput
): SequentialSettlementResult {
  const paymentPaise = Math.round(input.paymentAmount * 100);
  if (!Number.isFinite(input.paymentAmount) || paymentPaise < 0) {
    throw new Error('Payment amount must be zero or greater.');
  }

  const discountInput = input.discountAmount ?? 0;
  const discountPaise = Math.round(discountInput * 100);
  if (!Number.isFinite(discountInput) || discountPaise < 0) {
    throw new Error('Discount cannot be negative.');
  }

  const totalAppliedPaise = paymentPaise + discountPaise;
  if (totalAppliedPaise <= 0) {
    throw new Error('Enter a positive payment amount or discount.');
  }

  const seenBillIds = new Set<string>();
  let totalDuePaise = 0;

  const eligibleBills: Array<
    SequentialSettlementBillInput & { resolvedKey: string; duePaise: number; payPaise: number; discPaise: number }
  > = [];

  for (const bill of input.bills) {
    if (seenBillIds.has(bill.bill_id)) {
      throw new Error(`Duplicate allocation target: bill:${bill.bill_id}`);
    }
    seenBillIds.add(bill.bill_id);

    const duePaise = Math.round(bill.outstanding * 100);
    if (!Number.isFinite(bill.outstanding) || duePaise <= 0) continue;

    totalDuePaise += duePaise;
    eligibleBills.push({
      ...bill,
      resolvedKey: bill.key ?? `bill:${bill.bill_id}`,
      duePaise,
      payPaise: 0,
      discPaise: 0,
    });
  }

  const sortedBills = sortBillsOldestFirst(eligibleBills);

  let eligibleOb:
    | (SequentialSettlementOpeningBalanceInput & {
        resolvedKey: string;
        duePaise: number;
        payPaise: number;
        discPaise: number;
      })
    | null = null;

  if (input.openingBalance) {
    const obDuePaise = Math.round(input.openingBalance.outstanding * 100);
    if (Number.isFinite(input.openingBalance.outstanding) && obDuePaise > 0) {
      totalDuePaise += obDuePaise;
      eligibleOb = {
        ...input.openingBalance,
        resolvedKey: input.openingBalance.key ?? `ob:${input.openingBalance.id}`,
        duePaise: obDuePaise,
        payPaise: 0,
        discPaise: 0,
      };
    }
  }

  if (totalAppliedPaise > totalDuePaise) {
    throw new Error(
      `Total settlement (₹${(totalAppliedPaise / 100).toLocaleString('en-IN')}) cannot exceed total outstanding balance (₹${(totalDuePaise / 100).toLocaleString('en-IN')}).`
    );
  }

  // Step 1: Apply discount to unpaid bills oldest-to-newest
  let remainingDiscountPaise = discountPaise;
  for (const bill of sortedBills) {
    if (remainingDiscountPaise <= 0) break;
    const allocPaise = Math.min(remainingDiscountPaise, bill.duePaise);
    bill.discPaise = allocPaise;
    remainingDiscountPaise -= allocPaise;
  }

  // Step 2: Apply payment (cash/UPI) to remaining unpaid bills oldest-to-newest
  let remainingPaymentPaise = paymentPaise;
  for (const bill of sortedBills) {
    if (remainingPaymentPaise <= 0) break;
    const remainingBillDue = bill.duePaise - bill.discPaise;
    if (remainingBillDue <= 0) continue;
    const allocPaise = Math.min(remainingPaymentPaise, remainingBillDue);
    bill.payPaise = allocPaise;
    remainingPaymentPaise -= allocPaise;
  }

  // Step 3: Apply leftover discount to Opening Balance (only after all bills are settled)
  if (eligibleOb && remainingDiscountPaise > 0) {
    const allocPaise = Math.min(remainingDiscountPaise, eligibleOb.duePaise);
    eligibleOb.discPaise = allocPaise;
    remainingDiscountPaise -= allocPaise;
  }

  // Step 4: Apply leftover payment to Opening Balance (only after all bills are settled)
  if (eligibleOb && remainingPaymentPaise > 0) {
    const remainingObDue = eligibleOb.duePaise - eligibleOb.discPaise;
    if (remainingObDue > 0) {
      const allocPaise = Math.min(remainingPaymentPaise, remainingObDue);
      eligibleOb.payPaise = allocPaise;
      remainingPaymentPaise -= allocPaise;
    }
  }

  const orderedTargetKeys: string[] = [];
  const allocatedByKey: Record<string, number> = {};
  const paymentAllocations: CustomerPaymentAllocationInput[] = [];
  const discountAllocations: CustomerPaymentAllocationInput[] = [];
  const targetBreakdown: Record<string, SequentialSettlementBreakdownItem> = {};
  let selectedCount = 0;

  for (const bill of sortedBills) {
    const appliedPaise = bill.payPaise + bill.discPaise;
    const paidAmount = bill.payPaise / 100;
    const discAmount = bill.discPaise / 100;
    const appliedAmount = appliedPaise / 100;
    const remainingAfter = (bill.duePaise - appliedPaise) / 100;

    orderedTargetKeys.push(bill.resolvedKey);
    allocatedByKey[bill.resolvedKey] = appliedAmount;
    targetBreakdown[bill.resolvedKey] = {
      appliedAmount,
      paidAmount,
      discountAmount: discAmount,
      remainingAfter,
    };

    if (appliedPaise > 0) selectedCount += 1;
    if (bill.payPaise > 0) {
      paymentAllocations.push({ bill_id: bill.bill_id, amount: paidAmount });
    }
    if (bill.discPaise > 0) {
      discountAllocations.push({ bill_id: bill.bill_id, amount: discAmount });
    }
  }

  if (eligibleOb) {
    const appliedPaise = eligibleOb.payPaise + eligibleOb.discPaise;
    const paidAmount = eligibleOb.payPaise / 100;
    const discAmount = eligibleOb.discPaise / 100;
    const appliedAmount = appliedPaise / 100;
    const remainingAfter = (eligibleOb.duePaise - appliedPaise) / 100;

    orderedTargetKeys.push(eligibleOb.resolvedKey);
    allocatedByKey[eligibleOb.resolvedKey] = appliedAmount;
    targetBreakdown[eligibleOb.resolvedKey] = {
      appliedAmount,
      paidAmount,
      discountAmount: discAmount,
      remainingAfter,
    };

    if (appliedPaise > 0) selectedCount += 1;
    if (eligibleOb.payPaise > 0) {
      paymentAllocations.push({ opening_balance_id: eligibleOb.id, amount: paidAmount });
    }
    if (eligibleOb.discPaise > 0) {
      discountAllocations.push({ opening_balance_id: eligibleOb.id, amount: discAmount });
    }
  }

  return {
    totalEligibleOutstanding: totalDuePaise / 100,
    totalApplied: totalAppliedPaise / 100,
    paymentAmount: paymentPaise / 100,
    discountAmount: discountPaise / 100,
    selectedCount,
    orderedTargetKeys,
    allocatedByKey,
    paymentAllocations,
    discountAllocations,
    targetBreakdown,
  };
}

function validateTargetAllocations(
  allocations: CustomerPaymentAllocationInput[],
  expectedAmount: number,
  label: string
): Array<{ bill_id?: string; opening_balance_id?: string; amount: number }> {
  let sum = 0;
  const payload = allocations.map((a) => {
    const amt = Math.round(a.amount * 100) / 100;
    if (!Number.isFinite(amt) || amt <= 0) {
      throw new Error(`Every ${label} allocation amount must be greater than zero.`);
    }
    sum += amt;
    return a.bill_id
      ? { bill_id: a.bill_id, amount: amt }
      : { opening_balance_id: a.opening_balance_id, amount: amt };
  });

  const roundedExpected = Math.round(expectedAmount * 100) / 100;
  const roundedSum = Math.round(sum * 100) / 100;
  if (Math.round(roundedSum * 100) !== Math.round(roundedExpected * 100)) {
    throw new Error(
      `Allocated ${label} total (₹${roundedSum.toLocaleString('en-IN')}) must match ${label} amount (₹${roundedExpected.toLocaleString('en-IN')}).`
    );
  }
  return payload;
}

export async function addCustomerPayment(input: AddCustomerPaymentInput): Promise<string> {
  if (!input.customer_id) throw new Error('Customer is required.');

  const roundedAmount = Math.round(input.amount * 100) / 100;
  const roundedDiscount = Math.round((input.discount ?? 0) * 100) / 100;

  if (!Number.isFinite(roundedAmount) || roundedAmount < 0) {
    throw new Error('Payment amount cannot be negative.');
  }
  if (!Number.isFinite(roundedDiscount) || roundedDiscount < 0) {
    throw new Error('Discount amount cannot be negative.');
  }
  if (roundedAmount + roundedDiscount <= 0) {
    throw new Error('Enter a positive payment amount or discount.');
  }

  if (roundedAmount > 0 && !input.allocations.length) {
    throw new Error('Explicitly allocate this payment to at least one bill or opening balance.');
  }
  if (roundedAmount === 0 && input.allocations.length > 0) {
    throw new Error('Payment allocations must be empty when cash/UPI received is ₹0.');
  }

  const payloadAllocs =
    roundedAmount > 0
      ? validateTargetAllocations(input.allocations, roundedAmount, 'payment')
      : [];

  const discountAllocsInput = input.discount_allocations ?? [];
  if (roundedDiscount > 0 && !discountAllocsInput.length) {
    throw new Error('Explicitly allocate this discount to at least one bill or opening balance.');
  }
  const payloadDiscountAllocs =
    roundedDiscount > 0
      ? validateTargetAllocations(discountAllocsInput, roundedDiscount, 'discount')
      : [];

  const baseParams: Record<string, unknown> = {
    p_customer_id: input.customer_id,
    p_amount: roundedAmount,
    p_mode: input.mode,
    p_payment_date: input.payment_date,
    p_allocations: payloadAllocs,
    p_note: input.note?.trim() || null,
    p_idempotency_key: input.idempotency_key,
  };

  if (roundedDiscount > 0) {
    baseParams.p_discount = roundedDiscount;
    baseParams.p_discount_allocations = payloadDiscountAllocs;
  }

  const { data, error } = await supabase.rpc('add_customer_payment', baseParams);

  if (error) throw formatAccountsError(error, 'Could not record customer payment.');
  invalidateOnCustomerPayment(input.customer_id);
  return data as string;
}

export async function cancelCustomerPayment(paymentId: string, reason: string | null): Promise<void> {
  const { error } = await supabase.rpc('cancel_customer_payment', {
    p_payment_id: paymentId,
    p_reason: reason?.trim() || null,
  });
  if (error) throw formatAccountsError(error, 'Could not cancel customer payment.');
  invalidateOnCustomerPayment();
}

export async function cancelCustomerPaymentDiscount(
  discountId: string,
  reason: string | null
): Promise<void> {
  const { error } = await supabase.rpc('cancel_customer_payment_discount', {
    p_discount_id: discountId,
    p_reason: reason?.trim() || null,
  });
  if (error) throw formatAccountsError(error, 'Could not cancel settlement discount.');
  invalidateOnCustomerPayment();
}

export async function setCustomerOpeningBalance(
  customerId: string,
  amount: number,
  asOfDate: string,
  note: string | null
): Promise<string> {
  const rounded = Math.round(amount * 100) / 100;
  if (!Number.isFinite(rounded) || rounded <= 0) {
    throw new Error('Opening balance must be greater than zero.');
  }
  const { data, error } = await supabase.rpc('set_customer_opening_balance', {
    p_customer_id: customerId,
    p_amount: rounded,
    p_as_of_date: asOfDate || null,
    p_note: note?.trim() || null,
  });
  if (error) throw formatAccountsError(error, 'Could not set customer opening balance.');
  invalidateOnCustomerPayment(customerId);
  return data as string;
}

export interface CustomerOpeningBalanceValidationResult {
  valid: boolean;
  amount: number | null;
  error: string | null;
}

/**
 * Validates a corrected customer opening balance using the app's 2-decimal paise precision.
 * Allows >= 0, provided it is not below amounts already settled via payments/discounts.
 */
export function validateCustomerOpeningBalanceAmount(
  rawAmount: string | number,
  options?: { settledAmount?: number }
): CustomerOpeningBalanceValidationResult {
  const settled = Math.max(0, Math.round((options?.settledAmount ?? 0) * 100) / 100);
  const str = typeof rawAmount === 'number' ? String(rawAmount) : rawAmount.trim();

  if (str === '') {
    return {
      valid: false,
      amount: null,
      error: 'Enter an opening balance amount (0 or greater).',
    };
  }

  const parsed = Number(str);
  if (!Number.isFinite(parsed)) {
    return {
      valid: false,
      amount: null,
      error: 'Enter a valid numeric opening balance.',
    };
  }

  if (parsed < 0) {
    return {
      valid: false,
      amount: null,
      error: 'Opening balance cannot be negative.',
    };
  }

  if (!/^\d+(\.\d{1,2})?$/.test(str)) {
    const roundedCheck = Math.round(parsed * 100) / 100;
    if (Math.abs(parsed - roundedCheck) > 1e-9) {
      return {
        valid: false,
        amount: null,
        error: 'Enter an amount with up to 2 decimal places.',
      };
    }
  }

  const rounded = Math.round(parsed * 100) / 100;
  if (Math.round(rounded * 100) < Math.round(settled * 100)) {
    return {
      valid: false,
      amount: null,
      error: `Opening balance cannot be less than ₹${settled.toLocaleString('en-IN')} already paid or discounted against it.`,
    };
  }

  return {
    valid: true,
    amount: rounded,
    error: null,
  };
}

export interface OpeningBalanceImpactPreview {
  previousAmount: number;
  newAmount: number;
  delta: number;
  settledAmount: number;
  previousOpeningOutstanding: number;
  newOpeningOutstanding: number;
  previousTotalOutstanding: number;
  newTotalOutstanding: number;
}

/**
 * Pure helper computing opening balance and total customer balance recalculation preview.
 * Mirrors PostgreSQL `customer_balances` view logic without modifying bills/payments.
 */
export function calculateOpeningBalanceImpactPreview(params: {
  currentAmount: number;
  newAmount: number;
  settledAmount: number;
  billsOutstanding: number;
}): OpeningBalanceImpactPreview {
  const prev = Math.round(Math.max(0, params.currentAmount) * 100) / 100;
  const next = Math.round(Math.max(0, params.newAmount) * 100) / 100;
  const settled = Math.round(Math.max(0, params.settledAmount) * 100) / 100;
  const billsDue = Math.round(Math.max(0, params.billsOutstanding) * 100) / 100;

  const previousOpeningOutstanding = Math.round(Math.max(0, prev - settled) * 100) / 100;
  const newOpeningOutstanding = Math.round(Math.max(0, next - settled) * 100) / 100;

  return {
    previousAmount: prev,
    newAmount: next,
    delta: Math.round((next - prev) * 100) / 100,
    settledAmount: settled,
    previousOpeningOutstanding,
    newOpeningOutstanding,
    previousTotalOutstanding: Math.round((previousOpeningOutstanding + billsDue) * 100) / 100,
    newTotalOutstanding: Math.round((newOpeningOutstanding + billsDue) * 100) / 100,
  };
}

export async function editCustomerOpeningBalance(
  customerId: string,
  amount: number,
  options?: { asOfDate?: string | null; note?: string | null }
): Promise<string | null> {
  const validation = validateCustomerOpeningBalanceAmount(amount);
  if (!validation.valid || validation.amount === null) {
    throw new Error(validation.error ?? 'Invalid opening balance amount.');
  }
  const { data, error } = await supabase.rpc('edit_customer_opening_balance', {
    p_customer_id: customerId,
    p_amount: validation.amount,
    p_as_of_date: options?.asOfDate ?? null,
    p_note: options?.note === undefined ? null : options.note,
  });
  if (error) throw formatAccountsError(error, 'Could not update customer opening balance.');
  invalidateOnCustomerPayment(customerId);
  return (data as string | null) ?? null;
}

export async function cancelCustomerOpeningBalance(
  openingBalanceId: string,
  reason: string | null
): Promise<void> {
  const { error } = await supabase.rpc('cancel_customer_opening_balance', {
    p_opening_balance_id: openingBalanceId,
    p_reason: reason?.trim() || null,
  });
  if (error) throw formatAccountsError(error, 'Could not cancel customer opening balance.');
  invalidateOnCustomerPayment();
}

// ============================================================================
// Supplier Accounts, Deliveries, Payments, Reallocations & Opening Balances
// ============================================================================

export async function listSupplierBalances(options?: { forceRefresh?: boolean }): Promise<SupplierBalance[]> {
  return appCache.fetch(
    'supplier_balances',
    async () => {
      const { data, error } = await supabase
        .from('supplier_balances')
        .select(
          'supplier_id, name, phone, fruit_id, fruit_name, active, opening_balance_id, opening_balance, opening_balance_paid, opening_balance_outstanding, active_deliveries_count, total_boxes_received, total_trays_received, deliveries_total, deliveries_paid, deliveries_outstanding, outstanding_balance, fruit_ids, fruit_count'
        )
        .order('active', { ascending: false })
        .order('outstanding_balance', { ascending: false })
        .order('name', { ascending: true });

      if (error) throw formatAccountsError(error, 'Could not load supplier balances.');
      return ((data ?? []) as SupplierBalance[]).map(normalizeSupplierBalance);
    },
    { ttlMs: TTL.BALANCES, tags: ['supplier_balances'], forceRefresh: options?.forceRefresh }
  );
}

interface RawSupplierPaymentAllocRow {
  id: string;
  supplier_payment_id: string;
  delivery_id: string | null;
  opening_balance_id: string | null;
  amount: number;
  status: 'active' | 'reallocated' | 'refunded' | 'cancelled';
  refund_id: string | null;
  reallocated_from_id: string | null;
  reversed_at: string | null;
  reversal_reason: string | null;
  stock_deliveries:
    | { delivery_no: string; received_date: string }
    | { delivery_no: string; received_date: string }[]
    | null;
  supplier_opening_balances:
    | { as_of_date: string }
    | { as_of_date: string }[]
    | null;
}

interface RawSupplierPaymentRow {
  id: string;
  supplier_id: string;
  payment_origin: 'delivery_receipt' | 'settlement';
  amount: number;
  mode: PaymentMode;
  payment_date: string;
  note: string | null;
  status: 'active' | 'cancelled';
  cancelled_at: string | null;
  cancel_reason: string | null;
  created_at: string;
  supplier_payment_allocations: RawSupplierPaymentAllocRow[] | null;
}

interface RawSupplierRefundRow {
  id: string;
  delivery_id: string;
  supplier_id: string;
  amount: number;
  mode: PaymentMode;
  refund_date: string;
  note: string | null;
  created_at: string;
  stock_deliveries: { delivery_no: string } | { delivery_no: string }[] | null;
}

export async function getSupplierAccountDetail(
  supplierId: string,
  options?: { forceRefresh?: boolean }
): Promise<SupplierAccountDetail> {
  return appCache.fetch(
    `supplier_ledger:${supplierId}`,
    async () => {
      const [balRes, obRes, delRes, payRes, refundRes] = await Promise.all([
        supabase
          .from('supplier_balances')
          .select(
            'supplier_id, name, phone, fruit_id, fruit_name, active, opening_balance_id, opening_balance, opening_balance_paid, opening_balance_outstanding, active_deliveries_count, total_boxes_received, total_trays_received, deliveries_total, deliveries_paid, deliveries_outstanding, outstanding_balance, fruit_ids, fruit_count'
          )
          .eq('supplier_id', supplierId)
          .single(),
        supabase
          .from('supplier_opening_balances')
          .select('id, supplier_id, amount, as_of_date, note, status, cancelled_at, cancel_reason, created_at')
          .eq('supplier_id', supplierId)
          .order('created_at', { ascending: false }),
        supabase
          .from('delivery_balances')
          .select(
            'delivery_id, delivery_no, supplier_id, supplier_name, supplier_active, fruit_id, fruit_name, received_date, boxes_received, boxes_remaining, trays_received, trays_remaining, received_tray_kg, remaining_tray_kg, purchase_amount, amount_paid, outstanding_amount, payment_status, status, cancelled_at, cancel_reason, note, created_at, fruit_ids, fruit_count'
          )
          .eq('supplier_id', supplierId)
          .order('received_date', { ascending: false })
          .order('created_at', { ascending: false }),
        supabase
          .from('supplier_payments')
          .select(
            'id, supplier_id, payment_origin, amount, mode, payment_date, note, status, cancelled_at, cancel_reason, created_at, supplier_payment_allocations(id, supplier_payment_id, delivery_id, opening_balance_id, amount, status, refund_id, reallocated_from_id, reversed_at, reversal_reason, stock_deliveries(delivery_no, received_date), supplier_opening_balances(as_of_date))'
          )
          .eq('supplier_id', supplierId)
          .order('payment_date', { ascending: false })
          .order('created_at', { ascending: false }),
        supabase
          .from('supplier_refunds')
          .select('id, delivery_id, supplier_id, amount, mode, refund_date, note, created_at, stock_deliveries(delivery_no)')
          .eq('supplier_id', supplierId)
          .order('refund_date', { ascending: false })
          .order('created_at', { ascending: false }),
      ]);

      if (balRes.error) throw formatAccountsError(balRes.error, 'Could not load supplier account.');
      if (obRes.error) throw formatAccountsError(obRes.error, 'Could not load supplier opening balances.');
      if (delRes.error) throw formatAccountsError(delRes.error, 'Could not load supplier deliveries.');
      if (payRes.error) throw formatAccountsError(payRes.error, 'Could not load supplier payments.');
      if (refundRes.error) throw formatAccountsError(refundRes.error, 'Could not load supplier refunds.');

      const openingBalances: SupplierOpeningBalance[] = (
        (obRes.data ?? []) as SupplierOpeningBalance[]
      ).map((o) => ({ ...o, amount: Number(o.amount) }));

      const deliveries: DeliveryBalance[] = ((delRes.data ?? []) as DeliveryBalance[]).map((d) => ({
        ...d,
        boxes_received: Number(d.boxes_received),
        boxes_remaining: Number(d.boxes_remaining),
        trays_received: Number(d.trays_received ?? 0),
        trays_remaining: Number(d.trays_remaining ?? 0),
        received_tray_kg: Number(d.received_tray_kg ?? Number(d.trays_received ?? 0) * 20),
        remaining_tray_kg: Number(d.remaining_tray_kg ?? Number(d.trays_remaining ?? 0) * 20),
        boxes_purchase_amount: Number(d.purchase_amount),
        purchase_amount: Number(d.purchase_amount),
        amount_paid: Number(d.amount_paid),
        outstanding_amount: Number(d.outstanding_amount),
      }));

      const payments: SupplierPaymentRecord[] = ((payRes.data ?? []) as RawSupplierPaymentRow[]).map(
        (p) => {
          const allocations: SupplierPaymentAllocationItem[] = (
            p.supplier_payment_allocations ?? []
          ).map((a) => {
            const del = unwrapSingle(a.stock_deliveries);
            const ob = unwrapSingle(a.supplier_opening_balances);
            return {
              id: a.id,
              supplier_payment_id: a.supplier_payment_id,
              delivery_id: a.delivery_id,
              opening_balance_id: a.opening_balance_id,
              target_label: a.delivery_id ? (del?.delivery_no ?? 'Delivery') : 'Opening Balance',
              target_date: a.delivery_id ? (del?.received_date ?? null) : (ob?.as_of_date ?? null),
              amount: Number(a.amount),
              status: a.status,
              refund_id: a.refund_id,
              reallocated_from_id: a.reallocated_from_id,
              reversed_at: a.reversed_at,
              reversal_reason: a.reversal_reason,
            };
          });

          return {
            id: p.id,
            supplier_id: p.supplier_id,
            payment_origin: p.payment_origin,
            amount: Number(p.amount),
            mode: p.mode,
            payment_date: p.payment_date,
            note: p.note,
            status: p.status,
            cancelled_at: p.cancelled_at,
            cancel_reason: p.cancel_reason,
            created_at: p.created_at,
            allocations,
          };
        }
      );

      const refunds: SupplierRefundRecord[] = ((refundRes.data ?? []) as RawSupplierRefundRow[]).map(
        (r) => {
          const del = unwrapSingle(r.stock_deliveries);
          return {
            id: r.id,
            delivery_id: r.delivery_id,
            delivery_no: del?.delivery_no ?? 'Delivery',
            supplier_id: r.supplier_id,
            amount: Number(r.amount),
            mode: r.mode,
            refund_date: r.refund_date,
            note: r.note,
            created_at: r.created_at,
          };
        }
      );

      return {
        balance: normalizeSupplierBalance(balRes.data as SupplierBalance),
        openingBalances,
        deliveries,
        payments,
        refunds,
      };
    },
    {
      ttlMs: TTL.LEDGER,
      tags: ['supplier_ledger', `supplier_ledger:${supplierId}`],
      forceRefresh: options?.forceRefresh,
    }
  );
}

export async function addSupplierPayment(input: AddSupplierPaymentInput): Promise<string> {
  if (!input.supplier_id) throw new Error('Supplier is required.');
  if (!input.allocations.length) {
    throw new Error(
      'Explicitly allocate this supplier payment to at least one delivery or opening balance. Unallocated advances are not allowed.'
    );
  }

  let sum = 0;
  const payloadAllocs = input.allocations.map((a) => {
    const amt = Math.round(a.amount * 100) / 100;
    if (!Number.isFinite(amt) || amt <= 0) {
      throw new Error('Every allocation amount must be greater than zero.');
    }
    sum += amt;
    return a.delivery_id
      ? { delivery_id: a.delivery_id, amount: amt }
      : { opening_balance_id: a.opening_balance_id, amount: amt };
  });

  const roundedAmount = Math.round(input.amount * 100) / 100;
  const roundedSum = Math.round(sum * 100) / 100;
  if (Math.round(roundedSum * 100) !== Math.round(roundedAmount * 100)) {
    throw new Error(
      `Allocated total (₹${roundedSum.toLocaleString('en-IN')}) must exactly match payment amount (₹${roundedAmount.toLocaleString('en-IN')}).`
    );
  }

  const { data, error } = await supabase.rpc('add_supplier_payment', {
    p_supplier_id: input.supplier_id,
    p_amount: roundedAmount,
    p_mode: input.mode,
    p_payment_date: input.payment_date,
    p_allocations: payloadAllocs,
    p_note: input.note?.trim() || null,
    p_idempotency_key: input.idempotency_key,
  });

  if (error) throw formatAccountsError(error, 'Could not record supplier payment.');
  invalidateOnSupplierPayment(input.supplier_id);
  return data as string;
}

export async function reallocateSupplierPaymentAllocation(
  input: ReallocateSupplierAllocationInput
): Promise<void> {
  if (!input.new_allocations.length) {
    throw new Error('Select at least one replacement delivery or opening balance.');
  }

  const payloadAllocs = input.new_allocations.map((a) => {
    const amt = Math.round(a.amount * 100) / 100;
    if (!Number.isFinite(amt) || amt <= 0) {
      throw new Error('Every replacement allocation amount must be greater than zero.');
    }
    return a.delivery_id
      ? { delivery_id: a.delivery_id, amount: amt }
      : { opening_balance_id: a.opening_balance_id, amount: amt };
  });

  const { error } = await supabase.rpc('reallocate_supplier_payment_allocation', {
    p_allocation_id: input.allocation_id,
    p_new_allocations: payloadAllocs,
    p_reason: input.reason?.trim() || null,
  });

  if (error) throw formatAccountsError(error, 'Could not reallocate supplier payment.');
  invalidateOnSupplierPayment();
}

export async function cancelSupplierPayment(
  supplierPaymentId: string,
  reason: string | null
): Promise<void> {
  const { error } = await supabase.rpc('cancel_supplier_payment', {
    p_supplier_payment_id: supplierPaymentId,
    p_reason: reason?.trim() || null,
  });
  if (error) throw formatAccountsError(error, 'Could not cancel supplier payment.');
  invalidateOnSupplierPayment();
}

export async function cancelStockDelivery(input: CancelDeliveryInput): Promise<void> {
  const { error } = await supabase.rpc('cancel_stock_delivery', {
    p_delivery_id: input.delivery_id,
    p_reason: input.reason?.trim() || null,
    p_refund_mode: input.refund_mode,
    p_refund_date: input.refund_date || null,
    p_refund_note: input.refund_note?.trim() || null,
  });
  if (error) throw formatAccountsError(error, 'Could not cancel stock delivery.');
  invalidateOnStockDelivery();
}

export async function setSupplierOpeningBalance(
  supplierId: string,
  amount: number,
  asOfDate: string,
  note: string | null
): Promise<string> {
  const rounded = Math.round(amount * 100) / 100;
  if (!Number.isFinite(rounded) || rounded <= 0) {
    throw new Error('Opening balance must be greater than zero.');
  }
  const { data, error } = await supabase.rpc('set_supplier_opening_balance', {
    p_supplier_id: supplierId,
    p_amount: rounded,
    p_as_of_date: asOfDate || null,
    p_note: note?.trim() || null,
  });
  if (error) throw formatAccountsError(error, 'Could not set supplier opening balance.');
  invalidateOnSupplierPayment(supplierId);
  return data as string;
}

export async function cancelSupplierOpeningBalance(
  openingBalanceId: string,
  reason: string | null
): Promise<void> {
  const { error } = await supabase.rpc('cancel_supplier_opening_balance', {
    p_opening_balance_id: openingBalanceId,
    p_reason: reason?.trim() || null,
  });
  if (error) throw formatAccountsError(error, 'Could not cancel supplier opening balance.');
  invalidateOnSupplierPayment();
}
