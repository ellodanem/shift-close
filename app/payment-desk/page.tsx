'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { FuelMakePaymentModal } from '@/app/fuel-payments/components/FuelMakePaymentModal'
import { VendorMakePaymentModal } from '@/app/vendor-payments/components/VendorMakePaymentModal'
import { OverheadMakePaymentModal } from '@/app/vendor-payments/components/OverheadMakePaymentModal'
import { FuelRevertPaymentModal } from '@/app/fuel-payments/components/FuelRevertPaymentModal'
import { VendorRevertPaymentModal } from '@/app/vendor-payments/components/VendorRevertPaymentModal'
import { FuelTankInventoryCard } from '@/app/fuel-payments/components/FuelTankInventoryCard'
import { FuelVolumeFields, litresPayload } from '@/app/components/FuelVolumeFields'
import { InvoiceEditModal } from './InvoiceEditModal'
import { PaymentDeskBatchActions } from './PaymentDeskBatchActions'
import { OperatingBalanceCard, type OperatingBalance } from '@/app/components/OperatingBalanceCard'
import { formatAccountingDate } from '@/lib/accounting-date-format'
import { formatAmount, parseAmountInput } from '@/lib/fuelPayments'
import type { AccountingBooks, OpenBill, PaidBill } from '@/lib/accounting-types'
import { isOverheadCashbookCategory } from '@/lib/overhead-categories'

type Kind = OpenBill['kind']
type DeskTab = 'unpaid' | 'paid' | 'batches'
type VendorChoice = { id: string; name: string }
type Category = { id: string; name: string; code: string | null; type: string }
type Batch = { id: string; kind: 'fuel' | 'vendor'; vendorId?: string; name: string; date: string; ref: string; amount: number; invoiceCount: number; method?: string; clearedAt?: string | null }
type FuelBatch = { id: string; paymentDate: string; bankRef: string; totalAmount: number; _count?: { invoices: number } }
type VendorBatch = { id: string; vendorId: string; vendorName: string; paymentDate: string; paymentMethod: string; bankRef: string; totalAmount: number; invoiceCount: number; clearedAt: string | null }
type Entry = { vendorId: string; categoryId: string; payeeName: string; number: string; amount: string; date: string; due: string; fuelType: string; unleadedLitres: string; dieselLitres: string }
const FUEL_TYPES = ['Fuel', 'LPG', 'Lubricants', 'Rent', 'Uniforms', 'Loyalty', 'Balance Payment']
const EMPTY_OPEN_BILLS: OpenBill[] = []
const EMPTY_PAID_BILLS: PaidBill[] = []

function todayMonth() { return new Date().toISOString().slice(0, 7) }
function lastMonth() { const date = new Date(`${todayMonth()}-01T12:00:00Z`); date.setUTCMonth(date.getUTCMonth() - 1); return date.toISOString().slice(0, 7) }
function inSelectedMonth(date: string, month: string) { return date.slice(0, 7) === month }
function groupKey(bill: OpenBill) { return bill.kind === 'fuel' ? 'fuel' : bill.vendorId ? `vendor:${bill.vendorId}` : '' }
function kindStyle(kind: Kind) { return kind === 'fuel' ? { label: 'Fuel', className: 'bg-sky-100 text-sky-800' } : kind === 'overhead' ? { label: 'Expense', className: 'bg-amber-100 text-amber-800' } : { label: 'Vendor', className: 'bg-violet-100 text-violet-800' } }
function kindFilterStyle(kind: Kind, active: boolean) { const style = kindStyle(kind); return active ? `${style.className} ring-2 ring-current ring-offset-1` : `${style.className} hover:brightness-95` }
function dueStyle(due: string | null, asOf: string) { if (!due || !asOf) return null; const days = Math.round((Date.parse(`${due}T00:00:00Z`) - Date.parse(`${asOf}T00:00:00Z`)) / 86400000); if (Number.isNaN(days)) return null; if (days <= 0) return { label: days < 0 ? `${Math.abs(days)}d overdue` : 'Due today', className: 'bg-red-50 text-red-700 ring-red-200' }; if (days <= 2) return { label: `Due in ${days}d`, className: 'bg-yellow-50 text-yellow-800 ring-yellow-200' }; return { label: formatAccountingDate(due), className: 'bg-slate-100 text-slate-600 ring-slate-200' } }
type PaidInvoiceRow = { id: string; kind: Kind; name: string; number: string; date: string; amount: number; paidDate: string; ref: string; account: string }
function flattenPaidInvoices(bills: PaidBill[]): PaidInvoiceRow[] {
  return bills.flatMap((bill) => {
    const invoices = bill.invoices?.length ? bill.invoices : bill.invoiceNumbers.map((number, index) => ({ id: `${bill.id}:${index}`, number, date: bill.date, amount: bill.invoiceNumbers.length === 1 ? bill.amount : 0, type: null as string | null, account: bill.account }))
    return invoices.map((invoice) => ({
      id: `${bill.kind}:${invoice.id}`,
      kind: bill.kind,
      name: bill.kind === 'fuel' ? (invoice.type || bill.name) : bill.name,
      number: invoice.number,
      date: invoice.date,
      amount: invoice.amount,
      paidDate: bill.date,
      ref: bill.ref,
      account: invoice.account || bill.account
    }))
  }).sort((a, b) => b.date.localeCompare(a.date) || a.number.localeCompare(b.number))
}
function paidInvoiceShareText(row: PaidInvoiceRow) {
  return [`Invoice: ${row.number}`, `Amount: ${formatAmount(row.amount)}`, `Paid: ${formatAccountingDate(row.paidDate)}`, `Ref: ${row.ref}`].join('\n')
}

