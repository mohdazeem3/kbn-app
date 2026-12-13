var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/services/sales.ts
var sales_exports = {};
__export(sales_exports, {
  calculateBillReturnPreview: () => calculateBillReturnPreview,
  cancelBill: () => cancelBill,
  computeCreditBillsSummary: () => computeCreditBillsSummary,
  computeSalesHistoryTotals: () => computeSalesHistoryTotals,
  createBill: () => createBill,
  filterCreditBills: () => filterCreditBills,
  filterCreditBillsByDateAndStatus: () => filterCreditBillsByDateAndStatus,
  filterSalesHistoryBills: () => filterSalesHistoryBills,
  getBillDetail: () => getBillDetail,
  getBillDisplayPaymentStatus: () => getBillDisplayPaymentStatus,
  getBillReturns: () => getBillReturns,
  getCreditBillDisplayStatus: () => getCreditBillDisplayStatus,
  getEffectiveBillTotal: () => getEffectiveBillTotal,
  listBills: () => listBills,
  listCreditBills: () => listCreditBills,
  processBillReturn: () => processBillReturn,
  resolveNewSalePaymentState: () => resolveNewSalePaymentState
});
module.exports = __toCommonJS(sales_exports);

// src/lib/supabase.ts
var import_supabase_js = require("@supabase/supabase-js");
var supabaseUrl = "https://localhost.supabase.local";
var supabaseAnonKey = "test-anon-key";
if (!supabaseUrl || !supabaseAnonKey) {
  throw new Error("Supabase configuration is missing.");
}
var supabase = (0, import_supabase_js.createClient)(supabaseUrl, supabaseAnonKey);

