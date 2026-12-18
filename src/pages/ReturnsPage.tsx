import { useCallback, useEffect, useState } from 'react';
import {
  Calendar,
  RotateCcw,
  Search,
} from 'lucide-react';
import {
  AlertBanner,
  Badge,
  Button,
  Card,
  EmptyState,
  LoadingCard,
  SectionHeader,
  TextInput,
} from '@/components/ui';
import { BillReturnModal } from '@/components/sales/BillReturnModal';
import { supabase } from '@/lib/supabase';
import { formatDisplayDate } from '@/services/inventory';
import { formatSeparatedPackageTotals, TRAY_WEIGHT_KG } from '@/services/unitHelpers';
import { listBills } from '@/services/sales';
import type { BillBalance, BillReturn } from '@/types/database';
import type { Page } from './pageTypes';

interface ReturnsPageProps {
  onNavigate?: (p: Page) => void;
  isActive?: boolean;
}

interface ReturnHistoryItemSummary {
  boxes: number;
  unit?: string | null;
  kg_per_tray?: number | null;
}

interface ReturnHistoryRecord extends BillReturn {
  bills?: {
    bill_no: string;
    bill_date: string;
  } | null;
  bill_return_items?: ReturnHistoryItemSummary[] | null;
}

export function ReturnsPage({ onNavigate, isActive = true }: ReturnsPageProps) {
  const [returnModalOpen, setReturnModalOpen] = useState(false);
  const [selectedBillId, setSelectedBillId] = useState<string | null>(null);

  // Search bills to return
  const [searchQuery, setSearchQuery] = useState('');
  const [bills, setBills] = useState<BillBalance[]>([]);
  const [loadingBills, setLoadingBills] = useState(false);

  // Return history
  const [returnsHistory, setReturnsHistory] = useState<ReturnHistoryRecord[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadReturnsHistory = useCallback(async () => {
    setLoadingHistory(true);
    setError(null);
    try {
      const { data, error: err } = await supabase
        .from('bill_returns')
        .select(`
          id,
          bill_id,
          return_no,
          customer_id,
          customer_name_snapshot,
          return_date,
          total_boxes,
          total_trays,
          total_amount,
          refund_amount,
          refund_mode,
          refund_id,
          reason,
          created_at,
          bills (
            bill_no,
            bill_date
          ),
          bill_return_items (
            boxes,
            unit,
            kg_per_tray
          )
        `)
        .order('return_date', { ascending: false })
        .order('created_at', { ascending: false })
        .limit(20);

      if (err) throw err;
      setReturnsHistory((data ?? []) as unknown as ReturnHistoryRecord[]);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load returns history.');
    } finally {
      setLoadingHistory(false);
    }
  }, []);

  const loadRecentBills = useCallback(async () => {
    setLoadingBills(true);
    try {
      const allBills = await listBills();
      setBills(allBills.filter((b) => b.status === 'active'));
    } catch {
      // Fallback
    } finally {
      setLoadingBills(false);
    }
  }, []);

  useEffect(() => {
    if (isActive) {
      void loadReturnsHistory();
      void loadRecentBills();
    }
  }, [isActive, loadReturnsHistory, loadRecentBills]);

  const filteredBills = bills
    .filter((b) => {
      if (!searchQuery.trim()) return true;
      const q = searchQuery.toLowerCase();
      return (
        b.bill_no.toLowerCase().includes(q) ||
        b.customer_name_snapshot.toLowerCase().includes(q)
      );
    })
    .slice(0, 6);

  const handleOpenNewReturn = (billId?: string) => {
    setSelectedBillId(billId ?? null);
    setReturnModalOpen(true);
  };

  return (
    <div className="space-y-6">
      <SectionHeader
        title="Return / Refund"
        action={
          <div className="flex items-center gap-2">
            {onNavigate && (
              <Button size="md" variant="secondary" onClick={() => onNavigate('bills')}>
                Sales History
              </Button>
            )}
            <Button
              size="lg"
              icon={RotateCcw}
              onClick={() => handleOpenNewReturn()}
              className="!bg-leaf-700 hover:!bg-leaf-800 text-white shadow-sm"
            >
              New Return / Refund
            </Button>
          </div>
        }
      />

      {notice && (
        <AlertBanner
          tone="success"
          message={notice}
          onRetry={() => setNotice(null)}
        />
      )}

      {error && (
        <AlertBanner
          tone="error"
          message={error}
          onRetry={() => void loadReturnsHistory()}
        />
      )}

      {/* 1. Quick Bill Search & Initiate Return Box */}
      <Card className="p-5 sm:p-6 border-leaf-200 bg-white">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-leaf-100">
          <div>
            <h2 className="text-base sm:text-lg font-bold text-leaf-950">
              Find an Active Bill to Return Goods
            </h2>
            <p className="text-xs sm:text-sm text-stone-500">
              Search by bill number or customer name to process a customer return or refund.
            </p>
          </div>
          <Button
            size="md"
            variant="secondary"
            icon={RotateCcw}
            onClick={() => handleOpenNewReturn()}
          >
            Select Any Bill
          </Button>
        </div>

        <div className="mt-4">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-stone-400" />
            <TextInput
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search active bill (e.g. INV-2026-000036, Ramesh Kumar)…"
              className="pl-11 py-2.5 text-sm sm:text-base"
              aria-label="Search bill to return"
            />
          </div>

          {searchQuery.trim() && (
            <div className="mt-3 divide-y divide-stone-100 rounded-xl border border-stone-200 overflow-hidden bg-stone-50/50">
              {loadingBills ? (
                <div className="p-4 text-center text-xs text-stone-500">Searching bills…</div>
              ) : filteredBills.length === 0 ? (
                <div className="p-4 text-center text-xs text-stone-500">
                  No active bills match &ldquo;{searchQuery}&rdquo;.
                </div>
              ) : (
                filteredBills.map((b) => (
                  <div
                    key={b.bill_id}
                    className="flex flex-wrap items-center justify-between gap-3 p-3 bg-white hover:bg-cream-100 transition-colors"
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-extrabold text-leaf-950 text-sm">
                          {b.bill_no}
                        </span>
                        <Badge tone="green">Active</Badge>
                      </div>
                      <p className="text-xs text-stone-600 mt-0.5 font-medium">
                        {b.customer_name_snapshot} • {formatDisplayDate(b.bill_date)}
                      </p>
                    </div>

                    <div className="flex items-center gap-3">
                      <div className="text-right text-xs">
                        <p className="text-stone-500 font-semibold">Total Amount</p>
                        <p className="font-bold text-leaf-950 tabular-nums">
                          ₹{b.subtotal.toLocaleString('en-IN')}
                        </p>
                      </div>
                      <Button
                        size="sm"
                        variant="primary"
                        onClick={() => handleOpenNewReturn(b.bill_id)}
                      >
                        Process Return
                      </Button>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </Card>

      {/* 2. Processed Returns History */}
      <div className="space-y-4">
        <h2 className="font-display text-xl sm:text-2xl font-bold text-leaf-950">
          Recent Returns History
        </h2>

        {loadingHistory ? (
          <LoadingCard label="Loading returns history…" />
        ) : returnsHistory.length === 0 ? (
          <EmptyState
            emoji="📦"
            title="No returns recorded yet"
            description="When you process fruit returns or issue customer refunds, they will appear here."
            action={
              <Button size="lg" icon={RotateCcw} onClick={() => handleOpenNewReturn()}>
                Process First Return
              </Button>
            }
          />
        ) : (
          <div className="space-y-3">
            {returnsHistory.map((ret) => {
              const billNo = ret.bills?.bill_no || 'Bill';
              const isRefunded = Number(ret.refund_amount) > 0;
              return (
                <Card key={ret.id} className="p-4 sm:p-5 border-stone-200">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-extrabold text-leaf-950 text-base">
                          {ret.return_no}
                        </span>
                        <Badge tone="orange">Goods Returned</Badge>
                        {isRefunded && (
                          <Badge tone="green">
                            Refunded ({ret.refund_mode?.toUpperCase() || 'CASH'})
                          </Badge>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs sm:text-sm text-stone-600 font-medium">
                        <span>Customer: <strong className="text-leaf-950">{ret.customer_name_snapshot}</strong></span>
                        <span>Original Bill: <strong className="text-leaf-950">{billNo}</strong></span>
                        <span className="inline-flex items-center gap-1 text-stone-500">
                          <Calendar className="h-3.5 w-3.5" />
                          {formatDisplayDate(ret.return_date)}
                        </span>
                      </div>

                      {ret.reason && (
                        <p className="text-xs text-stone-500 italic mt-1">
                          Reason: {ret.reason}
                        </p>
                      )}
                    </div>

                    <div className="flex flex-col items-end gap-1">
                      <span className="text-xs font-semibold text-stone-500 uppercase tracking-wide">
                        Returned Goods
                      </span>
                      <p className="text-base sm:text-lg font-black text-leaf-950 tabular-nums">
                        {formatSeparatedPackageTotals({
                          boxes: Number(ret.total_boxes || 0),
                          trays: Number(ret.total_trays ?? 0),
                          trayKg:
                            ret.bill_return_items && ret.bill_return_items.length > 0
                              ? ret.bill_return_items.reduce(
                                  (sum, ri) =>
                                    ri.unit === 'tray'
                                      ? sum + (Number(ri.boxes) || 0) * (ri.kg_per_tray ?? TRAY_WEIGHT_KG)
                                      : sum,
                                  0
                                )
                              : undefined,
                        })}{' '}
                        • ₹{Number(ret.total_amount).toLocaleString('en-IN')}
                      </p>
                      {isRefunded && (
                        <span className="text-xs font-bold text-emerald-800 tabular-nums">
                          Refund Paid: ₹{Number(ret.refund_amount).toLocaleString('en-IN')}
                        </span>
                      )}
                    </div>
                  </div>
                </Card>
              );
            })}
          </div>
        )}
      </div>

      {/* Return Modal */}
      <BillReturnModal
        open={returnModalOpen}
        preselectedBillId={selectedBillId}
        onClose={() => {
          setReturnModalOpen(false);
          setSelectedBillId(null);
        }}
        onReturnSuccess={(_result, billNo) => {
          setNotice(`Successfully processed return/refund for bill ${billNo}.`);
          void loadReturnsHistory();
          void loadRecentBills();
        }}
      />
    </div>
  );
}
