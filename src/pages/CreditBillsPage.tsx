import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Calendar, CreditCard, RotateCw, Search } from 'lucide-react';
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
import { BillDetailModal } from '@/components/sales/BillDetailModal';
import { formatDisplayDate, getLocalIsoDate } from '@/services/inventory';
import {
  computeCreditBillsSummary,
  filterCreditBillsByDateAndStatus,
  getEffectiveBillTotal,
  listCreditBills,
} from '@/services/sales';
import { useCacheInvalidation } from '@/services/cache';
import type { BillBalance, PaymentStatus } from '@/types/database';

type DateFilterMode = 'single' | 'range' | 'all';
type StatusFilter = 'all' | 'paid' | 'partial' | 'unpaid';

function creditPaymentTone(status: PaymentStatus): 'green' | 'orange' | 'red' | 'neutral' {
  if (status === 'paid') return 'green';
  if (status === 'partial') return 'orange';
  if (status === 'unpaid') return 'red';
  return 'neutral';
}

function creditPaymentLabel(status: PaymentStatus): string {
  if (status === 'paid') return 'PAID';
  if (status === 'partial') return 'PARTIALLY PAID';
  if (status === 'unpaid') return 'UNPAID';
  return 'CANCELLED';
}

export function CreditBillsPage({ isActive = true }: { isActive?: boolean } = {}) {
  const [creditBills, setCreditBills] = useState<BillBalance[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [dateMode, setDateMode] = useState<DateFilterMode>('single');
  const [selectedDate, setSelectedDate] = useState(() => getLocalIsoDate());
  const [dateFrom, setDateFrom] = useState(() => getLocalIsoDate());
  const [dateTo, setDateTo] = useState(() => getLocalIsoDate());
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [query, setQuery] = useState('');

  const [selectedBillId, setSelectedBillId] = useState<string | null>(null);
  const isClosingRef = useRef(false);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    };
  }, []);

  const handleOpenDetail = useCallback((billId: string) => {
    if (isClosingRef.current) return;
    setSelectedBillId(billId);
  }, []);

  const handleCloseDetail = useCallback(() => {
    setSelectedBillId(null);
    isClosingRef.current = true;
    if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    closeTimerRef.current = setTimeout(() => {
      isClosingRef.current = false;
    }, 400);
  }, []);

  const loadData = useCallback(async (isBackground = false, forceRefresh = false) => {
    if (!isBackground) setLoading(true);
    setError(null);
    try {
      const data = await listCreditBills({ forceRefresh });
      setCreditBills(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load credit bills.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useCacheInvalidation(['bills'], () => void loadData(true), { isActive });

  // Bills filtered by issue date & search (before status tab) so status counts reflect current date scope
  const dateScopedBills = useMemo(
    () =>
      filterCreditBillsByDateAndStatus(creditBills, {
        dateMode,
        selectedDate,
        dateFrom,
        dateTo,
        statusFilter: 'all',
        query,
      }),
    [creditBills, dateMode, selectedDate, dateFrom, dateTo, query]
  );

  const statusCounts = useMemo(() => {
    let paid = 0;
    let partial = 0;
    let unpaid = 0;
    for (const b of dateScopedBills) {
      if (b.payment_status === 'paid') paid++;
      else if (b.payment_status === 'partial') partial++;
      else if (b.payment_status === 'unpaid') unpaid++;
    }
    return {
      all: dateScopedBills.length,
      paid,
      partial,
      unpaid,
    };
  }, [dateScopedBills]);

  const filteredBills = useMemo(
    () =>
      filterCreditBillsByDateAndStatus(creditBills, {
        dateMode,
        selectedDate,
        dateFrom,
        dateTo,
        statusFilter,
        query,
      }),
    [creditBills, dateMode, selectedDate, dateFrom, dateTo, statusFilter, query]
  );

  const summary = useMemo(() => computeCreditBillsSummary(filteredBills), [filteredBills]);

  const statusTabs: { id: StatusFilter; label: string; count: number }[] = [
    { id: 'all', label: 'All', count: statusCounts.all },
    { id: 'paid', label: 'Paid', count: statusCounts.paid },
    { id: 'partial', label: 'Partially Paid', count: statusCounts.partial },
    { id: 'unpaid', label: 'Unpaid', count: statusCounts.unpaid },
  ];

  const resetToAllDates = () => {
    setDateMode('all');
    setStatusFilter('all');
    setQuery('');
  };

  return (
    <div className="space-y-6">
      <SectionHeader
        title="Credit Bills"
        subtitle="Track bills issued on credit by bill issue date and live payment status."
        action={
          <Button
            variant="secondary"
            size="lg"
            icon={RotateCw}
            onClick={() => void loadData(false, true)}
          >
            Refresh
          </Button>
        }
      />

      {notice && <AlertBanner tone="success" message={notice} />}
      {error && <AlertBanner tone="error" message={error} onRetry={() => void loadData()} />}

      {loading ? (
        <LoadingCard label="Loading credit bills…" />
      ) : creditBills.length === 0 ? (
        <EmptyState
          emoji="💳"
          title="No credit bills recorded yet"
          description="Bills issued with an outstanding balance for registered customers will appear here."
        />
      ) : (
        <>
          {/* Summary Totals */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
            <Card className="p-4 sm:p-5">
              <p className="text-xs sm:text-sm font-bold uppercase tracking-wide text-leaf-600">
                Total Credit Bills
              </p>
              <p className="tabular-nums mt-1.5 text-2xl sm:text-3xl font-extrabold text-leaf-950">
                {summary.totalBills}
              </p>
            </Card>
            <Card className="p-4 sm:p-5">
              <p className="text-xs sm:text-sm font-bold uppercase tracking-wide text-leaf-600">
                Total Bill Value
              </p>
              <p className="tabular-nums mt-1.5 text-xl sm:text-3xl font-extrabold text-leaf-950 [overflow-wrap:anywhere]">
                ₹{summary.totalBillValue.toLocaleString('en-IN')}
              </p>
            </Card>
            <Card className="p-4 sm:p-5">
              <p className="text-xs sm:text-sm font-bold uppercase tracking-wide text-leaf-600">
                Total Amount Received
              </p>
              <p className="tabular-nums mt-1.5 text-xl sm:text-3xl font-extrabold text-leaf-700 [overflow-wrap:anywhere]">
                ₹{summary.totalReceived.toLocaleString('en-IN')}
              </p>
            </Card>
            <Card className="p-4 sm:p-5">
              <p className="text-xs sm:text-sm font-bold uppercase tracking-wide text-leaf-600">
                Total Outstanding
              </p>
              <p
                className={`tabular-nums mt-1.5 text-xl sm:text-3xl font-extrabold [overflow-wrap:anywhere] ${
                  summary.totalOutstanding > 0 ? 'text-mango-700' : 'text-leaf-700'
                }`}
              >
                ₹{summary.totalOutstanding.toLocaleString('en-IN')}
              </p>
            </Card>
          </div>

          {/* Date, Status & Search Filters */}
          <Card className="space-y-4 p-4 sm:p-5">
            <div className="flex flex-wrap items-end justify-between gap-4">
              {/* Date Filter Mode + Pickers (strictly uses bill_date) */}
              <div className="flex flex-wrap items-end gap-3">
                <div>
                  <span className="mb-1.5 block text-xs font-bold uppercase tracking-wide text-leaf-700">
                    Bill Issue Date
                  </span>
                  <div className="inline-flex rounded-xl border border-leaf-200 bg-cream-100 p-1">
                    {(
                      [
                        { id: 'single', label: 'Selected Date' },
                        { id: 'range', label: 'Date Range' },
                        { id: 'all', label: 'All Dates' },
                      ] as const
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setDateMode(m.id)}
                        className={`rounded-lg px-3 py-1.5 text-xs sm:text-sm font-bold transition-colors ${
                          dateMode === m.id
                            ? 'bg-leaf-600 text-white shadow-2xs'
                            : 'text-leaf-800 hover:bg-white'
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                </div>

                {dateMode === 'single' && (
                  <label className="block">
                    <span className="mb-1 block text-xs font-bold text-leaf-700">Issue Date</span>
                    <TextInput
                      type="date"
                      value={selectedDate}
                      onChange={(e) => setSelectedDate(e.target.value)}
                      aria-label="Bill issue date"
                    />
                  </label>
                )}

                {dateMode === 'range' && (
                  <div className="flex flex-wrap items-end gap-2">
                    <label className="block">
                      <span className="mb-1 block text-xs font-bold text-leaf-700">From</span>
                      <TextInput
                        type="date"
                        value={dateFrom}
                        onChange={(e) => setDateFrom(e.target.value)}
                        aria-label="From issue date"
                      />
                    </label>
                    <label className="block">
                      <span className="mb-1 block text-xs font-bold text-leaf-700">To</span>
                      <TextInput
                        type="date"
                        value={dateTo}
                        onChange={(e) => setDateTo(e.target.value)}
                        aria-label="To issue date"
                      />
                    </label>
                  </div>
                )}
              </div>

              {/* Search */}
              <div className="relative min-w-[220px] flex-1 sm:max-w-xs">
                <Search
                  className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-leaf-500"
                  aria-hidden
                />
                <TextInput
                  className="pl-10"
                  placeholder="Search bill no or customer…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  aria-label="Search credit bills"
                />
              </div>
            </div>

            {/* Payment Status Filter Pills */}
            <div className="flex flex-wrap items-center gap-2 border-t border-leaf-100 pt-3">
              <span className="mr-1 text-xs font-bold uppercase tracking-wide text-leaf-600">
                Status:
              </span>
              {statusTabs.map((t) => {
                const active = statusFilter === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setStatusFilter(t.id)}
                    className={`inline-flex items-center gap-2 rounded-xl px-3.5 py-2 text-xs sm:text-sm font-bold transition-colors ${
                      active
                        ? 'bg-leaf-600 text-white shadow-2xs'
                        : 'border border-leaf-200 bg-white text-leaf-800 hover:bg-leaf-50'
                    }`}
                  >
                    <span>{t.label}</span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[11px] font-extrabold ${
                        active ? 'bg-white/20 text-white' : 'bg-leaf-100 text-leaf-800'
                      }`}
                    >
                      {t.count}
                    </span>
                  </button>
                );
              })}
            </div>
          </Card>

          {filteredBills.length === 0 ? (
            <EmptyState
              emoji="🔎"
              title="No credit bills for the selected filters"
              description="Try another issue date, status filter, or switch to All Dates."
              action={
                <Button variant="secondary" icon={CreditCard} onClick={resetToAllDates}>
                  View All Credit Bills
                </Button>
              }
            />
          ) : (
            <div className={selectedBillId ? 'pointer-events-none select-none' : ''}>
              {/* Desktop Table View */}
              <Card className="hidden md:block overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-leaf-100 bg-cream-100/80 text-xs font-extrabold uppercase tracking-wider text-leaf-700">
                      <tr>
                        <th className="px-5 py-3.5">Bill Number</th>
                        <th className="px-4 py-3.5">Bill Date</th>
                        <th className="px-4 py-3.5">Customer</th>
                        <th className="px-4 py-3.5 text-right">Bill Total</th>
                        <th className="px-4 py-3.5 text-right">Amount Paid</th>
                        <th className="px-4 py-3.5 text-right">Outstanding</th>
                        <th className="px-5 py-3.5 text-right">Payment Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-leaf-100 bg-white">
                      {filteredBills.map((bill) => {
                        const billTotal = getEffectiveBillTotal(bill);
                        const hasReturns = (bill.total_returned ?? 0) > 0;
                        return (
                          <tr
                            key={bill.bill_id}
                            onClick={() => handleOpenDetail(bill.bill_id)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                handleOpenDetail(bill.bill_id);
                              }
                            }}
                            tabIndex={0}
                            role="button"
                            className="cursor-pointer transition-colors hover:bg-leaf-50/70 focus-visible:bg-leaf-50 focus-visible:outline-none"
                          >
                            <td className="px-5 py-4 font-display text-base font-bold text-leaf-950 whitespace-nowrap">
                              {bill.bill_no}
                            </td>
                            <td className="px-4 py-4 font-semibold text-leaf-700 whitespace-nowrap">
                              {formatDisplayDate(bill.bill_date)}
                            </td>
                            <td className="px-4 py-4 font-bold text-leaf-950">
                              {bill.customer_name_snapshot}
                            </td>
                            <td className="px-4 py-4 text-right tabular-nums font-bold text-leaf-950 whitespace-nowrap">
                              ₹{billTotal.toLocaleString('en-IN')}
                              {hasReturns && (
                                <span className="block text-[11px] font-semibold text-amber-700">
                                  Net after returns
                                </span>
                              )}
                            </td>
                            <td className="px-4 py-4 text-right tabular-nums font-bold text-leaf-700 whitespace-nowrap">
                              ₹{bill.amount_paid.toLocaleString('en-IN')}
                            </td>
                            <td
                              className={`px-4 py-4 text-right tabular-nums font-extrabold whitespace-nowrap ${
                                bill.outstanding_amount > 0 ? 'text-mango-700' : 'text-leaf-700'
                              }`}
                            >
                              ₹{bill.outstanding_amount.toLocaleString('en-IN')}
                            </td>
                            <td className="px-5 py-4 text-right whitespace-nowrap">
                              <Badge tone={creditPaymentTone(bill.payment_status)}>
                                {creditPaymentLabel(bill.payment_status)}
                              </Badge>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </Card>

              {/* Mobile Card View */}
              <div className="space-y-3 md:hidden">
                {filteredBills.map((bill) => {
                  const billTotal = getEffectiveBillTotal(bill);
                  return (
                    <Card
                      key={bill.bill_id}
                      className="overflow-hidden transition-colors hover:border-leaf-300"
                    >
                      <button
                        type="button"
                        onClick={() => handleOpenDetail(bill.bill_id)}
                        className="w-full p-4 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-leaf-500"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0">
                            <h2 className="font-display text-lg font-bold text-leaf-950">
                              {bill.bill_no}
                            </h2>
                            <p className="mt-0.5 text-sm font-bold text-leaf-900 truncate">
                              {bill.customer_name_snapshot}
                            </p>
                            <p className="mt-0.5 inline-flex items-center gap-1.5 text-xs font-semibold text-leaf-600">
                              <Calendar className="h-3.5 w-3.5 text-leaf-500" aria-hidden />
                              {formatDisplayDate(bill.bill_date)}
                            </p>
                          </div>
                          <Badge tone={creditPaymentTone(bill.payment_status)}>
                            {creditPaymentLabel(bill.payment_status)}
                          </Badge>
                        </div>

                        <div className="mt-3 grid grid-cols-3 gap-2 border-t border-leaf-100 pt-3 text-right">
                          <div className="text-left">
                            <p className="text-[10px] font-bold uppercase text-leaf-600">
                              Bill Total
                            </p>
                            <p className="tabular-nums text-sm font-extrabold text-leaf-950">
                              ₹{billTotal.toLocaleString('en-IN')}
                            </p>
                          </div>
                          <div>
                            <p className="text-[10px] font-bold uppercase text-leaf-600">Paid</p>
                            <p className="tabular-nums text-sm font-extrabold text-leaf-700">
                              ₹{bill.amount_paid.toLocaleString('en-IN')}
                            </p>
                          </div>
                          <div>
                            <p className="text-[10px] font-bold uppercase text-leaf-600">
                              Outstanding
                            </p>
                            <p
                              className={`tabular-nums text-sm font-extrabold ${
                                bill.outstanding_amount > 0 ? 'text-mango-700' : 'text-leaf-700'
                              }`}
                            >
                              ₹{bill.outstanding_amount.toLocaleString('en-IN')}
                            </p>
                          </div>
                        </div>
                      </button>
                    </Card>
                  );
                })}
              </div>
            </div>
          )}
        </>
      )}

      <BillDetailModal
        billId={selectedBillId}
        onClose={handleCloseDetail}
        onCancelled={(billNo) => {
          setNotice(
            `Cancelled bill ${billNo}. It has been excluded from active credit bills.`
          );
          void loadData();
        }}
      />
    </div>
  );
}
