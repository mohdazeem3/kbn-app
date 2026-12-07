import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Calendar, Search, X } from 'lucide-react';
import { Button, LoadingCard, Modal } from '@/components/ui';
import { BillDetailModal } from '@/components/sales/BillDetailModal';
import { formatDisplayDate, getLocalIsoDate } from '@/services/inventory';
import {
  type CollectionCategory,
  type CollectionsDrilldownData,
  filterCollectionCategoryItems,
  getCollectionsDrilldownData,
} from '@/services/collectionsDetail';

const DATE_SELECTABLE_CATEGORIES = new Set<CollectionCategory>([
  'cash_today_bills',
  'old_dues',
  'upi_received',
  'customer_refunds',
]);

interface CollectionsDetailModalProps {
  open: boolean;
  initialCategory?: CollectionCategory;
  summaryDate: string;
  onClose: () => void;
}

export function CollectionsDetailModal({
  open,
  initialCategory = 'cash_today_bills',
  summaryDate,
  onClose,
}: CollectionsDetailModalProps) {
  const [drilldownData, setDrilldownData] = useState<CollectionsDrilldownData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedBillId, setSelectedBillId] = useState<string | null>(null);
  const [dateByCategory, setDateByCategory] = useState<
    Partial<Record<CollectionCategory, string>>
  >({});
  const requestSeqRef = useRef(0);

  const todayDate = summaryDate || getLocalIsoDate();
  const isDateSelectable = DATE_SELECTABLE_CATEGORIES.has(initialCategory);
  const activeDate = isDateSelectable
    ? (dateByCategory[initialCategory] ?? todayDate)
    : todayDate;
  const isViewingToday = activeDate === todayDate;

  const handleCategoryDateChange = useCallback(
    (nextDate: string) => {
      if (!isDateSelectable) return;
      const resolved = nextDate.trim() || todayDate;
      setDateByCategory((prev) => ({
        ...prev,
        [initialCategory]: resolved,
      }));
    },
    [initialCategory, isDateSelectable, todayDate]
  );

  // Clear search and selected bill when modal opens or category changes
  useEffect(() => {
    if (open) {
      setSearchQuery('');
      setSelectedBillId(null);
    }
  }, [open, initialCategory]);

  const loadData = useCallback(async () => {
    if (!open || !activeDate) return;
    const seq = ++requestSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const data = await getCollectionsDrilldownData(activeDate);
      if (seq === requestSeqRef.current) {
        setDrilldownData(data);
      }
    } catch (err) {
      if (seq === requestSeqRef.current) {
        setError(err instanceof Error ? err.message : 'Could not load collections breakdown.');
      }
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, [open, activeDate]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  // Ensure displayed data strictly matches activeDate
  const activeDrilldownData =
    drilldownData && drilldownData.summaryDate === activeDate ? drilldownData : null;

  // Dedicated single-category view (no category-switching tabs or buttons)
  const currentSummary = useMemo(() => {
    if (!activeDrilldownData) return null;
    return activeDrilldownData.categories[initialCategory];
  }, [activeDrilldownData, initialCategory]);

  const categoryTotalAmount = currentSummary?.totalAmount ?? 0;
  const categoryItemCount = currentSummary?.itemCount ?? 0;

  const filteredSummary = useMemo(() => {
    if (!currentSummary) {
      return {
        items: [],
        itemCount: 0,
        totalAmount: 0,
        cashAmount: 0,
        upiAmount: 0,
        refundAmount: 0,
      };
    }
    return filterCollectionCategoryItems(currentSummary.items, searchQuery);
  }, [currentSummary, searchQuery]);

  const filteredItems = filteredSummary.items;
  const isFiltered = searchQuery.trim().length > 0;

  // Header subtitle format: "(date · )₹70,250 (Cash ... · UPI ...) · 23 transactions"
  const headerSubtitle = currentSummary
    ? (() => {
        const datePrefix = !isViewingToday ? `${formatDisplayDate(activeDate)} · ` : '';
        const modeBreakdown =
          initialCategory === 'old_dues'
            ? ` (Cash ₹${currentSummary.cashAmount.toLocaleString(
                'en-IN'
              )} · UPI ₹${currentSummary.upiAmount.toLocaleString('en-IN')})`
            : '';
        return `${datePrefix}₹${categoryTotalAmount.toLocaleString(
          'en-IN'
        )}${modeBreakdown} · ${categoryItemCount} ${
          categoryItemCount === 1 ? 'transaction' : 'transactions'
        }`;
      })()
    : undefined;

  return (
    <>
      <Modal
        open={open}
        onClose={onClose}
        title={currentSummary?.title || "Today's Collections"}
        subtitle={headerSubtitle}
        maxWidth="max-w-4xl"
        className="h-[85vh] max-h-[85vh]"
        bodyClassName="flex flex-col flex-1 min-h-0 p-4 sm:p-6 overflow-hidden gap-3.5 bg-white"
      >
        {error && (
          <div className="shrink-0 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs sm:text-sm text-rose-800 flex items-center justify-between">
            <span>{error}</span>
            <Button size="sm" variant="secondary" onClick={() => void loadData()}>
              Retry
            </Button>
          </div>
        )}

        {/* Search & Independent Section Date Selector */}
        <div className="shrink-0 flex flex-col sm:flex-row sm:items-center gap-2.5">
          <div className="relative flex-1 min-w-0">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-stone-400"
              aria-hidden
            />
            <input
              type="text"
              placeholder="Search customer or invoice..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full rounded-xl border border-stone-200 bg-white py-2 pl-9 pr-8 text-xs sm:text-sm text-stone-900 placeholder-stone-400 focus:border-leaf-600 focus:outline-none focus:ring-1 focus:ring-leaf-600 shadow-2xs"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-stone-400 hover:text-stone-600 p-0.5"
                aria-label="Clear search"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {isDateSelectable && (
            <div className="flex items-center gap-2 shrink-0">
              <div className="relative flex items-center flex-1 sm:flex-initial">
                <Calendar
                  className="pointer-events-none absolute left-3 h-4 w-4 text-stone-400"
                  aria-hidden
                />
                <input
                  type="date"
                  value={activeDate}
                  max={todayDate}
                  onChange={(e) => handleCategoryDateChange(e.target.value)}
                  aria-label="Filter transactions by date"
                  className="w-full sm:w-auto rounded-xl border border-stone-200 bg-white py-2 pl-9 pr-3 text-xs sm:text-sm font-semibold text-stone-900 focus:border-leaf-600 focus:outline-none focus:ring-1 focus:ring-leaf-600 shadow-2xs"
                />
              </div>
              <button
                type="button"
                onClick={() => handleCategoryDateChange(todayDate)}
                disabled={isViewingToday}
                className={`rounded-xl border px-3 py-2 text-xs sm:text-sm font-bold transition whitespace-nowrap ${
                  isViewingToday
                    ? 'border-leaf-200 bg-leaf-50 text-leaf-700 cursor-default'
                    : 'border-leaf-600 bg-leaf-600 text-white hover:bg-leaf-700 shadow-2xs cursor-pointer'
                }`}
                title={
                  isViewingToday ? "Showing today's transactions" : "Return to today's transactions"
                }
              >
                Today
              </button>
            </div>
          )}
        </div>

        {loading && !currentSummary ? (
          <div className="flex-1 min-h-0 flex items-center justify-center">
            <LoadingCard label="Loading transactions…" />
          </div>
        ) : currentSummary ? (
          <>
            {/* Vertically scrollable transactions table */}
            <div className="flex-1 min-h-0 overflow-y-auto overflow-x-auto border border-stone-200 rounded-xl bg-white shadow-2xs scrollbar-thin">
              {filteredItems.length === 0 ? (
                <div className="flex-1 min-h-[200px] flex flex-col items-center justify-center p-8 text-center bg-stone-50/50">
                  {initialCategory === 'customer_refunds' && currentSummary.itemCount === 0 ? (
                    <p className="text-sm font-semibold text-stone-500">
                      {isViewingToday
                        ? 'No customer refunds today'
                        : `No customer refunds on ${formatDisplayDate(activeDate)}`}
                    </p>
                  ) : currentSummary.itemCount === 0 ? (
                    <p className="text-sm font-semibold text-stone-500">
                      {isViewingToday
                        ? 'No transactions recorded today'
                        : `No transactions recorded on ${formatDisplayDate(activeDate)}`}
                    </p>
                  ) : (
                    <div className="space-y-1">
                      <p className="text-sm font-semibold text-stone-500">
                        No matching transactions found
                      </p>
                      <button
                        type="button"
                        onClick={() => setSearchQuery('')}
                        className="text-xs font-bold text-leaf-700 underline hover:text-leaf-950"
                      >
                        Clear search
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <table className="w-full text-left text-xs sm:text-sm">
                  {/* Sticky Table Header */}
                  <thead className="sticky top-0 z-10 bg-stone-50 border-b border-stone-200 text-[11px] font-bold uppercase tracking-wider text-stone-600 shadow-2xs">
                    <tr>
                      <th className="py-3 px-3.5 w-10 text-right">#</th>
                      <th className="py-3 px-3.5 whitespace-nowrap">Time</th>

                      {initialCategory === 'cash_today_bills' ? (
                        <>
                          <th className="py-3 px-3.5 whitespace-nowrap">Invoice Number</th>
                          <th className="py-3 px-3.5">Customer</th>
                          <th className="py-3 px-4 text-right whitespace-nowrap">Amount Received</th>
                        </>
                      ) : initialCategory === 'old_dues' ? (
                        <>
                          <th className="py-3 px-3.5 whitespace-nowrap">Original Bill / Reference</th>
                          <th className="py-3 px-3.5">Customer</th>
                          <th className="py-3 px-4 text-right whitespace-nowrap">Amount Received</th>
                          <th className="py-3 px-3.5 text-center whitespace-nowrap">Payment Mode</th>
                        </>
                      ) : initialCategory === 'upi_received' ? (
                        <>
                          <th className="py-3 px-3.5 whitespace-nowrap">
                            Invoice Number (when available)
                          </th>
                          <th className="py-3 px-3.5">Customer</th>
                          <th className="py-3 px-4 text-right whitespace-nowrap">Amount Received</th>
                        </>
                      ) : initialCategory === 'customer_refunds' ? (
                        <>
                          <th className="py-3 px-3.5 whitespace-nowrap">
                            Original Bill Number (when available)
                          </th>
                          <th className="py-3 px-3.5">Customer</th>
                          <th className="py-3 px-4 text-right whitespace-nowrap">Refund Amount</th>
                          <th className="py-3 px-3.5 text-center whitespace-nowrap">Payment Mode</th>
                        </>
                      ) : (
                        <>
                          <th className="py-3 px-3.5 whitespace-nowrap">Bill / Reference</th>
                          <th className="py-3 px-3.5">Customer</th>
                          <th className="py-3 px-4 text-right whitespace-nowrap">Amount Received</th>
                          <th className="py-3 px-3.5 text-center whitespace-nowrap">Payment Mode</th>
                        </>
                      )}
                    </tr>
                  </thead>

                  {/* Table Body with subtle row separators */}
                  <tbody className="divide-y divide-stone-100 text-stone-800">
                    {filteredItems.map((item, index) => {
                      const rowNumber = index + 1;
                      const timeString = item.timeFormatted
                        ? item.timeFormatted.toLowerCase()
                        : '—';
                      const isClickable = Boolean(item.billId);

                      return (
                        <tr
                          key={item.id}
                          onClick={() => {
                            if (item.billId) {
                              setSelectedBillId(item.billId);
                            }
                          }}
                          className={`transition-colors ${
                            isClickable
                              ? 'cursor-pointer hover:bg-stone-50/80 group'
                              : 'hover:bg-stone-50/50'
                          }`}
                        >
                          {/* 1. # */}
                          <td className="py-3 px-3.5 text-right text-xs font-semibold text-stone-400 tabular-nums">
                            {rowNumber}
                          </td>

                          {/* 2. Time */}
                          <td className="py-3 px-3.5 whitespace-nowrap text-stone-600 tabular-nums font-medium">
                            {timeString}
                          </td>

                          {initialCategory === 'cash_today_bills' ? (
                            <>
                              {/* 3. Invoice Number */}
                              <td className="py-3 px-3.5 whitespace-nowrap">
                                <span
                                  className={`font-bold text-leaf-950 ${
                                    isClickable ? 'group-hover:text-leaf-700 group-hover:underline' : ''
                                  }`}
                                >
                                  {item.billNo || item.referenceNo}
                                </span>
                              </td>

                              {/* 4. Customer */}
                              <td className="py-3 px-3.5 font-medium text-stone-900">
                                {item.customerName}
                              </td>

                              {/* 5. Amount Received */}
                              <td className="py-3 px-4 text-right whitespace-nowrap">
                                <span className="font-bold text-leaf-950 tabular-nums text-sm sm:text-base">
                                  ₹{item.amount.toLocaleString('en-IN')}
                                </span>
                              </td>
                            </>
                          ) : initialCategory === 'old_dues' ? (
                            <>
                              {/* 3. Original Bill Number / Reference */}
                              <td className="py-3 px-3.5 whitespace-nowrap">
                                {item.billNo ? (
                                  <span
                                    className={`font-bold text-leaf-950 ${
                                      isClickable
                                        ? 'group-hover:text-leaf-700 group-hover:underline'
                                        : ''
                                    }`}
                                  >
                                    {item.billNo}
                                  </span>
                                ) : (
                                  <span className="text-stone-600 font-medium text-xs">
                                    {item.referenceNo || '—'}
                                  </span>
                                )}
                              </td>

                              {/* 4. Customer */}
                              <td className="py-3 px-3.5 font-medium text-stone-900">
                                {item.customerName}
                              </td>

                              {/* 5. Amount Received */}
                              <td className="py-3 px-4 text-right whitespace-nowrap">
                                <span className="font-bold text-leaf-950 tabular-nums text-sm sm:text-base">
                                  ₹{item.amount.toLocaleString('en-IN')}
                                </span>
                              </td>

                              {/* 6. Payment Mode */}
                              <td className="py-3 px-3.5 text-center whitespace-nowrap">
                                <span
                                  className={`inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-bold uppercase ${
                                    item.mode === 'cash'
                                      ? 'bg-emerald-50 text-emerald-800 border border-emerald-100'
                                      : 'bg-orange-50 text-orange-800 border border-orange-100'
                                  }`}
                                >
                                  {item.mode}
                                </span>
                              </td>
                            </>
                          ) : initialCategory === 'upi_received' ? (
                            <>
                              {/* 3. Invoice Number (when available) */}
                              <td className="py-3 px-3.5 whitespace-nowrap">
                                {item.billNo ? (
                                  <span
                                    className={`font-bold text-leaf-950 ${
                                      isClickable
                                        ? 'group-hover:text-leaf-700 group-hover:underline'
                                        : ''
                                    }`}
                                  >
                                    {item.billNo}
                                  </span>
                                ) : (
                                  <span className="text-stone-600 font-medium text-xs">
                                    {item.referenceNo || '—'}
                                  </span>
                                )}
                              </td>

                              {/* 4. Customer */}
                              <td className="py-3 px-3.5 font-medium text-stone-900">
                                {item.customerName}
                              </td>

                              {/* 5. Amount Received */}
                              <td className="py-3 px-4 text-right whitespace-nowrap">
                                <span className="font-bold text-leaf-950 tabular-nums text-sm sm:text-base">
                                  ₹{item.amount.toLocaleString('en-IN')}
                                </span>
                              </td>
                            </>
                          ) : initialCategory === 'customer_refunds' ? (
                            <>
                              {/* 3. Original Bill Number (when available) */}
                              <td className="py-3 px-3.5 whitespace-nowrap">
                                {item.billNo ? (
                                  <span
                                    className={`font-bold text-leaf-950 ${
                                      isClickable
                                        ? 'group-hover:text-leaf-700 group-hover:underline'
                                        : ''
                                    }`}
                                  >
                                    {item.billNo}
                                  </span>
                                ) : (
                                  <span className="text-stone-400 font-medium">—</span>
                                )}
                              </td>

                              {/* 4. Customer */}
                              <td className="py-3 px-3.5 font-medium text-stone-900">
                                {item.customerName}
                              </td>

                              {/* 5. Refund Amount */}
                              <td className="py-3 px-4 text-right whitespace-nowrap">
                                <span className="font-bold text-amber-800 tabular-nums text-sm sm:text-base">
                                  ₹{Math.abs(item.amount).toLocaleString('en-IN')}
                                </span>
                              </td>

                              {/* 6. Payment Mode */}
                              <td className="py-3 px-3.5 text-center whitespace-nowrap">
                                <span
                                  className={`inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-bold uppercase ${
                                    item.mode === 'cash'
                                      ? 'bg-emerald-50 text-emerald-800 border border-emerald-100'
                                      : 'bg-orange-50 text-orange-800 border border-orange-100'
                                  }`}
                                >
                                  {item.mode}
                                </span>
                              </td>
                            </>
                          ) : (
                            <>
                              {/* General fallback categories */}
                              <td className="py-3 px-3.5 whitespace-nowrap">
                                <span
                                  className={`font-bold text-leaf-950 ${
                                    isClickable ? 'group-hover:text-leaf-700 group-hover:underline' : ''
                                  }`}
                                >
                                  {item.billNo || item.referenceNo}
                                </span>
                              </td>

                              <td className="py-3 px-3.5 font-medium text-stone-900">
                                {item.customerName}
                              </td>

                              <td className="py-3 px-4 text-right whitespace-nowrap">
                                <span
                                  className={`font-bold tabular-nums text-sm sm:text-base ${
                                    item.isRefund || item.amount < 0
                                      ? 'text-amber-800'
                                      : 'text-leaf-950'
                                  }`}
                                >
                                  {item.isRefund ? '-' : item.amount < 0 ? '-' : ''}₹
                                  {Math.abs(item.amount).toLocaleString('en-IN')}
                                </span>
                              </td>

                              <td className="py-3 px-3.5 text-center whitespace-nowrap">
                                <span
                                  className={`inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-bold uppercase ${
                                    item.mode === 'cash'
                                      ? 'bg-emerald-50 text-emerald-800 border border-emerald-100'
                                      : 'bg-orange-50 text-orange-800 border border-orange-100'
                                  }`}
                                >
                                  {item.mode}
                                </span>
                              </td>
                            </>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>

            {/* Concise Footer: "{count} transactions · Total ₹{total}" */}
            <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 border-t border-stone-200 bg-stone-50/80 rounded-xl px-4 py-3 text-xs sm:text-sm">
              <div className="font-bold text-stone-900">
                {isFiltered ? (
                  <span>
                    Showing {filteredSummary.itemCount} of {categoryItemCount}{' '}
                    {categoryItemCount === 1 ? 'transaction' : 'transactions'} · Total ₹
                    {Math.abs(filteredSummary.totalAmount).toLocaleString('en-IN')}
                    {initialCategory === 'old_dues'
                      ? ` (Cash ₹${filteredSummary.cashAmount.toLocaleString(
                          'en-IN'
                        )} · UPI ₹${filteredSummary.upiAmount.toLocaleString('en-IN')})`
                      : ''}
                  </span>
                ) : (
                  <span>
                    {categoryItemCount}{' '}
                    {categoryItemCount === 1 ? 'transaction' : 'transactions'} · Total ₹
                    {categoryTotalAmount.toLocaleString('en-IN')}
                    {initialCategory === 'old_dues'
                      ? ` (Cash ₹${currentSummary.cashAmount.toLocaleString(
                          'en-IN'
                        )} · UPI ₹${currentSummary.upiAmount.toLocaleString('en-IN')})`
                      : ''}
                  </span>
                )}
              </div>

              <Button
                variant="secondary"
                size="sm"
                onClick={onClose}
                className="px-4 font-semibold"
              >
                Close
              </Button>
            </div>
          </>
        ) : null}
      </Modal>

      {/* Bill Detail Modal if row clicked */}
      {selectedBillId && (
        <BillDetailModal
          billId={selectedBillId}
          onClose={() => setSelectedBillId(null)}
          onCancelled={() => {
            setSelectedBillId(null);
            void loadData();
          }}
        />
      )}
    </>
  );
}