export default function PaymentDeskPage() {
  const [books, setBooks] = useState<AccountingBooks | null>(null)
  const [balance, setBalance] = useState<OperatingBalance | null>(null)
  const [tab, setTab] = useState<DeskTab>('unpaid')
  const [kind, setKind] = useState<'all' | Kind>('all')
  const [paidKind, setPaidKind] = useState<'all' | Kind>('all')
  const [batchKind, setBatchKind] = useState<'all' | Kind>('all')
  const [urgency, setUrgency] = useState<'all' | 'soon' | 'overdue'>('all')
  const [monthMode, setMonthMode] = useState<'all' | 'this' | 'last' | 'custom'>('all')
  const [customMonth, setCustomMonth] = useState(todayMonth())
  const [search, setSearch] = useState('')
  const [vendorId, setVendorId] = useState('')
  const [selected, setSelected] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [fuelPayOpen, setFuelPayOpen] = useState(false)
  const [vendorPayOpen, setVendorPayOpen] = useState(false)
  const [overheadPayOpen, setOverheadPayOpen] = useState(false)
  const [revert, setRevert] = useState<{ kind: 'fuel' | 'vendor'; vendorId?: string } | null>(null)
  const [batches, setBatches] = useState<Batch[]>([])
  const [batchesLoading, setBatchesLoading] = useState(false)
  const [entryOpen, setEntryOpen] = useState(false)
  const [entryKind, setEntryKind] = useState<Kind>('vendor')
  const [vendors, setVendors] = useState<VendorChoice[]>([])
  const [categories, setCategories] = useState<Category[]>([])
  const [entry, setEntry] = useState({ vendorId: '', categoryId: '', payeeName: '', number: '', amount: '', date: new Date().toISOString().slice(0, 10), due: '', fuelType: 'Fuel', unleadedLitres: '', dieselLitres: '' })
  const [savingEntry, setSavingEntry] = useState(false)
  const [entryError, setEntryError] = useState<string | null>(null)
  const month = monthMode === 'this' ? todayMonth() : monthMode === 'last' ? lastMonth() : monthMode === 'custom' ? customMonth : todayMonth()
  const load = useCallback(async () => { setLoading(true); setError(null); try { const [book, balanceResult] = await Promise.all([fetch(`/api/accounting/books?month=${month}`, { cache: 'no-store' }), fetch('/api/fuel-payments/balance', { cache: 'no-store' })]); if (!book.ok) throw new Error('Could not load invoices and payments.'); setBooks(await book.json()); if (balanceResult.ok) setBalance(await balanceResult.json()); setSelected([]) } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not load invoices and payments.') } finally { setLoading(false) } }, [month])
  const loadBatches = useCallback(async () => { setBatchesLoading(true); try { const [fuelResult, vendorResult] = await Promise.all([fetch(`/api/fuel-payments/batches?month=${month}`, { cache: 'no-store' }), fetch(`/api/vendor-payments/batches?month=${month}`, { cache: 'no-store' })]); const fuel: FuelBatch[] = fuelResult.ok ? await fuelResult.json() : []; const vendor: VendorBatch[] = vendorResult.ok ? await vendorResult.json() : []; setBatches([...fuel.map((batch) => ({ id: batch.id, kind: 'fuel' as const, name: 'Fuel', date: batch.paymentDate, ref: batch.bankRef, amount: batch.totalAmount, invoiceCount: batch._count?.invoices ?? 0 })), ...vendor.map((batch) => ({ id: batch.id, kind: 'vendor' as const, vendorId: batch.vendorId, name: batch.vendorName, date: batch.paymentDate, ref: batch.bankRef, amount: batch.totalAmount, invoiceCount: batch.invoiceCount, method: batch.paymentMethod, clearedAt: batch.clearedAt }))].sort((a, b) => b.date.localeCompare(a.date))) } finally { setBatchesLoading(false) } }, [month])
  useEffect(() => { void load(); void loadBatches() }, [load, loadBatches])
  useEffect(() => { if (!entryOpen) return; void Promise.all([fetch('/api/vendor-payments/vendors'), fetch('/api/financial/cashbook/categories')]).then(async ([vendorResult, categoryResult]) => { if (vendorResult.ok) setVendors(await vendorResult.json()); if (categoryResult.ok) setCategories((await categoryResult.json()).filter((category: Category) => isOverheadCashbookCategory(category))) }) }, [entryOpen])
  const openBills = books?.openBills ?? EMPTY_OPEN_BILLS
  const paidBills = books?.paidBills ?? EMPTY_PAID_BILLS
  const paidInvoices = useMemo(() => flattenPaidInvoices(paidBills), [paidBills])
  const monthOpenBills = monthMode === 'all' ? openBills : openBills.filter((bill) => inSelectedMonth(bill.date, month))
  const query = search.trim().toLowerCase()
  const asOf = books?.asOf || ''
  const dueSoonCutoff = asOf ? new Date(Date.parse(`${asOf}T00:00:00Z`) + 2 * 86400000).toISOString().slice(0, 10) : ''
  const dueSoon = monthOpenBills.filter((bill) => bill.due && asOf && bill.due >= asOf && bill.due <= dueSoonCutoff)
  const overdue = monthOpenBills.filter((bill) => bill.due && asOf && bill.due < asOf)
  const dueSoonKeys = new Set(dueSoon.map((bill) => `${bill.kind}:${bill.id}`))
  const overdueKeys = new Set(overdue.map((bill) => `${bill.kind}:${bill.id}`))
  const visibleOpen = monthOpenBills.filter((bill) => (kind === 'all' || bill.kind === kind) && (!vendorId || bill.vendorId === vendorId) && (urgency === 'all' || (urgency === 'soon' ? dueSoonKeys.has(`${bill.kind}:${bill.id}`) : overdueKeys.has(`${bill.kind}:${bill.id}`))) && (!query || [bill.name, bill.number, bill.account].some((value) => value.toLowerCase().includes(query))))
  const visiblePaid = paidInvoices.filter((invoice) => (paidKind === 'all' || invoice.kind === paidKind) && (!query || [invoice.name, invoice.number, invoice.ref, invoice.account, formatAmount(invoice.amount)].some((value) => value.toLowerCase().includes(query))))
  const visibleBatches = batches.filter((batch) => batchKind === 'all' || batch.kind === batchKind)
  const openVendors = useMemo(() => [...new Map(monthOpenBills.filter((bill) => bill.kind === 'vendor' && bill.vendorId).map((bill) => [bill.vendorId!, bill.name])).entries()].map(([id, name]) => ({ id, name })), [monthOpenBills])
  const selectedBills = openBills.filter((bill) => selected.includes(`${bill.kind}:${bill.id}`))
  const selectionValid = selectedBills.length > 0 && selectedBills.every((bill) => groupKey(bill) === groupKey(selectedBills[0]))
  const selectedTotal = selectedBills.reduce((total, bill) => total + bill.amount, 0)
  const visibleSelectableKeys = visibleOpen.filter((bill) => bill.status === 'pending').map((bill) => `${bill.kind}:${bill.id}`)
  const allVisibleSelected = visibleSelectableKeys.length > 0 && visibleSelectableKeys.every((key) => selected.includes(key))
  const openTotal = monthOpenBills.reduce((sum, bill) => sum + bill.amount, 0)
  const dueSoonTotal = dueSoon.reduce((sum, bill) => sum + bill.amount, 0)
  const overdueTotal = overdue.reduce((sum, bill) => sum + bill.amount, 0)
  const toggle = (bill: OpenBill) => setSelected((current) => { const key = `${bill.kind}:${bill.id}`; if (current.includes(key)) return current.filter((item) => item !== key); const currentBills = openBills.filter((item) => current.includes(`${item.kind}:${item.id}`)); return currentBills.length === 0 || currentBills.every((item) => groupKey(item) === groupKey(bill)) ? [...current, key] : [key] })
  const toggleAllVisible = () => setSelected((current) => allVisibleSelected ? current.filter((key) => !visibleSelectableKeys.includes(key)) : [...new Set([...current, ...visibleSelectableKeys])])
  const showUrgency = (next: 'all' | 'soon' | 'overdue') => { setUrgency((current) => next === 'all' || current === next ? 'all' : next); setTab('unpaid') }
  const afterPayment = () => { setFuelPayOpen(false); setVendorPayOpen(false); setOverheadPayOpen(false); setSelected([]); setNotice('Payment saved. The desk has been refreshed.'); void load(); void loadBatches() }
  const saveEntry = async () => { const amount = parseAmountInput(entry.amount); if (!entry.number.trim() || !entry.date || !Number.isFinite(amount) || amount <= 0) return setEntryError('Invoice number, date, and an amount greater than zero are required. Amounts can include a $ and commas.'); if (entryKind === 'vendor' && !entry.vendorId) return setEntryError('Choose a vendor.'); if (entryKind === 'overhead' && !entry.categoryId) return setEntryError('Choose an expense account.'); setEntryError(null); setSavingEntry(true); try { const url = entryKind === 'fuel' ? '/api/fuel-payments/invoices' : entryKind === 'overhead' ? '/api/vendor-payments/overhead-bills' : `/api/vendor-payments/vendors/${entry.vendorId}/invoices`; const payload = entryKind === 'fuel' ? { invoiceNumber: entry.number, amount, type: entry.fuelType, invoiceDate: entry.date, ...litresPayload(entry.unleadedLitres, entry.dieselLitres) } : entryKind === 'overhead' ? { invoiceNumber: entry.number, amount, invoiceDate: entry.date, dueDate: entry.due || null, categoryId: entry.categoryId, payeeName: entry.payeeName || undefined } : { invoiceNumber: entry.number, amount, invoiceDate: entry.date, dueDate: entry.due || null }; const result = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }); const data = await result.json().catch(() => ({})); if (!result.ok) throw new Error(data.error || 'Could not save invoice.'); setEntryOpen(false); setEntry((current) => ({ ...current, number: '', amount: '', due: '', unleadedLitres: '', dieselLitres: '' })); setNotice('Invoice added to the unpaid list.'); void load() } catch (cause) { setEntryError(cause instanceof Error ? cause.message : 'Could not save invoice.') } finally { setSavingEntry(false) } }
  const chips = (active: 'all' | Kind, setActive: (value: 'all' | Kind) => void, rows: Array<{ kind: string }>) => <div className="flex flex-wrap gap-2">{(['all', 'fuel', 'vendor', 'overhead'] as const).map((value) => <button key={value} type="button" onClick={() => setActive(value)} aria-pressed={active === value} className={`rounded-full px-3 py-1.5 text-sm font-semibold transition ${value === 'all' ? (active === value ? 'bg-indigo-600 text-white ring-2 ring-indigo-600 ring-offset-1' : 'bg-slate-100 text-slate-700 hover:bg-slate-200') : kindFilterStyle(value, active === value)}`}>{value === 'all' ? `All (${rows.length})` : `${kindStyle(value).label} (${rows.filter((row) => row.kind === value).length})`}</button>)}</div>
  return <main className="min-h-full bg-slate-50 lg:absolute lg:inset-0 lg:flex lg:min-h-0 lg:flex-col lg:overflow-hidden"><div className="mx-auto flex w-full max-w-7xl flex-col px-4 py-3 pb-10 sm:px-6 sm:py-4 lg:min-h-0 lg:flex-1 lg:pb-4"><div className="mb-2 flex shrink-0 flex-wrap items-center justify-between gap-2 pl-12 lg:pl-0"><h1 className="text-xl font-bold text-slate-950">Invoices &amp; Payment</h1><a href="/vendor-payments/statements" className="rounded border border-slate-300 bg-white px-3 py-1.5 text-sm font-semibold text-slate-700">Vendor statements</a></div><BillStatus urgency={urgency} openCount={monthOpenBills.length} openTotal={openTotal} dueSoonCount={dueSoon.length} dueSoonTotal={dueSoonTotal} overdueCount={overdue.length} overdueTotal={overdueTotal} onSelect={showUrgency} /><FundingStrip balance={balance} />{entryOpen ? <EntryForm entryKind={entryKind} setEntryKind={setEntryKind} entry={entry} setEntry={setEntry} vendors={vendors} categories={categories} saving={savingEntry} error={entryError} onSave={saveEntry} onClose={() => { setEntryError(null); setEntryOpen(false) }} /> : null}<section className="flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm lg:min-h-0 lg:flex-1"><div className="shrink-0 border-b border-slate-200 px-4 pt-3"><div className="flex flex-wrap items-start justify-between gap-3"><div className="flex gap-x-5"><Tab active={tab === 'unpaid'} onClick={() => setTab('unpaid')}>Unpaid ({monthOpenBills.length})</Tab><Tab active={tab === 'paid'} onClick={() => setTab('paid')}>Paid ({paidInvoices.length})</Tab><Tab active={tab === 'batches'} onClick={() => setTab('batches')}>Batches ({batches.length})</Tab></div>{tab !== 'batches' ? <button type="button" onClick={() => setEntryOpen(true)} className="min-h-[44px] rounded bg-indigo-600 px-4 py-2 text-sm font-semibold text-white">+ Enter a bill</button> : null}</div><div className="mt-3 flex flex-wrap gap-2 pb-3"><span className="self-center text-xs font-semibold uppercase tracking-wide text-slate-500">Invoice month</span>{([['all', 'All'], ['this', 'This Month'], ['last', 'Last Month'], ['custom', 'Custom']] as const).map(([value, label]) => <button key={value} type="button" onClick={() => setMonthMode(value)} className={`rounded px-3 py-1.5 text-sm font-semibold ${monthMode === value ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-700'}`}>{label}</button>)}{monthMode === 'custom' ? <input type="month" value={customMonth} onChange={(e) => setCustomMonth(e.target.value)} className="rounded border px-2 text-sm" /> : null}</div></div>{tab === 'unpaid' ? <><div className="flex shrink-0 flex-wrap items-end justify-between gap-3 border-b px-4 py-2">{chips(kind, (value) => { setKind(value); setVendorId(''); setSelected([]) }, monthOpenBills)}<div className="flex gap-2">{kind === 'vendor' ? <select value={vendorId} onChange={(e) => setVendorId(e.target.value)} className="min-h-[44px] rounded border px-3 text-sm"><option value="">All vendors</option>{openVendors.map((vendor) => <option key={vendor.id} value={vendor.id}>{vendor.name}</option>)}</select> : null}<input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Payee, number, or account" className="min-h-[44px] rounded border px-3 text-sm" /></div></div><div className="flex shrink-0 flex-wrap items-center gap-3 border-b bg-slate-50 px-4 py-2"><button type="button" disabled={!selectionValid} onClick={() => selectedBills[0]?.kind === 'fuel' ? setFuelPayOpen(true) : selectedBills[0]?.kind === 'overhead' ? setOverheadPayOpen(true) : setVendorPayOpen(true)} className="min-h-[44px] rounded bg-indigo-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{selectionValid ? `Make payment ${formatAmount(selectedTotal)}` : 'Make payment'}</button><span className="text-sm text-slate-600">{selectedBills.length ? `${selectedBills.length} invoices selected for ${selectedBills[0].name}.` : 'Select unpaid bills for one fuel or vendor payment group.'}</span></div><BillTable bills={visibleOpen} asOf={asOf} loading={loading} selected={selected} onToggle={toggle} onToggleAll={toggleAllVisible} allSelected={allVisibleSelected} /></> : tab === 'paid' ? <><div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b px-4 py-2">{chips(paidKind, setPaidKind, paidInvoices)}<input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Invoice #, payee, or Ref #" className="min-h-[44px] rounded border px-3 text-sm" /></div><PaidTable invoices={visiblePaid} /></> : <><div className="shrink-0 border-b px-4 py-2">{chips(batchKind, setBatchKind, batches)}</div><BatchTable batches={visibleBatches} loading={batchesLoading} onRevert={setRevert} /></>}</section>{notice ? <p className="mt-2 shrink-0 rounded bg-emerald-50 px-4 py-2 text-sm text-emerald-800">{notice}</p> : null}{error ? <p className="mt-2 shrink-0 rounded bg-red-50 px-4 py-2 text-sm text-red-800">{error}</p> : null}<FuelMakePaymentModal open={fuelPayOpen} initialSelectedCsv={selectedBills[0]?.kind === 'fuel' ? selectedBills.map((bill) => bill.id).join(',') : ''} onClose={() => setFuelPayOpen(false)} onSuccess={afterPayment} /><VendorMakePaymentModal open={vendorPayOpen} initialVendorId={selectedBills[0]?.kind === 'vendor' ? selectedBills[0]?.vendorId || '' : ''} initialSelectedCsv={selectedBills[0]?.kind === 'vendor' ? selectedBills.map((bill) => bill.id).join(',') : ''} onClose={() => setVendorPayOpen(false)} onSuccess={afterPayment} /><OverheadMakePaymentModal open={overheadPayOpen} initialPayeeId={selectedBills[0]?.kind === 'overhead' ? selectedBills[0]?.vendorId || '' : ''} initialPayeeName={selectedBills[0]?.kind === 'overhead' ? selectedBills[0]?.name || '' : ''} initialSelectedCsv={selectedBills[0]?.kind === 'overhead' ? selectedBills.map((bill) => bill.id).join(',') : ''} onClose={() => setOverheadPayOpen(false)} onSuccess={afterPayment} /><FuelRevertPaymentModal open={revert?.kind === 'fuel'} onClose={() => setRevert(null)} onSuccess={() => { setRevert(null); void load(); void loadBatches() }} /><VendorRevertPaymentModal open={revert?.kind === 'vendor'} vendorId={revert?.vendorId || ''} onClose={() => setRevert(null)} onSuccess={() => { setRevert(null); void load(); void loadBatches() }} /></div></main>
}

