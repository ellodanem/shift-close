'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { formatShopCount, formatShopMoney } from '@/lib/shop-stock'

type Tab = 'snapshot' | 'compare' | 'check' | 'count'

type SnapshotSummary = {
  id: string
  businessDate: string
  takenAt: string
  kind: string
  fileName: string
  itemCount: number
  totalCount: number
  totalCost: number
}

type SnapshotDetail = SnapshotSummary & {
  lines: Array<{
    itemKey: string
    scanCode: string
    itemName: string
    department: string
    count: number
    costValue: number
  }>
}

type Home = {
  today: string
  snapshots: SnapshotSummary[]
  sales: Array<{
    id: string
    fromDate: string
    toDate: string
    itemCount: number
    totalSold: number
    totalAmount: number
  }>
  receipts: Array<{
    id: string
    receivedOn: string
    vendor: string
    invoiceNumber: string
    scanCode: string
    itemName: string
    quantity: number
  }>
  openCount: { id: string; countDate: string } | null
  closedCounts: Array<{ id: string; countDate: string; closedAt: string | null }>
}

type CompareView = {
  from: SnapshotSummary
  to: SnapshotSummary
  changed: number
  costChange: number
  rows: Array<{ itemName: string; startCount: number; endCount: number; change: number }>
}

type CheckView = {
  start: SnapshotSummary
  end: SnapshotSummary
  salesFrom: string
  salesTo: string
  missingSalesDays: string[]
  receiptCount: number
  problemCount: number
  problems: Array<{
    itemName: string
    startCount: number
    received: number
    sold: number
    expected: number
    endCount: number
    difference: number
  }>
}

type CountView = {
  id: string
  countDate: string
  status: string
  totals: {
    itemsCounted: number
    itemsMissing: number
    countedCost: number
    shortItems: number
    overItems: number
  }
  lines: Array<{
    itemKey: string
    itemName: string
    cstoreCount: number
    countedCount: number | null
    difference: number | null
    countedCost: number | null
    unitCost: number
  }>
}

function when(iso: string): string {
  return new Date(iso).toLocaleString('en-US', {
    timeZone: 'America/St_Lucia',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  })
}

function snapshotLabel(row: SnapshotSummary): string {
  return `${row.businessDate} · ${when(row.takenAt)} · ${formatShopCount(row.totalCount)} on hand`
}

function signed(n: number): string {
  const text = formatShopCount(n)
  return n > 0 ? `+${text}` : text
}

