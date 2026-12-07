import { supabase } from '@/lib/supabase';
import { formatDisplayDate } from '@/services/inventory';
import { formatShopTime } from '@/services/dashboard';

export type CollectionCategory =
  | 'today_total'
  | 'cash_today_bills'
  | 'old_dues'
  | 'upi_received'
  | 'customer_refunds'
  | 'total_cash'
  | 'net_today';

export interface CollectionDetailItem {
  id: string;
  paymentId?: string;
  customerName: string;
  customerId?: string | null;
  mode: 'cash' | 'upi';
  amount: number;
  date: string;
  createdAt: string;
  timeFormatted: string;
  category:
    | 'cash_today'
    | 'cash_old'
    | 'upi_today'
    | 'upi_old'
    | 'upi'
    | 'refund'
    | 'refunded_allocation'
    | 'unclassified';
  categoryLabel: string;
  referenceType: 'today_bill' | 'old_bill' | 'opening_balance' | 'advance' | 'refund';
  referenceNo: string;
  billId?: string | null;
  billNo?: string | null;
  billDate?: string | null;
  note?: string | null;
  isRefund?: boolean;
}

export interface CollectionCategorySummary {
  category: CollectionCategory;
  title: string;
  subtitle: string;
  totalAmount: number;
  itemCount: number;
  cashAmount: number;
  upiAmount: number;
  refundAmount: number;
  items: CollectionDetailItem[];
}

export interface CollectionsDrilldownData {
  summaryDate: string;
  categories: Record<CollectionCategory, CollectionCategorySummary>;
  allItems: CollectionDetailItem[];
}

export interface FilteredCollectionSummary {
  items: CollectionDetailItem[];
  itemCount: number;
  totalAmount: number;
  cashAmount: number;
  upiAmount: number;
  refundAmount: number;
}

/**
 * Filters a category's transaction items by search query (customer, invoice/bill no,
 * reference, amount, or time) and computes matching count, total, and Cash/UPI breakdown.
 */
export function filterCollectionCategoryItems(
  items: CollectionDetailItem[],
  searchQuery: string
): FilteredCollectionSummary {
  const q = searchQuery.trim().toLowerCase();
  const filtered = !q
    ? items
    : items.filter((item) => {
        return (
          item.customerName.toLowerCase().includes(q) ||
          (item.billNo ?? '').toLowerCase().includes(q) ||
          item.referenceNo.toLowerCase().includes(q) ||
          item.amount.toString().includes(q) ||
          item.timeFormatted.toLowerCase().includes(q)
        );
      });

  let total = 0;
  let cash = 0;
  let upi = 0;
  let refund = 0;

  for (const item of filtered) {
    if (item.isRefund) {
      refund += Math.abs(item.amount);
    } else if (item.mode === 'cash') {
      cash += item.amount;
    } else {
      upi += item.amount;
    }
    total += item.amount;
  }

  return {
    items: filtered,
    itemCount: filtered.length,
    totalAmount: Math.round(total * 100) / 100,
    cashAmount: Math.round(cash * 100) / 100,
    upiAmount: Math.round(upi * 100) / 100,
    refundAmount: Math.round(refund * 100) / 100,
  };
}

export interface RawPaymentAllocation {
  id: string;
  amount: number | string;
  status: string;
  refund_id?: string | null;
  opening_balance_id?: string | null;
  bill_id?: string | null;
  bills?: {
    id?: string;
    bill_no?: string;
    bill_date?: string;
    status?: string;
  } | Array<{
    id?: string;
    bill_no?: string;
    bill_date?: string;
    status?: string;
  }> | null;
}

export interface RawPaymentRow {
  id: string;
  customer_id?: string | null;
  customer_name_snapshot?: string | null;
  payment_origin?: string | null;
  amount: number | string;
  mode: string;
  payment_date: string;
  note?: string | null;
  status: string;
  created_at: string;
  customer_payment_allocations?: RawPaymentAllocation[] | null;
}

export interface RawRefundRow {
  id: string;
  bill_id?: string | null;
  customer_id?: string | null;
  customer_name_snapshot?: string | null;
  amount: number | string;
  mode: string;
  refund_date: string;
  note?: string | null;
  created_at: string;
  bills?: {
    bill_no?: string;
    bill_date?: string;
  } | Array<{
    bill_no?: string;
    bill_date?: string;
  }> | null;
}