function Tab({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) { return <button type="button" onClick={onClick} className={`border-b-2 px-1 pb-3 text-sm font-semibold ${active ? 'border-indigo-600 text-indigo-700' : 'border-transparent text-slate-500'}`}>{children}</button> }
function BillStatus({ urgency, openCount, openTotal, dueSoonCount, dueSoonTotal, overdueCount, overdueTotal, onSelect }: { urgency: 'all' | 'soon' | 'overdue'; openCount: number; openTotal: number; dueSoonCount: number; dueSoonTotal: number; overdueCount: number; overdueTotal: number; onSelect: (next: 'all' | 'soon' | 'overdue') => void }) {
  return <div className="mb-2 flex shrink-0 flex-wrap items-center gap-1.5" role="group" aria-label="Bill status">
    <StatusPill pressed={urgency === 'all'} onClick={() => onSelect('all')} tone="neutral" alert={false}>Open <span className="font-semibold tabular-nums">{openCount}</span><span className="opacity-80"> · {formatAmount(openTotal)}</span></StatusPill>
    <StatusPill pressed={urgency === 'soon'} onClick={() => onSelect('soon')} tone="soon" alert={dueSoonCount > 0}>Due soon <span className="font-semibold tabular-nums">{dueSoonCount}</span>{dueSoonCount ? <span className="opacity-80"> · {formatAmount(dueSoonTotal)}</span> : null}</StatusPill>
    <StatusPill pressed={urgency === 'overdue'} onClick={() => onSelect('overdue')} tone="overdue" alert={overdueCount > 0}>Overdue <span className="font-semibold tabular-nums">{overdueCount}</span>{overdueCount ? <span className="opacity-80"> · {formatAmount(overdueTotal)}</span> : null}</StatusPill>
  </div>
}
function StatusPill({ pressed, onClick, tone, alert, children }: { pressed: boolean; onClick: () => void; tone: 'neutral' | 'soon' | 'overdue'; alert: boolean; children: React.ReactNode }) {
  const idle = tone === 'overdue' && alert ? 'bg-red-50 text-red-800 ring-1 ring-red-200' : tone === 'soon' && alert ? 'bg-yellow-50 text-yellow-900 ring-1 ring-yellow-200' : 'bg-white text-slate-800 ring-1 ring-slate-200'
  const active = tone === 'overdue' ? 'bg-red-600 text-white' : tone === 'soon' ? 'bg-yellow-200 text-yellow-950 ring-1 ring-yellow-400' : 'bg-slate-900 text-white'
  const title = tone === 'soon' ? 'Show bills due within 2 days' : tone === 'overdue' ? 'Show overdue bills' : 'Show all open bills'
  return <button type="button" aria-pressed={pressed} title={pressed && tone !== 'neutral' ? 'Show all open bills' : title} onClick={onClick} className={`rounded-full px-2.5 py-1 text-sm ${pressed ? active : idle}`}>{children}</button>
}
function FundingStrip({ balance }: { balance: OperatingBalance | null }) {
  const line = <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5 text-sm">
    {balance ? <>
      <span className="whitespace-nowrap"><span className="text-slate-500">Service Station</span> <span className="font-semibold tabular-nums text-slate-900">XCD {formatAmount(balance.totalAutoAvailable ?? 0)}</span></span>
      <span className="text-slate-300" aria-hidden>·</span>
      <span className="whitespace-nowrap"><span className="text-slate-500">Westline</span> <span className="font-semibold tabular-nums text-slate-900">XCD {formatAmount(balance.availableFunds)}</span></span>
      <span className="text-slate-300" aria-hidden>·</span>
    </> : null}
    <FuelTankInventoryCard variant="inline" showUpdate={false} />
  </div>
  return <div className="mb-2 flex shrink-0 items-start rounded-lg border border-slate-200 bg-white">
    {balance ? <details className="group min-w-0 flex-1">
      <summary className="flex cursor-pointer list-none items-center marker:content-none [&::-webkit-details-marker]:hidden">
        {line}
        <span className="shrink-0 pr-2 text-xs font-semibold text-indigo-600 group-open:hidden">Balances</span>
        <span className="hidden shrink-0 pr-2 text-xs font-semibold text-indigo-600 group-open:inline">Hide</span>
      </summary>
      <OperatingBalanceCard balance={balance} note="Shared across fuel and vendor payments" embedded />
    </details> : <div className="min-w-0 flex-1">{line}</div>}
    <a href="/insights/fuel-expectancy" className="shrink-0 py-1.5 pr-3 text-sm font-medium text-emerald-800 hover:text-emerald-950">Update</a>
  </div>
}
function EntryForm({ entryKind, setEntryKind, entry, setEntry, vendors, categories, saving, error, onSave, onClose }: { entryKind: Kind; setEntryKind: (kind: Kind) => void; entry: Entry; setEntry: (entry: Entry) => void; vendors: VendorChoice[]; categories: Category[]; saving: boolean; error: string | null; onSave: () => void; onClose: () => void }) { return <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/50 p-4"><section role="dialog" aria-modal="true" aria-labelledby="bill-entry-title" className="max-h-full w-full max-w-3xl overflow-y-auto rounded-xl bg-white p-5 shadow-xl"><div className="mb-4 flex items-start justify-between gap-4"><div><h2 id="bill-entry-title" className="text-xl font-bold text-slate-950">Enter a bill</h2><p className="mt-1 text-sm text-slate-600">Add a vendor, fuel, or expense bill to the unpaid list.</p></div><button type="button" disabled={saving} onClick={onClose} className="min-h-[44px] shrink-0 rounded border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700">Close entry</button></div><div className="mb-3 grid grid-cols-3 gap-2">{(['vendor', 'fuel', 'overhead'] as Kind[]).map((value) => <button key={value} type="button" onClick={() => setEntryKind(value)} className={`min-h-[44px] rounded border text-sm font-semibold ${entryKind === value ? 'border-indigo-600 bg-indigo-600 text-white' : 'border-slate-200 bg-slate-50'}`}>{kindStyle(value).label}</button>)}</div><div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{entryKind === 'vendor' ? <label>Vendor<select value={entry.vendorId} onChange={(e) => setEntry({ ...entry, vendorId: e.target.value })} className="mt-1 min-h-[44px] w-full rounded border px-3"><option value="">Select…</option>{vendors.map((vendor) => <option key={vendor.id} value={vendor.id}>{vendor.name}</option>)}</select></label> : null}{entryKind === 'fuel' ? <label>Type<select value={entry.fuelType} onChange={(e) => setEntry({ ...entry, fuelType: e.target.value })} className="mt-1 min-h-[44px] w-full rounded border px-3">{FUEL_TYPES.map((type) => <option key={type}>{type}</option>)}</select></label> : null}{entryKind === 'overhead' ? <label>Account<select value={entry.categoryId} onChange={(e) => setEntry({ ...entry, categoryId: e.target.value })} className="mt-1 min-h-[44px] w-full rounded border px-3"><option value="">Select…</option>{categories.map((category) => <option key={category.id} value={category.id}>{category.code ? `${category.code} · ` : ''}{category.name}</option>)}</select></label> : null}{entryKind === 'overhead' ? <label>Payee (optional)<input value={entry.payeeName} onChange={(e) => setEntry({ ...entry, payeeName: e.target.value })} className="mt-1 min-h-[44px] w-full rounded border px-3" /></label> : null}<label>Invoice number<input value={entry.number} onChange={(e) => setEntry({ ...entry, number: e.target.value })} className="mt-1 min-h-[44px] w-full rounded border px-3" /></label><label>Amount<input inputMode="decimal" value={entry.amount} onChange={(e) => setEntry({ ...entry, amount: e.target.value })} className="mt-1 min-h-[44px] w-full rounded border px-3" /></label><label>Invoice date<input type="date" value={entry.date} onChange={(e) => setEntry({ ...entry, date: e.target.value })} className="mt-1 min-h-[44px] w-full rounded border px-3" /></label>{entryKind !== 'fuel' ? <label>Due date<input type="date" value={entry.due} onChange={(e) => setEntry({ ...entry, due: e.target.value })} className="mt-1 min-h-[44px] w-full rounded border px-3" /></label> : null}</div>{entryKind === 'fuel' ? <div className="mt-3"><FuelVolumeFields type={entry.fuelType} unleadedLitres={entry.unleadedLitres} dieselLitres={entry.dieselLitres} onChange={({ unleadedLitres, dieselLitres }) => setEntry({ ...entry, unleadedLitres, dieselLitres })} /></div> : null}{error ? <p role="alert" className="mt-4 rounded bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p> : null}<div className="mt-5 flex justify-end gap-3"><button type="button" disabled={saving} onClick={onClose} className="min-h-[44px] rounded border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700">Cancel</button><button type="button" disabled={saving} onClick={onSave} className="min-h-[44px] rounded bg-indigo-600 px-4 py-2 text-sm font-semibold text-white">{saving ? 'Saving…' : 'Save bill'}</button></div></section></div> }
function PayeeName({ name, kind }: { name: string; kind: Kind }) { const style = kindStyle(kind); return <span className={`inline-block rounded px-2 py-1 font-semibold ${style.className}`} title={`${style.label} payee`} aria-label={`${name}, ${style.label} payee`}>{name}</span> }
function BillTable({ bills, asOf, loading, selected, onToggle, onToggleAll, allSelected }: { bills: OpenBill[]; asOf: string; loading: boolean; selected: string[]; onToggle: (bill: OpenBill) => void; onToggleAll: () => void; allSelected: boolean }) { const [editing, setEditing] = useState<OpenBill | null>(null); return <><div className="lg:min-h-0 lg:flex-1 lg:overflow-auto"><MobileOpenBills bills={bills} asOf={asOf} loading={loading} selected={selected} onToggle={onToggle} onToggleAll={onToggleAll} allSelected={allSelected} onEdit={setEditing} /><table className="hidden min-w-full border-separate border-spacing-0 text-sm lg:table [&_tbody_td]:border-t [&_tbody_td]:border-slate-200"><thead className="sticky top-0 z-10 bg-slate-50 text-left text-xs font-semibold uppercase text-slate-500 shadow-[0_1px_0_0_rgb(226_232_240)] [&_th]:bg-slate-50"><tr><th className="px-4 py-3"><input type="checkbox" checked={allSelected} onChange={onToggleAll} disabled={bills.every((bill) => bill.status !== 'pending')} aria-label="Select all unpaid bills" /></th><th className="px-4 py-3">Payee</th><th>Invoice</th><th>Date</th><th>Due</th><th>Account</th><th className="px-4 py-3 text-right">Amount</th><th /></tr></thead><tbody>{loading ? <tr><td colSpan={8} className="p-8 text-center">Loading invoices…</td></tr> : bills.length === 0 ? <tr><td colSpan={8} className="p-8 text-center text-slate-500">No unpaid bills match this view.</td></tr> : bills.map((bill) => { const due = dueStyle(bill.due, asOf); return <tr key={`${bill.kind}:${bill.id}`} className="border-t"><td className="px-4"><input type="checkbox" checked={selected.includes(`${bill.kind}:${bill.id}`)} disabled={bill.status !== 'pending'} onChange={() => onToggle(bill)} aria-label={`Select ${bill.name} invoice ${bill.number}`} /></td><td className="px-4 py-3"><PayeeName name={bill.name} kind={bill.kind} /></td><td className="font-mono">{bill.number}</td><td>{formatAccountingDate(bill.date)}</td><td>{due ? <span className={`rounded-full px-2 py-1 text-xs font-semibold ring-1 ${due.className}`}>{due.label}</span> : '—'}</td><td>{bill.account}</td><td className="px-4 text-right font-semibold">{formatAmount(bill.amount)}</td><td className="px-4 text-right"><button type="button" onClick={() => setEditing(bill)} className="rounded border border-indigo-200 px-3 py-1.5 text-xs font-semibold text-indigo-700">Edit</button></td></tr> })}</tbody></table></div><InvoiceEditModal bill={editing} onClose={() => setEditing(null)} onSaved={() => window.location.reload()} /></> }
function CopyPaidInvoiceButton({ invoice }: { invoice: PaidInvoiceRow }) {
  const [copied, setCopied] = useState(false)
  return <button type="button" onClick={() => { void navigator.clipboard.writeText(paidInvoiceShareText(invoice)).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 1500) }) }} className="rounded border border-indigo-200 px-3 py-1.5 text-xs font-semibold text-indigo-700" title="Copy invoice number, amount, pay date, and transfer reference">{copied ? 'Copied' : 'Copy'}</button>
}
function PaidTable({ invoices }: { invoices: PaidInvoiceRow[] }) { return <div className="lg:min-h-0 lg:flex-1 lg:overflow-auto"><MobilePaidBills invoices={invoices} /><table className="hidden min-w-full border-separate border-spacing-0 text-sm lg:table [&_tbody_td]:border-t [&_tbody_td]:border-slate-200"><thead className="sticky top-0 z-10 bg-slate-50 text-left text-xs font-semibold uppercase text-slate-500 shadow-[0_1px_0_0_rgb(226_232_240)] [&_th]:bg-slate-50"><tr><th className="px-4 py-3">Invoice #</th><th>Date</th><th>Payee</th><th className="text-right">Amount</th><th>Payment info</th><th>Account</th><th className="px-4 py-3 text-right">Actions</th></tr></thead><tbody>{invoices.length === 0 ? <tr><td colSpan={7} className="p-8 text-center">No paid invoices match this view.</td></tr> : invoices.map((invoice) => <tr key={invoice.id} className="border-t"><td className="px-4 py-3 font-mono">{invoice.number || '—'}</td><td>{formatAccountingDate(invoice.date)}</td><td><PayeeName name={invoice.name} kind={invoice.kind} /></td><td className="text-right font-semibold tabular-nums">{formatAmount(invoice.amount)}</td><td><div>{formatAccountingDate(invoice.paidDate)}</div><div className="font-mono text-xs text-slate-500">Ref: {invoice.ref}</div></td><td>{invoice.account}</td><td className="px-4 text-right"><CopyPaidInvoiceButton invoice={invoice} /></td></tr>)}</tbody></table></div> }
function BatchTable({ batches, loading, onRevert }: { batches: Batch[]; loading: boolean; onRevert: (value: { kind: 'fuel' | 'vendor'; vendorId?: string }) => void }) { return <div className="lg:min-h-0 lg:flex-1 lg:overflow-auto"><MobileBatches batches={batches} loading={loading} onRevert={onRevert} /><table className="hidden min-w-full border-separate border-spacing-0 text-sm lg:table [&_tbody_td]:border-t [&_tbody_td]:border-slate-200"><thead className="sticky top-0 z-10 bg-slate-50 text-left text-xs font-semibold uppercase text-slate-500 shadow-[0_1px_0_0_rgb(226_232_240)] [&_th]:bg-slate-50"><tr><th>Date</th><th>Payee</th><th>Type</th><th>Reference</th><th>Status</th><th>Invoices</th><th className="text-right">Amount</th><th /></tr></thead><tbody>{loading ? <tr><td colSpan={8} className="p-8 text-center">Loading batches…</td></tr> : batches.length === 0 ? <tr><td colSpan={8} className="p-8 text-center">No payment batches in this month.</td></tr> : batches.map((batch) => <tr key={`${batch.kind}:${batch.id}`} className="border-t"><td className="px-4 py-3">{formatAccountingDate(batch.date)}</td><td>{batch.name}</td><td><Badge kind={batch.kind} /> {batch.method}</td><td className="font-mono">{batch.ref}</td><td><BatchStatus batch={batch} /></td><td>{batch.invoiceCount}</td><td className="px-4 text-right font-semibold">{formatAmount(batch.amount)}</td><td className="px-4 text-right"><PaymentDeskBatchActions batch={batch} onRevert={onRevert} /></td></tr>)}</tbody></table></div> }
function BatchStatus({ batch }: { batch: Batch }) { if (batch.kind === 'fuel') return <span className="text-slate-400">—</span>; if (batch.method !== 'check') return <span className="rounded-full bg-blue-50 px-2 py-1 text-xs font-semibold text-blue-700">Completed</span>; return batch.clearedAt ? <span className="rounded-full bg-emerald-50 px-2 py-1 text-xs font-semibold text-emerald-700">Cashed</span> : <span className="rounded-full bg-amber-50 px-2 py-1 text-xs font-semibold text-amber-700">Uncashed</span> }
function Badge({ kind }: { kind: Kind }) { const style = kindStyle(kind); return <span className={`inline-block rounded-full px-2 py-0.5 text-[11px] font-semibold ${style.className}`}>{style.label}</span> }

function MobileOpenBills({ bills, asOf, loading, selected, onToggle, onToggleAll, allSelected, onEdit }: { bills: OpenBill[]; asOf: string; loading: boolean; selected: string[]; onToggle: (bill: OpenBill) => void; onToggleAll: () => void; allSelected: boolean; onEdit: (bill: OpenBill) => void }) {
  const selectable = bills.some((bill) => bill.status === 'pending')
  return <ul className="divide-y divide-slate-200 lg:hidden">
    {loading ? <li className="p-6 text-center text-sm text-slate-500">Loading invoices…</li> : bills.length === 0 ? <li className="p-6 text-center text-sm text-slate-500">No unpaid bills match this view.</li> : <>
      {selectable ? <li className="flex items-center gap-3 bg-slate-50 px-4 py-2 text-sm font-semibold text-slate-600"><input type="checkbox" className="h-5 w-5" checked={allSelected} onChange={onToggleAll} aria-label="Select all unpaid bills" />Select all</li> : null}
      {bills.map((bill) => {
        const due = dueStyle(bill.due, asOf)
        const key = `${bill.kind}:${bill.id}`
        return <li key={key} className="flex gap-3 px-4 py-3">
          <input type="checkbox" className="mt-1 h-5 w-5 shrink-0" checked={selected.includes(key)} disabled={bill.status !== 'pending'} onChange={() => onToggle(bill)} aria-label={`Select ${bill.name} invoice ${bill.number}`} />
          <div className="min-w-0 flex-1">
            <div className="flex items-start justify-between gap-3">
              <PayeeName name={bill.name} kind={bill.kind} />
              <span className="shrink-0 font-semibold tabular-nums">{formatAmount(bill.amount)}</span>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-slate-600">
              <span className="font-mono text-slate-900">{bill.number}</span>
              <span>{formatAccountingDate(bill.date)}</span>
              {due ? <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ${due.className}`}>{due.label}</span> : null}
            </div>
            <div className="mt-1 flex items-center justify-between gap-2">
              <span className="truncate text-xs text-slate-500">{bill.account}</span>
              <button type="button" onClick={() => onEdit(bill)} className="min-h-[44px] shrink-0 rounded border border-indigo-200 px-3 text-xs font-semibold text-indigo-700">Edit</button>
            </div>
          </div>
        </li>
      })}
    </>}
  </ul>
}

function MobilePaidBills({ invoices }: { invoices: PaidInvoiceRow[] }) {
  return <ul className="divide-y divide-slate-200 lg:hidden">
    {invoices.length === 0 ? <li className="p-6 text-center text-sm text-slate-500">No paid invoices match this view.</li> : invoices.map((invoice) => <li key={invoice.id} className="px-4 py-3">
      <div className="flex items-start justify-between gap-3">
        <span className="font-mono text-sm font-medium text-slate-900">{invoice.number || '—'}</span>
        <span className="shrink-0 font-semibold tabular-nums">{formatAmount(invoice.amount)}</span>
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-slate-600">
        <span>{formatAccountingDate(invoice.date)}</span>
        <PayeeName name={invoice.name} kind={invoice.kind} />
      </div>
      <div className="mt-2 text-xs text-slate-600">
        Paid {formatAccountingDate(invoice.paidDate)}
        <div className="font-mono text-slate-500">Ref: {invoice.ref}</div>
      </div>
      <div className="mt-2 flex items-center justify-between gap-2">
        <span className="truncate text-xs text-slate-500">{invoice.account}</span>
        <CopyPaidInvoiceButton invoice={invoice} />
      </div>
    </li>)}
  </ul>
}

function MobileBatches({ batches, loading, onRevert }: { batches: Batch[]; loading: boolean; onRevert: (value: { kind: 'fuel' | 'vendor'; vendorId?: string }) => void }) {
  return <ul className="divide-y divide-slate-200 lg:hidden">
    {loading ? <li className="p-6 text-center text-sm text-slate-500">Loading batches…</li> : batches.length === 0 ? <li className="p-6 text-center text-sm text-slate-500">No payment batches in this month.</li> : batches.map((batch) => <li key={`${batch.kind}:${batch.id}`} className="px-4 py-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-semibold text-slate-900">{batch.name}</p>
          <p className="mt-1 text-sm text-slate-600">{formatAccountingDate(batch.date)} · <span className="font-mono">{batch.ref}</span></p>
        </div>
        <span className="shrink-0 font-semibold tabular-nums">{formatAmount(batch.amount)}</span>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
        <Badge kind={batch.kind} />
        {batch.method ? <span className="text-slate-600">{batch.method}</span> : null}
        <BatchStatus batch={batch} />
        <span className="text-slate-500">{batch.invoiceCount} invoices</span>
      </div>
      <div className="mt-2"><PaymentDeskBatchActions batch={batch} onRevert={onRevert} /></div>
    </li>)}
  </ul>
}
