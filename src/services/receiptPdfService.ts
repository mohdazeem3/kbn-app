import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { formatDisplayDate } from '@/services/inventory';
import { normalizeInventoryUnit, summarizePackageCounts } from '@/services/unitHelpers';
import type { BillDetail } from '@/types/database';

export interface CustomerBalanceSummary {
  openingBalance: number;
  billAmount: number;
  paidAmount: number;
  closingBalance: number;
}

export interface ReceiptPdfOptions {
  balanceSummary?: CustomerBalanceSummary | null;
  paymentBreakdown?: { cash: number; upi: number };
  customerPhone?: string | null;
  paymentMode?: string | null;
}

export interface PrintedBillItemRow {
  id: string;
  fruitName: string;
  varietyName: string;
  unit: 'box' | 'tray';
  qtyText: string;
  rateText: string;
  amountText: string;
}

export interface PrintedBillViewModel {
  billNo: string;
  billTypeLabel: string;
  dateText: string;
  timeText: string;
  customerName: string;
  customerPhone: string | null;
  items: PrintedBillItemRow[];
  itemCount: number;
  totalQtyText: string;
  totalBoxes: number;
  totalTrays: number;
  grossAmount: number;
  discountAmount: number;
  hasDiscount: boolean;
  netAmount: number;
  cashPaid: number;
  upiPaid: number;
  totalPaid: number;
  balanceDue: number;
  openingBalance: number;
  billAmount: number;
  paidAmount: number;
  closingBalance: number;
  note: string | null;
}

function roundMoney(value: number): number {
  return Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100;
}

export function formatReceiptMoney(amount: number): string {
  if (!Number.isFinite(amount)) return '0';
  const rounded = roundMoney(amount);
  const isWhole = Math.round(rounded) === rounded;
  return rounded.toLocaleString('en-IN', {
    minimumFractionDigits: isWhole ? 0 : 2,
    maximumFractionDigits: 2,
  });
}

export function formatBillReceiptTime(isoTimestamp?: string | null): string {
  if (!isoTimestamp) return '';
  const d = new Date(isoTimestamp);
  if (Number.isNaN(d.getTime())) return '';
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    })
      .format(d)
      .toUpperCase();
  } catch {
    return '';
  }
}

/**
 * Formats total package counts without converting or combining Box and Tray units,
 * and without appending Tray kg weights.
 */
export function formatSeparatedReceiptTotalQty(totalBoxes: number, totalTrays: number): string {
  const parts: string[] = [];
  if (totalBoxes > 0 || totalTrays === 0) {
    parts.push(`${totalBoxes} ${Math.abs(totalBoxes) === 1 ? 'Box' : 'Boxes'}`);
  }
  if (totalTrays > 0) {
    parts.push(`${totalTrays} ${Math.abs(totalTrays) === 1 ? 'Tray' : 'Trays'}`);
  }
  return parts.join(', ');
}

export function resolvePrintedBillTypeLabel(params: {
  status: string;
  isCashCustomer: boolean;
  paymentStatus: string;
  amountPaid: number;
  outstandingAmount: number;
  cashPaid: number;
  upiPaid: number;
  explicitMode?: string | null;
}): string {
  if (params.status === 'cancelled') return 'CANCELLED BILL';

  const modeUpper = params.explicitMode?.trim().toUpperCase() || '';
  const hasCash = params.cashPaid > 0;
  const hasUpi = params.upiPaid > 0;

  if (params.isCashCustomer) {
    if (hasCash && hasUpi) return 'CASH + UPI BILL';
    if (hasUpi && !hasCash) return 'UPI BILL';
    if (modeUpper === 'SPLIT') return 'CASH + UPI BILL';
    if (modeUpper === 'UPI') return 'UPI BILL';
    return 'CASH BILL';
  }

  const isPaid = params.paymentStatus === 'paid' || roundMoney(params.outstandingAmount) <= 0;
  if (isPaid) {
    if (hasCash && hasUpi) return 'CASH + UPI BILL';
    if (hasUpi && !hasCash) return 'UPI BILL';
    if (hasCash && !hasUpi) return 'CASH BILL';
    if (modeUpper === 'SPLIT') return 'CASH + UPI BILL';
    if (modeUpper === 'UPI') return 'UPI BILL';
    if (modeUpper === 'CASH') return 'CASH BILL';
    return 'PAID BILL';
  }

  if (params.amountPaid > 0 || params.paymentStatus === 'partial') {
    return 'PARTIAL CREDIT BILL';
  }

  return 'CREDIT BILL';
}

