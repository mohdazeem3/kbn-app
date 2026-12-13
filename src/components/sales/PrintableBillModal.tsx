import { useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, MessageCircle } from 'lucide-react';
import { Button, Modal } from '@/components/ui';
import { getBillDetail } from '@/services/sales';
import { listCustomerBalances } from '@/services/accounts';
import { WhatsAppShareModal } from '@/components/sales/WhatsAppShareModal';
import { normalizeIndianMobile } from '@/services/whatsapp';
import { ThermalPrintBar } from '@/components/common/ThermalPrintBar';
import { useQzThermalPrinter } from '@/services/qzService';
import {
  buildPrintedBillViewModel,
  derivePaymentBreakdown,
  downloadBillReceiptPdf,
  formatReceiptMoney,
  type CustomerBalanceSummary,
} from '@/services/receiptPdfService';
import type { BillDetail } from '@/types/database';

export type { CustomerBalanceSummary };

interface PrintableBillModalProps {
  billId: string | null;
  initialBillDetail?: BillDetail | null;
  balanceSummary?: CustomerBalanceSummary | null;
  customerPhone?: string | null;
  paymentMode?: string | null;
  autoPrint?: boolean;
  onAutoPrintDone?: () => void;
  onClose: () => void;
}

export function PrintableBillModal({
  billId,
  initialBillDetail = null,
  balanceSummary = null,
  customerPhone = null,
  paymentMode = null,
  autoPrint = false,
  onAutoPrintDone,
  onClose,
}: PrintableBillModalProps) {
  const [detail, setDetail] = useState<BillDetail | null>(initialBillDetail);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resolvedBalance, setResolvedBalance] = useState<CustomerBalanceSummary | null>(
    balanceSummary
  );
  const [resolvedPhone, setResolvedPhone] = useState<string | null>(
    customerPhone?.trim() || null
  );
  const [showWhatsApp, setShowWhatsApp] = useState(false);
  const autoPrintedBillIdRef = useRef<string | null>(null);

  useEffect(() => {
    setResolvedBalance(balanceSummary);
  }, [balanceSummary]);

  useEffect(() => {
    setResolvedPhone(customerPhone?.trim() || null);
  }, [customerPhone]);

  useEffect(() => {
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
        const data = initialBillDetail ?? (await getBillDetail(billId!));
        if (!isMounted) return;
        setDetail(data);

        const finalBillAmt =
          data.bill.final_total ??
          Math.max(0, Math.round((data.bill.subtotal - (data.bill.discount ?? 0)) * 100) / 100);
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
              ),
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
                  closingBalance:
                    Math.round((openingBal + finalBillAmt - data.bill.amount_paid) * 100) / 100,
                });
              } else {
                setResolvedBalance({
                  openingBalance: 0,
                  billAmount: finalBillAmt,
                  paidAmount: data.bill.amount_paid,
                  closingBalance:
                    Math.round((finalBillAmt - data.bill.amount_paid) * 100) / 100,
                });
              }
            }
          } catch {
            if (isMounted && needsBalance) {
              setResolvedBalance({
                openingBalance: 0,
                billAmount: finalBillAmt,
                paidAmount: data.bill.amount_paid,
                closingBalance: Math.round((finalBillAmt - data.bill.amount_paid) * 100) / 100,
              });
            }
          }
        }
      } catch (err) {
        if (isMounted) {
          setError(
            err instanceof Error ? err.message : 'Could not load bill details for printing.'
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

  // Payment breakdown (Cash / UPI)
  const paymentBreakdown = useMemo(() => {
    if (!detail) return { cash: 0, upi: 0 };
    return derivePaymentBreakdown(detail);
  }, [detail]);

  const viewModel = useMemo(() => {
    if (!detail) return null;
    return buildPrintedBillViewModel(detail, {
      balanceSummary: resolvedBalance,
      paymentBreakdown,
      customerPhone: resolvedPhone,
      paymentMode,
    });
  }, [detail, resolvedBalance, paymentBreakdown, resolvedPhone, paymentMode]);

  // QZ Tray thermal printer hook
  const qz = useQzThermalPrinter({ receiptContainerId: 'printable-thermal-receipt' });

  // Reset auto-print lock when autoPrint is disabled or billId changes
  useEffect(() => {
    if (!autoPrint) {
      autoPrintedBillIdRef.current = null;
    }
  }, [autoPrint, billId]);

  // Handle autoPrint if requested - with single-print ref guard
  useEffect(() => {
    if (!autoPrint || !detail || loading) return;

    const currentBillId = detail.bill.bill_id;
    if (autoPrintedBillIdRef.current === currentBillId) {
      return;
    }

    const timer = setTimeout(() => {
      if (autoPrintedBillIdRef.current !== currentBillId) {
        autoPrintedBillIdRef.current = currentBillId;
        onAutoPrintDone?.();
        if (qz.confirmedPrinter) {
          void qz.printDirect();
        } else {
          qz.setShowConfig(true);
        }
      }
    }, 300);

    return () => clearTimeout(timer);
  }, [autoPrint, detail, loading, qz, onAutoPrintDone]);

  if (!billId && !initialBillDetail) return null;

  const bill = detail?.bill;

  return (
    <Modal
      open={Boolean(billId || initialBillDetail)}
      title="Print Tax Receipt"
      subtitle={bill ? `Receipt preview for ${bill.bill_no}` : undefined}
      onClose={onClose}
    >
      <div className="space-y-4">
        {loading ? (
          <div className="flex flex-col items-center justify-center p-8 text-leaf-700">
            <Loader2 className="h-8 w-8 animate-spin text-leaf-600 mb-2" />
            <p className="text-sm font-semibold">Preparing receipt for printing…</p>
          </div>
        ) : error ? (
          <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
            {error}
          </div>
        ) : bill && viewModel ? (
          <>
            {/* Top Action & Printer Bar */}
            <ThermalPrintBar
              qz={qz}
              onClose={onClose}
              onDownloadPdf={() => {
                if (detail) {
                  downloadBillReceiptPdf(detail, {
                    balanceSummary: resolvedBalance,
                    paymentBreakdown,
                    customerPhone: resolvedPhone,
                    paymentMode,
                  });
                }
              }}
              whatsappAction={
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  className="!bg-[#25D366] hover:!bg-[#1EBE5D] text-white border-0 shadow-sm"
                  icon={MessageCircle}
                  onClick={() => setShowWhatsApp(true)}
                >
                  Share on WhatsApp
                </Button>
              }
            />

            {/* Thermal Receipt Visual Preview Box */}
            <div className="flex justify-center bg-stone-200/60 p-4 sm:p-6 rounded-2xl overflow-x-auto">
              <div
                id="printable-thermal-receipt"
                className="kbn-bill-receipt w-full max-w-[320px] bg-white p-4 shadow-md border border-stone-300 font-sans text-[12.5px] leading-snug text-black"
                style={{
                  fontFamily: '"Plus Jakarta Sans", "Segoe UI", Arial, Helvetica, sans-serif',
                }}
              >
                {/* Shop Header (Standalone KBN heading + KBN FRUITS, no logo, no GST) */}
                <div className="text-center space-y-0.5 pb-1.5">
                  <div className="text-[22px] leading-tight font-black uppercase tracking-widest text-black">
                    KBN
                  </div>

                  <h1 className="text-[15px] leading-tight font-black uppercase tracking-wider text-black">
                    KBN FRUITS
                  </h1>

                  <p className="text-[11px] italic font-normal leading-snug text-black pt-0.5">
                    T/B 43, ANNA FRUITS MARKET, KOYAMBEDU, CHENNAI - 600092
                  </p>
                  <p className="text-[12px] font-bold text-black">
                    Phone: +91-6383842405
                  </p>
                </div>

                {/* Dynamic Bill Type Banner */}
                <div className="border-t border-b border-dashed border-stone-800 my-1.5 py-1 text-center">
                  <span className="text-[13px] font-black uppercase tracking-wider text-black">
                    {viewModel.billTypeLabel}
                  </span>
                </div>

                {/* Bill Information */}
                <div className="space-y-1 text-[12.5px] leading-snug text-black">
                  <div className="flex justify-between">
                    <span className="font-bold">Bill No:</span>
                    <span className="font-black uppercase">{viewModel.billNo}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="font-medium">Date:</span>
                    <span className="font-normal">{viewModel.dateText}</span>
                  </div>
                  {viewModel.timeText && (
                    <div className="flex justify-between">
                      <span className="font-medium">Time:</span>
                      <span className="font-normal">{viewModel.timeText}</span>
                    </div>
                  )}
                  <div className="flex justify-between">
                    <span className="font-normal">Customer:</span>
                    <span className="font-normal max-w-[175px] text-right break-words">
                      {viewModel.customerName}
                    </span>
                  </div>
                  {viewModel.customerPhone && (
                    <div className="flex justify-between">
                      <span className="font-medium">Phone:</span>
                      <span className="font-normal">{viewModel.customerPhone}</span>
                    </div>
                  )}
                </div>

                <div className="border-t border-dashed border-stone-800 my-2" />

                {/* 4-Column Items Table */}
                <table className="w-full text-left text-[12.5px] leading-snug border-collapse text-black">
                  <thead>
                    <tr className="border-b-2 border-stone-800 text-[12px] font-normal">
                      <th className="py-1 text-left font-normal">Description</th>
                      <th className="py-1 text-center w-12 font-normal">Qty</th>
                      <th className="py-1 text-right w-14 font-normal">Rate</th>
                      <th className="py-1 text-right w-16 font-normal">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-dotted divide-stone-400">
                    {viewModel.items.map((item) => (
                      <tr key={item.id} className="align-top">
                        <td className="py-1 pr-1 font-normal">
                          <div className="text-[13px] font-normal leading-snug">{item.fruitName}</div>
                          <div className="text-[11.5px] font-normal text-black leading-snug">
                            {item.varietyName}
                          </div>
                        </td>
                        <td className="py-1 text-center text-[13px] font-normal whitespace-nowrap">
                          {item.qtyText}
                        </td>
                        <td className="py-1 text-right text-[12.5px] font-normal tabular-nums whitespace-nowrap">
                          {item.rateText}
                        </td>
                        <td className="py-1 text-right text-[13px] font-black tabular-nums whitespace-nowrap">
                          {item.amountText}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>

                <div className="border-t border-dashed border-stone-800 my-2" />

                {/* Bill Totals */}
                <div className="space-y-1 text-[13px] leading-snug text-black">
                  <div className="flex justify-between">
                    <span className="font-bold">Amount:</span>
                    <span className="tabular-nums font-bold">
                      ₹{formatReceiptMoney(viewModel.grossAmount)}
                    </span>
                  </div>
                  {viewModel.hasDiscount && (
                    <div className="flex justify-between text-black">
                      <span className="font-bold">Discount:</span>
                      <span className="tabular-nums font-bold">
                        −₹{formatReceiptMoney(viewModel.discountAmount)}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between text-[14.5px] font-black pt-0.5">
                    <span>Total:</span>
                    <span className="tabular-nums font-black">
                      ₹{formatReceiptMoney(viewModel.netAmount)}
                    </span>
                  </div>
                </div>

                {/* Customer Balance Summary: All 4 Ledger Lines */}
                <div className="border-t-2 border-stone-800 my-2 pt-1.5 text-black">
                  <p className="text-[11.5px] font-black uppercase tracking-wider text-center mb-1">
                    CUSTOMER BALANCE SUMMARY
                  </p>
                  <div className="space-y-1 text-[12.5px] leading-snug text-black">
                    <div className="flex justify-between">
                      <span className="font-normal">Opening Balance:</span>
                      <span className="tabular-nums font-normal">
                        ₹{formatReceiptMoney(viewModel.openingBalance)}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="font-normal">Bill Amount:</span>
                      <span className="tabular-nums font-normal">
                        ₹{formatReceiptMoney(viewModel.billAmount)}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="font-normal">Paid Amount:</span>
                      <span className="tabular-nums font-normal">
                        ₹{formatReceiptMoney(viewModel.paidAmount)}
                      </span>
                    </div>
                    <div className="flex justify-between border-t border-stone-600 pt-1 text-[13.5px] font-black">
                      <span>Closing Balance:</span>
                      <span className="tabular-nums font-black">
                        ₹{formatReceiptMoney(viewModel.closingBalance)}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="border-t border-dashed border-stone-800 my-1.5" />

                {/* Footer Notes */}
                <div className="text-center space-y-0.5 text-black">
                  <p className="text-[11.5px] font-black uppercase tracking-wider text-black">
                    NO RETURN, NO EXCHANGE
                  </p>
                  <p className="text-[12px] italic font-medium text-black">
                    Thank you! Visit Again!
                  </p>
                  <p className="text-[11px] font-black uppercase tracking-wider text-black pt-0.5">
                    KBN FRUITS
                  </p>
                </div>
              </div>
            </div>
          </>
        ) : null}
      </div>

      {showWhatsApp && bill && viewModel && (
        <WhatsAppShareModal
          open={showWhatsApp}
          billId={bill.bill_id}
          initialBillDetail={detail}
          customerPhone={resolvedPhone}
          closingBalance={viewModel.closingBalance}
          paymentMode={paymentMode}
          autoOpenWhatsApp={Boolean(resolvedPhone && normalizeIndianMobile(resolvedPhone))}
          onClose={() => setShowWhatsApp(false)}
        />
      )}
    </Modal>
  );
}