// src/services/cache.ts
var import_react = require("react");
var TTL = {
  MASTER_DATA: 5 * 60 * 1e3,
  // 5 minutes for fruits, varieties, suppliers, customers
  BALANCES: 30 * 1e3,
  // 30 seconds for supplier_balances, customer_balances
  STOCK: 20 * 1e3,
  // 20 seconds for stock_batches
  BILLS: 30 * 1e3,
  // 30 seconds for sales bills
  LEDGER: 30 * 1e3,
  // 30 seconds for account ledger views
  DASHBOARD: 15 * 1e3,
  // 15 seconds for dashboard summary
  EXPENSES: 30 * 1e3
  // 30 seconds for expenses
};
var DataCacheManager = class {
  cache = /* @__PURE__ */ new Map();
  inFlight = /* @__PURE__ */ new Map();
  tagIndex = /* @__PURE__ */ new Map();
  listeners = /* @__PURE__ */ new Set();
  invalidationTimestamps = /* @__PURE__ */ new Map();
  /**
   * Fetches data with in-memory caching, in-flight request deduplication,
   * and mutation race-condition protection.
   */
  async fetch(key, fetcher, options) {
    const forceRefresh = options?.forceRefresh ?? false;
    const ttlMs = options?.ttlMs ?? TTL.BALANCES;
    const tags = options?.tags ?? [];
    if (!forceRefresh) {
      const existing = this.cache.get(key);
      if (existing) {
        if (Date.now() - existing.timestamp < existing.ttlMs) {
          return existing.data;
        }
        this.cache.delete(key);
      }
      const pending = this.inFlight.get(key);
      if (pending) {
        return pending;
      }
    } else {
      this.cache.delete(key);
    }
    const requestStartedAt = Date.now();
    const requestPromise = (async () => {
      try {
        const result = await fetcher();
        const keyInvalidatedAt = this.invalidationTimestamps.get(key) ?? 0;
        const tagInvalidated = tags.some(
          (t) => (this.invalidationTimestamps.get(t) ?? 0) >= requestStartedAt
        );
        if (keyInvalidatedAt < requestStartedAt && !tagInvalidated) {
          this.set(key, result, { ttlMs, tags });
        }
        return result;
      } finally {
        this.inFlight.delete(key);
      }
    })();
    this.inFlight.set(key, requestPromise);
    return requestPromise;
  }
  /**
   * Directly sets a value into cache.
   */
  set(key, data, options) {
    const ttlMs = options?.ttlMs ?? TTL.BALANCES;
    const tags = options?.tags ?? [];
    this.cache.set(key, {
      data,
      timestamp: Date.now(),
      ttlMs,
      tags
    });
    for (const tag of tags) {
      let keys = this.tagIndex.get(tag);
      if (!keys) {
        keys = /* @__PURE__ */ new Set();
        this.tagIndex.set(tag, keys);
      }
      keys.add(key);
    }
  }
  /**
   * Synchronously peek at existing cached data if valid.
   */
  get(key) {
    const existing = this.cache.get(key);
    if (existing && Date.now() - existing.timestamp < existing.ttlMs) {
      return existing.data;
    }
    return null;
  }
  /**
   * Invalidate specific tags and notify all registered listeners.
   */
  invalidateTags(tags) {
    const tagList = Array.isArray(tags) ? tags : [tags];
    const affectedKeys = /* @__PURE__ */ new Set();
    const now = Date.now();
    for (const tag of tagList) {
      this.invalidationTimestamps.set(tag, now);
      const keys = this.tagIndex.get(tag);
      if (keys) {
        for (const k of keys) {
          affectedKeys.add(k);
          this.cache.delete(k);
          this.invalidationTimestamps.set(k, now);
        }
        this.tagIndex.delete(tag);
      }
    }
    for (const k of affectedKeys) {
      this.inFlight.delete(k);
    }
    if (tagList.length > 0) {
      for (const listener of this.listeners) {
        try {
          listener(tagList);
        } catch (e) {
          console.error("Error in cache listener:", e);
        }
      }
    }
  }
  /**
   * Invalidate a single key directly.
   */
  invalidateKey(key) {
    this.invalidationTimestamps.set(key, Date.now());
    this.cache.delete(key);
    this.inFlight.delete(key);
  }
  /**
   * Clear everything in cache.
   */
  clear() {
    const now = Date.now();
    for (const tag of this.tagIndex.keys()) {
      this.invalidationTimestamps.set(tag, now);
    }
    for (const key of this.cache.keys()) {
      this.invalidationTimestamps.set(key, now);
    }
    this.cache.clear();
    this.inFlight.clear();
    this.tagIndex.clear();
    for (const listener of this.listeners) {
      try {
        listener(["*"]);
      } catch (e) {
        console.error("Error in cache listener:", e);
      }
    }
  }
  /**
   * Subscribe to cache invalidation events.
   */
  subscribe(listener) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
};
var appCache = new DataCacheManager();
function invalidateOnSale(customerId) {
  const tags = ["bills", "stock", "customer_balances", "dashboard", "customer_ledger"];
  if (customerId) {
    tags.push(`customer_ledger:${customerId}`);
  }
  appCache.invalidateTags(tags);
}

// src/services/unitHelpers.ts
var TRAY_WEIGHT_KG = 20;
function normalizeInventoryUnit(unit) {
  return unit?.toLowerCase() === "tray" ? "tray" : "box";
}
function calculateUnitLineTotal(quantity, rate, unit) {
  if (!Number.isFinite(quantity) || !Number.isFinite(rate) || quantity <= 0 || rate <= 0) {
    return 0;
  }
  const u = normalizeInventoryUnit(unit);
  if (u === "tray") {
    return Math.round(quantity * TRAY_WEIGHT_KG * rate * 100) / 100;
  }
  return Math.round(quantity * rate * 100) / 100;
}

