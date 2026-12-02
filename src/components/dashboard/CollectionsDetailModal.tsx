import { useCallback, useEffect, useMemo, useState } from 'react';
import { Search, X } from 'lucide-react';
import { Button, LoadingCard, Modal } from '@/components/ui';
import { BillDetailModal } from '@/components/sales/BillDetailModal';
import {
  type CollectionCategory,
  type CollectionsDrilldownData,
  getCollectionsDrilldownData,
} from '@/services/collectionsDetail';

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

  // Sync state when modal opens
  useEffect(() => {
    if (open) {
      setSearchQuery('');
      setSelectedBillId(null);
    }
  }, [open, initialCategory]);

  const loadData = useCallback(async () => {
    if (!open || !summaryDate) return;
    setLoading(true);
    setError(null);
    try {
      const data = await getCollectionsDrilldownData(summaryDate);
      setDrilldownData(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load collections breakdown.');
    } finally {
      setLoading(false);
    }
  }, [open, summaryDate]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  // Dedicated single-category view (no category-switching tabs or buttons)
  const currentSummary = useMemo(() => {
    if (!drilldownData) return null;
    return drilldownData.categories[initialCategory];
  }, [drilldownData, initialCategory]);

  const categoryTotalAmount = currentSummary?.totalAmount ?? 0;
  const categoryItemCount = currentSummary?.itemCount ?? 0;

  // Filter items by search query (customer name, invoice/bill number, amount, or time)
  const filteredItems = useMemo(() => {
    if (!currentSummary) return [];
    const q = searchQuery.trim().toLowerCase();
    if (!q) return currentSummary.items;

    return currentSummary.items.filter((item) => {
      return (
        item.customerName.toLowerCase().includes(q) ||
        (item.billNo ?? '').toLowerCase().includes(q) ||
        item.referenceNo.toLowerCase().includes(q) ||
        item.amount.toString().includes(q) ||
        item.timeFormatted.toLowerCase().includes(q)
      );
    });
  }, [currentSummary, searchQuery]);

  const filteredTotal = useMemo(() => {
    const sum = filteredItems.reduce((acc, it) => acc + it.amount, 0);
    return Math.round(sum * 100) / 100;
  }, [filteredItems]);

  const isFiltered = searchQuery.trim().length > 0;

  // Header subtitle format: "₹70,250 · 23 transactions" (with Cash/UPI split for old_dues)
  const headerSubtitle = currentSummary
    ? initialCategory === 'old_dues'
      ? `₹${categoryTotalAmount.toLocaleString('en-IN')} (Cash ₹${currentSummary.cashAmount.toLocaleString(
          'en-IN'
        )} · UPI ₹${currentSummary.upiAmount.toLocaleString('en-IN')}) · ${categoryItemCount} ${
          categoryItemCount === 1 ? 'transaction' : 'transactions'
        }`
      : `₹${categoryTotalAmount.toLocaleString('en-IN')} · ${categoryItemCount} ${
          categoryItemCount === 1 ? 'transaction' : 'transactions'
        }`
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

        {loading && !drilldownData ? (
          <div className="flex-1 min-h-0 flex items-center justify-center">
            <LoadingCard label="Loading transactions…" />
          </div>
        ) : currentSummary ? (
          <>
            {/* Search Input: small search field at the top */}
            <div className="shrink-0 relative">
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

            {/* Vertically scrollable transactions table */}
            <div className="flex-1 min-h-0 overflow-y-auto overflow-x-auto border border-stone-200 rounded-xl bg-white shadow-2xs scrollbar-thin">
              {filteredItems.length === 0 ? (
                <div className="flex-1 min-h-[200px] flex flex-col items-center justify-center p-8 text-center bg-stone-50/50">
                  {initialCategory === 'customer_refunds' && currentSummary.itemCount === 0 ? (
                    <p className="text-sm font-semibold text-stone-500">No customer refunds today</p>
                  ) : currentSummary.itemCount === 0 ? (
                    <p className="text-sm font-semibold text-stone-500">
                      No transactions recorded today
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
            <div className="shrink-0 flex items-center justify-between border-t border-stone-200 bg-stone-50/80 rounded-xl px-4 py-3 text-xs sm:text-sm">
              <div className="font-bold text-stone-900">
                {isFiltered ? (
                  <span>
                    Showing {filteredItems.length} of {categoryItemCount}{' '}
                    {categoryItemCount === 1 ? 'transaction' : 'transactions'} · Total ₹
                    {Math.abs(filteredTotal).toLocaleString('en-IN')}
                  </span>
                ) : (
                  <span>
                    {categoryItemCount}{' '}
                    {categoryItemCount === 1 ? 'transaction' : 'transactions'} · Total ₹
                    {categoryTotalAmount.toLocaleString('en-IN')}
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
