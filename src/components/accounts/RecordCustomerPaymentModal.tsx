import { useEffect, useMemo, useState } from 'react';
import { IndianRupee, Loader2, Percent, Smartphone } from 'lucide-react';
import { AlertBanner, Badge, Button, FieldWrap, Modal, TextInput } from '@/components/ui';
import {
  addCustomerPayment,
  allocateSequentialSettlement,
  sortBillsOldestFirst,
  type SequentialSettlementBreakdownItem,
} from '@/services/accounts';
import { formatDisplayDate, generateIdempotencyKey, getLocalIsoDate } from '@/services/inventory';
import type { BillBalance, CustomerPaymentAllocationInput, PaymentMode } from '@/types/database';

interface RecordCustomerPaymentModalProps {
  open: boolean;
  customerId: string;
  customerName: string;
  openingBalanceId: string | null;
  openingBalanceOutstanding: number;
  unpaidBills: BillBalance[];
  onClose: () => void;
  onSaved: (summary: { amount: number; discount: number; mode: PaymentMode }) => void;
}

interface AllocationTarget {
  key: string;
  kind: 'opening_balance' | 'bill';
  id: string;
  title: string;
  meta: string;
  outstanding: number;
}

function roundMoney(n: number): number {
  return Math.round(n * 100) / 100;
}

const NO_SPINNER_INPUT_CLASS =
  'no-spinner [appearance:textfield] [-moz-appearance:textfield] [&::-webkit-outer-spin-button]:[-webkit-appearance:none] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-outer-spin-button]:m-0 [&::-webkit-outer-spin-button]:hidden [&::-webkit-inner-spin-button]:[-webkit-appearance:none] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-inner-spin-button]:m-0 [&::-webkit-inner-spin-button]:hidden';

