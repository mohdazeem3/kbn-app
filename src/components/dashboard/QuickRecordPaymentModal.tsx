import { useEffect, useMemo, useState } from 'react';
import { ChevronRight, Phone, Search, Users } from 'lucide-react';
import { RecordCustomerPaymentModal } from '@/components/accounts/RecordCustomerPaymentModal';
import { Button, LoadingCard, Modal } from '@/components/ui';
import { getCustomerAccountDetail, listCustomerBalances } from '@/services/accounts';
import type { CustomerAccountDetail, CustomerBalance, PaymentMode } from '@/types/database';

interface QuickRecordPaymentModalProps {
  open: boolean;
  onClose: () => void;
  onPaymentRecorded: (summary: {
    customerName: string;
    amount: number;
    discount: number;
    mode: PaymentMode;
  }) => void;
}

export function QuickRecordPaymentModal({
  open,
  onClose,
  onPaymentRecorded,
}: QuickRecordPaymentModalProps) {
  const [customers, setCustomers] = useState<CustomerBalance[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [listError, setListError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [onlyWithDue, setOnlyWithDue] = useState(true);

  // Selected customer for recording payment
  const [selectedCustomerId, setSelectedCustomerId] = useState<string | null>(null);
  const [selectedCustomerName, setSelectedCustomerName] = useState<string>('');
  const [accountDetail, setAccountDetail] = useState<CustomerAccountDetail | null>(null);
  const [loadingAccount, setLoadingAccount] = useState(false);
  const [accountError, setAccountError] = useState<string | null>(null);

  // Load customer balances when opened
  useEffect(() => {
    if (!open) {
      setSelectedCustomerId(null);
      setSelectedCustomerName('');
      setAccountDetail(null);
      setAccountError(null);
      setSearchQuery('');
      setOnlyWithDue(true);
      return;
    }

    let active = true;
    async function load() {
      setLoadingList(true);
      setListError(null);
      try {
        const data = await listCustomerBalances({ forceRefresh: true });
        if (active) setCustomers(data);
      } catch (err) {
        if (active) {
          setListError(err instanceof Error ? err.message : 'Could not load customer list.');
        }
      } finally {
        if (active) setLoadingList(false);
      }
    }
    void load();

    return () => {
      active = false;
    };
  }, [open]);

  // Handle selecting a customer to record payment
  const handleSelectCustomer = async (cust: CustomerBalance) => {
    setSelectedCustomerId(cust.customer_id);
    setSelectedCustomerName(cust.name);
    setLoadingAccount(true);
    setAccountError(null);
    try {
      const detail = await getCustomerAccountDetail(cust.customer_id, { forceRefresh: true });
      setAccountDetail(detail);
    } catch (err) {
      setAccountError(err instanceof Error ? err.message : 'Could not load customer account details.');
    } finally {
      setLoadingAccount(false);
    }
  };

  // Filter customers
  const filteredCustomers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return customers
      .filter((c) => {
        if (onlyWithDue && c.outstanding_balance <= 0) return false;
        if (!q) return true;
        return (
          c.name.toLowerCase().includes(q) || (c.phone ?? '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        // Customers with dues first, sorted by highest due
        if (b.outstanding_balance !== a.outstanding_balance) {
          return b.outstanding_balance - a.outstanding_balance;
        }
        return a.name.localeCompare(b.name);
      });
  }, [customers, searchQuery, onlyWithDue]);

  // When a payment is successfully saved
  const handlePaymentSaved = (summary: { amount: number; discount: number; mode: PaymentMode }) => {
    const customerName = selectedCustomerName;
    setSelectedCustomerId(null);
    setAccountDetail(null);
    onClose();
    onPaymentRecorded({
      customerName,
      amount: summary.amount,
      discount: summary.discount,
      mode: summary.mode,
    });
  };

  // If a customer is selected and account details loaded, render the payment modal
  if (selectedCustomerId && accountDetail) {
    const unpaidBills = accountDetail.bills.filter(
      (b) => b.status === 'active' && b.outstanding_amount > 0
    );

    return (
      <RecordCustomerPaymentModal
        open={true}
        customerId={selectedCustomerId}
        customerName={selectedCustomerName}
        openingBalanceId={accountDetail.balance.opening_balance_id}
        openingBalanceOutstanding={accountDetail.balance.opening_balance_outstanding}
        unpaidBills={unpaidBills}
        onClose={() => {
          setSelectedCustomerId(null);
          setAccountDetail(null);
        }}
        onSaved={handlePaymentSaved}
      />
    );
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Record Customer Payment"
      subtitle="Select a customer to collect payment against outstanding dues or bills."
      maxWidth="max-w-2xl"
    >
      <div className="flex flex-col gap-4 p-5 sm:p-6 max-h-[80vh] overflow-y-auto">
        {listError && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-xs sm:text-sm text-rose-800">
            {listError}
          </div>
        )}

        {accountError && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-xs sm:text-sm text-rose-800">
            {accountError}
          </div>
        )}

        {/* Filter bar */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-2.5 h-4 w-4 text-stone-400" aria-hidden />
            <input
              type="text"
              placeholder="Search customer by name or phone…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full rounded-xl border border-stone-300 bg-white py-2 pl-9 pr-4 text-xs sm:text-sm text-stone-900 placeholder-stone-400 focus:border-leaf-600 focus:outline-none focus:ring-1 focus:ring-leaf-600"
              autoFocus
            />
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setOnlyWithDue((prev) => !prev)}
              className={`rounded-xl px-3 py-2 text-xs font-bold transition-all border ${
                onlyWithDue
                  ? 'border-amber-300 bg-amber-50 text-amber-900 shadow-2xs'
                  : 'border-stone-200 bg-white text-stone-600 hover:bg-stone-50'
              }`}
            >
              {onlyWithDue ? '✓ With Dues Only' : 'All Customers'}
            </button>
          </div>
        </div>

        {/* Customer List */}
        {loadingList ? (
          <LoadingCard label="Loading customer balances…" />
        ) : loadingAccount ? (
          <LoadingCard label={`Loading account for ${selectedCustomerName}…`} />
        ) : filteredCustomers.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-stone-300 p-8 text-center bg-stone-50/50">
            <Users className="mx-auto h-8 w-8 text-stone-400" />
            <p className="mt-2 text-sm font-bold text-stone-700">No customers found</p>
            <p className="text-xs text-stone-500 mt-0.5">
              {searchQuery
                ? 'Try a different search query or uncheck "With Dues Only".'
                : 'No customers currently have outstanding balances.'}
            </p>
          </div>
        ) : (
          <div className="divide-y divide-stone-100 rounded-2xl border border-stone-200 bg-white overflow-hidden shadow-xs">
            {filteredCustomers.map((c) => (
              <button
                key={c.customer_id}
                type="button"
                onClick={() => void handleSelectCustomer(c)}
                className="w-full flex items-center justify-between p-3.5 sm:p-4 text-left transition hover:bg-leaf-50/50 focus:bg-leaf-50/50 focus:outline-none group"
              >
                <div className="min-w-0 pr-3">
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-sm sm:text-base text-leaf-950 truncate group-hover:text-leaf-800">
                      {c.name}
                    </span>
                    {!c.active && (
                      <span className="rounded-md bg-stone-100 px-1.5 py-0.5 text-[10px] font-semibold text-stone-500">
                        Inactive
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-3 text-xs text-stone-500 mt-1">
                    {c.phone && (
                      <span className="flex items-center gap-1">
                        <Phone className="h-3 w-3" />
                        {c.phone}
                      </span>
                    )}
                    <span>
                      {c.active_bills_count} active {c.active_bills_count === 1 ? 'bill' : 'bills'}
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-3 shrink-0">
                  <div className="text-right">
                    <span className="block text-[10px] uppercase font-bold tracking-wider text-stone-400">
                      Outstanding Due
                    </span>
                    <span
                      className={`text-sm sm:text-base font-extrabold tabular-nums ${
                        c.outstanding_balance > 0 ? 'text-amber-700' : 'text-stone-500'
                      }`}
                    >
                      ₹{c.outstanding_balance.toLocaleString('en-IN')}
                    </span>
                  </div>
                  <div className="flex h-8 w-8 items-center justify-center rounded-full bg-stone-100 text-stone-500 transition group-hover:bg-leaf-600 group-hover:text-white">
                    <ChevronRight className="h-4 w-4" />
                  </div>
                </div>
              </button>
            ))}
          </div>
        )}

        <div className="flex justify-end pt-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
        </div>
      </div>
    </Modal>
  );
}
