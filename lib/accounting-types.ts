import type { CashbookAccount } from '@/lib/cashbook-accounts'

export type LedgerRow = {
  account: CashbookAccount
  date: string
  description: string
  category: string
  debit: number
  credit: number
  balance: number
  source: string
  fromShift: boolean
}

export type CategoryTotal = {
  name: string
  type: string
  amount: number
}

export type CustomerRow = {
  name: string
  opening: number
  charges: number
  payments: number
  closing: number
  lastPayment: string | null
}

export type AgingRow = {
  name: string
  total: number
  d0_30: number
  d31_60: number
  d61_90: number
  d90: number
  /** Snapshot balance with no ledger lines to age. */
  unaged: number
}

export type OpenBill = {
  id: string
  kind: 'fuel' | 'vendor' | 'overhead'
  vendorId: string | null
  name: string
  number: string
  date: string
  due: string | null
  amount: number
  account: string
  /** Simulated fuel bills are listed for forecast visibility but are not payable. */
  status: string
}

export type PaidBillInvoice = {
  id: string
  number: string
  date: string
  amount: number
  /** Fuel invoice type such as Fuel or LPG. Vendor invoices leave this empty. */
  type: string | null
  account: string
}

export type PaidBill = {
  id: string
  kind: 'fuel' | 'vendor' | 'overhead'
  /** Required to revert a vendor or overhead payment batch. */
  vendorId?: string | null
  date: string
  name: string
  invoiceNumbers: string[]
  /** Individual invoices paid in this batch, with each invoice amount. */
  invoices: PaidBillInvoice[]
  ref: string
  amount: number
  account: string
}

export type VendorRow = {
  id: string | null
  name: string
  openAmount: number
  lastPayment: string | null
  /** Payee created for an overhead item. Hidden from the vendor list. */
  overheadPayee?: boolean
}

export type ReconcileRow = {
  shiftId: string
  date: string
  description: string
  recordKind: 'deposit' | 'debit'
  lineIndex: number
  amount: number
  bankStatus: string
  shift: string
}

export type UncashedRow = {
  date: string
  payee: string
  ref: string
  amount: number
}

export type ReceiptRow = {
  date: string
  label: string
  href: string | null
  linked: string
}

export type PayRunRow = {
  id: string
  period: string
  payDate: string
  status: string
  net: number
  gross: number
}

export type AccountingBooks = {
  month: string
  startDate: string
  endDate: string
  asOf: string
  westlineOnFile: number
  serviceStationOnFile: number
  accountsReceivable: number
  accountsPayableFuel: number
  /** Simulated fuel invoices are forecasts, not posted liabilities. */
  accountsPayableFuelForecast: number
  accountsPayableVendors: number
  payrollPayable: number
  monthIncome: number
  monthExpense: number
  monthNet: number
  ledger: LedgerRow[]
  /** Per account: balance at the start of the month, or null for months before the accountant's cutover. */
  ledgerOpening: Record<CashbookAccount, number | null>
  /** Per account: this month's income and expense, transfers left out. */
  ledgerTotals: Record<CashbookAccount, { income: number; expense: number }>
  categories: CategoryTotal[]
  customers: CustomerRow[]
  aging: AgingRow[]
  openBills: OpenBill[]
  paidBills: PaidBill[]
  vendors: VendorRow[]
  reconcile: ReconcileRow[]
  uncashedChecks: UncashedRow[]
  receipts: ReceiptRow[]
  payRuns: PayRunRow[]
}

export type AgingBuckets = {
  total: number
  d0_30: number
  d31_60: number
  d61_90: number
  d90: number
}

function daysBetween(from: string, to: string): number {
  const a = Date.parse(`${from}T00:00:00Z`)
  const b = Date.parse(`${to}T00:00:00Z`)
  if (Number.isNaN(a) || Number.isNaN(b)) return 0
  return Math.round((b - a) / 86400000)
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

/** Oldest charges are cleared first. Payments after `asOf` are ignored. */
export function agingFromLines(
  lines: Array<{ date: string; lineType: string; amount: number }>,
  asOf: string
): AgingBuckets {
  const sorted = lines
    .filter((line) => line.date <= asOf)
    .sort((a, b) => a.date.localeCompare(b.date))
  const open: Array<{ date: string; remaining: number }> = []
  for (const line of sorted) {
    const amt = Math.abs(Number(line.amount) || 0)
    if (amt <= 0) continue
    if (line.lineType === 'charge') {
      open.push({ date: line.date, remaining: amt })
      continue
    }
    if (line.lineType !== 'payment') continue
    let left = amt
    for (const item of open) {
      if (left <= 0) break
      const take = Math.min(item.remaining, left)
      item.remaining = round2(item.remaining - take)
      left = round2(left - take)
    }
  }
  const buckets: AgingBuckets = { total: 0, d0_30: 0, d31_60: 0, d61_90: 0, d90: 0 }
  for (const item of open) {
    if (item.remaining <= 0.004) continue
    const days = daysBetween(item.date, asOf)
    buckets.total = round2(buckets.total + item.remaining)
    if (days <= 30) buckets.d0_30 = round2(buckets.d0_30 + item.remaining)
    else if (days <= 60) buckets.d31_60 = round2(buckets.d31_60 + item.remaining)
    else if (days <= 90) buckets.d61_90 = round2(buckets.d61_90 + item.remaining)
    else buckets.d90 = round2(buckets.d90 + item.remaining)
  }
  return buckets
}