interface PostgrestErrorLike {
  code?: string;
  message?: string;
}

async function fetchAllPages<T>(
  queryFn: (from: number, to: number) => PromiseLike<{ data: unknown; error: PostgrestErrorLike | null }>
): Promise<{ data: T[]; error: PostgrestErrorLike | null }> {
  const pageSize = 1000;
  let all: T[] = [];
  let from = 0;
  while (true) {
    const res = await queryFn(from, from + pageSize - 1);
    if (res.error) return { data: all, error: res.error };
    const batch = (res.data ?? []) as T[];
    all = all.concat(batch);
    if (batch.length < pageSize) break;
    from += pageSize;
  }
  return { data: all, error: null };
}

function resolveAllocationTarget(alloc: RawPaymentAllocation, summaryDate: string) {
  const bill = Array.isArray(alloc.bills) ? alloc.bills[0] : alloc.bills;
  const billDate = bill?.bill_date ?? null;
  const billNo = bill?.bill_no ?? null;

  if (alloc.opening_balance_id) {
    return {
      isTodayBill: false,
      isOldDue: true,
      refType: 'opening_balance' as const,
      refNo: 'Opening Balance',
      billNo,
      billDate,
    };
  }
  if (billDate) {
    if (billDate === summaryDate) {
      return {
        isTodayBill: true,
        isOldDue: false,
        refType: 'today_bill' as const,
        refNo: billNo || 'Today Bill',
        billNo,
        billDate,
      };
    }
    return {
      isTodayBill: false,
      isOldDue: true,
      refType: 'old_bill' as const,
      refNo: billNo ? `${billNo} (${formatDisplayDate(billDate)})` : 'Past Bill',
      billNo,
      billDate,
    };
  }
  return {
    isTodayBill: false,
    isOldDue: false,
    refType: 'advance' as const,
    refNo: 'Advance / Unallocated',
    billNo,
    billDate,
  };
}

/**
 * Pure builder for the 7 drill-down collection categories from fetched payments and refunds.
 */