export function derivePaymentBreakdown(
  detail: BillDetail,
  override?: { cash: number; upi: number }
): { cash: number; upi: number } {
  if (override) {
    return {
      cash: roundMoney(override.cash),
      upi: roundMoney(override.upi),
    };
  }
  let cash = 0;
  let upi = 0;
  for (const pa of detail.paymentAllocations) {
    if (pa.status === 'active') {
      if (pa.mode === 'cash') cash += pa.amount;
      if (pa.mode === 'upi') upi += pa.amount;
    }
  }
  return {
    cash: roundMoney(cash),
    upi: roundMoney(upi),
  };
}

export function buildPrintedBillViewModel(
  detail: BillDetail,
  options?: ReceiptPdfOptions
): PrintedBillViewModel {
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

  const itemRows: PrintedBillItemRow[] = items.map((item) => {
    const unit = normalizeInventoryUnit(item.unit);
    const qtyText = unit === 'tray' ? `${item.boxes} Tr` : `${item.boxes} Bx`;
    const rateFormatted = formatReceiptMoney(item.sell_rate);
    const rateText = unit === 'tray' ? `${rateFormatted}/kg` : rateFormatted;
    const amountText = formatReceiptMoney(item.line_total);
    return {
      id: item.id,
      fruitName: item.fruit_name_snapshot,
      varietyName: item.variety_name_snapshot,
      unit,
      qtyText,
      rateText,
      amountText,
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
    explicitMode: options?.paymentMode,
  });

  const cleanPhone = options?.customerPhone?.trim() || null;

  return {
    billNo: bill.bill_no,
    billTypeLabel,
    dateText: formatDisplayDate(bill.bill_date),
    timeText: formatBillReceiptTime(bill.created_at),
    customerName:
      bill.customer_name_snapshot || (bill.is_cash_customer ? 'Cash Customer' : 'Customer'),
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
    note: bill.note?.trim() || null,
  };
}

function renderBillReceiptPdfContent(
  doc: jsPDF,
  vm: PrintedBillViewModel
): number {
  const pageWidth = 80; // Standard 80mm receipt roll width
  const marginX = 4.5;
  const printableWidth = pageWidth - marginX * 2; // 71mm
  const centerX = pageWidth / 2;
  const rightX = pageWidth - marginX;

  // 1. Shop Header (No logo, no GST details)
  let currentY = 8;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(17);
  doc.setTextColor(0, 0, 0);
  doc.text('KBN', centerX, currentY, { align: 'center' });

  currentY += 5.2;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11.5);
  doc.text('KBN FRUITS', centerX, currentY, { align: 'center' });

  currentY += 4.2;
  doc.setFont('helvetica', 'italic');
  doc.setFontSize(7.2);
  const addrLines = doc.splitTextToSize(
    'T/B 43, ANNA FRUITS MARKET, KOYAMBEDU, CHENNAI - 600092',
    printableWidth
  ) as string[];
  doc.text(addrLines, centerX, currentY, { align: 'center' });
  if (addrLines.length > 1) {
    currentY += (addrLines.length - 1) * 3.2;
  }

  currentY += 4;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.text('Phone: +91-6383842405', centerX, currentY, { align: 'center' });

  // Dashed Divider + Dynamic Bill Type Banner
  currentY += 3.2;
  doc.setLineDashPattern([1, 1], 0);
  doc.setLineWidth(0.25);
  doc.line(marginX, currentY, rightX, currentY);

  currentY += 4.5;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.text(vm.billTypeLabel, centerX, currentY, { align: 'center' });

  currentY += 2.8;
  doc.line(marginX, currentY, rightX, currentY);

  // 2. Bill Information
  currentY += 4.5;
  doc.setFontSize(8.2);
  doc.setFont('helvetica', 'bold');
  doc.text('Bill No:', marginX, currentY);
  doc.text(vm.billNo, rightX, currentY, { align: 'right' });

  currentY += 4.2;
  doc.setFont('helvetica', 'normal');
  doc.text('Date:', marginX, currentY);
  doc.setFont('helvetica', 'bold');
  doc.text(vm.dateText, rightX, currentY, { align: 'right' });

  if (vm.timeText) {
    currentY += 4.2;
    doc.setFont('helvetica', 'normal');
    doc.text('Time:', marginX, currentY);
    doc.setFont('helvetica', 'bold');
    doc.text(vm.timeText, rightX, currentY, { align: 'right' });
  }

  currentY += 4.2;
  doc.setFont('helvetica', 'bold');
  doc.text('Customer:', marginX, currentY);
  const custLines = doc.splitTextToSize(vm.customerName, printableWidth - 18) as string[];
  doc.text(custLines, rightX, currentY, { align: 'right' });
  if (custLines.length > 1) {
    currentY += (custLines.length - 1) * 3.6;
  }

  if (vm.customerPhone) {
    currentY += 4.2;
    doc.setFont('helvetica', 'normal');
    doc.text('Phone:', marginX, currentY);
    doc.setFont('helvetica', 'bold');
    doc.text(vm.customerPhone, rightX, currentY, { align: 'right' });
  }

  currentY += 2.8;
  doc.line(marginX, currentY, rightX, currentY);

  // 3. Items Table (4 Columns: Description | Qty | Rate | Amount)
  const tableRows = vm.items.map((item) => [
    `${item.fruitName}\n${item.varietyName}`,
    item.qtyText,
    item.rateText,
    item.amountText,
  ]);

  autoTable(doc, {
    startY: currentY + 1.5,
    margin: { left: marginX, right: marginX },
    tableWidth: printableWidth,
    head: [['Description', 'Qty', 'Rate', 'Amount']],
    body: tableRows,
    theme: 'plain',
    styles: {
      font: 'helvetica',
      fontSize: 8,
      fontStyle: 'bold',
      textColor: [0, 0, 0],
      cellPadding: { top: 1.4, right: 0.7, bottom: 1.4, left: 0.7 },
      overflow: 'linebreak',
    },
    headStyles: {
      fontStyle: 'bold',
      fontSize: 8.2,
      lineWidth: { bottom: 0.35 },
      lineColor: [0, 0, 0],
    },
    columnStyles: {
      0: { cellWidth: 28.5, halign: 'left' },
      1: { cellWidth: 12, halign: 'center' },
      2: { cellWidth: 14.5, halign: 'right' },
      3: { cellWidth: 16, halign: 'right' },
    },
  });

  const lastTable = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable;
  currentY = (lastTable ? lastTable.finalY : currentY + 16) + 2.2;

  doc.setLineDashPattern([1, 1], 0);
  doc.setLineWidth(0.25);
  doc.line(marginX, currentY, rightX, currentY);

  // 4. Bill Totals (Amount, Discount if applicable, Total)
  currentY += 4.5;
  doc.setFontSize(8.5);
  doc.setFont('helvetica', 'bold');
  doc.text('Amount:', marginX, currentY);
  doc.text(`Rs. ${formatReceiptMoney(vm.grossAmount)}`, rightX, currentY, { align: 'right' });

  if (vm.hasDiscount) {
    currentY += 4.3;
    doc.setFontSize(8.2);
    doc.setFont('helvetica', 'bold');
    doc.text('Discount:', marginX, currentY);
    doc.text(`-Rs. ${formatReceiptMoney(vm.discountAmount)}`, rightX, currentY, { align: 'right' });
  }

  currentY += 4.8;
  doc.setFontSize(10);
  doc.setFont('helvetica', 'bold');
  doc.text('Total:', marginX, currentY);
  doc.text(`Rs. ${formatReceiptMoney(vm.netAmount)}`, rightX, currentY, { align: 'right' });

  // 5. Customer Balance Summary (4 Mandatory Ledger Lines)
  currentY += 3.2;
  doc.setLineDashPattern([], 0);
  doc.setLineWidth(0.4);
  doc.line(marginX, currentY, rightX, currentY);

  currentY += 4.2;
  doc.setFontSize(8.2);
  doc.setFont('helvetica', 'bold');
  doc.text('CUSTOMER BALANCE SUMMARY', centerX, currentY, { align: 'center' });

  currentY += 4.3;
  doc.setFontSize(8.2);
  doc.setFont('helvetica', 'bold');
  doc.text('Opening Balance:', marginX, currentY);
  doc.text(`Rs. ${formatReceiptMoney(vm.openingBalance)}`, rightX, currentY, { align: 'right' });

  currentY += 4.2;
  doc.text('Bill Amount:', marginX, currentY);
  doc.text(`Rs. ${formatReceiptMoney(vm.billAmount)}`, rightX, currentY, { align: 'right' });

  currentY += 4.2;
  doc.text('Paid Amount:', marginX, currentY);
  doc.text(`Rs. ${formatReceiptMoney(vm.paidAmount)}`, rightX, currentY, { align: 'right' });

  currentY += 2.2;
  doc.setLineWidth(0.25);
  doc.line(marginX, currentY, rightX, currentY);

  currentY += 4.3;
  doc.setFontSize(9);
  doc.setFont('helvetica', 'bold');
  doc.text('Closing Balance:', marginX, currentY);
  doc.text(`Rs. ${formatReceiptMoney(vm.closingBalance)}`, rightX, currentY, { align: 'right' });

  // 6. Footer (policy and sign-off)
  currentY += 3.5;
  doc.setLineDashPattern([1, 1], 0);
  doc.setLineWidth(0.25);
  doc.line(marginX, currentY, rightX, currentY);

  currentY += 4.3;
  doc.setFontSize(8);
  doc.setFont('helvetica', 'bold');
  doc.text('NO RETURN, NO EXCHANGE', centerX, currentY, { align: 'center' });

  currentY += 4;
  doc.setFont('helvetica', 'italic');
  doc.setFontSize(8.2);
  doc.text('Thank you! Visit Again!', centerX, currentY, { align: 'center' });

  currentY += 3.8;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.text('KBN FRUITS', centerX, currentY, { align: 'center' });

  return currentY;
}

