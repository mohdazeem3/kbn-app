import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, CheckCircle2, Loader2, Scale } from 'lucide-react';
import { AlertBanner, Button, FieldWrap, Modal, MoneyInput, TextInput } from '@/components/ui';
import {
  calculateOpeningBalanceImpactPreview,
  validateCustomerOpeningBalanceAmount,
} from '@/services/accounts';

export interface EditOpeningBalanceModalProps {
  open: boolean;
  customerName: string;
  hasActiveOpeningBalance: boolean;
  currentAmount: number;
  paidAmount: number;
  discountAmount?: number;
  billsOutstanding?: number;
  currentNote?: string | null;
  onClose: () => void;
  onSubmit: (values: { amount: number; note?: string }) => Promise<void>;
}

export function EditOpeningBalanceModal({
  open,
  customerName,
  hasActiveOpeningBalance,
  currentAmount,
  paidAmount,
  discountAmount = 0,
  billsOutstanding = 0,
  currentNote = null,
  onClose,
  onSubmit,
}: EditOpeningBalanceModalProps) {
  const [amountStr, setAmountStr] = useState('');
  const [note, setNote] = useState('');
  const [noteDirty, setNoteDirty] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const settledAmount = useMemo(
    () => Math.max(0, Math.round((paidAmount + discountAmount) * 100) / 100),
    [paidAmount, discountAmount]
  );

  useEffect(() => {
    if (!open) return;
    setAmountStr(String(Math.round(Math.max(0, currentAmount) * 100) / 100));
    setNote(currentNote ?? '');
    setNoteDirty(false);
    setConfirming(false);
    setSaving(false);
    setError(null);
  }, [open, currentAmount, currentNote]);

  const validation = useMemo(
    () => validateCustomerOpeningBalanceAmount(amountStr, { settledAmount }),
    [amountStr, settledAmount]
  );

  const preview = useMemo(() => {
    const candidate = validation.valid && validation.amount !== null ? validation.amount : currentAmount;
    return calculateOpeningBalanceImpactPreview({
      currentAmount,
      newAmount: candidate,
      settledAmount,
      billsOutstanding,
    });
  }, [validation, currentAmount, settledAmount, billsOutstanding]);

  const currentRounded = Math.round(Math.max(0, currentAmount) * 100) / 100;
  const noteChanged = noteDirty && note.trim() !== (currentNote ?? '').trim();
  const amountChanged =
    validation.valid &&
    validation.amount !== null &&
    Math.round(validation.amount * 100) !== Math.round(currentRounded * 100);
  const hasAnyChange = amountChanged || (hasActiveOpeningBalance && noteChanged);

  const handleReview = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!validation.valid || validation.amount === null) {
      setError(validation.error ?? 'Enter a valid opening balance.');
      return;
    }

    if (!hasActiveOpeningBalance && validation.amount === 0) {
      setError('This customer already has no opening balance (₹0).');
      return;
    }

    if (!hasAnyChange) {
      setError('Enter a different opening balance amount or update the note before saving.');
      return;
    }

    setConfirming(true);
  };

  const handleConfirmSave = async () => {
    if (!validation.valid || validation.amount === null || saving) return;
    setError(null);
    setSaving(true);
    try {
      await onSubmit({
        amount: validation.amount,
        note: noteChanged ? note.trim() : undefined,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update opening balance.');
      setConfirming(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      title="Edit Opening Balance"
      subtitle={`Customer: ${customerName}`}
      onClose={saving ? () => undefined : onClose}
    >
      {!confirming ? (
        <form onSubmit={handleReview} className="space-y-5" noValidate>
          {error && <AlertBanner tone="error" message={error} />}

          {/* Current Customer & Opening Balance Snapshot */}
          <div className="rounded-2xl border border-leaf-200 bg-cream-100/70 p-4 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-xs font-bold uppercase tracking-wider text-leaf-600">
                  Customer
                </p>
                <p className="text-base font-extrabold text-leaf-950">{customerName}</p>
              </div>
              <div className="text-right">
                <p className="text-xs font-bold uppercase tracking-wider text-leaf-600">
                  Current Opening Balance
                </p>
                <p className="tabular-nums font-display text-2xl font-extrabold text-leaf-950">
                  ₹{currentRounded.toLocaleString('en-IN')}
                </p>
              </div>
            </div>

            {!hasActiveOpeningBalance && (
              <p className="text-xs font-semibold text-leaf-700 border-t border-leaf-200/70 pt-2">
                No active opening balance is currently recorded for this customer.
              </p>
            )}

            {settledAmount > 0 && (
              <div className="border-t border-leaf-200/70 pt-2 text-xs font-semibold text-leaf-700 flex flex-wrap items-center justify-between gap-2">
                <span>Already settled (paid / discounted):</span>
                <span className="tabular-nums font-bold text-leaf-900">
                  ₹{settledAmount.toLocaleString('en-IN')} (minimum allowed)
                </span>
              </div>
            )}
          </div>

          {/* Corrected Amount Input */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="edit-opening-balance-amount"
                className="text-sm font-bold text-leaf-900"
              >
                Corrected Opening Balance *
              </label>
              {settledAmount === 0 && (currentRounded > 0 || amountStr.trim() !== '0') && (
                <button
                  type="button"
                  onClick={() => {
                    setAmountStr('0');
                    setError(null);
                  }}
                  className="text-xs font-bold text-mango-700 hover:text-mango-900 underline-offset-2 hover:underline"
                >
                  Set to ₹0
                </button>
              )}
            </div>
            <MoneyInput
              id="edit-opening-balance-amount"
              step="0.01"
              min={settledAmount}
              placeholder="0"
              value={amountStr}
              onChange={(e) => {
                setAmountStr(e.target.value);
                if (error) setError(null);
              }}
              disabled={saving}
              autoFocus
              required
            />
            {amountStr.trim() !== '' && !validation.valid && validation.error && (
              <p className="text-xs font-semibold text-red-700">{validation.error}</p>
            )}
          </div>

          {/* Note */}
          <FieldWrap label="Note (optional)">
            <TextInput
              id="edit-opening-balance-note"
              placeholder="e.g. Corrected from old register"
              value={note}
              onChange={(e) => {
                setNote(e.target.value);
                setNoteDirty(true);
              }}
              disabled={saving}
            />
          </FieldWrap>

          {/* Recalculation Impact Preview */}
          {validation.valid && validation.amount !== null && (
            <div className="rounded-2xl border border-leaf-200 bg-white p-4 space-y-2 text-sm">
              <p className="text-xs font-bold uppercase tracking-wider text-leaf-600">
                Balance Recalculation Preview
              </p>
              <div className="flex items-center justify-between">
                <span className="text-leaf-700">Opening Balance Change</span>
                <span
                  className={`tabular-nums font-bold ${
                    preview.delta < 0
                      ? 'text-leaf-700'
                      : preview.delta > 0
                        ? 'text-mango-700'
                        : 'text-leaf-950'
                  }`}
                >
                  {preview.delta > 0 ? '+' : preview.delta < 0 ? '−' : ''}₹
                  {Math.abs(preview.delta).toLocaleString('en-IN')}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-leaf-700">Remaining Opening Due</span>
                <span className="tabular-nums font-bold text-leaf-950">
                  ₹{preview.newOpeningOutstanding.toLocaleString('en-IN')}
                </span>
              </div>
              <div className="flex items-center justify-between border-t border-leaf-100 pt-2">
                <span className="font-bold text-leaf-950">Updated Total Customer Due</span>
                <span className="tabular-nums font-extrabold text-leaf-950">
                  ₹{preview.newTotalOutstanding.toLocaleString('en-IN')}
                </span>
              </div>
              <p className="text-xs text-leaf-600 pt-1">
                Only the opening balance changes. Existing bills, payments, returns, and discounts stay unchanged.
              </p>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-3 border-t border-leaf-100 pt-4">
            <Button type="button" variant="secondary" onClick={onClose} disabled={saving}>
              Cancel
            </Button>
            <Button
              type="submit"
              icon={Scale}
              disabled={saving || !validation.valid || (!hasActiveOpeningBalance && validation.amount === 0) || !hasAnyChange}
            >
              Review &amp; Save
            </Button>
          </div>
        </form>
      ) : (
        <div className="space-y-5">
          {error && <AlertBanner tone="error" message={error} />}

          <AlertBanner
            tone="info"
            message={`Confirm updating ${customerName}'s opening balance from ₹${currentRounded.toLocaleString('en-IN')} to ₹${preview.newAmount.toLocaleString('en-IN')}?`}
          />

          <div className="rounded-2xl border border-leaf-200 bg-cream-100/70 p-4 space-y-2.5 text-sm">
            <div className="flex items-center justify-between">
              <span className="text-leaf-700">Customer</span>
              <span className="font-extrabold text-leaf-950">{customerName}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-leaf-700">Previous Opening Balance</span>
              <span className="tabular-nums font-bold text-leaf-800">
                ₹{preview.previousAmount.toLocaleString('en-IN')}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-leaf-700">Corrected Opening Balance</span>
              <span className="tabular-nums text-lg font-extrabold text-leaf-950">
                ₹{preview.newAmount.toLocaleString('en-IN')}
              </span>
            </div>
            <div className="flex items-center justify-between border-t border-leaf-200/70 pt-2">
              <span className="font-bold text-leaf-950">Updated Total Customer Due</span>
              <span className="tabular-nums text-base font-extrabold text-mango-700">
                ₹{preview.newTotalOutstanding.toLocaleString('en-IN')}
              </span>
            </div>
            {note.trim() && (
              <div className="flex items-center justify-between gap-4 border-t border-leaf-200/70 pt-2">
                <span className="text-leaf-700">Note</span>
                <span className="text-right font-semibold text-leaf-900">{note.trim()}</span>
              </div>
            )}
          </div>

          <p className="text-xs font-medium text-leaf-700">
            This updates only the customer&apos;s opening balance record and preserves all bills, payments, settlement discounts, returns, and refunds.
          </p>

          <div className="flex flex-wrap items-center justify-end gap-3 border-t border-leaf-100 pt-4">
            <Button
              type="button"
              variant="secondary"
              icon={ArrowLeft}
              onClick={() => setConfirming(false)}
              disabled={saving}
            >
              Back
            </Button>
            <Button
              type="button"
              icon={saving ? Loader2 : CheckCircle2}
              onClick={() => void handleConfirmSave()}
              disabled={saving}
            >
              {saving ? 'Saving…' : 'Confirm & Save'}
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