// src/services/sales.ts
function formatSalesError(error, fallback) {
  if (!error) return new Error(fallback);
  const code = error.code ?? "";
  const msg = error.message ?? "";
  if (code === "PGRST202" || code === "PGRST205" || code === "42P01" || code === "42883" || code === "42703" || msg.includes("schema cache") || msg.includes("does not exist")) {
    return new Error(
      "The sales and billing database tables or RPCs are not ready yet. Apply the prepared Supabase migrations first, then tap Retry."
    );
  }
  if (code === "42501") {
    return new Error("You do not have permission to perform this action. Please sign in again.");
  }
  return new Error(msg || fallback);
}
async function createBill(input) {
  if (!input.bill_date) {
    throw new Error("Please choose the bill date.");
  }
  if (!input.items.length) {
    throw new Error("Add at least one fruit item with stock batch allocations.");
  }
  let computedSubtotal = 0;
  const payloadItems = input.items.map((item, idx) => {
    const lineNum = idx + 1;
    const unit = normalizeInventoryUnit(item.unit);
    const unitLabel = unit === "tray" ? "trays" : "boxes";
    const rateLabel = unit === "tray" ? "per kg" : "per box";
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
    const seenBatches = /* @__PURE__ */ new Set();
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
        boxes: alloc.boxes
      };
    });
    if (allocSum !== item.boxes) {
      throw new Error(`Allocated batch ${unitLabel} (${allocSum}) must equal item ${unitLabel} (${item.boxes}) on item ${lineNum}.`);
    }
    const rate = Math.round(item.sell_rate * 100) / 100;
    computedSubtotal += calculateUnitLineTotal(item.boxes, rate, unit);
    return {
      fruit_id: item.fruit_id,
      variety_id: item.variety_id,
      unit,
      boxes: item.boxes,
      sell_rate: rate,
      allocations: cleanAllocs
    };
  });
  const paidCash = Math.round(Math.max(0, input.paid_cash) * 100) / 100;
  const paidUpi = Math.round(Math.max(0, input.paid_upi) * 100) / 100;
  const subtotal = Math.round(computedSubtotal * 100) / 100;
  const discount = Math.round(Math.max(0, input.discount ?? 0) * 100) / 100;
  if (discount > subtotal) {
    throw new Error(
      `Discount (\u20B9${discount.toLocaleString("en-IN")}) cannot exceed subtotal (\u20B9${subtotal.toLocaleString("en-IN")}).`
    );
  }
  const finalTotal = Math.round((subtotal - discount) * 100) / 100;
  const totalPaid = Math.round((paidCash + paidUpi) * 100) / 100;
  if (Math.round(totalPaid * 100) > Math.round(finalTotal * 100)) {
    throw new Error(
      `Total payment (\u20B9${totalPaid.toLocaleString("en-IN")}) cannot exceed final bill total (\u20B9${finalTotal.toLocaleString("en-IN")}).`
    );
  }
  if (input.customer_id === null && Math.round(totalPaid * 100) !== Math.round(finalTotal * 100)) {
    throw new Error(
      `Cash Customer sales must be paid in full (\u20B9${finalTotal.toLocaleString("en-IN")}). Choose a registered customer for credit.`
    );
  }
  const { data: billId, error } = await supabase.rpc("create_bill", {
    p_customer_id: input.customer_id,
    p_bill_date: input.bill_date,
    p_items: payloadItems,
    p_paid_cash: paidCash,
    p_paid_upi: paidUpi,
    p_note: input.note?.trim() || null,
    p_idempotency_key: input.idempotency_key,
    p_discount: discount
  });
  if (error) {
    throw formatSalesError(error, "Could not save bill. Please try again.");
  }
  const createdId = billId;
  const { data: billRow, error: fetchError } = await supabase.from("bill_balances").select(
    "bill_id, bill_no, customer_id, is_cash_customer, customer_name_snapshot, bill_date, subtotal, discount, final_total, amount_paid, outstanding_amount, payment_status, status, cancelled_at, cancel_reason, note, created_at"
  ).eq("bill_id", createdId).single();
  if (fetchError || !billRow) {
    invalidateOnSale(input.customer_id);
    return {
      bill_id: createdId,
      bill_no: "Saved",
      customer_id: input.customer_id,
      is_cash_customer: input.customer_id === null,
      customer_name_snapshot: input.customer_id === null ? "Cash Customer" : "Customer",
      bill_date: input.bill_date,
      subtotal,
      discount,
      final_total: finalTotal,
      amount_paid: totalPaid,
      outstanding_amount: Math.round((finalTotal - totalPaid) * 100) / 100,
      payment_status: totalPaid >= finalTotal ? "paid" : totalPaid === 0 ? "unpaid" : "partial",
      status: "active",
      cancelled_at: null,
      cancel_reason: null,
      note: input.note?.trim() || null,
      created_at: (/* @__PURE__ */ new Date()).toISOString()
    };
  }
  invalidateOnSale(input.customer_id);
  return normalizeBillBalance(billRow);
}
function normalizeBillBalance(row) {
  const subtotal = Number(row.subtotal);
  const discount = row.discount != null ? Number(row.discount) : 0;
  const finalTotal = row.final_total != null ? Number(row.final_total) : Math.max(0, subtotal - discount);
  const totalReturned = row.total_returned != null ? Number(row.total_returned) : 0;
  const netSubtotal = row.net_subtotal != null ? Number(row.net_subtotal) : Math.max(0, Math.round((finalTotal - totalReturned) * 100) / 100);
  return {
    ...row,
    subtotal,
    discount,
    final_total: finalTotal,
    total_returned: totalReturned,
    net_subtotal: netSubtotal,
    amount_paid: Number(row.amount_paid),
    settlement_discount: row.settlement_discount != null ? Number(row.settlement_discount) : 0,
    outstanding_amount: Number(row.outstanding_amount)
  };
}
async function fetchAllSalesPages(queryFn) {
  const pageSize = 1e3;
  let all = [];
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
function parseNonNegativeSaleMoney(raw) {
  const trimmed = raw.trim();
  if (!trimmed) return 0;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0) return NaN;
  return Math.round(num * 100) / 100;
}
function resolveNewSalePaymentState(input) {
  const safeFinalTotal = Math.max(0, Math.round(input.finalTotal * 100) / 100);
  const safeOpeningBalance = Math.round((input.openingBalance ?? 0) * 100) / 100;
  const isAutoWalkInCash = input.buyerKind === "cash_customer" && input.paymentChoice === "cash";
  const resolvedCashInput = isAutoWalkInCash ? safeFinalTotal > 0 ? String(safeFinalTotal) : "" : input.paidCashInput;
  const resolvedUpiInput = isAutoWalkInCash ? "" : input.paidUpiInput;
  const cashNum = isAutoWalkInCash ? safeFinalTotal : parseNonNegativeSaleMoney(resolvedCashInput);
  const upiNum = isAutoWalkInCash ? 0 : parseNonNegativeSaleMoney(resolvedUpiInput);
  const paymentNumbersValid = !Number.isNaN(cashNum) && !Number.isNaN(upiNum);
  const totalPaid = paymentNumbersValid ? Math.round((cashNum + upiNum) * 100) / 100 : 0;
  const closingBalance = input.buyerKind === "cash_customer" ? 0 : Math.round((safeOpeningBalance + safeFinalTotal - totalPaid) * 100) / 100;
  const creditAmount = Math.round((safeFinalTotal - totalPaid) * 100) / 100;
  const isOverpaid = paymentNumbersValid && Math.round(totalPaid * 100) > Math.round(safeFinalTotal * 100);
  const isCashCustomerWithCredit = input.buyerKind === "cash_customer" && safeFinalTotal > 0 && Math.round(creditAmount * 100) > 0;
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
    isCashCustomerWithCredit
  };
}
function getEffectiveBillTotal(bill) {
  const baseTotal = bill.final_total ?? (bill.discount ? bill.subtotal - bill.discount : bill.subtotal);
  if (bill.net_subtotal != null) return Number(bill.net_subtotal);
  if (bill.total_returned != null && bill.total_returned > 0) {
    return Math.max(0, Math.round((baseTotal - Number(bill.total_returned)) * 100) / 100);
  }
  return baseTotal;
}
function filterCreditBills(bills, billSalePaidByBillId) {
  return bills.filter((bill) => {
    if (bill.status !== "active") return false;
    if (bill.is_cash_customer) return false;
    const finalAtIssue = bill.final_total ?? (bill.discount ? bill.subtotal - bill.discount : bill.subtotal);
    const paidAtIssue = billSalePaidByBillId.get(bill.bill_id) ?? 0;
    return Math.round((finalAtIssue - paidAtIssue) * 100) > 0;
  });
}
function getBillDisplayPaymentStatus(bill) {
  if (bill.status === "cancelled") return "cancelled";
  return Math.round((Number(bill.outstanding_amount) || 0) * 100) > 0 ? "unpaid" : "paid";
}
function getCreditBillDisplayStatus(bill) {
  return getBillDisplayPaymentStatus(bill);
}
function filterSalesHistoryBills(bills, options) {
  const q = (options.query ?? "").trim().toLowerCase();
  return bills.filter((b) => {
    if (options.statusFilter !== "all" && b.status !== options.statusFilter) return false;
    if (options.paymentFilter !== "all") {
      if (getBillDisplayPaymentStatus(b) !== options.paymentFilter) return false;
    }
    if (options.customerFilter === "cash_customer" && !b.is_cash_customer) return false;
    if (options.customerFilter !== "all" && options.customerFilter !== "cash_customer" && b.customer_id !== options.customerFilter) {
      return false;
    }
    if (options.dateFrom && b.bill_date < options.dateFrom) return false;
    if (options.dateTo && b.bill_date > options.dateTo) return false;
    if (!q) return true;
    return b.bill_no.toLowerCase().includes(q) || b.customer_name_snapshot.toLowerCase().includes(q) || (b.note ?? "").toLowerCase().includes(q);
  });
}
function computeSalesHistoryTotals(bills) {
  let activeSales = 0;
  let activePaid = 0;
  let activeOutstanding = 0;
  for (const b of bills) {
    if (b.status !== "active") continue;
    const finalAmt = b.final_total ?? (b.discount ? b.subtotal - b.discount : b.subtotal);
    activeSales += finalAmt;
    activePaid += b.amount_paid;
    activeOutstanding += b.outstanding_amount;
  }
  return {
    activeSales: Math.round(activeSales * 100) / 100,
    activePaid: Math.round(activePaid * 100) / 100,
    activeOutstanding: Math.round(activeOutstanding * 100) / 100
  };
}
function filterCreditBillsByDateAndStatus(creditBills, options) {
  const q = (options.query ?? "").trim().toLowerCase();
  return creditBills.filter((bill) => {
    if (bill.status !== "active") return false;
    if (options.dateMode === "single" && options.selectedDate) {
      if (bill.bill_date !== options.selectedDate) return false;
    } else if (options.dateMode === "range") {
      if (options.dateFrom && bill.bill_date < options.dateFrom) return false;
      if (options.dateTo && bill.bill_date > options.dateTo) return false;
    }
    if (options.statusFilter !== "all") {
      if (getCreditBillDisplayStatus(bill) !== options.statusFilter) return false;
    }
    if (!q) return true;
    return bill.bill_no.toLowerCase().includes(q) || bill.customer_name_snapshot.toLowerCase().includes(q) || (bill.note ?? "").toLowerCase().includes(q);
  });
}
function computeCreditBillsSummary(bills) {
  let totalBillValuePaise = 0;
  let totalReceivedPaise = 0;
  let totalOutstandingPaise = 0;
  for (const bill of bills) {
    if (bill.status !== "active") continue;
    totalBillValuePaise += Math.round(getEffectiveBillTotal(bill) * 100);
    totalReceivedPaise += Math.round(bill.amount_paid * 100);
    totalOutstandingPaise += Math.round(bill.outstanding_amount * 100);
  }
  return {
    totalBills: bills.length,
    totalBillValue: totalBillValuePaise / 100,
    totalReceived: totalReceivedPaise / 100,
    totalOutstanding: totalOutstandingPaise / 100
  };
}
async function listCreditBills(options) {
  return appCache.fetch(
    "bills:credit",
    async () => {
      const [billsRes, saleAllocRes] = await Promise.all([
        fetchAllSalesPages(
          (from, to) => supabase.from("bill_balances").select(
            "bill_id, bill_no, customer_id, is_cash_customer, customer_name_snapshot, bill_date, subtotal, discount, final_total, total_returned, net_subtotal, amount_paid, outstanding_amount, payment_status, status, cancelled_at, cancel_reason, note, created_at"
          ).eq("status", "active").eq("is_cash_customer", false).order("bill_date", { ascending: false }).order("created_at", { ascending: false }).range(from, to)
        ),
        fetchAllSalesPages(
          (from, to) => supabase.from("customer_payment_allocations").select("bill_id, amount, customer_payments!inner(payment_origin, status)").not("bill_id", "is", null).in("status", ["active", "refunded"]).eq("customer_payments.payment_origin", "bill_sale").eq("customer_payments.status", "active").range(from, to)
        )
      ]);
      if (billsRes.error) {
        throw formatSalesError(billsRes.error, "Could not load credit bills.");
      }
      if (saleAllocRes.error) {
        throw formatSalesError(saleAllocRes.error, "Could not load credit bill payment history.");
      }
      const billSalePaidByBillId = /* @__PURE__ */ new Map();
      for (const row of saleAllocRes.data ?? []) {
        if (!row.bill_id) continue;
        const amt = Number(row.amount) || 0;
        const prev = billSalePaidByBillId.get(row.bill_id) ?? 0;
        billSalePaidByBillId.set(row.bill_id, Math.round((prev + amt) * 100) / 100);
      }
      const normalizedBills = (billsRes.data ?? []).map(normalizeBillBalance);
      return filterCreditBills(normalizedBills, billSalePaidByBillId);
    },
    { ttlMs: TTL.BILLS, tags: ["bills"], forceRefresh: options?.forceRefresh }
  );
}
async function listBills(options) {
  const cacheKey = options?.limit ? `bills:limit:${options.limit}` : "bills:all";
  return appCache.fetch(
    cacheKey,
    async () => {
      let query = supabase.from("bill_balances").select(
        "bill_id, bill_no, customer_id, is_cash_customer, customer_name_snapshot, bill_date, subtotal, discount, final_total, amount_paid, outstanding_amount, payment_status, status, cancelled_at, cancel_reason, note, created_at"
      ).order("bill_date", { ascending: false }).order("created_at", { ascending: false });
      if (options?.limit) {
        query = query.limit(options.limit);
      }
      const { data, error } = await query;
      if (error) {
        throw formatSalesError(error, "Could not load sales history.");
      }
      return (data ?? []).map(normalizeBillBalance);
    },
    { ttlMs: TTL.BILLS, tags: ["bills"], forceRefresh: options?.forceRefresh }
  );
}
function unwrapSingle(value) {
  if (!value) return null;
  return Array.isArray(value) ? value[0] ?? null : value;
}
async function getBillReturns(billId) {
  try {
    const { data, error } = await supabase.from("bill_returns").select(
      "id, bill_id, return_no, customer_id, customer_name_snapshot, return_date, total_boxes, total_trays, total_amount, refund_amount, refund_mode, refund_id, reason, created_at, bill_return_items(id, return_id, bill_item_id, batch_id, fruit_id, variety_id, fruit_name_snapshot, variety_name_snapshot, unit, kg_per_tray, boxes, sell_rate, line_total, created_at)"
    ).eq("bill_id", billId).order("created_at", { ascending: false });
    if (error || !data) return [];
    return data.map((r) => ({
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
          kg_per_tray: unit === "tray" ? i.kg_per_tray ?? 20 : null,
          boxes: Number(i.boxes),
          sell_rate: Number(i.sell_rate),
          line_total: Number(i.line_total)
        };
      })
    }));
  } catch {
    return [];
  }
}
async function processBillReturn(input) {
  const { data, error } = await supabase.rpc("process_bill_return", {
    p_bill_id: input.bill_id,
    p_items: input.items,
    p_refund_mode: input.refund_mode,
    p_refund_date: input.refund_date || null,
    p_reason: input.reason?.trim() || null,
    p_idempotency_key: input.idempotency_key || null
  });
  if (error) {
    throw formatSalesError(error, "Could not process bill return.");
  }
  invalidateOnSale();
  return data;
}
async function getBillDetail(billId) {
  const [billRes, itemsRes, payRes, refundRes, returns, discRes] = await Promise.all([
    supabase.from("bill_balances").select(
      "bill_id, bill_no, customer_id, is_cash_customer, customer_name_snapshot, bill_date, subtotal, discount, final_total, amount_paid, outstanding_amount, payment_status, status, cancelled_at, cancel_reason, note, created_at"
    ).eq("bill_id", billId).single(),
    supabase.from("bill_items").select(
      "id, bill_id, line_no, fruit_id, variety_id, fruit_name_snapshot, variety_name_snapshot, unit, kg_per_tray, boxes, sell_rate, line_total, bill_item_batch_allocations(id, bill_item_id, batch_id, boxes, stock_batches(purchase_rate, stock_deliveries(delivery_no, received_date, suppliers(name))))"
    ).eq("bill_id", billId).order("line_no", { ascending: true }),
    supabase.from("customer_payment_allocations").select(
      "id, customer_payment_id, amount, status, refund_id, reversed_at, reversal_reason, customer_payments(payment_origin, mode, payment_date, note, status)"
    ).eq("bill_id", billId).order("created_at", { ascending: true }),
    supabase.from("customer_refunds").select("id, bill_id, customer_id, customer_name_snapshot, amount, mode, refund_date, note, created_at").eq("bill_id", billId).maybeSingle(),
    getBillReturns(billId),
    supabase.from("customer_payment_discount_allocations").select(
      "id, customer_payment_discount_id, amount, status, return_id, reversed_at, reversal_reason, customer_payment_discounts(customer_payment_id, discount_date, note, status)"
    ).eq("bill_id", billId).order("created_at", { ascending: true })
  ]);
  if (billRes.error) throw formatSalesError(billRes.error, "Could not load bill summary.");
  if (itemsRes.error) throw formatSalesError(itemsRes.error, "Could not load bill items.");
  if (payRes.error) throw formatSalesError(payRes.error, "Could not load bill payment allocations.");
  if (refundRes.error) throw formatSalesError(refundRes.error, "Could not load bill refund record.");
  if (discRes.error) {
    console.warn("Bill settlement discounts not available (migration 016 pending):", discRes.error.message);
  }
  const items = (itemsRes.data ?? []).map((row) => {
    const allocations = (row.bill_item_batch_allocations ?? []).map(
      (alloc) => {
        const batch = unwrapSingle(alloc.stock_batches);
        const delivery = unwrapSingle(batch?.stock_deliveries);
        const supplier = unwrapSingle(delivery?.suppliers);
        return {
          id: alloc.id,
          bill_item_id: alloc.bill_item_id,
          batch_id: alloc.batch_id,
          boxes: Number(alloc.boxes),
          delivery_no: delivery?.delivery_no ?? "Delivery",
          received_date: delivery?.received_date ?? "",
          supplier_name: supplier?.name ?? "Supplier",
          purchase_rate: Number(batch?.purchase_rate ?? 0)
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
      kg_per_tray: unit === "tray" ? row.kg_per_tray ?? 20 : null,
      boxes: Number(row.boxes),
      sell_rate: Number(row.sell_rate),
      line_total: Number(row.line_total),
      allocations
    };
  });
  const paymentAllocations = (payRes.data ?? []).map((row) => {
    const cp = unwrapSingle(row.customer_payments);
    return {
      id: row.id,
      customer_payment_id: row.customer_payment_id,
      amount: Number(row.amount),
      status: row.status,
      refund_id: row.refund_id,
      reversed_at: row.reversed_at,
      reversal_reason: row.reversal_reason,
      payment_origin: cp?.payment_origin ?? "collection",
      mode: cp?.mode ?? "cash",
      payment_date: cp?.payment_date ?? "",
      payment_note: cp?.note ?? null,
      payment_status: cp?.status ?? "active"
    };
  });
  const refundRow = refundRes.data;
  const refund = refundRow ? { ...refundRow, amount: Number(refundRow.amount) } : null;
  const discountAllocations = discRes.error ? [] : (discRes.data ?? []).map((row) => {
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
      discount_date: cpd?.discount_date ?? "",
      discount_note: cpd?.note ?? null,
      discount_status: cpd?.status ?? "active"
    };
  });
  const activeSettlementDiscount = discountAllocations.reduce((sum, da) => {
    if (da.status === "active" && da.discount_status === "active") {
      return Math.round((sum + da.amount) * 100) / 100;
    }
    return sum;
  }, 0);
  const normalizedBill = normalizeBillBalance(billRes.data);
  normalizedBill.settlement_discount = activeSettlementDiscount;
  return {
    bill: normalizedBill,
    items,
    paymentAllocations,
    discountAllocations,
    refund,
    returns
  };
}
function roundSaleMoney(value) {
  return Math.round((value + (value >= 0 ? Number.EPSILON : -Number.EPSILON)) * 100) / 100;
}
function calculateBillReturnPreview(input) {
  const previouslyReturnedByItem = /* @__PURE__ */ new Map();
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
  let totalGoodsValue = 0;
  let validItemsCount = 0;
  for (const item of input.items) {
    const unit = normalizeInventoryUnit(item.unit);
    const origQty = Number(item.boxes) || 0;
    const prevQty = previouslyReturnedByItem.get(item.id) ?? 0;
    if (unit === "tray") {
      totalOriginalTrays += origQty;
      alreadyReturnedTrays += prevQty;
    } else {
      totalOriginalBoxes += origQty;
      alreadyReturnedBoxes += prevQty;
    }
    const rawQty = Number(input.returnedQuantities[item.id] ?? 0);
    const qty = Number.isFinite(rawQty) && rawQty > 0 ? rawQty : 0;
    if (qty > 0) {
      if (unit === "tray") totalTrays += qty;
      else totalBoxes += qty;
      totalGoodsValue = roundSaleMoney(
        totalGoodsValue + calculateUnitLineTotal(qty, Number(item.sell_rate) || 0, unit)
      );
      validItemsCount += 1;
    }
  }
  if (validItemsCount === 0) {
    return {
      totalBoxes: 0,
      totalTrays: 0,
      totalGoodsValue: 0,
      billDiscountReversed: 0,
      netReturnAmount: 0,
      settlementDiscountReversed: 0,
      eligibleRefund: 0,
      duesReduction: 0,
      validItemsCount: 0,
      isFullReturn: false
    };
  }
  const isFullReturn = alreadyReturnedBoxes + totalBoxes >= totalOriginalBoxes && alreadyReturnedTrays + totalTrays >= totalOriginalTrays;
  const billSubtotal = Math.max(0, roundSaleMoney(Number(input.bill.subtotal) || 0));
  const billDiscount = Math.max(0, roundSaleMoney(Number(input.bill.discount ?? 0) || 0));
  const billFinalTotal = Math.max(
    0,
    roundSaleMoney(
      input.bill.final_total != null ? Number(input.bill.final_total) : billSubtotal - billDiscount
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
    if (pa.status === "active" && (pa.payment_status ?? "active") === "active") {
      activePaid = roundSaleMoney(activePaid + (Number(pa.amount) || 0));
    }
  }
  let activeSettleDisc = 0;
  for (const da of input.discountAllocations ?? []) {
    if (da.status === "active" && (da.discount_status ?? "active") === "active") {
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
      const propDiscReverse = billValBeforeReturn > 0 ? roundSaleMoney(activeSettleDisc * (netReturnAmount / billValBeforeReturn)) : 0;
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
    totalGoodsValue,
    billDiscountReversed,
    netReturnAmount,
    settlementDiscountReversed,
    eligibleRefund,
    duesReduction,
    validItemsCount,
    isFullReturn
  };
}
async function cancelBill(input) {
  const { error } = await supabase.rpc("cancel_bill", {
    p_bill_id: input.bill_id,
    p_reason: input.reason?.trim() || null,
    p_refund_mode: input.refund_mode,
    p_refund_date: input.refund_date || null,
    p_refund_note: input.refund_note?.trim() || null
  });
  if (error) {
    throw formatSalesError(error, "Could not cancel bill.");
  }
  invalidateOnSale();
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  calculateBillReturnPreview,
  cancelBill,
  computeCreditBillsSummary,
  computeSalesHistoryTotals,
  createBill,
  filterCreditBills,
  filterCreditBillsByDateAndStatus,
  filterSalesHistoryBills,
  getBillDetail,
  getBillDisplayPaymentStatus,
  getBillReturns,
  getCreditBillDisplayStatus,
  getEffectiveBillTotal,
  listBills,
  listCreditBills,
  processBillReturn,
  resolveNewSalePaymentState
});
