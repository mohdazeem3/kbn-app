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

// src/services/receiptPdfService.ts
var receiptPdfService_exports = {};
__export(receiptPdfService_exports, {
  buildPrintedBillViewModel: () => buildPrintedBillViewModel,
  derivePaymentBreakdown: () => derivePaymentBreakdown,
  downloadBillReceiptPdf: () => downloadBillReceiptPdf,
  formatBillReceiptTime: () => formatBillReceiptTime,
  formatReceiptMoney: () => formatReceiptMoney,
  formatSeparatedReceiptTotalQty: () => formatSeparatedReceiptTotalQty,
  generateBillReceiptPdf: () => generateBillReceiptPdf,
  resolvePrintedBillTypeLabel: () => resolvePrintedBillTypeLabel
});
module.exports = __toCommonJS(receiptPdfService_exports);
var import_jspdf = __toESM(require_jspdf_node_shim(), 1);
var import_jspdf_autotable = __toESM(require_jspdf_autotable_shim(), 1);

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

// src/services/receiptPdfService.ts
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
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  buildPrintedBillViewModel,
  derivePaymentBreakdown,
  downloadBillReceiptPdf,
  formatBillReceiptTime,
  formatReceiptMoney,
  formatSeparatedReceiptTotalQty,
  generateBillReceiptPdf,
  resolvePrintedBillTypeLabel
});
