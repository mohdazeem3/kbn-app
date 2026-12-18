import { supabase } from '@/lib/supabase';
import { appCache, TTL, invalidateOnStockDelivery } from './cache';
import {
  calculateUnitLineTotal,
  getTrayWeightKg,
  normalizeInventoryUnit,
  TRAY_WEIGHT_KG,
} from './unitHelpers';
import type {
  AvailableStockBatch,
  DeliveryBalance,
  DeliveryBatchDetail,
  DeliveryDetailWithBatches,
  EditStockDeliveryInput,
  EditStockDeliveryResult,
  ReceiveStockDeliveryInput,
  StockBatchView,
} from '@/types/database';

interface RawBatchJoinRow {
  id: string;
  delivery_id: string;
  line_no: number;
  fruit_id: string;
  variety_id: string;
  unit?: string | null;
  kg_per_tray?: number | null;
  boxes_received: number;
  boxes_remaining: number;
  purchase_rate: number;
  purchase_amount: number | null;
  fruits: { name: string } | { name: string }[] | null;
  fruit_varieties: { name: string } | { name: string }[] | null;
}

interface PostgrestErrorLike {
  code?: string;
  message?: string;
  details?: string | null;
  hint?: string | null;
}

function formatInventoryError(error: PostgrestErrorLike | null, fallback: string): Error {
  if (!error) return new Error(fallback);

  const code = error.code ?? '';
  const msg = error.message ?? '';

  // 1. PL/pgSQL business logic exceptions (RAISE EXCEPTION has code P0001) -> always show actual actionable message!
  if (code === 'P0001' && msg) {
    return new Error(msg);
  }

  // 2. Permission denied
  if (code === '42501') {
    return new Error('You do not have permission to perform this action. Please sign in again.');
  }

  // 3. Genuine PostgREST schema cache missing function/table
  if (
    code === 'PGRST202' ||
    code === 'PGRST205' ||
    msg.toLowerCase().includes('schema cache')
  ) {
    return new Error(
      `Database function or table is not ready in API schema cache (${msg || code}). Please reload schema cache or apply migrations.`
    );
  }

  // 4. Missing table or column errors
  if (code === '42P01' || code === '42703') {
    return new Error(`Database schema error: ${msg || fallback}`);
  }

  // 5. Undefined function error (display actual message, e.g. function signature mismatch)
  if (code === '42883') {
    return new Error(`Database function error: ${msg || fallback}`);
  }

  return new Error(msg || fallback);
}

/**
 * Returns the calendar date as YYYY-MM-DD in the shop timezone (Asia/Kolkata)
 * so default form dates always match public.shop_today() regardless of client OS timezone.
 */
export function getLocalIsoDate(date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);

  const year = parts.find((p) => p.type === 'year')?.value;
  const month = parts.find((p) => p.type === 'month')?.value;
  const day = parts.find((p) => p.type === 'day')?.value;

  if (year && month && day) {
    return `${year}-${month}-${day}`;
  }

  const fallbackYear = date.getFullYear();
  const fallbackMonth = String(date.getMonth() + 1).padStart(2, '0');
  const fallbackDay = String(date.getDate()).padStart(2, '0');
  return `${fallbackYear}-${fallbackMonth}-${fallbackDay}`;
}

