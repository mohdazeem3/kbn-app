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

// src/services/whatsapp.ts
var whatsapp_exports = {};
__export(whatsapp_exports, {
  buildWhatsAppChatUrl: () => buildWhatsAppChatUrl,
  copyToClipboard: () => copyToClipboard,
  derivePaymentMode: () => derivePaymentMode,
  formatDisplayPhone: () => formatDisplayPhone,
  formatIndianAmount: () => formatIndianAmount,
  generateWhatsAppInvoiceMessage: () => generateWhatsAppInvoiceMessage,
  normalizeIndianMobile: () => normalizeIndianMobile,
  openWhatsAppChat: () => openWhatsAppChat
});
module.exports = __toCommonJS(whatsapp_exports);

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
function getTrayWeightKg(quantity, unit) {
  if (normalizeInventoryUnit(unit) !== "tray") return null;
  if (!Number.isFinite(quantity) || quantity <= 0) return 0;
  return quantity * TRAY_WEIGHT_KG;
}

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
function formatDisplayPhone(normalizedOrRaw) {
  if (!normalizedOrRaw) return "";
  const digits = normalizedOrRaw.replace(/\D/g, "");
  if (digits.length === 10) {
    return `+91 ${digits.slice(0, 5)} ${digits.slice(5)}`;
  }
  if (digits.length === 12 && digits.startsWith("91")) {
    const main = digits.slice(2);
    return `+91 ${main.slice(0, 5)} ${main.slice(5)}`;
  }
  return normalizedOrRaw.trim().startsWith("+") ? normalizedOrRaw.trim() : `+${digits}`;
}
function formatIndianAmount(amount) {
  if (!Number.isFinite(amount)) return "0";
  const isWhole = Math.round(amount) === amount;
  return amount.toLocaleString("en-IN", {
    minimumFractionDigits: isWhole ? 0 : 2,
    maximumFractionDigits: 2
  });
}
function derivePaymentMode(bill, allocations, explicitMode) {
  if (explicitMode) {
    const upper = explicitMode.toUpperCase();
    if (["CASH", "CREDIT", "UPI", "SPLIT"].includes(upper)) {
      return upper;
    }
  }
  if (bill.amount_paid <= 0) {
    return "CREDIT";
  }
  const activeAllocs = (allocations ?? []).filter((a) => a.status === "active" && a.amount > 0);
  const hasCash = activeAllocs.some((a) => a.mode === "cash");
  const hasUpi = activeAllocs.some((a) => a.mode === "upi");
  if (hasCash && hasUpi) return "SPLIT";
  if (hasUpi && !hasCash) return "UPI";
  if (hasCash && !hasUpi) return "CASH";
  return "CASH";
}
function generateWhatsAppInvoiceMessage({
  bill,
  items,
  closingBalance,
  paymentMode,
  coolyCharges = 0
}) {
  const separator = "--------------------------------";
  const cleanBillNo = bill.bill_no.replace(/^#/, "");
  const formattedDate = formatDisplayDate(bill.bill_date);
  const customerName = bill.customer_name_snapshot || (bill.is_cash_customer ? "Cash Customer" : "Customer");
  const mode = derivePaymentMode(bill, void 0, paymentMode);
  const itemLines = items.map((item, idx) => {
    const num = idx + 1;
    const fruit = item.fruit_name_snapshot || "Fruit";
    const variety = item.variety_name_snapshot || "Standard";
    const itemUnit = normalizeInventoryUnit(item.unit);
    const qty = item.boxes;
    const rate = formatIndianAmount(item.sell_rate);
    const lineTotal = formatIndianAmount(item.line_total);
    if (itemUnit === "tray") {
      const kg = getTrayWeightKg(qty, "tray") ?? qty * 20;
      return `${num}. ${fruit} (${variety}) - ${qty} TRAY (${kg} kg) @ Rs.${rate}/kg = Rs.${lineTotal}`;
    }
    return `${num}. ${fruit} (${variety}) - ${qty} BOX @ Rs.${rate} = Rs.${lineTotal}`;
  });
  const grossAmount = formatIndianAmount(bill.subtotal);
  const discountVal = Number(bill.discount || 0);
  const finalBillAmt = Number(
    bill.final_total ?? (discountVal > 0 ? bill.subtotal - discountVal : bill.subtotal)
  );
  const cooly = formatIndianAmount(coolyCharges);
  const netTotal = formatIndianAmount(finalBillAmt + coolyCharges);
  const paidAmount = formatIndianAmount(bill.amount_paid);
  const closingBal = formatIndianAmount(Math.max(0, closingBalance));
  const lines = [
    "\u{1F34D} KBN FRUITS \u{1F34D}",
    "T/B 43,ANNA FRUITS MARKET, KOYAMBEDU, CHENNAI - 600092",
    separator,
    `\u{1F9FE} INVOICE #${cleanBillNo}`,
    `\u{1F4C5} Date: ${formattedDate}`,
    `\u{1F464} Customer: ${customerName}`,
    `\u{1F4B3} Mode: ${mode}`,
    separator,
    "ITEMS PURCHASED:",
    ...itemLines,
    separator,
    `Gross Amount: Rs. ${grossAmount}`,
    ...discountVal > 0 ? [`Discount: -Rs. ${formatIndianAmount(discountVal)}`] : [],
    ...coolyCharges > 0 ? [`Cooly Charges: Rs. ${cooly}`] : [],
    `NET TOTAL: Rs. ${netTotal}`,
    `Paid Amount: Rs. ${paidAmount}`,
    `CLOSING BALANCE: Rs. ${closingBal}`,
    separator,
    "Thank you for your business!"
  ];
  return lines.join("\n");
}
function buildWhatsAppChatUrl(phone, message) {
  const normalized = normalizeIndianMobile(phone);
  const recipient = normalized ?? phone.replace(/\D/g, "");
  const encoded = encodeURIComponent(message);
  return `https://wa.me/${recipient}?text=${encoded}`;
}
function openWhatsAppChat(phone, message) {
  const url = buildWhatsAppChatUrl(phone, message);
  return window.open(url, "_blank", "noopener,noreferrer");
}
async function copyToClipboard(text) {
  try {
    if (navigator?.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (err) {
    console.warn("Clipboard API failed, trying document.execCommand", err);
  }
  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.style.position = "fixed";
    textarea.style.left = "-999999px";
    textarea.style.top = "-999999px";
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    const success = document.execCommand("copy");
    document.body.removeChild(textarea);
    return success;
  } catch (err) {
    console.error("Fallback clipboard copy failed", err);
    return false;
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  buildWhatsAppChatUrl,
  copyToClipboard,
  derivePaymentMode,
  formatDisplayPhone,
  formatIndianAmount,
  generateWhatsAppInvoiceMessage,
  normalizeIndianMobile,
  openWhatsAppChat
});