export function buildCollectionsDrilldownData(
  payments: RawPaymentRow[],
  refunds: RawRefundRow[],
  summaryDate: string
): CollectionsDrilldownData {
  const paymentItems: CollectionDetailItem[] = [];
  const refundItems: CollectionDetailItem[] = [];

  // Parse customer payments into granular collection items (strictly by payment_date)
  for (const pay of payments) {
    if (pay.status !== 'active') continue;
    if (summaryDate && pay.payment_date !== summaryDate) continue;
    const payAmt = Number(pay.amount) || 0;
    const mode = pay.mode === 'upi' ? 'upi' : 'cash';
    const customerName = pay.customer_name_snapshot || 'Cash Customer';
    const timeFormatted = formatShopTime(pay.created_at);

    const allocs = pay.customer_payment_allocations ?? [];
    const activeAllocs = allocs.filter((a) => a.status === 'active');
    const refundedAllocs = allocs.filter(
      (a) => a.status === 'refunded' || Boolean(a.refund_id)
    );

    let allocatedTotal = 0;
    for (const alloc of activeAllocs) {
      const allocAmt = Number(alloc.amount) || 0;
      allocatedTotal += allocAmt;

      const { isTodayBill, isOldDue, refType, refNo, billNo, billDate } =
        resolveAllocationTarget(alloc, summaryDate);

      let category: 'cash_today' | 'cash_old' | 'upi_today' | 'upi_old' | 'upi' | 'unclassified' =
        'unclassified';
      let categoryLabel = 'Unclassified';

      if (mode === 'cash') {
        if (isTodayBill) {
          category = 'cash_today';
          categoryLabel = "Cash (Today's Bill)";
        } else if (isOldDue) {
          category = 'cash_old';
          categoryLabel = 'Cash (Old Due)';
        } else {
          category = 'unclassified';
          categoryLabel = 'Cash (Unclassified)';
        }
      } else {
        if (isTodayBill) {
          category = 'upi_today';
          categoryLabel = "UPI (Today's Bill)";
        } else if (isOldDue) {
          category = 'upi_old';
          categoryLabel = 'UPI (Old Due)';
        } else {
          category = 'upi';
          categoryLabel = 'UPI Received';
        }
      }

      paymentItems.push({
        id: alloc.id,
        paymentId: pay.id,
        customerName,
        customerId: pay.customer_id,
        mode,
        amount: allocAmt,
        date: pay.payment_date,
        createdAt: pay.created_at,
        timeFormatted,
        category,
        categoryLabel,
        referenceType: refType,
        referenceNo: refNo,
        billId: alloc.bill_id,
        billNo,
        billDate,
        note: pay.note,
      });
    }

    // Track refunded allocations distinctly from unclassified/advance amounts so
    // gross incoming totals stay accurate while never labeling refunds as unclassified.
    let refundedTotal = 0;
    for (const alloc of refundedAllocs) {
      const allocAmt = Number(alloc.amount) || 0;
      refundedTotal += allocAmt;

      const { refType, refNo, billNo, billDate } = resolveAllocationTarget(alloc, summaryDate);

      paymentItems.push({
        id: alloc.id,
        paymentId: pay.id,
        customerName,
        customerId: pay.customer_id,
        mode,
        amount: allocAmt,
        date: pay.payment_date,
        createdAt: pay.created_at,
        timeFormatted,
        category: 'refunded_allocation',
        categoryLabel: mode === 'upi' ? 'UPI (Refunded)' : 'Cash (Refunded)',
        referenceType: refType === 'advance' ? 'refund' : refType,
        referenceNo: refType === 'advance' ? 'Refunded Allocation' : `${refNo} (Refunded)`,
        billId: alloc.bill_id,
        billNo,
        billDate,
        note: pay.note,
      });
    }

    // Genuine unallocated remainder (excluding active and refunded allocations)
    const remainder = Math.max(
      0,
      Math.round((payAmt - allocatedTotal - refundedTotal) * 100) / 100
    );
    if (remainder > 0) {
      const hasAnyAllocs = activeAllocs.length > 0 || refundedAllocs.length > 0;
      paymentItems.push({
        id: hasAnyAllocs ? `${pay.id}-rem` : pay.id,
        paymentId: pay.id,
        customerName,
        customerId: pay.customer_id,
        mode,
        amount: remainder,
        date: pay.payment_date,
        createdAt: pay.created_at,
        timeFormatted,
        category: mode === 'upi' ? 'upi' : 'unclassified',
        categoryLabel: hasAnyAllocs
          ? mode === 'upi'
            ? 'UPI (Advance)'
            : 'Cash (Advance)'
          : mode === 'upi'
          ? 'UPI (Unclassified)'
          : 'Cash (Unclassified)',
        referenceType: 'advance',
        referenceNo: hasAnyAllocs
          ? 'Advance / Unallocated Remainder'
          : pay.payment_origin
          ? `Advance (${pay.payment_origin})`
          : 'Advance / Unallocated',
        note: pay.note,
      });
    }
  }

  // Parse customer refunds (strictly by refund_date)
  for (const ref of refunds) {
    if (summaryDate && ref.refund_date !== summaryDate) continue;
    const refAmt = Number(ref.amount) || 0;
    const mode = ref.mode === 'upi' ? 'upi' : 'cash';
    const bill = Array.isArray(ref.bills) ? ref.bills[0] : ref.bills;
    const billNo = bill?.bill_no;
    const timeFormatted = formatShopTime(ref.created_at);

    refundItems.push({
      id: ref.id,
      customerName: ref.customer_name_snapshot || 'Customer',
      customerId: ref.customer_id,
      mode,
      amount: refAmt,
      date: ref.refund_date,
      createdAt: ref.created_at,
      timeFormatted,
      category: 'refund',
      categoryLabel: `Customer Refund (${mode.toUpperCase()})`,
      referenceType: 'refund',
      referenceNo: billNo ? `Refund on ${billNo}` : 'Refund',
      billId: ref.bill_id,
      billNo: billNo ?? null,
      billDate: bill?.bill_date ?? null,
      note: ref.note,
      isRefund: true,
    });
  }

  // Sort by createdAt descending
  paymentItems.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  refundItems.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  // Helper to build a category summary
  const buildSummary = (
    category: CollectionCategory,
    title: string,
    subtitle: string,
    items: CollectionDetailItem[],
    overrideTotal?: number
  ): CollectionCategorySummary => {
    let cash = 0;
    let upi = 0;
    let refund = 0;
    let total = 0;

    for (const item of items) {
      if (item.isRefund) {
        const refundAmt = Math.abs(item.amount);
        refund += refundAmt;
        total -= refundAmt;
      } else {
        if (item.mode === 'cash') cash += item.amount;
        else upi += item.amount;
        total += item.amount;
      }
    }

    const roundedTotal = overrideTotal !== undefined ? overrideTotal : Math.round(total * 100) / 100;

    return {
      category,
      title,
      subtitle,
      totalAmount: roundedTotal,
      itemCount: items.length,
      cashAmount: Math.round(cash * 100) / 100,
      upiAmount: Math.round(upi * 100) / 100,
      refundAmount: Math.round(refund * 100) / 100,
      items,
    };
  };

  const cashTodayItems = paymentItems.filter((i) => i.category === 'cash_today');
  const oldDuesItems = paymentItems.filter(
    (i) => i.category === 'cash_old' || i.category === 'upi_old'
  );
  const upiTodayItems = paymentItems.filter((i) => i.category === 'upi_today');
  const cashItems = paymentItems.filter((i) => i.mode === 'cash');
  const totalReceivedItems = [...paymentItems];
  const netTodayItems = [
    ...paymentItems,
    ...refundItems.map((r) => ({ ...r, amount: -r.amount })),
  ];

  const categories: Record<CollectionCategory, CollectionCategorySummary> = {
    today_total: buildSummary(
      'today_total',
      "Today's Total Received",
      'All cash and UPI collections received today',
      totalReceivedItems
    ),
    cash_today_bills: buildSummary(
      'cash_today_bills',
      "Cash from Today's Bills",
      'Cash collected against bills issued today',
      cashTodayItems
    ),
    old_dues: buildSummary(
      'old_dues',
      'Received Against Old Dues',
      'Cash and UPI received from previous balances and past bills',
      oldDuesItems
    ),
    upi_received: buildSummary(
      'upi_received',
      'UPI Received',
      "UPI collected against bills issued today",
      upiTodayItems
    ),
    customer_refunds: buildSummary(
      'customer_refunds',
      'Customer Refunds',
      'Refunds issued to customers today',
      refundItems,
      refundItems.reduce((acc, r) => acc + r.amount, 0)
    ),
    total_cash: buildSummary(
      'total_cash',
      'Total Cash Received',
      "Combined cash from today's bills and past balances",
      cashItems
    ),
    net_today: buildSummary(
      'net_today',
      'Net Today',
      'Total collections received minus customer refunds',
      netTodayItems
    ),
  };

  return {
    summaryDate,
    categories,
    allItems: [...paymentItems, ...refundItems],
  };
}