export function formatDisplayDate(isoDate: string): string {
  const parts = isoDate.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return isoDate;
  const local = new Date(parts[0], parts[1] - 1, parts[2]);
  return local.toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

/**
 * Formats a date string (YYYY-MM-DD or ISO) into DD/MM/YY with leading zeros.
 * Example: 2026-01-01 -> 01/01/26
 */
export function formatBatchDate(rawDate?: string | null): string {
  if (!rawDate) return '00/00/00';
  const trimmed = rawDate.trim();
  const match = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/.exec(trimmed);
  if (match) {
    const year = match[1].slice(-2);
    const month = match[2].padStart(2, '0');
    const day = match[3].padStart(2, '0');
    return `${day}/${month}/${year}`;
  }
  const d = new Date(trimmed);
  if (!Number.isNaN(d.getTime())) {
    const day = String(d.getDate()).padStart(2, '0');
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const year = String(d.getFullYear()).slice(-2);
    return `${day}/${month}/${year}`;
  }
  return '00/00/00';
}

export interface BatchDisplaySource {
  supplier_name?: string | null;
  supplierName?: string | null;
  variety_name?: string | null;
  varietyName?: string | null;
  variety_name_snapshot?: string | null;
  fruit_name?: string | null;
  fruitName?: string | null;
  fruit_name_snapshot?: string | null;
  received_date?: string | null;
  receivedDate?: string | null;
  delivery_no?: string | null;
  deliveryNo?: string | null;
  fallbackDeliveryNo?: string | null;
}

/**
 * Formats a stock batch into the standardized display name:
 * SUPPLIER NAME – FULL VARIETY NAME – DD/MM/YY
 *
 * Examples:
 * - WASSEM ANAR – SS TRAY – 01/01/26
 * - RAHIM TRADERS – APPLE AB – 05/02/26
 * - KUMAR & CO – ROYAL – 29/11/26
 */
export function formatBatchDisplayName(batch?: BatchDisplaySource | null): string {
  if (!batch) return 'UNKNOWN SUPPLIER – GENERAL – 00/00/00';

  const supplierRaw = (batch.supplier_name ?? batch.supplierName ?? '').trim();
  const supplier = supplierRaw || 'UNKNOWN SUPPLIER';

  const varietyRaw = (
    batch.variety_name ??
    batch.varietyName ??
    batch.variety_name_snapshot ??
    batch.fruit_name ??
    batch.fruitName ??
    batch.fruit_name_snapshot ??
    ''
  ).trim();
  const variety = varietyRaw || 'GENERAL';

  const dateRaw = batch.received_date ?? batch.receivedDate ?? '';
  const dateFormatted = formatBatchDate(dateRaw);

  return `${supplier.toUpperCase()} – ${variety.toUpperCase()} – ${dateFormatted}`;
}

export function generateIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/**
 * Atomically creates one delivery, one stock batch per variety line, and optional
 * Cash / UPI / split immediate supplier payment via receive_stock_delivery RPC.
 */
export async function receiveStockDelivery(input: ReceiveStockDeliveryInput): Promise<string> {
  if (!input.supplier_id) throw new Error('Please select a supplier for this delivery.');
  if (!input.received_date) throw new Error('Please choose the received date.');
  if (!input.items.length) throw new Error('Add at least one variety line to this delivery.');

  let computedTotal = 0;
  const payloadItems = input.items.map((item, idx) => {
    const unit = normalizeInventoryUnit(item.unit);
    const unitLabel = unit === 'tray' ? 'Trays' : 'Boxes';
    if (!item.fruit_id) {
      throw new Error(`Select a fruit category on line ${idx + 1}.`);
    }
    if (!item.variety_id) {
      throw new Error(`Select a variety on line ${idx + 1}.`);
    }
    if (!Number.isInteger(item.boxes) || item.boxes <= 0) {
      throw new Error(`${unitLabel} on line ${idx + 1} must be a whole number greater than zero.`);
    }
    if (!Number.isFinite(item.purchase_rate) || item.purchase_rate <= 0) {
      throw new Error(`Purchase rate on line ${idx + 1} must be greater than zero.`);
    }
    const rate = Math.round(item.purchase_rate * 100) / 100;
    let kgPerTray: number | null = null;
    if (unit === 'tray') {
      const resolvedKg = item.kg_per_tray ?? TRAY_WEIGHT_KG;
      if (!Number.isInteger(resolvedKg) || resolvedKg < 1 || resolvedKg > 500) {
        throw new Error(`Kg per tray on line ${idx + 1} must be a whole number between 1 and 500.`);
      }
      kgPerTray = resolvedKg;
    }
    computedTotal += calculateUnitLineTotal(item.boxes, rate, unit, kgPerTray);
    return {
      fruit_id: item.fruit_id,
      variety_id: item.variety_id,
      boxes: item.boxes,
      purchase_rate: rate,
      unit,
      kg_per_tray: kgPerTray,
    };
  });

  const paidCash = Math.round(Math.max(0, input.paid_cash) * 100) / 100;
  const paidUpi = Math.round(Math.max(0, input.paid_upi) * 100) / 100;
  const roundedTotal = Math.round(computedTotal * 100) / 100;

  if (paidCash < 0 || paidUpi < 0) {
    throw new Error('Paid amounts cannot be negative.');
  }
  if (Math.round((paidCash + paidUpi) * 100) > Math.round(roundedTotal * 100)) {
    throw new Error(
      `Immediate payment (₹${(paidCash + paidUpi).toLocaleString('en-IN')}) cannot exceed delivery total (₹${roundedTotal.toLocaleString('en-IN')}).`
    );
  }

  const { data, error } = await supabase.rpc('receive_stock_delivery', {
    p_supplier_id: input.supplier_id,
    p_fruit_id: input.fruit_id ?? null,
    p_received_date: input.received_date,
    p_items: payloadItems,
    p_note: input.note?.trim() || null,
    p_paid_cash: paidCash,
    p_paid_upi: paidUpi,
    p_payment_note: input.payment_note?.trim() || null,
    p_idempotency_key: input.idempotency_key,
  });

  if (error) {
    throw formatInventoryError(error, 'Could not save stock delivery. Please try again.');
  }

  invalidateOnStockDelivery(input.supplier_id);
  return data as string;
}

/**
 * Loads active delivery stock batches enriched with delivery-level payment status
 * by joining available_stock_batches and delivery_balances views.
 * Supports viewing historical stock as of any past date.
 */
export async function listStockBatches(options?: {
  forceRefresh?: boolean;
  asOfDate?: string | null;
}): Promise<StockBatchView[]> {
  const todayYmd = getLocalIsoDate();
  const asOf = options?.asOfDate?.trim() || null;
  const isHistorical = Boolean(asOf && asOf < todayYmd);

  if (isHistorical && asOf) {
    return listHistoricalStockBatches(asOf, options);
  }

  return appCache.fetch(
    'stock_batches',
    async () => {
      const [batchesRes, deliveriesRes] = await Promise.all([
        supabase
          .from('available_stock_batches')
          .select(
            'batch_id, delivery_id, delivery_no, received_date, line_no, fruit_id, fruit_name, variety_id, variety_name, default_sell_rate, supplier_id, supplier_name, supplier_active, boxes_received, boxes_remaining, boxes_sold, purchase_rate, purchase_amount, remaining_stock_value, delivery_note, created_at, unit, kg_per_tray, received_kg, remaining_kg'
          )
          .order('received_date', { ascending: false })
          .order('created_at', { ascending: false })
          .order('line_no', { ascending: true }),
        supabase
          .from('delivery_balances')
          .select(
            'delivery_id, delivery_no, supplier_id, supplier_name, supplier_active, fruit_id, fruit_name, received_date, boxes_received, boxes_remaining, trays_received, trays_remaining, received_tray_kg, remaining_tray_kg, purchase_amount, amount_paid, outstanding_amount, payment_status, status, cancelled_at, cancel_reason, note, created_at'
          )
          .eq('status', 'active'),
      ]);

      if (batchesRes.error) {
        throw formatInventoryError(batchesRes.error, 'Could not load stock batches.');
      }
      if (deliveriesRes.error) {
        throw formatInventoryError(deliveriesRes.error, 'Could not load delivery payment statuses.');
      }

      const deliveryMap = new Map<string, DeliveryBalance>();
      for (const d of (deliveriesRes.data ?? []) as DeliveryBalance[]) {
        deliveryMap.set(d.delivery_id, d);
      }

      return ((batchesRes.data ?? []) as AvailableStockBatch[]).map((batch) => {
        const del = deliveryMap.get(batch.delivery_id);
        const unit = normalizeInventoryUnit(batch.unit);
        const boxesReceived = Number(batch.boxes_received);
        const boxesRemaining = Number(batch.boxes_remaining);
        const kgPerTray = unit === 'tray' ? (batch.kg_per_tray != null ? Number(batch.kg_per_tray) : TRAY_WEIGHT_KG) : null;
        return {
          ...batch,
          unit,
          kg_per_tray: kgPerTray,
          received_kg: unit === 'tray' ? Number(batch.received_kg ?? getTrayWeightKg(boxesReceived, unit, kgPerTray)) : null,
          remaining_kg: unit === 'tray' ? Number(batch.remaining_kg ?? getTrayWeightKg(boxesRemaining, unit, kgPerTray)) : null,
          batch_display_name: formatBatchDisplayName(batch),
          boxes_received: boxesReceived,
          boxes_remaining: boxesRemaining,
          boxes_sold: Number(batch.boxes_sold),
          purchase_rate: Number(batch.purchase_rate),
          purchase_amount: Number(batch.purchase_amount),
          remaining_stock_value: Number(batch.remaining_stock_value),
          delivery_payment_status: del?.payment_status ?? 'unpaid',
          delivery_purchase_amount: Number(del?.purchase_amount ?? batch.purchase_amount),
          delivery_amount_paid: Number(del?.amount_paid ?? 0),
          delivery_outstanding_amount: Number(del?.outstanding_amount ?? batch.purchase_amount),
        };
      });
    },
    { ttlMs: TTL.STOCK, tags: ['stock'], forceRefresh: options?.forceRefresh }
  );
}

interface HistoricalBillItemRow {
  id: string;
  bill_id: string;
  boxes: number;
  bills:
    | {
        id: string;
        bill_date: string;
        status: string;
      }
    | {
        id: string;
        bill_date: string;
        status: string;
      }[]
    | null;
  bill_item_batch_allocations: {
    id: string;
    batch_id: string;
    boxes: number;
  }[];
}

interface HistoricalReturnItemRow {
  id: string;
  batch_id: string;
  boxes: number;
  bill_returns:
    | {
        id: string;
        return_date: string;
      }
    | {
        id: string;
        return_date: string;
      }[]
    | null;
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

/**
 * Calculates historical stock position as of any given past date:
 * - Includes only deliveries received on or before asOfDate
 * - Includes only sales from active bills on or before asOfDate
 * - Restores customer returns occurring on or before asOfDate
 * - Accurately reconstructs historical remaining boxes and stock values
 * - Handles pagination beyond Supabase 1,000-row limit
 */
export async function listHistoricalStockBatches(
  asOfDate: string,
  options?: { forceRefresh?: boolean }
): Promise<StockBatchView[]> {
  const cacheKey = `stock_batches:historical:${asOfDate}`;
  return appCache.fetch(
    cacheKey,
    async () => {
      // 1. Fetch batches and delivery balances received on or before asOfDate
      // 2. Fetch bill_items with active bills on or before asOfDate
      // 3. Fetch bill_return_items with returns on or before asOfDate
      const [batchesRes, deliveriesRes, allocRes, returnsRes] = await Promise.all([
        fetchAllPages<AvailableStockBatch>((from, to) =>
          supabase
            .from('available_stock_batches')
            .select(
              'batch_id, delivery_id, delivery_no, received_date, line_no, fruit_id, fruit_name, variety_id, variety_name, default_sell_rate, supplier_id, supplier_name, supplier_active, boxes_received, boxes_remaining, boxes_sold, purchase_rate, purchase_amount, remaining_stock_value, delivery_note, created_at, unit, kg_per_tray, received_kg, remaining_kg'
            )
            .lte('received_date', asOfDate)
            .order('received_date', { ascending: false })
            .order('created_at', { ascending: false })
            .order('line_no', { ascending: true })
            .range(from, to)
        ),
        fetchAllPages<DeliveryBalance>((from, to) =>
          supabase
            .from('delivery_balances')
            .select(
              'delivery_id, delivery_no, supplier_id, supplier_name, supplier_active, fruit_id, fruit_name, received_date, boxes_received, boxes_remaining, trays_received, trays_remaining, received_tray_kg, remaining_tray_kg, purchase_amount, amount_paid, outstanding_amount, payment_status, status, cancelled_at, cancel_reason, note, created_at'
            )
            .eq('status', 'active')
            .lte('received_date', asOfDate)
            .range(from, to)
        ),
        fetchAllPages<HistoricalBillItemRow>((from, to) =>
          supabase
            .from('bill_items')
            .select(`
              id,
              bill_id,
              boxes,
              bills!inner(
                id,
                bill_date,
                status
              ),
              bill_item_batch_allocations!biba_item_fkey(
                id,
                batch_id,
                boxes
              )
            `)
            .lte('bills.bill_date', asOfDate)
            .eq('bills.status', 'active')
            .range(from, to)
        ),
        fetchAllPages<HistoricalReturnItemRow>((from, to) =>
          supabase
            .from('bill_return_items')
            .select(`
              id,
              batch_id,
              boxes,
              bill_returns!inner(
                id,
                return_date
              )
            `)
            .lte('bill_returns.return_date', asOfDate)
            .range(from, to)
        ),
      ]);

      if (batchesRes.error) {
        throw formatInventoryError(batchesRes.error, 'Could not load historical stock batches.');
      }
      if (deliveriesRes.error) {
        throw formatInventoryError(deliveriesRes.error, 'Could not load delivery balances.');
      }
      if (allocRes.error) {
        throw formatInventoryError(allocRes.error, 'Could not load historical sales allocations.');
      }

      // Map gross sold by batch_id
      const grossSoldMap = new Map<string, number>();
      for (const item of allocRes.data ?? []) {
        for (const alloc of item.bill_item_batch_allocations ?? []) {
          const bId = alloc.batch_id;
          const bxs = Number(alloc.boxes) || 0;
          grossSoldMap.set(bId, (grossSoldMap.get(bId) || 0) + bxs);
        }
      }

      // Map returns by batch_id
      const returnsMap = new Map<string, number>();
      if (!returnsRes.error && returnsRes.data) {
        for (const ret of returnsRes.data) {
          const bId = ret.batch_id;
          const bxs = Number(ret.boxes) || 0;
          returnsMap.set(bId, (returnsMap.get(bId) || 0) + bxs);
        }
      }

      // Map deliveries
      const deliveryMap = new Map<string, DeliveryBalance>();
      for (const d of (deliveriesRes.data ?? []) as DeliveryBalance[]) {
        deliveryMap.set(d.delivery_id, d);
      }

      // Reconstruct historical batch positions
      return ((batchesRes.data ?? []) as AvailableStockBatch[]).map((batch) => {
        const del = deliveryMap.get(batch.delivery_id);
        const unit = normalizeInventoryUnit(batch.unit);
        const boxesReceived = Number(batch.boxes_received);
        const purchaseRate = Number(batch.purchase_rate);
        const kgPerTray = unit === 'tray' ? (batch.kg_per_tray != null ? Number(batch.kg_per_tray) : TRAY_WEIGHT_KG) : null;

        const grossSold = grossSoldMap.get(batch.batch_id) || 0;
        const returned = returnsMap.get(batch.batch_id) || 0;
        const netSold = Math.max(0, grossSold - returned);
        const historicalRemaining = Math.max(0, boxesReceived - netSold);
        const historicalStockValue = calculateUnitLineTotal(historicalRemaining, purchaseRate, unit, kgPerTray);

        return {
          ...batch,
          unit,
          kg_per_tray: kgPerTray,
          received_kg: unit === 'tray' ? getTrayWeightKg(boxesReceived, unit, kgPerTray) : null,
          remaining_kg: unit === 'tray' ? getTrayWeightKg(historicalRemaining, unit, kgPerTray) : null,
          batch_display_name: formatBatchDisplayName(batch),
          boxes_received: boxesReceived,
          boxes_remaining: historicalRemaining,
          boxes_sold: netSold,
          gross_boxes_sold: grossSold,
          boxes_returned: returned,
          is_historical: true,
          as_of_date: asOfDate,
          purchase_rate: purchaseRate,
          purchase_amount: Number(batch.purchase_amount),
          remaining_stock_value: historicalStockValue,
          delivery_payment_status: del?.payment_status ?? 'unpaid',
          delivery_purchase_amount: Number(del?.purchase_amount ?? batch.purchase_amount),
          delivery_amount_paid: Number(del?.amount_paid ?? 0),
          delivery_outstanding_amount: Number(del?.outstanding_amount ?? batch.purchase_amount),
        };
      });
    },
    { ttlMs: TTL.STOCK, tags: ['stock'], forceRefresh: options?.forceRefresh }
  );
}

/**
 * Loads delivery details, all child batches, active sold counts, allocation history flags,
 * and amount paid against the delivery.
 */
export async function getDeliveryDetail(deliveryId: string): Promise<DeliveryDetailWithBatches> {
  const [deliveryRes, batchesRes] = await Promise.all([
    supabase
      .from('delivery_balances')
      .select(
        'delivery_id, delivery_no, supplier_id, supplier_name, supplier_active, fruit_id, fruit_name, received_date, boxes_received, boxes_remaining, trays_received, trays_remaining, received_tray_kg, remaining_tray_kg, purchase_amount, amount_paid, outstanding_amount, payment_status, status, cancelled_at, cancel_reason, note, created_at, fruit_ids, fruit_count'
      )
      .eq('delivery_id', deliveryId)
      .single(),
    supabase
      .from('stock_batches')
      .select('id, delivery_id, line_no, fruit_id, variety_id, unit, kg_per_tray, boxes_received, boxes_remaining, purchase_rate, purchase_amount, fruits(name), fruit_varieties(name)')
      .eq('delivery_id', deliveryId)
      .order('line_no', { ascending: true }),
  ]);

  if (deliveryRes.error) {
    throw formatInventoryError(deliveryRes.error, 'Could not load delivery balance details.');
  }
  if (batchesRes.error) {
    throw formatInventoryError(batchesRes.error, 'Could not load delivery batches.');
  }

  const rawBatches = (batchesRes.data || []) as unknown as RawBatchJoinRow[];
  const batchIds = rawBatches.map((b) => b.id);

  let allocatedBatchIds = new Set<string>();
  if (batchIds.length > 0) {
    const { data: allocations, error: allocErr } = await supabase
      .from('bill_item_batch_allocations')
      .select('batch_id')
      .in('batch_id', batchIds);

    if (allocErr) {
      throw formatInventoryError(allocErr, 'Could not check batch allocation history.');
    }
    if (allocations) {
      allocatedBatchIds = new Set(allocations.map((a: { batch_id: string }) => a.batch_id));
    }
  }

  const delivery = deliveryRes.data as DeliveryBalance;
  const batches: DeliveryBatchDetail[] = rawBatches.map((b) => {
    const boxesReceived = Number(b.boxes_received);
    const boxesRemaining = Number(b.boxes_remaining);
    const unit = normalizeInventoryUnit(b.unit);
    const rate = Number(b.purchase_rate);
    const fruitName = Array.isArray(b.fruits)
      ? b.fruits[0]?.name ?? 'Unknown Fruit'
      : b.fruits?.name ?? 'Unknown Fruit';
    const varietyName = Array.isArray(b.fruit_varieties)
      ? b.fruit_varieties[0]?.name ?? 'Unknown Variety'
      : b.fruit_varieties?.name ?? 'Unknown Variety';

    const kgPerTray = unit === 'tray' ? (b.kg_per_tray != null ? Number(b.kg_per_tray) : TRAY_WEIGHT_KG) : null;

    return {
      id: b.id,
      delivery_id: b.delivery_id,
      line_no: Number(b.line_no),
      fruit_id: b.fruit_id,
      fruit_name: fruitName,
      variety_id: b.variety_id,
      variety_name: varietyName,
      unit,
      kg_per_tray: kgPerTray,
      boxes_received: boxesReceived,
      boxes_remaining: boxesRemaining,
      boxes_sold: Math.max(0, boxesReceived - boxesRemaining),
      purchase_rate: rate,
      purchase_amount: Number(b.purchase_amount ?? calculateUnitLineTotal(boxesReceived, rate, unit, kgPerTray)),
      has_allocations: allocatedBatchIds.has(b.id),
    };
  });

  return {
    delivery,
    batches,
    amount_paid: Number(delivery.amount_paid ?? 0),
  };
}

/**
 * Atomically updates an existing stock delivery, adjusts/adds/removes batch lines,
 * validates historical allocation protection and supplier payment constraints,
 * and records an audit log row via edit_stock_delivery RPC.
 */
export async function editStockDelivery(
  input: EditStockDeliveryInput
): Promise<EditStockDeliveryResult> {
  if (!input.delivery_id) {
    throw new Error('Delivery ID is required.');
  }
  if (!input.correction_reason || !input.correction_reason.trim()) {
    throw new Error('Please enter a reason for this delivery correction.');
  }
  if (!input.items || input.items.length === 0) {
    throw new Error('Add at least one variety line to this delivery.');
  }

  const payloadItems = input.items.map((item, idx) => {
    const unit = normalizeInventoryUnit(item.unit);
    const unitLabel = unit === 'tray' ? 'Trays' : 'Boxes';
    if (!item.fruit_id) {
      throw new Error(`Select a fruit category on line ${idx + 1}.`);
    }
    if (!item.variety_id) {
      throw new Error(`Select a variety on line ${idx + 1}.`);
    }
    if (!Number.isInteger(item.boxes) || item.boxes <= 0) {
      throw new Error(`${unitLabel} on line ${idx + 1} must be a whole number greater than zero.`);
    }
    if (!Number.isFinite(item.purchase_rate) || item.purchase_rate <= 0) {
      throw new Error(`Purchase rate on line ${idx + 1} must be greater than zero.`);
    }

    let kgPerTray: number | null = null;
    if (unit === 'tray') {
      const resolvedKg = item.kg_per_tray ?? TRAY_WEIGHT_KG;
      if (!Number.isInteger(resolvedKg) || resolvedKg < 1 || resolvedKg > 500) {
        throw new Error(`Kg per tray on line ${idx + 1} must be a whole number between 1 and 500.`);
      }
      kgPerTray = resolvedKg;
    }

    return {
      batch_id: item.batch_id || null,
      fruit_id: item.fruit_id,
      variety_id: item.variety_id,
      unit,
      kg_per_tray: kgPerTray,
      boxes: item.boxes,
      purchase_rate: Math.round(item.purchase_rate * 100) / 100,
    };
  });

  const { data, error } = await supabase.rpc('edit_stock_delivery', {
    p_delivery_id: input.delivery_id,
    p_items: payloadItems,
    p_note: input.note?.trim() || null,
    p_correction_reason: input.correction_reason.trim(),
  });

  if (error) {
    throw formatInventoryError(error, 'Could not update stock delivery. Please check errors and try again.');
  }

  invalidateOnStockDelivery();
  return data as EditStockDeliveryResult;
}