/**
 * Generates an 80mm thermal receipt PDF visually matching the redesigned
 * PrintableBillModal HTML/QZ thermal receipt with compact dynamic height.
 */
export function generateBillReceiptPdf(
  detail: BillDetail,
  options?: ReceiptPdfOptions
): jsPDF {
  const vm = buildPrintedBillViewModel(detail, options);
  const pageWidth = 80; // Standard 80mm receipt roll width

  // Two-pass exact height measurement avoids bottom clipping and trailing blank space
  const estimateHeight = Math.max(220, 110 + vm.items.length * 14);
  const measureDoc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: [pageWidth, estimateHeight],
  });
  const endY = renderBillReceiptPdfContent(measureDoc, vm);
  const exactHeight = Math.max(85, Math.ceil(endY + 5));

  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: [pageWidth, exactHeight],
  });
  renderBillReceiptPdfContent(doc, vm);

  return doc;
}

/**
 * Generates and triggers direct browser download of the bill receipt PDF.
 */
export function downloadBillReceiptPdf(
  detail: BillDetail,
  options?: ReceiptPdfOptions
): void {
  const doc = generateBillReceiptPdf(detail, options);
  const fileName = `Receipt_${detail.bill.bill_no || 'Bill'}.pdf`;
  doc.save(fileName);
}
