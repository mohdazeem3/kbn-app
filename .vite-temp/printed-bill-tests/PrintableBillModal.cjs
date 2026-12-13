var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __commonJS = (cb, mod) => function __require() {
  try {
    return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
  } catch (e) {
    throw mod = 0, e;
  }
};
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
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// ui-stub:ui-stub
var require_ui_stub = __commonJS({
  "ui-stub:ui-stub"(exports2) {
    var React = require("react");
    exports2.Modal = ({ open, children }) => open ? React.createElement("div", { "data-modal": "1" }, children) : null;
    exports2.Button = ({ children, ...props }) => React.createElement("button", props, children);
  }
});

// wa-stub:wa-stub
var require_wa_stub = __commonJS({
  "wa-stub:wa-stub"(exports2) {
    exports2.WhatsAppShareModal = () => null;
  }
});

// bar-stub:bar-stub
var require_bar_stub = __commonJS({
  "bar-stub:bar-stub"(exports2) {
    exports2.ThermalPrintBar = () => null;
  }
});

// jspdf-shim:jspdf-node-shim
var require_jspdf_node_shim = __commonJS({
  "jspdf-shim:jspdf-node-shim"(exports2, module2) {
    var JsPdfCtor = globalThis.__jspdfCtor;
    module2.exports = JsPdfCtor;
    module2.exports.default = JsPdfCtor;
    module2.exports.jsPDF = JsPdfCtor;
  }
});

// jspdf-autotable-shim:jspdf-autotable-shim
var require_jspdf_autotable_shim = __commonJS({
  "jspdf-autotable-shim:jspdf-autotable-shim"(exports2, module2) {
    var fn = globalThis.__autoTableFn;
    module2.exports = fn;
    module2.exports.default = fn;
  }
});

// src/components/sales/PrintableBillModal.tsx
var PrintableBillModal_exports = {};
__export(PrintableBillModal_exports, {
  PrintableBillModal: () => PrintableBillModal
});
module.exports = __toCommonJS(PrintableBillModal_exports);
var import_react3 = require("react");
var import_lucide_react = require("lucide-react");
var import_ui = __toESM(require_ui_stub(), 1);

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

// src/services/unitHelpers.ts
var TRAY_WEIGHT_KG = 20;
function normalizeInventoryUnit(unit) {
  return unit?.toLowerCase() === "tray" ? "tray" : "box";
}
function summarizePackageCounts(items, getQty, getUnit) {
  let boxes = 0;
  let trays = 0;
  for (const item of items) {
    const qty = Number(getQty(item)) || 0;
    if (qty <= 0) continue;
    if (normalizeInventoryUnit(getUnit(item)) === "tray") {
      trays += qty;
    } else {
      boxes += qty;
    }
  }
  return {
    boxes,
    trays,
    trayKg: trays * TRAY_WEIGHT_KG
  };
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

// src/services/accounts.ts
function formatAccountsError(error, fallback) {
  if (!error) return new Error(fallback);
  const code = error.code ?? "";
  const msg = error.message ?? "";
  if (code === "PGRST202" || code === "PGRST205" || code === "42P01" || code === "42883" || code === "42703" || msg.includes("schema cache") || msg.includes("does not exist")) {
    return new Error(
      "The account ledger views or RPCs are not ready yet. Apply the prepared Supabase migrations first, then tap Retry."
    );
  }
  if (code === "42501") {
    return new Error("You do not have permission to perform this action. Please sign in again.");
  }
  return new Error(msg || fallback);
}
function normalizeCustomerBalance(row) {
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
    outstanding_balance: Number(row.outstanding_balance)
  };
}
async function listCustomerBalances(options) {
  return appCache.fetch(
    "customer_balances",
    async () => {
      const { data, error } = await supabase.from("customer_balances").select(
        "customer_id, name, phone, active, opening_balance_id, opening_balance, opening_balance_paid, opening_balance_outstanding, active_bills_count, bills_total, bills_paid, bills_outstanding, outstanding_balance"
      ).order("active", { ascending: false }).order("outstanding_balance", { ascending: false }).order("name", { ascending: true });
      if (error) throw formatAccountsError(error, "Could not load customer balances.");
      return (data ?? []).map(normalizeCustomerBalance);
    },
    { ttlMs: TTL.BALANCES, tags: ["customer_balances"], forceRefresh: options?.forceRefresh }
  );
}

// src/components/sales/PrintableBillModal.tsx
var import_WhatsAppShareModal = __toESM(require_wa_stub(), 1);

// src/services/inventory.ts
function formatDisplayDate(isoDate) {
  const parts = isoDate.split("-").map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return isoDate;
  const local = new Date(parts[0], parts[1] - 1, parts[2]);
  return local.toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric"
  });
}

// src/services/whatsapp.ts
function normalizeIndianMobile(raw) {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, "");
  if (!digits) return null;
  if (digits.length === 10) {
    return `91${digits}`;
  }
  if (digits.length === 11 && digits.startsWith("0")) {
    return `91${digits.slice(1)}`;
  }
  if (digits.length === 12 && digits.startsWith("91")) {
    return digits;
  }
  if (digits.length === 13 && digits.startsWith("910")) {
    return `91${digits.slice(3)}`;
  }
  if (digits.length >= 11 && digits.length <= 15) {
    return digits;
  }
  return null;
}

// src/components/sales/PrintableBillModal.tsx
var import_ThermalPrintBar = __toESM(require_bar_stub(), 1);

