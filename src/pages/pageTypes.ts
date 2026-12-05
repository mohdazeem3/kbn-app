export type Page =
  | 'dashboard'
  | 'receive'
  | 'sale'
  | 'bills'
  | 'credit-bills'
  | 'returns'
  | 'expenses'
  | 'stock'
  | 'fruits'
  | 'customers'
  | 'suppliers';

export const pageTitles: Record<Page, string> = {
  dashboard: 'Dashboard',
  receive: 'Receive Stock',
  sale: 'New Sale',
  bills: 'Sales History',
  'credit-bills': 'Credit Bills',
  returns: 'Return / Refund',
  expenses: 'Expenses',
  stock: 'Stock',
  fruits: 'Fruits & Varieties',
  customers: 'Customers',
  suppliers: 'Suppliers',
};