/**
 * Fetches all transaction records for the given summaryDate and categorizes them into
 * the 7 drill-down collection categories, reconciling 100% with dashboard numbers.
 */
export async function getCollectionsDrilldownData(
  summaryDate: string
): Promise<CollectionsDrilldownData> {
  const [paymentsRes, refundsRes] = await Promise.all([
    fetchAllPages<RawPaymentRow>((from, to) =>
      supabase
        .from('customer_payments')
        .select(
          `
          id,
          customer_id,
          customer_name_snapshot,
          payment_origin,
          amount,
          mode,
          payment_date,
          note,
          status,
          created_at,
          customer_payment_allocations(
            id,
            amount,
            status,
            refund_id,
            opening_balance_id,
            bill_id,
            bills(id, bill_no, bill_date, status)
          )
        `
        )
        .eq('payment_date', summaryDate)
        .eq('status', 'active')
        .order('created_at', { ascending: false })
        .range(from, to)
    ),
    fetchAllPages<RawRefundRow>((from, to) =>
      supabase
        .from('customer_refunds')
        .select(
          `
          id,
          bill_id,
          customer_id,
          customer_name_snapshot,
          amount,
          mode,
          refund_date,
          note,
          created_at,
          bills(bill_no, bill_date)
        `
        )
        .eq('refund_date', summaryDate)
        .order('created_at', { ascending: false })
        .range(from, to)
    ),
  ]);

  if (paymentsRes.error) {
    throw new Error(`Failed to load payment records: ${paymentsRes.error.message}`);
  }
  if (refundsRes.error) {
    throw new Error(`Failed to load refund records: ${refundsRes.error.message}`);
  }

  const payments = (paymentsRes.data ?? []) as unknown as RawPaymentRow[];
  const refunds = (refundsRes.data ?? []) as unknown as RawRefundRow[];

  return buildCollectionsDrilldownData(payments, refunds, summaryDate);
}