// src/services/qzService.ts
var import_react2 = require("react");
var import_qz_tray = __toESM(require("qz-tray"), 1);
var CONFIRMED_PRINTER_KEY = "kbn_confirmed_qz_printer";
var isConnectingPromise = null;
var isPrintJobRunning = false;
function isQzActive() {
  try {
    return import_qz_tray.default.websocket.isActive();
  } catch {
    return false;
  }
}
async function connectQz(retries = 1) {
  if (isQzActive()) {
    return;
  }
  if (isConnectingPromise) {
    return isConnectingPromise;
  }
  isConnectingPromise = (async () => {
    try {
      await import_qz_tray.default.websocket.connect({
        retries,
        delay: 1
      });
    } finally {
      isConnectingPromise = null;
    }
  })();
  return isConnectingPromise;
}
function getConfirmedPrinter() {
  try {
    return localStorage.getItem(CONFIRMED_PRINTER_KEY) || null;
  } catch {
    return null;
  }
}
function setConfirmedPrinter(printerName) {
  try {
    localStorage.setItem(CONFIRMED_PRINTER_KEY, printerName.trim());
  } catch (err) {
    console.warn("Failed to save confirmed printer to localStorage", err);
  }
}
function clearConfirmedPrinter() {
  try {
    localStorage.removeItem(CONFIRMED_PRINTER_KEY);
  } catch (err) {
    console.warn("Failed to clear confirmed printer from localStorage", err);
  }
}
async function listAvailablePrinters() {
  await connectQz();
  const printers = await import_qz_tray.default.printers.find();
  if (Array.isArray(printers)) {
    return printers;
  }
  if (typeof printers === "string" && printers.trim().length > 0) {
    return [printers.trim()];
  }
  return [];
}
function buildThermalReceiptHtml(receiptContentHtml) {
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>KBN Receipt</title>
  <style>
    @page {
      size: 72mm auto;
      margin: 0;
    }
    *, *::before, *::after {
      box-sizing: border-box;
      -webkit-font-smoothing: none !important;
      -moz-osx-font-smoothing: unset !important;
      text-rendering: optimizeLegibility !important;
    }
    html, body {
      margin: 0;
      padding: 0;
      width: 72mm;
      max-width: 72mm;
      background: #ffffff;
      color: #000000;
      font-family: Consolas, 'Segoe UI Mono', 'Courier New', Courier, monospace;
      font-size: 11.5px;
      font-weight: 600;
      line-height: 1.35;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
      -webkit-font-smoothing: none;
      -moz-osx-font-smoothing: unset;
      text-rendering: optimizeLegibility;
    }
    #printable-thermal-receipt {
      width: 72mm !important;
      max-width: 72mm !important;
      margin: 0 !important;
      padding: 2mm 1.5mm 8mm 2.5mm !important; /* ~2.5mm left breathing space, 1.5mm right margin, 8mm bottom pad for cutter */
      box-sizing: border-box !important;
      color: #000000 !important;
      background: #ffffff !important;
      border: none !important;
      box-shadow: none !important;
      font-family: Consolas, 'Segoe UI Mono', 'Courier New', Courier, monospace !important;
      font-size: 11.5px !important;
      font-weight: 600 !important;
      line-height: 1.35 !important;
    }
    #printable-thermal-receipt.kbn-bill-receipt {
      padding: 2mm 1.5mm 6mm 2.5mm !important;
      font-family: 'Plus Jakarta Sans', 'Segoe UI', Arial, Helvetica, sans-serif !important;
      font-size: 12.5px !important;
      font-weight: 500 !important;
      line-height: 1.35 !important;
      letter-spacing: 0 !important;
    }
    #printable-thermal-receipt,
    #printable-thermal-receipt * {
      color: #000000 !important;
      -webkit-text-fill-color: #000000 !important;
    }
    #printable-thermal-receipt img {
      display: block !important;
      margin: 0 auto 6px auto !important;
      max-width: 65px !important;
      max-height: 65px !important;
      width: 65px !important;
      height: 65px !important;
      object-fit: contain !important;
      border-radius: 50% !important;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
    }
    #printable-thermal-receipt .border-stone-800,
    #printable-thermal-receipt .border-stone-600,
    #printable-thermal-receipt .border-stone-500,
    #printable-thermal-receipt .border-stone-400,
    #printable-thermal-receipt .border-stone-300 {
      border-color: #000000 !important;
    }
    table {
      width: 100% !important;
      border-collapse: collapse !important;
      font-weight: 600 !important;
    }
    th {
      padding: 3px 0 !important;
      font-weight: 900 !important;
      border-bottom: 1.5px solid #000000 !important;
    }
    td {
      padding: 2.5px 0 !important;
      font-weight: 600 !important;
    }
    tbody.divide-y > tr + tr > td {
      border-top: 1px dotted #000000 !important;
    }
    .text-center { text-align: center; }
    .text-right { text-align: right; }
    .text-left { text-align: left; }
    .italic { font-style: italic !important; }
    .font-sans { font-family: 'Plus Jakarta Sans', 'Segoe UI', Arial, Helvetica, sans-serif !important; }
    .leading-tight { line-height: 1.2 !important; }
    .leading-snug { line-height: 1.32 !important; }
    .text-2xl { font-size: 20px !important; line-height: 1.15 !important; }
    .text-xs { font-size: 12px !important; }
    .text-\\[22px\\] { font-size: 22px !important; line-height: 1.15 !important; }
    .text-\\[15px\\] { font-size: 15px !important; line-height: 1.2 !important; }
    .text-\\[14\\.5px\\] { font-size: 14.5px !important; }
    .text-\\[13\\.5px\\] { font-size: 13.5px !important; }
    .text-\\[13px\\] { font-size: 13px !important; }
    .text-\\[12\\.5px\\] { font-size: 12.5px !important; }
    .text-\\[12px\\] { font-size: 12px !important; }
    .text-\\[11\\.5px\\] { font-size: 11.5px !important; }
    .text-\\[11px\\] { font-size: 11px !important; }
    .text-\\[10px\\] { font-size: 10px !important; }
    .text-\\[9px\\] { font-size: 9px !important; }
    .tracking-wider { letter-spacing: 0.04em !important; }
    .tracking-widest { letter-spacing: 0.08em !important; }
    .font-normal { font-weight: 400 !important; }
    .font-medium { font-weight: 500 !important; }
    .font-semibold { font-weight: 600 !important; }
    .font-bold { font-weight: 700 !important; }
    .font-black { font-weight: 800 !important; }
    .border-b-2 { border-bottom: 2px solid #000000 !important; }
    .uppercase { text-transform: uppercase; }
    .border-t { border-top: 1.5px solid #000000 !important; }
    .border-t-2 { border-top: 2px solid #000000 !important; }
    .border-b { border-bottom: 1.5px solid #000000 !important; }
    .border-dashed { border-style: dashed !important; }
    .border-dotted { border-style: dotted !important; }
    .tabular-nums { font-variant-numeric: tabular-nums; }
    .flex { display: flex; }
    .justify-between { justify-content: space-between; }
    .truncate { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .whitespace-nowrap { white-space: nowrap; }
    .break-words { word-break: break-word; overflow-wrap: anywhere; }
    .align-top { vertical-align: top; }
    .space-y-0\\.5 > * + * { margin-top: 2px; }
    .space-y-1 > * + * { margin-top: 4px; }
    .my-1\\.5 { margin-top: 6px; margin-bottom: 6px; }
    .my-2 { margin-top: 8px; margin-bottom: 8px; }
    .mb-1 { margin-bottom: 4px; }
    .py-1 { padding-top: 4px; padding-bottom: 4px; }
    .pt-0\\.5 { padding-top: 2px; }
    .pt-1 { padding-top: 4px; }
    .pt-1\\.5 { padding-top: 6px; }
    .pb-1 { padding-bottom: 4px; }
    .pb-1\\.5 { padding-bottom: 6px; }
    .pb-2 { padding-bottom: 8px; }
    .pr-1 { padding-right: 4px; }
    .w-6 { width: 1.5rem; }
    .w-10 { width: 2.5rem; }
    .w-12 { width: 3rem; }
    .w-14 { width: 3.5rem; }
    .w-16 { width: 4rem; }
    .max-w-\\[175px\\] { max-width: 175px; }
  </style>
</head>
<body>
  ${receiptContentHtml}
</body>
</html>`;
}
async function printReceiptViaQz(receiptElementOrHtml, targetPrinterOverride) {
  if (isPrintJobRunning) {
    return {
      success: false,
      errorCode: "BUSY",
      error: "A print job is already in progress. Please wait a moment."
    };
  }
  isPrintJobRunning = true;
  try {
    try {
      await connectQz();
    } catch {
      return {
        success: false,
        errorCode: "NOT_CONNECTED",
        error: "Could not connect to QZ Tray. Ensure the QZ Tray application is running on this computer."
      };
    }
    if (!isQzActive()) {
      return {
        success: false,
        errorCode: "NOT_CONNECTED",
        error: "QZ Tray connection is inactive. Please ensure QZ Tray is started."
      };
    }
    const printerToUse = targetPrinterOverride || getConfirmedPrinter();
    if (!printerToUse) {
      return {
        success: false,
        errorCode: "NO_CONFIRMED_PRINTER",
        error: "No thermal printer has been confirmed. Please select and confirm your TVS RP 3200 printer in settings."
      };
    }
    let rawHtml = "";
    if (typeof receiptElementOrHtml === "string") {
      rawHtml = receiptElementOrHtml;
    } else {
      rawHtml = receiptElementOrHtml.outerHTML || receiptElementOrHtml.innerHTML;
    }
    const fullHtml = buildThermalReceiptHtml(rawHtml);
    const printConfig = import_qz_tray.default.configs.create(printerToUse, {
      colorType: "blackwhite",
      rasterize: true,
      size: { width: 72, height: null },
      // 72mm width on 80mm roll
      units: "mm",
      margins: { top: 0, right: 0, bottom: 0, left: 0 },
      scaleContent: true,
      density: 203
      // 203 DPI standard for TVS RP 3200 Lite
    });
    const printData = [
      {
        type: "pixel",
        format: "html",
        flavor: "plain",
        data: fullHtml
      }
    ];
    await import_qz_tray.default.print(printConfig, printData);
    return { success: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("QZ Tray direct print error:", err);
    return {
      success: false,
      errorCode: "PRINT_FAILED",
      error: `Direct printing failed: ${message}`
    };
  } finally {
    isPrintJobRunning = false;
  }
}
function useQzThermalPrinter(options) {
  const receiptId = options?.receiptContainerId || "printable-thermal-receipt";
  const [confirmedPrinter, setConfirmedPrinterState] = (0, import_react2.useState)(getConfirmedPrinter());
  const [isConnected, setIsConnected] = (0, import_react2.useState)(isQzActive());
  const [availablePrinters, setAvailablePrinters] = (0, import_react2.useState)([]);
  const [isPrinting, setIsPrinting] = (0, import_react2.useState)(false);
  const [printSuccess, setPrintSuccess] = (0, import_react2.useState)(false);
  const [error, setError] = (0, import_react2.useState)(null);
  const [showConfig, setShowConfig] = (0, import_react2.useState)(!getConfirmedPrinter());
  const [isLoadingPrinters, setIsLoadingPrinters] = (0, import_react2.useState)(false);
  (0, import_react2.useEffect)(() => {
    let isMounted = true;
    connectQz(0).then(() => {
      if (isMounted) setIsConnected(true);
    }).catch(() => {
      if (isMounted) setIsConnected(false);
    });
    return () => {
      isMounted = false;
    };
  }, []);
  const refreshPrinters = (0, import_react2.useCallback)(async () => {
    setIsLoadingPrinters(true);
    setError(null);
    try {
      await connectQz();
      setIsConnected(true);
      const list = await listAvailablePrinters();
      setAvailablePrinters(list);
      return list;
    } catch (err) {
      setIsConnected(false);
      const msg = err instanceof Error ? err.message : String(err);
      setError(`Cannot connect to QZ Tray: ${msg}. Make sure QZ Tray is running.`);
      return [];
    } finally {
      setIsLoadingPrinters(false);
    }
  }, []);
  const confirmPrinter = (0, import_react2.useCallback)((printerName) => {
    setConfirmedPrinter(printerName);
    setConfirmedPrinterState(printerName);
    setShowConfig(false);
    setError(null);
  }, []);
  const resetPrinter = (0, import_react2.useCallback)(() => {
    clearConfirmedPrinter();
    setConfirmedPrinterState(null);
    setShowConfig(true);
  }, []);
  const printDirect = (0, import_react2.useCallback)(async () => {
    setError(null);
    setPrintSuccess(false);
    const elem = document.getElementById(receiptId);
    if (!elem) {
      setError("Receipt preview element not found.");
      return false;
    }
    const currentPrinter = getConfirmedPrinter();
    if (!currentPrinter) {
      setError("No printer has been confirmed. Please select your TVS RP 3200 printer below.");
      setShowConfig(true);
      void refreshPrinters();
      return false;
    }
    setIsPrinting(true);
    try {
      const result = await printReceiptViaQz(elem, currentPrinter);
      if (result.success) {
        setPrintSuccess(true);
        setIsConnected(true);
        return true;
      } else {
        if (result.errorCode === "NOT_CONNECTED") {
          setIsConnected(false);
        }
        setError(result.error || "Direct printing failed.");
        return false;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(`Printing error: ${msg}`);
      return false;
    } finally {
      setIsPrinting(false);
    }
  }, [receiptId, refreshPrinters]);
  const printBrowser = (0, import_react2.useCallback)(() => {
    try {
      window.print();
    } catch (err) {
      console.warn("Manual browser print failed:", err);
    }
  }, []);
  return {
    confirmedPrinter,
    isConnected,
    isPrinting,
    printSuccess,
    error,
    showConfig,
    availablePrinters,
    isLoadingPrinters,
    setShowConfig,
    setError,
    refreshPrinters,
    confirmPrinter,
    resetPrinter,
    printDirect,
    printBrowser
  };
}

// src/services/receiptPdfService.ts
var import_jspdf = __toESM(require_jspdf_node_shim(), 1);
var import_jspdf_autotable = __toESM(require_jspdf_autotable_shim(), 1);
function roundMoney(value) {
  return Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100;
}
function formatReceiptMoney(amount) {
  if (!Number.isFinite(amount)) return "0";
  const rounded = roundMoney(amount);
  const isWhole = Math.round(rounded) === rounded;
  return rounded.toLocaleString("en-IN", {
    minimumFractionDigits: isWhole ? 0 : 2,
    maximumFractionDigits: 2
  });
}
function formatBillReceiptTime(isoTimestamp) {
  if (!isoTimestamp) return "";
  const d = new Date(isoTimestamp);
  if (Number.isNaN(d.getTime())) return "";
  try {
    return new Intl.DateTimeFormat("en-IN", {
      timeZone: "Asia/Kolkata",
      hour: "numeric",
      minute: "2-digit",
      hour12: true
    }).format(d).toUpperCase();
  } catch {
    return "";
  }
}
function formatSeparatedReceiptTotalQty(totalBoxes, totalTrays) {
  const parts = [];
  if (totalBoxes > 0 || totalTrays === 0) {
    parts.push(`${totalBoxes} ${Math.abs(totalBoxes) === 1 ? "Box" : "Boxes"}`);
  }
  if (totalTrays > 0) {
    parts.push(`${totalTrays} ${Math.abs(totalTrays) === 1 ? "Tray" : "Trays"}`);
  }
  return parts.join(", ");
}
function resolvePrintedBillTypeLabel(params) {
  if (params.status === "cancelled") return "CANCELLED BILL";
  const modeUpper = params.explicitMode?.trim().toUpperCase() || "";
  const hasCash = params.cashPaid > 0;
  const hasUpi = params.upiPaid > 0;
  if (params.isCashCustomer) {
    if (hasCash && hasUpi) return "CASH + UPI BILL";
    if (hasUpi && !hasCash) return "UPI BILL";
    if (modeUpper === "SPLIT") return "CASH + UPI BILL";
    if (modeUpper === "UPI") return "UPI BILL";
    return "CASH BILL";
  }
  const isPaid = params.paymentStatus === "paid" || roundMoney(params.outstandingAmount) <= 0;
  if (isPaid) {
    if (hasCash && hasUpi) return "CASH + UPI BILL";
    if (hasUpi && !hasCash) return "UPI BILL";
    if (hasCash && !hasUpi) return "CASH BILL";
    if (modeUpper === "SPLIT") return "CASH + UPI BILL";
    if (modeUpper === "UPI") return "UPI BILL";
    if (modeUpper === "CASH") return "CASH BILL";
    return "PAID BILL";
  }
  if (params.amountPaid > 0 || params.paymentStatus === "partial") {
    return "PARTIAL CREDIT BILL";
  }
  return "CREDIT BILL";
}
function derivePaymentBreakdown(detail, override) {
  if (override) {
    return {
      cash: roundMoney(override.cash),
      upi: roundMoney(override.upi)
    };
  }
  let cash = 0;
  let upi = 0;
  for (const pa of detail.paymentAllocations) {
    if (pa.status === "active") {
      if (pa.mode === "cash") cash += pa.amount;
      if (pa.mode === "upi") upi += pa.amount;
    }
  }
  return {
    cash: roundMoney(cash),
    upi: roundMoney(upi)
  };
}
function buildPrintedBillViewModel(detail, options) {
  const { bill, items } = detail;
  const paymentBreakdown = derivePaymentBreakdown(detail, options?.paymentBreakdown);
  const { boxes: totalBoxes, trays: totalTrays } = summarizePackageCounts(
    items,
    (it) => it.boxes,
    (it) => it.unit
  );
  const grossAmount = roundMoney(bill.subtotal);
  const discountAmount = roundMoney(bill.discount ?? 0);
  const hasDiscount = discountAmount > 0;
  const netAmount = roundMoney(
    bill.final_total ?? Math.max(0, roundMoney(grossAmount - discountAmount))
  );
  const totalPaid = roundMoney(bill.amount_paid);
  const balanceDue = Math.max(0, roundMoney(bill.outstanding_amount ?? netAmount - totalPaid));
  const balanceSummary = options?.balanceSummary;
  const openingBalance = roundMoney(balanceSummary?.openingBalance ?? 0);
  const billAmount = roundMoney(balanceSummary?.billAmount ?? netAmount);
  const paidAmount = roundMoney(balanceSummary?.paidAmount ?? totalPaid);
  const closingBalance = roundMoney(
    balanceSummary?.closingBalance ?? openingBalance + billAmount - paidAmount
  );
  const itemRows = items.map((item) => {
    const unit = normalizeInventoryUnit(item.unit);
    const qtyText = unit === "tray" ? `${item.boxes} Tr` : `${item.boxes} Bx`;
    const rateFormatted = formatReceiptMoney(item.sell_rate);
    const rateText = unit === "tray" ? `${rateFormatted}/kg` : rateFormatted;
    const amountText = formatReceiptMoney(item.line_total);
    return {
      id: item.id,
      fruitName: item.fruit_name_snapshot,
      varietyName: item.variety_name_snapshot,
      unit,
      qtyText,
      rateText,
      amountText
    };
  });
  const billTypeLabel = resolvePrintedBillTypeLabel({
    status: bill.status,
    isCashCustomer: bill.is_cash_customer,
    paymentStatus: bill.payment_status,
    amountPaid: totalPaid,
    outstandingAmount: balanceDue,
    cashPaid: paymentBreakdown.cash,
    upiPaid: paymentBreakdown.upi,
    explicitMode: options?.paymentMode
  });
  const cleanPhone = options?.customerPhone?.trim() || null;
  return {
    billNo: bill.bill_no,
    billTypeLabel,
    dateText: formatDisplayDate(bill.bill_date),
    timeText: formatBillReceiptTime(bill.created_at),
    customerName: bill.customer_name_snapshot || (bill.is_cash_customer ? "Cash Customer" : "Customer"),
    customerPhone: cleanPhone,
    items: itemRows,
    itemCount: itemRows.length,
    totalQtyText: formatSeparatedReceiptTotalQty(totalBoxes, totalTrays),
    totalBoxes,
    totalTrays,
    grossAmount,
    discountAmount,
    hasDiscount,
    netAmount,
    cashPaid: paymentBreakdown.cash,
    upiPaid: paymentBreakdown.upi,
    totalPaid,
    balanceDue,
    openingBalance,
    billAmount,
    paidAmount,
    closingBalance,
    note: bill.note?.trim() || null
  };
}
function renderBillReceiptPdfContent(doc, vm) {
  const pageWidth = 80;
  const marginX = 4.5;
  const printableWidth = pageWidth - marginX * 2;
  const centerX = pageWidth / 2;
  const rightX = pageWidth - marginX;
  let currentY = 8;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(17);
  doc.setTextColor(0, 0, 0);
  doc.text("KBN", centerX, currentY, { align: "center" });
  currentY += 5.2;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(11.5);
  doc.text("KBN FRUITS", centerX, currentY, { align: "center" });
  currentY += 4.2;
  doc.setFont("helvetica", "italic");
  doc.setFontSize(7.2);
  const addrLines = doc.splitTextToSize(
    "T/B 43, ANNA FRUITS MARKET, KOYAMBEDU, CHENNAI - 600092",
    printableWidth
  );
  doc.text(addrLines, centerX, currentY, { align: "center" });
  if (addrLines.length > 1) {
    currentY += (addrLines.length - 1) * 3.2;
  }
  currentY += 4;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(8);
  doc.text("Phone: +91-6383842405", centerX, currentY, { align: "center" });
  currentY += 3.2;
  doc.setLineDashPattern([1, 1], 0);
  doc.setLineWidth(0.25);
  doc.line(marginX, currentY, rightX, currentY);
  currentY += 4.5;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(9.5);
  doc.text(vm.billTypeLabel, centerX, currentY, { align: "center" });
  currentY += 2.8;
  doc.line(marginX, currentY, rightX, currentY);
  currentY += 4.5;
  doc.setFontSize(8.2);
  doc.setFont("helvetica", "bold");
  doc.text("Bill No:", marginX, currentY);
  doc.text(vm.billNo, rightX, currentY, { align: "right" });
  currentY += 4.2;
  doc.setFont("helvetica", "normal");
  doc.text("Date:", marginX, currentY);
  doc.text(vm.dateText, rightX, currentY, { align: "right" });
  if (vm.timeText) {
    currentY += 4.2;
    doc.setFont("helvetica", "normal");
    doc.text("Time:", marginX, currentY);
    doc.text(vm.timeText, rightX, currentY, { align: "right" });
  }
  currentY += 4.2;
  doc.setFont("helvetica", "normal");
  doc.text("Customer:", marginX, currentY);
  const custLines = doc.splitTextToSize(vm.customerName, printableWidth - 18);
  doc.text(custLines, rightX, currentY, { align: "right" });
  if (custLines.length > 1) {
    currentY += (custLines.length - 1) * 3.6;
  }
  if (vm.customerPhone) {
    currentY += 4.2;
    doc.setFont("helvetica", "normal");
    doc.text("Phone:", marginX, currentY);
    doc.text(vm.customerPhone, rightX, currentY, { align: "right" });
  }
  currentY += 2.8;
  doc.line(marginX, currentY, rightX, currentY);
  const tableRows = vm.items.map((item) => [
    `${item.fruitName}
${item.varietyName}`,
    item.qtyText,
    item.rateText,
    item.amountText
  ]);
  (0, import_jspdf_autotable.default)(doc, {
    startY: currentY + 1.5,
    margin: { left: marginX, right: marginX },
    tableWidth: printableWidth,
    head: [["Description", "Qty", "Rate", "Amount"]],
    body: tableRows,
    theme: "plain",
    styles: {
      font: "helvetica",
      fontSize: 8,
      fontStyle: "normal",
      textColor: [0, 0, 0],
      cellPadding: { top: 1.4, right: 0.7, bottom: 1.4, left: 0.7 },
      overflow: "linebreak"
    },
    headStyles: {
      fontStyle: "normal",
      fontSize: 8.2,
      lineWidth: { bottom: 0.35 },
      lineColor: [0, 0, 0]
    },
    columnStyles: {
      0: { cellWidth: 28.5, halign: "left" },
      1: { cellWidth: 12, halign: "center" },
      2: { cellWidth: 14.5, halign: "right" },
      3: { cellWidth: 16, halign: "right", fontStyle: "bold" }
    }
  });
  const lastTable = doc.lastAutoTable;
  currentY = (lastTable ? lastTable.finalY : currentY + 16) + 2.2;
  doc.setLineDashPattern([1, 1], 0);
  doc.setLineWidth(0.25);
  doc.line(marginX, currentY, rightX, currentY);
  currentY += 4.5;
  doc.setFontSize(8.5);
  doc.setFont("helvetica", "bold");
  doc.text("Amount:", marginX, currentY);
  doc.text(`Rs. ${formatReceiptMoney(vm.grossAmount)}`, rightX, currentY, { align: "right" });
  if (vm.hasDiscount) {
    currentY += 4.3;
    doc.setFontSize(8.2);
    doc.setFont("helvetica", "bold");
    doc.text("Discount:", marginX, currentY);
    doc.text(`-Rs. ${formatReceiptMoney(vm.discountAmount)}`, rightX, currentY, { align: "right" });
  }
  currentY += 4.8;
  doc.setFontSize(10);
  doc.setFont("helvetica", "bold");
  doc.text("Total:", marginX, currentY);
  doc.text(`Rs. ${formatReceiptMoney(vm.netAmount)}`, rightX, currentY, { align: "right" });
  currentY += 3.2;
  doc.setLineDashPattern([], 0);
  doc.setLineWidth(0.4);
  doc.line(marginX, currentY, rightX, currentY);
  currentY += 4.2;
  doc.setFontSize(8.2);
  doc.setFont("helvetica", "bold");
  doc.text("CUSTOMER BALANCE SUMMARY", centerX, currentY, { align: "center" });
  currentY += 4.3;
  doc.setFontSize(8.2);
  doc.setFont("helvetica", "normal");
  doc.text("Opening Balance:", marginX, currentY);
  doc.text(`Rs. ${formatReceiptMoney(vm.openingBalance)}`, rightX, currentY, { align: "right" });
  currentY += 4.2;
  doc.text("Bill Amount:", marginX, currentY);
  doc.text(`Rs. ${formatReceiptMoney(vm.billAmount)}`, rightX, currentY, { align: "right" });
  currentY += 4.2;
  doc.text("Paid Amount:", marginX, currentY);
  doc.text(`Rs. ${formatReceiptMoney(vm.paidAmount)}`, rightX, currentY, { align: "right" });
  currentY += 2.2;
  doc.setLineWidth(0.25);
  doc.line(marginX, currentY, rightX, currentY);
  currentY += 4.3;
  doc.setFontSize(9);
  doc.setFont("helvetica", "bold");
  doc.text("Closing Balance:", marginX, currentY);
  doc.text(`Rs. ${formatReceiptMoney(vm.closingBalance)}`, rightX, currentY, { align: "right" });
  currentY += 3.5;
  doc.setLineDashPattern([1, 1], 0);
  doc.setLineWidth(0.25);
  doc.line(marginX, currentY, rightX, currentY);
  currentY += 4.3;
  doc.setFontSize(8);
  doc.setFont("helvetica", "bold");
  doc.text("NO RETURN, NO EXCHANGE", centerX, currentY, { align: "center" });
  currentY += 4;
  doc.setFont("helvetica", "italic");
  doc.setFontSize(8.2);
  doc.text("Thank you! Visit Again!", centerX, currentY, { align: "center" });
  currentY += 3.8;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(8);
  doc.text("KBN FRUITS", centerX, currentY, { align: "center" });
  return currentY;
}
function generateBillReceiptPdf(detail, options) {
  const vm = buildPrintedBillViewModel(detail, options);
  const pageWidth = 80;
  const estimateHeight = Math.max(220, 110 + vm.items.length * 14);
  const measureDoc = new import_jspdf.default({
    orientation: "portrait",
    unit: "mm",
    format: [pageWidth, estimateHeight]
  });
  const endY = renderBillReceiptPdfContent(measureDoc, vm);
  const exactHeight = Math.max(85, Math.ceil(endY + 5));
  const doc = new import_jspdf.default({
    orientation: "portrait",
    unit: "mm",
    format: [pageWidth, exactHeight]
  });
  renderBillReceiptPdfContent(doc, vm);
  return doc;
}
function downloadBillReceiptPdf(detail, options) {
  const doc = generateBillReceiptPdf(detail, options);
  const fileName = `Receipt_${detail.bill.bill_no || "Bill"}.pdf`;
  doc.save(fileName);
}

// src/components/sales/PrintableBillModal.tsx
var import_jsx_runtime = require("react/jsx-runtime");
function PrintableBillModal({
  billId,
  initialBillDetail = null,
  balanceSummary = null,
  customerPhone = null,
  paymentMode = null,
  autoPrint = false,
  onAutoPrintDone,
  onClose
}) {
  const [detail, setDetail] = (0, import_react3.useState)(initialBillDetail);
  const [loading, setLoading] = (0, import_react3.useState)(false);
  const [error, setError] = (0, import_react3.useState)(null);
  const [resolvedBalance, setResolvedBalance] = (0, import_react3.useState)(
    balanceSummary
  );
  const [resolvedPhone, setResolvedPhone] = (0, import_react3.useState)(
    customerPhone?.trim() || null
  );
  const [showWhatsApp, setShowWhatsApp] = (0, import_react3.useState)(false);
  const autoPrintedBillIdRef = (0, import_react3.useRef)(null);
  (0, import_react3.useEffect)(() => {
    setResolvedBalance(balanceSummary);
  }, [balanceSummary]);
  (0, import_react3.useEffect)(() => {
    setResolvedPhone(customerPhone?.trim() || null);
  }, [customerPhone]);
  (0, import_react3.useEffect)(() => {
    if (!billId && !initialBillDetail) {
      setDetail(null);
      return;
    }
    let isMounted = true;
    if (!initialBillDetail && billId) {
      setLoading(true);
    } else if (initialBillDetail) {
      setDetail(initialBillDetail);
    }
    setError(null);
    async function fetchDetailAndCustomerMeta() {
      try {
        const data = initialBillDetail ?? await getBillDetail(billId);
        if (!isMounted) return;
        setDetail(data);
        const finalBillAmt = data.bill.final_total ?? Math.max(0, Math.round((data.bill.subtotal - (data.bill.discount ?? 0)) * 100) / 100);
        const needsBalance = !balanceSummary;
        const needsPhone = !customerPhone?.trim();
        if (data.bill.is_cash_customer || !data.bill.customer_id) {
          if (needsBalance) {
            setResolvedBalance({
              openingBalance: 0,
              billAmount: finalBillAmt,
              paidAmount: data.bill.amount_paid,
              closingBalance: Math.max(
                0,
                Math.round((finalBillAmt - data.bill.amount_paid) * 100) / 100
              )
            });
          }
          return;
        }
        if (needsBalance || needsPhone) {
          try {
            const balances = await listCustomerBalances();
            const custBal = balances.find((b) => b.customer_id === data.bill.customer_id);
            if (!isMounted) return;
            if (needsPhone && custBal?.phone?.trim()) {
              setResolvedPhone(custBal.phone.trim());
            }
            if (needsBalance) {
              if (custBal) {
                const currentOutstanding = custBal.outstanding_balance;
                const billUnpaid = data.bill.outstanding_amount;
                const openingBal = Math.max(
                  0,
                  Math.round((currentOutstanding - billUnpaid) * 100) / 100
                );
                setResolvedBalance({
                  openingBalance: openingBal,
                  billAmount: finalBillAmt,
                  paidAmount: data.bill.amount_paid,
                  closingBalance: Math.round((openingBal + finalBillAmt - data.bill.amount_paid) * 100) / 100
                });
              } else {
                setResolvedBalance({
                  openingBalance: 0,
                  billAmount: finalBillAmt,
                  paidAmount: data.bill.amount_paid,
                  closingBalance: Math.round((finalBillAmt - data.bill.amount_paid) * 100) / 100
                });
              }
            }
          } catch {
            if (isMounted && needsBalance) {
              setResolvedBalance({
                openingBalance: 0,
                billAmount: finalBillAmt,
                paidAmount: data.bill.amount_paid,
                closingBalance: Math.round((finalBillAmt - data.bill.amount_paid) * 100) / 100
              });
            }
          }
        }
      } catch (err) {
        if (isMounted) {
          setError(
            err instanceof Error ? err.message : "Could not load bill details for printing."
          );
        }
      } finally {
        if (isMounted) {
          setLoading(false);
        }
      }
    }
    void fetchDetailAndCustomerMeta();
    return () => {
      isMounted = false;
    };
  }, [billId, initialBillDetail, balanceSummary, customerPhone]);
  const paymentBreakdown = (0, import_react3.useMemo)(() => {
    if (!detail) return { cash: 0, upi: 0 };
    return derivePaymentBreakdown(detail);
  }, [detail]);
  const viewModel = (0, import_react3.useMemo)(() => {
    if (!detail) return null;
    return buildPrintedBillViewModel(detail, {
      balanceSummary: resolvedBalance,
      paymentBreakdown,
      customerPhone: resolvedPhone,
      paymentMode
    });
  }, [detail, resolvedBalance, paymentBreakdown, resolvedPhone, paymentMode]);
  const qz2 = useQzThermalPrinter({ receiptContainerId: "printable-thermal-receipt" });
  (0, import_react3.useEffect)(() => {
    if (!autoPrint) {
      autoPrintedBillIdRef.current = null;
    }
  }, [autoPrint, billId]);
  (0, import_react3.useEffect)(() => {
    if (!autoPrint || !detail || loading) return;
    const currentBillId = detail.bill.bill_id;
    if (autoPrintedBillIdRef.current === currentBillId) {
      return;
    }
    const timer = setTimeout(() => {
      if (autoPrintedBillIdRef.current !== currentBillId) {
        autoPrintedBillIdRef.current = currentBillId;
        onAutoPrintDone?.();
        if (qz2.confirmedPrinter) {
          void qz2.printDirect();
        } else {
          qz2.setShowConfig(true);
        }
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [autoPrint, detail, loading, qz2, onAutoPrintDone]);
  if (!billId && !initialBillDetail) return null;
  const bill = detail?.bill;
  return /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
    import_ui.Modal,
    {
      open: Boolean(billId || initialBillDetail),
      title: "Print Tax Receipt",
      subtitle: bill ? `Receipt preview for ${bill.bill_no}` : void 0,
      onClose,
      children: [
        /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "space-y-4", children: loading ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "flex flex-col items-center justify-center p-8 text-leaf-700", children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(import_lucide_react.Loader2, { className: "h-8 w-8 animate-spin text-leaf-600 mb-2" }),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "text-sm font-semibold", children: "Preparing receipt for printing\u2026" })
        ] }) : error ? /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800", children: error }) : bill && viewModel ? /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(import_jsx_runtime.Fragment, { children: [
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
            import_ThermalPrintBar.ThermalPrintBar,
            {
              qz: qz2,
              onClose,
              onDownloadPdf: () => {
                if (detail) {
                  downloadBillReceiptPdf(detail, {
                    balanceSummary: resolvedBalance,
                    paymentBreakdown,
                    customerPhone: resolvedPhone,
                    paymentMode
                  });
                }
              },
              whatsappAction: /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
                import_ui.Button,
                {
                  type: "button",
                  variant: "primary",
                  size: "sm",
                  className: "!bg-[#25D366] hover:!bg-[#1EBE5D] text-white border-0 shadow-sm",
                  icon: import_lucide_react.MessageCircle,
                  onClick: () => setShowWhatsApp(true),
                  children: "Share on WhatsApp"
                }
              )
            }
          ),
          /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "flex justify-center bg-stone-200/60 p-4 sm:p-6 rounded-2xl overflow-x-auto", children: /* @__PURE__ */ (0, import_jsx_runtime.jsxs)(
            "div",
            {
              id: "printable-thermal-receipt",
              className: "kbn-bill-receipt w-full max-w-[320px] bg-white p-4 shadow-md border border-stone-300 font-sans text-[12.5px] leading-snug text-black",
              style: {
                fontFamily: '"Plus Jakarta Sans", "Segoe UI", Arial, Helvetica, sans-serif'
              },
              children: [
                /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "text-center space-y-0.5 pb-1.5", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "text-[22px] leading-tight font-black uppercase tracking-widest text-black", children: "KBN" }),
                  /* @__PURE__ */ (0, import_jsx_runtime.jsx)("h1", { className: "text-[15px] leading-tight font-black uppercase tracking-wider text-black", children: "KBN FRUITS" }),
                  /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "text-[11px] italic font-normal leading-snug text-black pt-0.5", children: "T/B 43, ANNA FRUITS MARKET, KOYAMBEDU, CHENNAI - 600092" }),
                  /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "text-[12px] font-bold text-black", children: "Phone: +91-6383842405" })
                ] }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "border-t border-b border-dashed border-stone-800 my-1.5 py-1 text-center", children: /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "text-[13px] font-black uppercase tracking-wider text-black", children: viewModel.billTypeLabel }) }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "space-y-1 text-[12.5px] leading-snug text-black", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "flex justify-between", children: [
                    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "font-bold", children: "Bill No:" }),
                    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "font-black uppercase", children: viewModel.billNo })
                  ] }),
                  /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "flex justify-between", children: [
                    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "font-medium", children: "Date:" }),
                    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "font-normal", children: viewModel.dateText })
                  ] }),
                  viewModel.timeText && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "flex justify-between", children: [
                    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "font-medium", children: "Time:" }),
                    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "font-normal", children: viewModel.timeText })
                  ] }),
                  /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "flex justify-between", children: [
                    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "font-normal", children: "Customer:" }),
                    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "font-normal max-w-[175px] text-right break-words", children: viewModel.customerName })
                  ] }),
                  viewModel.customerPhone && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "flex justify-between", children: [
                    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "font-medium", children: "Phone:" }),
                    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "font-normal", children: viewModel.customerPhone })
                  ] })
                ] }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "border-t border-dashed border-stone-800 my-2" }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("table", { className: "w-full text-left text-[12.5px] leading-snug border-collapse text-black", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime.jsx)("thead", { children: /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("tr", { className: "border-b-2 border-stone-800 text-[12px] font-normal", children: [
                    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("th", { className: "py-1 text-left font-normal", children: "Description" }),
                    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("th", { className: "py-1 text-center w-12 font-normal", children: "Qty" }),
                    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("th", { className: "py-1 text-right w-14 font-normal", children: "Rate" }),
                    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("th", { className: "py-1 text-right w-16 font-normal", children: "Amount" })
                  ] }) }),
                  /* @__PURE__ */ (0, import_jsx_runtime.jsx)("tbody", { className: "divide-y divide-dotted divide-stone-400", children: viewModel.items.map((item) => /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("tr", { className: "align-top", children: [
                    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("td", { className: "py-1 pr-1 font-normal", children: [
                      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "text-[13px] font-normal leading-snug", children: item.fruitName }),
                      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "text-[11.5px] font-normal text-black leading-snug", children: item.varietyName })
                    ] }),
                    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("td", { className: "py-1 text-center text-[13px] font-normal whitespace-nowrap", children: item.qtyText }),
                    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("td", { className: "py-1 text-right text-[12.5px] font-normal tabular-nums whitespace-nowrap", children: item.rateText }),
                    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("td", { className: "py-1 text-right text-[13px] font-black tabular-nums whitespace-nowrap", children: item.amountText })
                  ] }, item.id)) })
                ] }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "border-t border-dashed border-stone-800 my-2" }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "space-y-1 text-[13px] leading-snug text-black", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "flex justify-between", children: [
                    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "font-bold", children: "Amount:" }),
                    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "tabular-nums font-bold", children: [
                      "\u20B9",
                      formatReceiptMoney(viewModel.grossAmount)
                    ] })
                  ] }),
                  viewModel.hasDiscount && /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "flex justify-between text-black", children: [
                    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "font-bold", children: "Discount:" }),
                    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "tabular-nums font-bold", children: [
                      "\u2212\u20B9",
                      formatReceiptMoney(viewModel.discountAmount)
                    ] })
                  ] }),
                  /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "flex justify-between text-[14.5px] font-black pt-0.5", children: [
                    /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: "Total:" }),
                    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "tabular-nums font-black", children: [
                      "\u20B9",
                      formatReceiptMoney(viewModel.netAmount)
                    ] })
                  ] })
                ] }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "border-t-2 border-stone-800 my-2 pt-1.5 text-black", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "text-[11.5px] font-black uppercase tracking-wider text-center mb-1", children: "CUSTOMER BALANCE SUMMARY" }),
                  /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "space-y-1 text-[12.5px] leading-snug text-black", children: [
                    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "flex justify-between", children: [
                      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "font-normal", children: "Opening Balance:" }),
                      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "tabular-nums font-normal", children: [
                        "\u20B9",
                        formatReceiptMoney(viewModel.openingBalance)
                      ] })
                    ] }),
                    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "flex justify-between", children: [
                      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "font-normal", children: "Bill Amount:" }),
                      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "tabular-nums font-normal", children: [
                        "\u20B9",
                        formatReceiptMoney(viewModel.billAmount)
                      ] })
                    ] }),
                    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "flex justify-between", children: [
                      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { className: "font-normal", children: "Paid Amount:" }),
                      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "tabular-nums font-normal", children: [
                        "\u20B9",
                        formatReceiptMoney(viewModel.paidAmount)
                      ] })
                    ] }),
                    /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "flex justify-between border-t border-stone-600 pt-1 text-[13.5px] font-black", children: [
                      /* @__PURE__ */ (0, import_jsx_runtime.jsx)("span", { children: "Closing Balance:" }),
                      /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("span", { className: "tabular-nums font-black", children: [
                        "\u20B9",
                        formatReceiptMoney(viewModel.closingBalance)
                      ] })
                    ] })
                  ] })
                ] }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsx)("div", { className: "border-t border-dashed border-stone-800 my-1.5" }),
                /* @__PURE__ */ (0, import_jsx_runtime.jsxs)("div", { className: "text-center space-y-0.5 text-black", children: [
                  /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "text-[11.5px] font-black uppercase tracking-wider text-black", children: "NO RETURN, NO EXCHANGE" }),
                  /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "text-[12px] italic font-medium text-black", children: "Thank you! Visit Again!" }),
                  /* @__PURE__ */ (0, import_jsx_runtime.jsx)("p", { className: "text-[11px] font-black uppercase tracking-wider text-black pt-0.5", children: "KBN FRUITS" })
                ] })
              ]
            }
          ) })
        ] }) : null }),
        showWhatsApp && bill && viewModel && /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
          import_WhatsAppShareModal.WhatsAppShareModal,
          {
            open: showWhatsApp,
            billId: bill.bill_id,
            initialBillDetail: detail,
            customerPhone: resolvedPhone,
            closingBalance: viewModel.closingBalance,
            paymentMode,
            autoOpenWhatsApp: Boolean(resolvedPhone && normalizeIndianMobile(resolvedPhone)),
            onClose: () => setShowWhatsApp(false)
          }
        )
      ]
    }
  );
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  PrintableBillModal
});