export default function ShopStockPage() {
  const [tab, setTab] = useState<Tab>('snapshot')
  const [home, setHome] = useState<Home | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [snapshotDate, setSnapshotDate] = useState('')
  const [openSnapshot, setOpenSnapshot] = useState<SnapshotDetail | null>(null)
  const [itemQuery, setItemQuery] = useState('')
  const [fromId, setFromId] = useState('')
  const [toId, setToId] = useState('')
  const [compare, setCompare] = useState<CompareView | null>(null)
  const [check, setCheck] = useState<CheckView | null>(null)
  const [count, setCount] = useState<CountView | null>(null)
  const [countDraft, setCountDraft] = useState<Record<string, string>>({})
  const [countDate, setCountDate] = useState('2027-01-01')
  const [receipt, setReceipt] = useState({
    receivedOn: '',
    vendor: '',
    invoiceNumber: '',
    scanCode: '',
    itemName: '',
    quantity: ''
  })

  const loadHome = useCallback(async () => {
    const res = await fetch('/api/reports/shop-stock', { cache: 'no-store' })
    const data = await res.json()
    if (!res.ok) throw new Error(data.error || 'Could not load shop stock.')
    setHome(data)
    setSnapshotDate((current) => current || data.today)
    setReceipt((current) => ({ ...current, receivedOn: current.receivedOn || data.today }))
    if (data.snapshots[1] && !fromId) setFromId(data.snapshots[1].id)
    if (data.snapshots[0] && !toId) setToId(data.snapshots[0].id)
    return data as Home
  }, [fromId, toId])

  useEffect(() => {
    loadHome().catch((err: Error) => setError(err.message))
  }, [loadHome])

  useEffect(() => {
    if (!home?.openCount) return
    fetch(`/api/reports/shop-stock?count=${home.openCount.id}`, { cache: 'no-store' })
      .then(async (res) => {
        const data = await res.json()
        if (!res.ok) throw new Error(data.error || 'Could not load the count.')
        setCount(data)
        const draft: Record<string, string> = {}
        for (const line of data.lines) {
          if (line.countedCount != null) draft[line.itemKey] = String(line.countedCount)
        }
        setCountDraft(draft)
      })
      .catch((err: Error) => setError(err.message))
  }, [home?.openCount])

  const filteredSnapshotLines = useMemo(() => {
    const q = itemQuery.trim().toLowerCase()
    const lines = openSnapshot?.lines ?? []
    if (!q) return lines
    return lines.filter((line) => line.itemName.toLowerCase().includes(q) || line.scanCode.includes(q))
  }, [openSnapshot, itemQuery])

  const filteredCountLines = useMemo(() => {
    const q = itemQuery.trim().toLowerCase()
    const lines = count?.lines ?? []
    if (!q) return lines
    return lines.filter((line) => line.itemName.toLowerCase().includes(q))
  }, [count, itemQuery])

  async function upload(url: string, file: File, extra?: Record<string, string>) {
    setBusy(true)
    setError(null)
    try {
      const form = new FormData()
      form.set('file', file)
      if (extra) for (const [key, value] of Object.entries(extra)) form.set(key, value)
      const res = await fetch(url, { method: 'POST', body: form })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Upload failed.')
      await loadHome()
      return data
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed.')
      return null
    } finally {
      setBusy(false)
    }
  }

  async function openSaved(id: string) {
    setError(null)
    const res = await fetch(`/api/reports/shop-stock?snapshot=${id}`, { cache: 'no-store' })
    const data = await res.json()
    if (!res.ok) {
      setError(data.error || 'Could not open that count.')
      return
    }
    setOpenSnapshot(data)
    setItemQuery('')
  }

  async function runCompare() {
    if (!fromId || !toId) return
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(`/api/reports/shop-stock?from=${fromId}&to=${toId}`, { cache: 'no-store' })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Could not compare those counts.')
      setCompare(data)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not compare those counts.')
    } finally {
      setBusy(false)
    }
  }

  async function runCheck() {
    if (!fromId || !toId) return
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(`/api/reports/shop-stock?checkFrom=${fromId}&checkTo=${toId}`, { cache: 'no-store' })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Could not run the stock check.')
      setCheck(data)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not run the stock check.')
    } finally {
      setBusy(false)
    }
  }

  async function saveReceipt() {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch('/api/reports/shop-stock/receipts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...receipt, quantity: Number(receipt.quantity) })
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Could not save that receipt line.')
      setReceipt((current) => ({ ...current, scanCode: '', itemName: '', quantity: '' }))
      await loadHome()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save that receipt line.')
    } finally {
      setBusy(false)
    }
  }

  async function startCount() {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch('/api/reports/shop-stock/count', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'start', countDate, snapshotId: toId || undefined })
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Could not start the count.')
      setCount(data)
      setTab('count')
      await loadHome()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start the count.')
    } finally {
      setBusy(false)
    }
  }

  async function saveCount() {
    if (!count) return
    setBusy(true)
    setError(null)
    try {
      const lines = Object.entries(countDraft).map(([itemKey, value]) => ({
        itemKey,
        countedCount: value.trim() === '' ? null : Number(value)
      }))
      const res = await fetch('/api/reports/shop-stock/count', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'save', sessionId: count.id, lines })
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Could not save the shelf counts.')
      setCount(data)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the shelf counts.')
    } finally {
      setBusy(false)
    }
  }

  async function closeCount() {
    if (!count) return
    setBusy(true)
    setError(null)
    try {
      const lines = Object.entries(countDraft).map(([itemKey, value]) => ({
        itemKey,
        countedCount: value.trim() === '' ? null : Number(value)
      }))
      const saveRes = await fetch('/api/reports/shop-stock/count', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'save', sessionId: count.id, lines })
      })
      const saved = await saveRes.json()
      if (!saveRes.ok) throw new Error(saved.error || 'Could not save the shelf counts.')
      const res = await fetch('/api/reports/shop-stock/count', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'close', sessionId: count.id })
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Could not close the count.')
      setCount(data)
      await loadHome()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not close the count.')
    } finally {
      setBusy(false)
    }
  }

  async function openClosed(id: string) {
    setError(null)
    const res = await fetch(`/api/reports/shop-stock?count=${id}`, { cache: 'no-store' })
    const data = await res.json()
    if (!res.ok) {
      setError(data.error || 'Could not open that count.')
      return
    }
    setCount(data)
    setTab('count')
  }

  return (
    <div className="min-h-full bg-gray-50 p-4 sm:p-6">
      <div className="mx-auto max-w-5xl">
        <h1 className="text-2xl font-bold text-blue-950">Shop stock</h1>
        <p className="mt-1 max-w-3xl text-sm text-gray-600">
          Save the Cstore Item inventory count, look it up later, and compare two saved counts.
          On count day, write the shelf numbers beside Cstore. The check uses start count, plus
          goods received, minus sales.
        </p>

        <div className="mt-4 flex flex-wrap gap-2">
          {(
            [
              ['snapshot', 'Snapshot'],
              ['compare', 'Compare'],
              ['check', 'Check'],
              ['count', 'Count day']
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`rounded-md px-3 py-2 text-sm font-medium ${
                tab === id ? 'bg-blue-950 text-white' : 'bg-white text-blue-950 ring-1 ring-gray-300'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {error ? <p className="mt-4 rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p> : null}
        {busy ? <p className="mt-3 text-sm text-gray-500">Working…</p> : null}

        {tab === 'snapshot' ? (
          <section className="mt-5 space-y-4">
            <div className="rounded-lg border border-gray-200 bg-white p-4">
              <h2 className="text-lg font-semibold text-blue-950">Save a Cstore count</h2>
              <p className="mt-1 text-sm text-gray-600">
                In Cstore, open Item inventory and export Excel. Save that file here after close.
              </p>
              <div className="mt-3 flex flex-wrap items-end gap-3">
                <label className="text-sm text-gray-700">
                  Date
                  <input
                    type="date"
                    className="mt-1 block rounded-md border border-gray-300 px-3 py-2 text-sm"
                    value={snapshotDate}
                    onChange={(event) => setSnapshotDate(event.target.value)}
                  />
                </label>
                <label className="text-sm text-gray-700">
                  Item inventory file
                  <input
                    type="file"
                    accept=".xls,.xlsx"
                    className="mt-1 block text-sm"
                    onChange={(event) => {
                      const file = event.target.files?.[0]
                      if (file) void upload('/api/reports/shop-stock/snapshot', file, { businessDate: snapshotDate })
                      event.target.value = ''
                    }}
                  />
                </label>
              </div>
            </div>

            <div className="rounded-lg border border-gray-200 bg-white p-4">
              <h2 className="text-lg font-semibold text-blue-950">Saved counts</h2>
              {!home?.snapshots.length ? (
                <p className="mt-2 text-sm text-gray-500">No count has been saved yet.</p>
              ) : (
                <ul className="mt-2 divide-y divide-gray-100">
                  {home.snapshots.map((row) => (
                    <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                      <div>
                        <div className="font-medium text-gray-900">
                          {snapshotLabel(row)}
                        </div>
                        <div className="text-gray-600">
                          {formatShopCount(row.totalCount)} on hand · {formatShopMoney(row.totalCost)} at cost ·{' '}
                          {row.itemCount} items
                        </div>
                      </div>
                      <button
                        type="button"
                        className="text-sm font-medium text-blue-800"
                        onClick={() => void openSaved(row.id)}
                      >
                        Open
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {openSnapshot ? (
              <div className="rounded-lg border border-gray-200 bg-white p-4">
                <h2 className="text-lg font-semibold text-blue-950">
                  {openSnapshot.businessDate} count
                </h2>
                <p className="mt-1 text-sm text-gray-600">
                  {formatShopCount(openSnapshot.totalCount)} on hand · {formatShopMoney(openSnapshot.totalCost)} at
                  cost
                </p>
                <input
                  className="mt-3 w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
                  placeholder="Find an item"
                  value={itemQuery}
                  onChange={(event) => setItemQuery(event.target.value)}
                />
                <p className="mt-2 text-sm text-gray-600">
                  {itemQuery.trim()
                    ? `${filteredSnapshotLines.length} of ${openSnapshot.lines.length} items`
                    : `All ${openSnapshot.lines.length} items`}
                </p>
                <table className="mt-3 min-w-full text-sm">
                  <thead className="text-left text-xs uppercase tracking-wide text-gray-500">
                    <tr>
                      <th className="py-2">Item</th>
                      <th className="py-2 text-right">Count</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredSnapshotLines.map((line) => (
                      <tr key={line.itemKey} className="border-t border-gray-100">
                        <td className="py-2">{line.itemName}</td>
                        <td className="py-2 text-right">{formatShopCount(line.count)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </section>
        ) : null}

        {tab === 'compare' ? (
          <section className="mt-5 space-y-4">
            <div className="rounded-lg border border-gray-200 bg-white p-4">
              <h2 className="text-lg font-semibold text-blue-950">Compare two saved counts</h2>
              <p className="mt-1 text-sm text-gray-600">This shows which item counts moved. It does not yet say why.</p>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <label className="text-sm text-gray-700">
                  First count
                  <select
                    className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
                    value={fromId}
                    onChange={(event) => setFromId(event.target.value)}
                  >
                    <option value="">Choose</option>
                    {home?.snapshots.map((row) => (
                      <option key={row.id} value={row.id}>
                        {snapshotLabel(row)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="text-sm text-gray-700">
                  Later count
                  <select
                    className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
                    value={toId}
                    onChange={(event) => setToId(event.target.value)}
                  >
                    <option value="">Choose</option>
                    {home?.snapshots.map((row) => (
                      <option key={row.id} value={row.id}>
                        {snapshotLabel(row)}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <button
                type="button"
                className="mt-3 rounded-md bg-blue-950 px-3 py-2 text-sm font-medium text-white"
                onClick={() => void runCompare()}
              >
                Compare
              </button>
            </div>
            {compare ? (
              <div className="rounded-lg border border-gray-200 bg-white p-4">
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <div className="text-2xl font-semibold text-gray-900">{compare.changed}</div>
                    <div className="text-sm text-gray-600">Items whose count changed</div>
                  </div>
                  <div>
                    <div className="text-2xl font-semibold text-gray-900">{formatShopMoney(compare.costChange)}</div>
                    <div className="text-sm text-gray-600">Cost value change</div>
                  </div>
                </div>
                <table className="mt-4 min-w-full text-sm">
                  <thead className="text-left text-xs uppercase tracking-wide text-gray-500">
                    <tr>
                      <th className="py-2">Item</th>
                      <th className="py-2 text-right">First count</th>
                      <th className="py-2 text-right">Later count</th>
                      <th className="py-2 text-right">Change</th>
                    </tr>
                  </thead>
                  <tbody>
                    {compare.rows.map((row) => (
                      <tr key={row.itemName + row.startCount} className="border-t border-gray-100">
                        <td className="py-2">{row.itemName}</td>
                        <td className="py-2 text-right">{formatShopCount(row.startCount)}</td>
                        <td className="py-2 text-right">{formatShopCount(row.endCount)}</td>
                        <td className="py-2 text-right">{signed(row.change)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </section>
        ) : null}

        {tab === 'check' ? (
          <section className="mt-5 space-y-4">
            <div className="rounded-lg border border-gray-200 bg-white p-4">
              <h2 className="text-lg font-semibold text-blue-950">Does the stock add up?</h2>
              <p className="mt-1 text-sm text-gray-600">
                Start count, plus goods received after that night, minus sales, should equal the later count.
              </p>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <label className="text-sm text-gray-700">
                  Start count
                  <select
                    className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
                    value={fromId}
                    onChange={(event) => setFromId(event.target.value)}
                  >
                    <option value="">Choose</option>
                    {home?.snapshots.map((row) => (
                      <option key={row.id} value={row.id}>
                        {snapshotLabel(row)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="text-sm text-gray-700">
                  Later count
                  <select
                    className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
                    value={toId}
                    onChange={(event) => setToId(event.target.value)}
                  >
                    <option value="">Choose</option>
                    {home?.snapshots.map((row) => (
                      <option key={row.id} value={row.id}>
                        {snapshotLabel(row)}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <button
                type="button"
                className="mt-3 rounded-md bg-blue-950 px-3 py-2 text-sm font-medium text-white"
                onClick={() => void runCheck()}
              >
                Check
              </button>
            </div>

            <div className="rounded-lg border border-gray-200 bg-white p-4">
              <h2 className="text-lg font-semibold text-blue-950">Sales</h2>
              <p className="mt-1 text-sm text-gray-600">Upload Item Sales Summary for one day, or for the same dates as the check.</p>
              <input
                type="file"
                accept=".xls,.xlsx"
                className="mt-3 block text-sm"
                onChange={(event) => {
                  const file = event.target.files?.[0]
                  if (file) void upload('/api/reports/shop-stock/sales', file)
                  event.target.value = ''
                }}
              />
              <ul className="mt-3 space-y-1 text-sm text-gray-700">
                {home?.sales.map((row) => (
                  <li key={row.id}>
                    {row.fromDate === row.toDate ? row.fromDate : `${row.fromDate} to ${row.toDate}`}:{' '}
                    {formatShopCount(row.totalSold)} sold
                  </li>
                ))}
              </ul>
            </div>

            <div className="rounded-lg border border-gray-200 bg-white p-4">
              <h2 className="text-lg font-semibold text-blue-950">Goods received</h2>
              <p className="mt-1 text-sm text-gray-600">Enter each invoice line. Quantity is the units that went on the shelf.</p>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <label className="text-sm text-gray-700">
                  Date
                  <input
                    type="date"
                    className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
                    value={receipt.receivedOn}
                    onChange={(event) => setReceipt({ ...receipt, receivedOn: event.target.value })}
                  />
                </label>
                <label className="text-sm text-gray-700">
                  Vendor
                  <input
                    className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
                    value={receipt.vendor}
                    onChange={(event) => setReceipt({ ...receipt, vendor: event.target.value })}
                  />
                </label>
                <label className="text-sm text-gray-700">
                  Invoice
                  <input
                    className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
                    value={receipt.invoiceNumber}
                    onChange={(event) => setReceipt({ ...receipt, invoiceNumber: event.target.value })}
                  />
                </label>
                <label className="text-sm text-gray-700">
                  Scan code
                  <input
                    className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
                    value={receipt.scanCode}
                    onChange={(event) => setReceipt({ ...receipt, scanCode: event.target.value })}
                  />
                </label>
                <label className="text-sm text-gray-700">
                  Item
                  <input
                    className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
                    value={receipt.itemName}
                    onChange={(event) => setReceipt({ ...receipt, itemName: event.target.value })}
                  />
                </label>
                <label className="text-sm text-gray-700">
                  Quantity
                  <input
                    className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
                    value={receipt.quantity}
                    onChange={(event) => setReceipt({ ...receipt, quantity: event.target.value })}
                  />
                </label>
              </div>
              <button
                type="button"
                className="mt-3 rounded-md bg-blue-950 px-3 py-2 text-sm font-medium text-white"
                onClick={() => void saveReceipt()}
              >
                Save received item
              </button>
              <ul className="mt-3 divide-y divide-gray-100 text-sm">
                {home?.receipts.map((row) => (
                  <li key={row.id} className="flex justify-between gap-2 py-2">
                    <span>
                      {row.receivedOn} · {row.itemName} · {formatShopCount(row.quantity)}
                      {row.vendor ? ` · ${row.vendor}` : ''}
                    </span>
                    <button
                      type="button"
                      className="text-blue-800"
                      onClick={() =>
                        void fetch(`/api/reports/shop-stock/receipts?id=${row.id}`, { method: 'DELETE' }).then(() =>
                          loadHome()
                        )
                      }
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            </div>

            {check ? (
              <div className="rounded-lg border border-gray-200 bg-white p-4">
                <div className="text-2xl font-semibold text-gray-900">{check.problemCount}</div>
                <div className="text-sm text-gray-600">Items that do not add up</div>
                {check.missingSalesDays.length ? (
                  <p className="mt-2 text-sm text-red-800">
                    Sales are missing for {check.missingSalesDays.join(', ')}. Upload those days before trusting this check.
                  </p>
                ) : null}
                <table className="mt-4 min-w-full text-sm">
                  <thead className="text-left text-xs uppercase tracking-wide text-gray-500">
                    <tr>
                      <th className="py-2">Item</th>
                      <th className="py-2 text-right">Start</th>
                      <th className="py-2 text-right">Received</th>
                      <th className="py-2 text-right">Sold</th>
                      <th className="py-2 text-right">Should be</th>
                      <th className="py-2 text-right">Count</th>
                      <th className="py-2 text-right">Difference</th>
                    </tr>
                  </thead>
                  <tbody>
                    {check.problems.map((row) => (
                      <tr key={row.itemName + row.difference} className="border-t border-gray-100">
                        <td className="py-2">{row.itemName}</td>
                        <td className="py-2 text-right">{formatShopCount(row.startCount)}</td>
                        <td className="py-2 text-right">{formatShopCount(row.received)}</td>
                        <td className="py-2 text-right">{formatShopCount(row.sold)}</td>
                        <td className="py-2 text-right">{formatShopCount(row.expected)}</td>
                        <td className="py-2 text-right">{formatShopCount(row.endCount)}</td>
                        <td className="py-2 text-right">{signed(row.difference)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </section>
        ) : null}

        {tab === 'count' ? (
          <section className="mt-5 space-y-4">
            {!count ? (
              <div className="rounded-lg border border-gray-200 bg-white p-4">
                <h2 className="text-lg font-semibold text-blue-950">Start a closed count</h2>
                <p className="mt-1 text-sm text-gray-600">
                  Save the Cstore Item inventory first. Then start the count. The shelf numbers are written beside
                  Cstore. The difference is kept.
                </p>
                <label className="mt-3 block text-sm text-gray-700">
                  Count date
                  <input
                    type="date"
                    className="mt-1 block rounded-md border border-gray-300 px-3 py-2 text-sm"
                    value={countDate}
                    onChange={(event) => setCountDate(event.target.value)}
                  />
                </label>
                <button
                  type="button"
                  className="mt-3 rounded-md bg-blue-950 px-3 py-2 text-sm font-medium text-white"
                  onClick={() => void startCount()}
                >
                  Start count
                </button>
                {home?.closedCounts.length ? (
                  <ul className="mt-4 space-y-1 text-sm">
                    {home.closedCounts.map((row) => (
                      <li key={row.id}>
                        <button type="button" className="text-blue-800" onClick={() => void openClosed(row.id)}>
                          Open {row.countDate} year-end count
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : (
              <div className="rounded-lg border border-gray-200 bg-white p-4">
                <h2 className="text-lg font-semibold text-blue-950">
                  {count.countDate} count {count.status === 'closed' ? '· closed' : ''}
                </h2>
                <div className="mt-3 grid gap-3 sm:grid-cols-3">
                  <div>
                    <div className="text-2xl font-semibold">{count.totals.itemsCounted}</div>
                    <div className="text-sm text-gray-600">Items counted</div>
                  </div>
                  <div>
                    <div className="text-2xl font-semibold">{count.totals.itemsMissing}</div>
                    <div className="text-sm text-gray-600">Still blank</div>
                  </div>
                  <div>
                    <div className="text-2xl font-semibold">{formatShopMoney(count.totals.countedCost)}</div>
                    <div className="text-sm text-gray-600">Year-end value at cost</div>
                  </div>
                </div>
                {count.status === 'closed' ? (
                  <p className="mt-2 text-sm text-gray-600">
                    Short {count.totals.shortItems} · Over {count.totals.overItems}
                  </p>
                ) : null}
                <input
                  className="mt-3 w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
                  placeholder="Find an item"
                  value={itemQuery}
                  onChange={(event) => setItemQuery(event.target.value)}
                />
                <div className="mt-3 overflow-x-auto">
                  <table className="min-w-full text-sm">
                    <thead className="text-left text-xs uppercase tracking-wide text-gray-500">
                      <tr>
                        <th className="py-2">Item</th>
                        <th className="py-2 text-right">Cstore</th>
                        <th className="py-2 text-right">Counted</th>
                        <th className="py-2 text-right">Difference</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredCountLines.map((line) => {
                        const typed = countDraft[line.itemKey]
                        const counted = typed == null || typed === '' ? line.countedCount : Number(typed)
                        const difference = counted == null || Number.isNaN(counted) ? null : counted - line.cstoreCount
                        return (
                          <tr key={line.itemKey} className="border-t border-gray-100">
                            <td className="py-2">{line.itemName}</td>
                            <td className="py-2 text-right">{formatShopCount(line.cstoreCount)}</td>
                            <td className="py-2 text-right">
                              {count.status === 'open' ? (
                                <input
                                  className="w-24 rounded-md border border-gray-300 px-2 py-1 text-right"
                                  value={typed ?? (line.countedCount == null ? '' : String(line.countedCount))}
                                  onChange={(event) =>
                                    setCountDraft((current) => ({ ...current, [line.itemKey]: event.target.value }))
                                  }
                                />
                              ) : (
                                formatShopCount(line.countedCount ?? 0)
                              )}
                            </td>
                            <td className="py-2 text-right">{difference == null ? '' : signed(difference)}</td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
                {count.status === 'open' ? (
                  <div className="mt-4 flex flex-wrap gap-2">
                    <button
                      type="button"
                      className="rounded-md bg-blue-950 px-3 py-2 text-sm font-medium text-white"
                      onClick={() => void saveCount()}
                    >
                      Save shelf counts
                    </button>
                    <button
                      type="button"
                      className="rounded-md bg-white px-3 py-2 text-sm font-medium text-blue-950 ring-1 ring-gray-300"
                      onClick={() => void closeCount()}
                    >
                      Close count
                    </button>
                  </div>
                ) : null}
              </div>
            )}
          </section>
        ) : null}
      </div>
    </div>
  )
}