export function RecordCustomerPaymentModal({
  open,
  customerId,
  customerName,
  openingBalanceId,
  openingBalanceOutstanding,
  unpaidBills,
  onClose,
  onSaved,
}: RecordCustomerPaymentModalProps) {
  const [mode, setMode] = useState<PaymentMode>('cash');
  const [paymentDate, setPaymentDate] = useState(() => getLocalIsoDate());
  const [note, setNote] = useState('');
  const [appliedAmountInput, setAppliedAmountInput] = useState('');
  const [discountInput, setDiscountInput] = useState('');
  const [idempotencyKey, setIdempotencyKey] = useState(() => generateIdempotencyKey());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const sortedUnpaidBills = useMemo(
    () =>
      sortBillsOldestFirst(
        unpaidBills.filter((bill) => bill.status === 'active' && bill.outstanding_amount > 0)
      ),
    [unpaidBills]
  );

  const targets = useMemo<AllocationTarget[]>(() => {
    const list: AllocationTarget[] = [];
    for (const bill of sortedUnpaidBills) {
      const billValue =
        bill.net_subtotal ??
        bill.final_total ??
        (bill.discount ? bill.subtotal - bill.discount : bill.subtotal);
      list.push({
        key: `bill:${bill.bill_id}`,
        kind: 'bill',
        id: bill.bill_id,
        title: bill.bill_no,
        meta: `${formatDisplayDate(bill.bill_date)} • Bill ₹${billValue.toLocaleString('en-IN')}`,
        outstanding: bill.outstanding_amount,
      });
    }
    if (openingBalanceId && openingBalanceOutstanding > 0) {
      list.push({
        key: `ob:${openingBalanceId}`,
        kind: 'opening_balance',
        id: openingBalanceId,
        title: 'Opening Balance',
        meta: '',
        outstanding: openingBalanceOutstanding,
      });
    }
    return list;
  }, [openingBalanceId, openingBalanceOutstanding, sortedUnpaidBills]);

  useEffect(() => {
    if (!open) return;
    setMode('cash');
    setPaymentDate(getLocalIsoDate());
    setNote('');
    setAppliedAmountInput('');
    setDiscountInput('');
    setIdempotencyKey(generateIdempotencyKey());
    setError(null);
  }, [open]);

  const allocationSummary = useMemo(() => {
    const totalDueAcrossTargets = roundMoney(
      targets.reduce((sum, t) => roundMoney(sum + roundMoney(t.outstanding)), 0)
    );
    const totalDuePaise = Math.round(totalDueAcrossTargets * 100);

    let appliedInputAmount = 0;
    let appliedError: string | null = null;
    const rawApplied = appliedAmountInput.trim();
    if (rawApplied !== '') {
      const parsedApplied = Number(rawApplied);
      if (!Number.isFinite(parsedApplied) || parsedApplied < 0) {
        appliedError = 'Enter a valid positive amount to apply.';
      } else {
        appliedInputAmount = roundMoney(parsedApplied);
        if (Math.round(appliedInputAmount * 100) > totalDuePaise) {
          appliedError = `Amount to apply (₹${appliedInputAmount.toLocaleString('en-IN')}) cannot exceed total outstanding balance (₹${totalDueAcrossTargets.toLocaleString('en-IN')}).`;
        }
      }
    }

    let discountAmount = 0;
    let discountError: string | null = null;
    const rawDiscount = discountInput.trim();
    if (rawDiscount !== '') {
      const parsedDiscount = Number(rawDiscount);
      if (!Number.isFinite(parsedDiscount) || parsedDiscount < 0) {
        discountError = 'Discount cannot be negative.';
      } else {
        discountAmount = roundMoney(parsedDiscount);
        const discountPaise = Math.round(discountAmount * 100);
        const appliedPaise = Math.round(appliedInputAmount * 100);
        if (!appliedError && appliedPaise > 0 && discountPaise > appliedPaise) {
          discountError = `Discount cannot exceed Amount to Apply (₹${appliedInputAmount.toLocaleString('en-IN')}).`;
        } else if (discountPaise > totalDuePaise) {
          discountError = `Discount cannot exceed total outstanding balance (₹${totalDueAcrossTargets.toLocaleString('en-IN')}).`;
        }
      }
    }

    let totalApplied = 0;
    let amountToReceive = 0;
    let selectedCount = 0;
    let allocatedByKey: Record<string, number> = {};
    let paymentAllocations: CustomerPaymentAllocationInput[] = [];
    let discountAllocations: CustomerPaymentAllocationInput[] = [];
    let targetBreakdown: Record<string, SequentialSettlementBreakdownItem> = {};

    const hasAppliedAmount = appliedInputAmount > 0;
    const hasDiscount = discountAmount > 0;
    const effectivePaymentAmount = hasAppliedAmount
      ? roundMoney((Math.round(appliedInputAmount * 100) - Math.round(discountAmount * 100)) / 100)
      : 0;

    if (!appliedError && !discountError && (hasAppliedAmount || hasDiscount) && targets.length > 0) {
      try {
        const sequential = allocateSequentialSettlement({
          bills: sortedUnpaidBills.map((bill) => ({
            key: `bill:${bill.bill_id}`,
            bill_id: bill.bill_id,
            bill_date: bill.bill_date,
            created_at: bill.created_at,
            outstanding: bill.outstanding_amount,
          })),
          openingBalance:
            openingBalanceId && openingBalanceOutstanding > 0
              ? {
                  key: `ob:${openingBalanceId}`,
                  id: openingBalanceId,
                  outstanding: openingBalanceOutstanding,
                }
              : null,
          paymentAmount: effectivePaymentAmount,
          discountAmount,
        });
        totalApplied = sequential.totalApplied;
        amountToReceive = sequential.paymentAmount;
        selectedCount = sequential.selectedCount;
        allocatedByKey = sequential.allocatedByKey;
        paymentAllocations = sequential.paymentAllocations;
        discountAllocations = sequential.discountAllocations;
        targetBreakdown = sequential.targetBreakdown;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Invalid settlement allocation.';
        if (hasAppliedAmount) {
          appliedError = msg;
        } else {
          discountError = msg;
        }
      }
    }

    const remainingDue = roundMoney(Math.max(0, totalDueAcrossTargets - totalApplied));

    return {
      appliedInputAmount,
      totalApplied,
      totalDueAcrossTargets,
      discountAmount,
      amountToReceive,
      remainingDue,
      selectedCount,
      appliedError,
      discountError,
      allocatedByKey,
      paymentAllocations,
      discountAllocations,
      targetBreakdown,
    };
  }, [
    targets,
    sortedUnpaidBills,
    openingBalanceId,
    openingBalanceOutstanding,
    appliedAmountInput,
    discountInput,
  ]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setError(null);

    if (allocationSummary.appliedError) {
      setError(allocationSummary.appliedError);
      return;
    }
    if (allocationSummary.discountError) {
      setError(allocationSummary.discountError);
      return;
    }
    if (allocationSummary.totalApplied <= 0) {
      setError('Enter an Amount to Apply or Discount against the outstanding items.');
      return;
    }
    if (!paymentDate) {
      setError('Select a payment date.');
      return;
    }

    setSaving(true);
    try {
      await addCustomerPayment({
        customer_id: customerId,
        amount: allocationSummary.amountToReceive,
        mode,
        payment_date: paymentDate,
        allocations: allocationSummary.paymentAllocations,
        discount: allocationSummary.discountAmount,
        discount_allocations: allocationSummary.discountAllocations,
        note: note.trim() || null,
        idempotency_key: idempotencyKey,
      });
      onSaved({
        amount: allocationSummary.amountToReceive,
        discount: allocationSummary.discountAmount,
        mode,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not record customer payment.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      title="Record Customer Payment"
      subtitle={customerName}
      onClose={onClose}
    >
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-5">
        {error && <AlertBanner tone="error" message={error} />}

        {targets.length === 0 ? (
          <AlertBanner
            tone="info"
            message="This customer has no unpaid bills or outstanding opening balance to allocate a payment against."
          />
        ) : (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <span className="mb-1.5 block text-sm font-bold text-leaf-900">
                  Payment Mode *
                </span>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setMode('cash')}
                    className={`flex items-center justify-center gap-2 rounded-xl border-2 px-3 py-2.5 text-sm font-bold transition-colors ${
                      mode === 'cash'
                        ? 'border-leaf-600 bg-leaf-600 text-white'
                        : 'border-leaf-200 bg-white text-leaf-800 hover:bg-leaf-50'
                    }`}
                  >
                    <IndianRupee className="h-4 w-4" aria-hidden />
                    Cash
                  </button>
                  <button
                    type="button"
                    onClick={() => setMode('upi')}
                    className={`flex items-center justify-center gap-2 rounded-xl border-2 px-3 py-2.5 text-sm font-bold transition-colors ${
                      mode === 'upi'
                        ? 'border-leaf-600 bg-leaf-600 text-white'
                        : 'border-leaf-200 bg-white text-leaf-800 hover:bg-leaf-50'
                    }`}
                  >
                    <Smartphone className="h-4 w-4" aria-hidden />
                    UPI
                  </button>
                </div>
              </div>

              <FieldWrap label="Payment Date *">
                <TextInput
                  id="cust-pay-date"
                  type="date"
                  value={paymentDate}
                  onChange={(e) => setPaymentDate(e.target.value)}
                  required
                />
              </FieldWrap>
            </div>

            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-bold text-leaf-900">
                  Outstanding Bills &amp; Balances
                </span>
                <span className="text-xs font-extrabold text-mango-700 tabular-nums">
                  Total Due: ₹{allocationSummary.totalDueAcrossTargets.toLocaleString('en-IN')}
                </span>
              </div>

              <div className="max-h-56 space-y-2 overflow-y-auto pr-1">
                {targets.map((target, idx) => {
                  const allocated = allocationSummary.allocatedByKey[target.key] ?? 0;
                  const breakdown = allocationSummary.targetBreakdown[target.key];
                  const afterDue = roundMoney(Math.max(0, target.outstanding - allocated));
                  const isSettled = allocated > 0 && afterDue === 0;
                  return (
                    <div
                      key={target.key}
                      className={`rounded-xl border p-3 transition-colors ${
                        allocated > 0
                          ? 'border-leaf-400 bg-leaf-50/60'
                          : 'border-leaf-100 bg-cream-100/60'
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="inline-flex h-5 min-w-[20px] items-center justify-center rounded-full bg-leaf-100 px-1.5 text-[11px] font-extrabold text-leaf-800">
                              #{idx + 1}
                            </span>
                            <span className="font-bold text-leaf-950">{target.title}</span>
                            {target.kind === 'opening_balance' && (
                              <Badge tone="orange">Opening</Badge>
                            )}
                          </div>
                          {target.meta && (
                            <p className="mt-0.5 text-xs text-leaf-700">{target.meta}</p>
                          )}
                        </div>
                        <div className="text-right shrink-0">
                          <span className="text-[11px] font-semibold uppercase tracking-wide text-leaf-600">
                            Outstanding
                          </span>
                          <p className="tabular-nums text-sm font-extrabold text-mango-700">
                            ₹{target.outstanding.toLocaleString('en-IN')}
                          </p>
                        </div>
                      </div>

                      {allocationSummary.totalApplied > 0 && (
                        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-leaf-200/60 pt-2 text-xs">
                          {allocated > 0 ? (
                            <>
                              <span className="font-bold text-leaf-800 tabular-nums">
                                Allocated: ₹{allocated.toLocaleString('en-IN')}
                                {allocationSummary.discountAmount > 0 && breakdown
                                  ? ` (Pay ₹${breakdown.paidAmount.toLocaleString('en-IN')} + Disc ₹${breakdown.discountAmount.toLocaleString('en-IN')})`
                                  : ''}
                              </span>
                              <span
                                className={`font-bold tabular-nums ${
                                  isSettled ? 'text-emerald-700' : 'text-amber-800'
                                }`}
                              >
                                {isSettled
                                  ? 'Settled in full'
                                  : `Balance left: ₹${afterDue.toLocaleString('en-IN')}`}
                              </span>
                            </>
                          ) : (
                            <span className="font-medium text-stone-500">
                              Allocated: ₹0 (not reached)
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Single Amount to Apply Input */}
              <div className="rounded-xl border-2 border-leaf-200 bg-white p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label
                    htmlFor="cust-pay-applied-amount"
                    className="text-sm font-bold text-leaf-950"
                  >
                    Amount to Apply <span className="text-mango-600">*</span>
                  </label>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setAppliedAmountInput(String(allocationSummary.totalDueAcrossTargets))
                      }
                      className="rounded-lg border border-leaf-300 bg-leaf-50 px-2.5 py-1 text-xs font-bold text-leaf-800 hover:bg-leaf-100"
                    >
                      Full (₹{allocationSummary.totalDueAcrossTargets.toLocaleString('en-IN')})
                    </button>
                    {appliedAmountInput && (
                      <button
                        type="button"
                        onClick={() => setAppliedAmountInput('')}
                        className="rounded-lg px-2 py-1 text-xs font-bold text-leaf-600 hover:bg-leaf-100"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                </div>
                <div className="relative mt-2">
                  <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-base font-bold text-leaf-600">
                    ₹
                  </span>
                  <input
                    id="cust-pay-applied-amount"
                    type="number"
                    inputMode="decimal"
                    step="0.01"
                    min="0"
                    max={allocationSummary.totalDueAcrossTargets}
                    placeholder="0"
                    value={appliedAmountInput}
                    onChange={(e) => setAppliedAmountInput(e.target.value)}
                    className={`${NO_SPINNER_INPUT_CLASS} w-full rounded-lg border-2 border-leaf-200 bg-white py-2.5 pl-8 pr-3 text-base font-extrabold text-leaf-950 tabular-nums focus:border-leaf-500 focus:outline-none`}
                  />
                </div>
                {allocationSummary.appliedError && (
                  <p className="mt-1 text-xs font-semibold text-red-700">
                    {allocationSummary.appliedError}
                  </p>
                )}
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <FieldWrap label="Discount (₹)">
                <div className="relative">
                  <Percent
                    className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-amber-600"
                    aria-hidden
                  />
                  <TextInput
                    id="cust-pay-discount"
                    type="number"
                    inputMode="decimal"
                    step="0.01"
                    min="0"
                    max={
                      allocationSummary.appliedInputAmount > 0
                        ? allocationSummary.appliedInputAmount
                        : allocationSummary.totalDueAcrossTargets
                    }
                    placeholder="0"
                    value={discountInput}
                    onChange={(e) => setDiscountInput(e.target.value)}
                    className={`${NO_SPINNER_INPUT_CLASS} pl-9`}
                  />
                </div>
                {allocationSummary.discountError && (
                  <p className="mt-1 text-xs font-semibold text-red-700">
                    {allocationSummary.discountError}
                  </p>
                )}
              </FieldWrap>

              <FieldWrap label="Note">
                <TextInput
                  id="cust-pay-note"
                  placeholder="e.g. UPI ref / settlement discount agreed"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                />
              </FieldWrap>
            </div>

            <div className="space-y-2 rounded-xl border border-leaf-200 bg-leaf-50 px-4 py-3.5">
              <div className="flex items-center justify-between text-xs font-semibold text-leaf-700">
                <span>
                  Amount Applied to Dues ({allocationSummary.selectedCount} item
                  {allocationSummary.selectedCount === 1 ? '' : 's'})
                </span>
                <span className="tabular-nums font-bold text-leaf-900">
                  ₹{allocationSummary.totalApplied.toLocaleString('en-IN')}
                </span>
              </div>

              {allocationSummary.discountAmount > 0 && (
                <div className="flex items-center justify-between text-xs font-semibold text-amber-800">
                  <span>Settlement Discount Granted</span>
                  <span className="tabular-nums font-bold">
                    − ₹{allocationSummary.discountAmount.toLocaleString('en-IN')}
                  </span>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-leaf-200/80 pt-2">
                <div>
                  <p className="text-xs font-bold uppercase tracking-wide text-leaf-700">
                    {allocationSummary.amountToReceive === 0 && allocationSummary.discountAmount > 0
                      ? 'Amount to Receive (Full Waiver)'
                      : `Amount to Receive (${mode.toUpperCase()})`}
                  </p>
                  <p className="text-xs text-leaf-700">
                    Remaining Due after this settlement:{' '}
                    <strong className="tabular-nums text-leaf-950">
                      ₹{allocationSummary.remainingDue.toLocaleString('en-IN')}
                    </strong>
                  </p>
                </div>
                <p className="font-display tabular-nums text-2xl font-bold text-leaf-950">
                  ₹{allocationSummary.amountToReceive.toLocaleString('en-IN')}
                </p>
              </div>
            </div>
          </>
        )}

        <div className="flex flex-wrap items-center justify-end gap-3 border-t border-leaf-100 pt-4">
          <Button type="button" variant="secondary" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          {targets.length > 0 && (
            <Button
              type="submit"
              icon={saving ? Loader2 : IndianRupee}
              disabled={
                saving ||
                allocationSummary.totalApplied <= 0 ||
                Boolean(allocationSummary.appliedError) ||
                Boolean(allocationSummary.discountError)
              }
            >
              {saving
                ? 'Recording…'
                : allocationSummary.amountToReceive === 0 && allocationSummary.discountAmount > 0
                  ? 'Record Discount Waiver'
                  : 'Record Payment'}
            </Button>
          )}
        </div>
      </form>
    </Modal>
  );
}
