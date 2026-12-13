var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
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
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/services/qzService.ts
var qzService_exports = {};
__export(qzService_exports, {
  buildThermalReceiptHtml: () => buildThermalReceiptHtml,
  clearConfirmedPrinter: () => clearConfirmedPrinter,
  connectQz: () => connectQz,
  disconnectQz: () => disconnectQz,
  findSuggestedPrinter: () => findSuggestedPrinter,
  getConfirmedPrinter: () => getConfirmedPrinter,
  getDefaultPrinter: () => getDefaultPrinter,
  initQzSecurity: () => initQzSecurity,
  isQzActive: () => isQzActive,
  listAvailablePrinters: () => listAvailablePrinters,
  printReceiptViaQz: () => printReceiptViaQz,
  setConfirmedPrinter: () => setConfirmedPrinter,
  useQzThermalPrinter: () => useQzThermalPrinter
});
module.exports = __toCommonJS(qzService_exports);
var import_react = require("react");
var import_qz_tray = __toESM(require("qz-tray"), 1);
var CONFIRMED_PRINTER_KEY = "kbn_confirmed_qz_printer";
var isConnectingPromise = null;
var isPrintJobRunning = false;
function initQzSecurity(options) {
  if (!options) return;
  if (options.certificateUrl) {
    import_qz_tray.default.security.setCertificatePromise((resolve, reject) => {
      fetch(options.certificateUrl).then((res) => {
        if (!res.ok) throw new Error(`Failed to fetch certificate: ${res.statusText}`);
        return res.text();
      }).then(resolve).catch(reject);
    });
  }
  if (options.signatureEndpoint) {
    import_qz_tray.default.security.setSignatureAlgorithm("SHA512");
    import_qz_tray.default.security.setSignaturePromise((toSign) => {
      return (resolve, reject) => {
        fetch(options.signatureEndpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ request: toSign })
        }).then((res) => {
          if (!res.ok) throw new Error(`Signature endpoint error: ${res.statusText}`);
          return res.text();
        }).then(resolve).catch(reject);
      };
    });
  }
}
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
async function disconnectQz() {
  if (isQzActive()) {
    try {
      await import_qz_tray.default.websocket.disconnect();
    } catch {
    }
  }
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
async function getDefaultPrinter() {
  try {
    await connectQz();
    const defaultPrinter = await import_qz_tray.default.printers.getDefault();
    return defaultPrinter ? defaultPrinter.trim() : null;
  } catch {
    return null;
  }
}
function findSuggestedPrinter(printers, defaultPrinter) {
  if (!printers || printers.length === 0) return null;
  const patterns = [
    /tvs.*3200/i,
    /rp\s*3200/i,
    /rp3200/i,
    /tvs/i,
    /pos-?80/i,
    /thermal/i,
    /receipt/i
  ];
  for (const pattern of patterns) {
    const match = printers.find((p) => pattern.test(p));
    if (match) return match;
  }
  if (defaultPrinter && printers.includes(defaultPrinter)) {
    return defaultPrinter;
  }
  return null;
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
  const [confirmedPrinter, setConfirmedPrinterState] = (0, import_react.useState)(getConfirmedPrinter());
  const [isConnected, setIsConnected] = (0, import_react.useState)(isQzActive());
  const [availablePrinters, setAvailablePrinters] = (0, import_react.useState)([]);
  const [isPrinting, setIsPrinting] = (0, import_react.useState)(false);
  const [printSuccess, setPrintSuccess] = (0, import_react.useState)(false);
  const [error, setError] = (0, import_react.useState)(null);
  const [showConfig, setShowConfig] = (0, import_react.useState)(!getConfirmedPrinter());
  const [isLoadingPrinters, setIsLoadingPrinters] = (0, import_react.useState)(false);
  (0, import_react.useEffect)(() => {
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
  const refreshPrinters = (0, import_react.useCallback)(async () => {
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
  const confirmPrinter = (0, import_react.useCallback)((printerName) => {
    setConfirmedPrinter(printerName);
    setConfirmedPrinterState(printerName);
    setShowConfig(false);
    setError(null);
  }, []);
  const resetPrinter = (0, import_react.useCallback)(() => {
    clearConfirmedPrinter();
    setConfirmedPrinterState(null);
    setShowConfig(true);
  }, []);
  const printDirect = (0, import_react.useCallback)(async () => {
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
  const printBrowser = (0, import_react.useCallback)(() => {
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
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  buildThermalReceiptHtml,
  clearConfirmedPrinter,
  connectQz,
  disconnectQz,
  findSuggestedPrinter,
  getConfirmedPrinter,
  getDefaultPrinter,
  initQzSecurity,
  isQzActive,
  listAvailablePrinters,
  printReceiptViaQz,
  setConfirmedPrinter,
  useQzThermalPrinter
});
