import { useEffect, useMemo, useState } from 'react';
import { IndianRupee, Loader2, Percent, Smartphone } from 'lucide-react';
import { AlertBanner, Badge, Button, FieldWrap, Modal, TextInput } from '@/components/ui';
import { addCustomerPayment, splitSettlementAcrossTargets, type SettlementTargetInput } from '@/services/accounts';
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
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [discountInput, setDiscountInput] = useState('');
  const [idempotencyKey, setIdempotencyKey] = useState(() => generateIdempotencyKey());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const targets = useMemo<AllocationTarget[]>(() => {
    const list: AllocationTarget[] = [];
    if (openingBalanceId && openingBalanceOutstanding > 0) {
      list.push({
        key: `ob:${openingBalanceId}`,
        kind: 'opening_balance',
        id: openingBalanceId,
        title: 'Opening Balance',
        meta: 'Previous balance due',
        outstanding: openingBalanceOutstanding,
      });
    }
    for (const bill of unpaidBills) {
      if (bill.status !== 'active' || bill.outstanding_amount <= 0) continue;
      list.push({
        key: `bill:${bill.bill_id}`,
        kind: 'bill',
        id: bill.bill_id,
        title: bill.bill_no,
        meta: `${formatDisplayDate(bill.bill_date)} • Bill ₹${bill.subtotal.toLocaleString('en-IN')}`,
        outstanding: bill.outstanding_amount,
      });
    }
    return list;
  }, [openingBalanceId, openingBalanceOutstanding, unpaidBills]);

  useEffect(() => {
    if (!open) return;
    setMode('cash');
    setPaymentDate(getLocalIsoDate());
    setNote('');
    setAmounts({});
    setDiscountInput('');
    setIdempotencyKey(generateIdempotencyKey());
    setError(null);
  }, [open]);

  const allocationSummary = useMemo(() => {
    let totalApplied = 0;
    let totalDueAcrossTargets = 0;
    let selectedCount = 0;
    let hasRowError = false;
    const rowErrors: Record<string, string> = {};
    const selectedTargets: SettlementTargetInput[] = [];

    for (const t of targets) {
      totalDueAcrossTargets = roundMoney(totalDueAcrossTargets + roundMoney(t.outstanding));
      const raw = (amounts[t.key] ?? '').trim();
      if (!raw) continue;
      const val = Number(raw);
      if (!Number.isFinite(val) || val < 0) {
        rowErrors[t.key] = 'Enter a valid positive amount.';
        hasRowError = true;
        continue;
      }
      const rounded = roundMoney(val);
      if (rounded === 0) continue;
      if (rounded > roundMoney(t.outstanding)) {
        rowErrors[t.key] = `Cannot exceed due ₹${t.outstanding.toLocaleString('en-IN')}.`;
        hasRowError = true;
        continue;
      }
      totalApplied = roundMoney(totalApplied + rounded);
      selectedCount++;
      selectedTargets.push({
        key: t.key,
        kind: t.kind,
        id: t.id,
        appliedAmount: rounded,
        outstanding: t.outstanding,
      });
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
        if (discountAmount > 0 && totalApplied === 0) {
          discountError = 'Select at least one bill or opening balance first.';
        } else if (discountAmount > totalApplied) {
          discountError = `Discount cannot exceed settled amount (₹${totalApplied.toLocaleString('en-IN')}).`;
        }
      }
    }

    let amountToReceive = totalApplied;
    let paymentAllocations: CustomerPaymentAllocationInput[] = [];
    let discountAllocations: CustomerPaymentAllocationInput[] = [];
    let targetBreakdown: Record<
      string,
      { appliedAmount: number; paidAmount: number; discountAmount: number }
    > = {};

    if (selectedTargets.length > 0 && !hasRowError && !discountError) {
      try {
        const split = splitSettlementAcrossTargets(selectedTargets, discountAmount);
        amountToReceive = split.paymentAmount;
        paymentAllocations = split.paymentAllocations;
        discountAllocations = split.discountAllocations;
        targetBreakdown = split.targetBreakdown;
      } catch (err) {
        discountError = err instanceof Error ? err.message : 'Invalid discount split.';
      }
    }

    const remainingDue = roundMoney(Math.max(0, totalDueAcrossTargets - totalApplied));

    return {
      totalApplied,
      totalDueAcrossTargets,
      discountAmount,
      amountToReceive,
      remainingDue,
      selectedCount,
      hasRowError,
      rowErrors,
      discountError,
      paymentAllocations,
      discountAllocations,
      targetBreakdown,
    };
  }, [targets, amounts, discountInput]);

  const setRowAmount = (key: string, value: string) => {
    setAmounts((prev) => ({ ...prev, [key]: value }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setError(null);

    if (allocationSummary.hasRowError) {
      setError('Fix the highlighted allocation amounts before saving.');
      return;
    }
    if (allocationSummary.discountError) {
      setError(allocationSummary.discountError);
      return;
    }
    if (allocationSummary.totalApplied <= 0) {
      setError('Enter an amount against at least one unpaid bill or opening balance.');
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
      subtitle={`Collect payment from ${customerName} and allocate it explicitly.`}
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
                  Allocate to Bills / Opening Balance <span className="text-mango-600">*</span>
                </span>
                {allocationSummary.selectedCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setAmounts({})}
                    className="text-xs font-bold text-leaf-700 underline hover:text-leaf-950"
                  >
                    Clear all
                  </button>
                )}
              </div>
              <p className="text-xs text-leaf-700">
                Choose the exact amount applied to each item. Payments are never auto-distributed.
              </p>

              <div className="max-h-64 space-y-2.5 overflow-y-auto pr-1">
                {targets.map((target) => {
                  const val = amounts[target.key] ?? '';
                  const rowErr = allocationSummary.rowErrors[target.key];
                  return (
                    <div
                      key={target.key}
                      className={`rounded-xl border p-3 transition-colors ${
                        rowErr
                          ? 'border-red-300 bg-red-50/40'
                          : val && Number(val) > 0
                            ? 'border-leaf-400 bg-leaf-50/50'
                            : 'border-leaf-100 bg-cream-100/60'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-bold text-leaf-950">{target.title}</span>
                            {target.kind === 'opening_balance' && (
                              <Badge tone="orange">Opening</Badge>
                            )}
                          </div>
                          <p className="text-xs text-leaf-700">{target.meta}</p>
                        </div>
                        <div className="text-right">
                          <span className="text-xs font-semibold text-leaf-600">Due</span>
                          <p className="text-sm font-extrabold text-mango-700">
                            ₹{target.outstanding.toLocaleString('en-IN')}
                          </p>
                        </div>
                      </div>

                      <div className="mt-2.5 flex items-center gap-2">
                        <div className="relative flex-1">
                          <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm font-bold text-leaf-600">
                            ₹
                          </span>
                          <input
                            type="number"
                            inputMode="decimal"
                            step="0.01"
                            min="0"
                            max={target.outstanding}
                            placeholder="0"
                            value={val}
                            onChange={(e) => setRowAmount(target.key, e.target.value)}
                            aria-label={`Amount for ${target.title}`}
                            className="w-full rounded-lg border-2 border-leaf-200 bg-white py-2 pl-7 pr-3 text-sm font-bold text-leaf-950 focus:border-leaf-500 focus:outline-none"
                          />
                        </div>
                        <button
                          type="button"
                          onClick={() => setRowAmount(target.key, String(target.outstanding))}
                          className="rounded-lg border border-leaf-300 bg-white px-3 py-2 text-xs font-bold text-leaf-800 hover:bg-leaf-100"
                        >
                          Full
                        </button>
                        {val && (
                          <button
                            type="button"
                            onClick={() => setRowAmount(target.key, '')}
                            className="rounded-lg px-2 py-2 text-xs font-bold text-leaf-600 hover:bg-leaf-100"
                          >
                            Clear
                          </button>
                        )}
                      </div>
                      {rowErr && <p className="mt-1 text-xs font-semibold text-red-700">{rowErr}</p>}
                      {!rowErr &&
                        allocationSummary.discountAmount > 0 &&
                        allocationSummary.targetBreakdown[target.key] && (
                          <p className="mt-1.5 text-xs font-semibold text-leaf-700">
                            Applied: ₹
                            {allocationSummary.targetBreakdown[target.key].appliedAmount.toLocaleString(
                              'en-IN'
                            )}{' '}
                            = Receive ₹
                            {allocationSummary.targetBreakdown[target.key].paidAmount.toLocaleString(
                              'en-IN'
                            )}{' '}
                            + Disc ₹
                            {allocationSummary.targetBreakdown[target.key].discountAmount.toLocaleString(
                              'en-IN'
                            )}
                          </p>
                        )}
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <FieldWrap
                label="Discount (₹) (optional)"
                hint="Waives part of the settled amount; reduces customer due without adding cash/UPI."
              >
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
                    max={allocationSummary.totalApplied > 0 ? allocationSummary.totalApplied : undefined}
                    placeholder="0"
                    value={discountInput}
                    onChange={(e) => setDiscountInput(e.target.value)}
                    className="pl-9"
                  />
                </div>
                {allocationSummary.discountError && (
                  <p className="mt-1 text-xs font-semibold text-red-700">
                    {allocationSummary.discountError}
                  </p>
                )}
              </FieldWrap>

              <FieldWrap label="Note (optional)">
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
                  Applied to Dues ({allocationSummary.selectedCount} item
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
                allocationSummary.hasRowError ||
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
