'use client'

import { Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import {
  WET_STOCK_ATTACHMENT,
  formatLitres,
  formatSignedLitres,
  formatWetPct,
  type WetDay,
  type WetProduct,
  type WetStockView
} from '@/lib/wet-stock'

const EMAIL_STORAGE_KEY = 'wet-stock-email-to'

const PRODUCT_LABEL: Record<WetProduct, string> = {
  gasoline: 'Gasoline',
  diesel: 'Diesel'
}

function inputLitres(n: number | null): string {
  if (n == null) return ''
  return n.toFixed(3).replace(/\.?0+$/, '')
}

function parsedLitres(field: 'delivery' | 'sales' | 'physical' | 'opening', typed: string): number | null | 'bad' {
  const text = typed.trim()
  if (text === '') return field === 'delivery' || field === 'sales' ? 0 : null
  const n = Number(text)
  return Number.isFinite(n) ? n : 'bad'
}

function matchesSource(value: number | null, source: number | null): boolean {
  if (value == null) return source == null
  if (source == null) return false
  return Math.abs(value - source) < 0.05
}

type SheetField = 'delivery' | 'sales' | 'physical'

function fieldValue(row: WetDay, field: SheetField): number | null {
  if (field === 'delivery') return row.delivery
  if (field === 'sales') return row.sales
  return row.physical
}

function fieldSource(row: WetDay, field: SheetField): number | null {
  if (field === 'delivery') return row.sourceDelivery
  if (field === 'sales') return row.sourceSales
  return row.sourcePhysical
}

function displayLitres(field: SheetField, value: number | null): string {
  if (value == null) return ''
  if (field === 'sales') return formatLitres(value, 1)
  return formatLitres(value, 0)
}

function WetStockPage() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const yearParam = searchParams.get('year') ?? ''
  const monthParam = searchParams.get('month') ?? ''

  const [view, setView] = useState<WetStockView | null>(null)
  const [product, setProduct] = useState<WetProduct>('gasoline')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [comment, setComment] = useState('')
  const [recipients, setRecipients] = useState('')
  const [sending, setSending] = useState(false)
  const [sendResult, setSendResult] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    try {
      setRecipients(window.localStorage.getItem(EMAIL_STORAGE_KEY) ?? '')
    } catch {
      /* the address field just starts empty */
    }
  }, [])

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    const query =
      /^\d{4}$/.test(yearParam) && /^\d{1,2}$/.test(monthParam) ? `?year=${yearParam}&month=${monthParam}` : ''
    try {
      const res = await fetch(`/api/reports/wet-stock${query}`, { cache: 'no-store' })
      const data: unknown = await res.json().catch(() => ({}))
      if (!res.ok) {
        setView(null)
        setError((data as { error?: string }).error || 'Could not load wet stock.')
        return
      }
      const next = data as WetStockView
      setView(next)
      setComment(next.comment)
      if (!query) router.replace(`/reports/wet-stock?year=${next.year}&month=${next.month}`, { scroll: false })
    } catch {
      setView(null)
      setError('Could not load wet stock.')
    } finally {
      setLoading(false)
    }
  }, [monthParam, router, yearParam])

  useEffect(() => {
    void load()
  }, [load])

  const month = view ? view[product] : null
  const saveChain = useRef(Promise.resolve())
  const shownMonth = useRef({ year: view?.year ?? 0, month: view?.month ?? 0 })
  shownMonth.current = { year: view?.year ?? 0, month: view?.month ?? 0 }

  const applyView = (next: WetStockView, refreshComment: boolean) => {
    setView(next)
    if (refreshComment) setComment(next.comment)
  }

  const change = async (body: Record<string, unknown>): Promise<boolean> => {
    if (!view) return false
    const savedFor = { year: view.year, month: view.month }
    setError(null)
    try {
      const res = await fetch('/api/reports/wet-stock', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ year: view.year, month: view.month, product, ...body })
      })
      const data: unknown = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError((data as { error?: string }).error || 'Could not save the change.')
        return false
      }
      if (shownMonth.current.year === savedFor.year && shownMonth.current.month === savedFor.month) {
        applyView(data as WetStockView, body.action === 'note')
      }
      return true
    } catch {
      setError('Could not save the change.')
      return false
    }
  }

  const commitCell = (row: WetDay, field: SheetField, typed: string) => {
    const value = parsedLitres(field, typed)
    if (value === 'bad') {
      setError('Enter litres as a number.')
      return
    }
    const current = fieldValue(row, field)
    if (matchesSource(value, current)) return
    const source = fieldSource(row, field)
    const body = matchesSource(value, source)
      ? { action: 'clear', day: row.day, field }
      : { action: 'set', day: row.day, field, value }
    saveChain.current = saveChain.current.then(() => change(body)).then(() => undefined)
  }

  const saveComment = async () => {
    if (!view || comment.trim() === view.comment.trim()) return
    await change({ action: 'note', comment })
  }

  const sendBlock = (() => {
    if (!view?.sendBlock) return null
    if (view.sendBlock.includes('0.50%') && comment.trim()) return null
    return view.sendBlock
  })()

  const sendEmail = async () => {
    if (!view) return
    setSendResult(null)
    if (!recipients.trim()) {
      setSendResult({ ok: false, text: 'Enter an email address to send to.' })
      return
    }
    setSending(true)
    try {
      const res = await fetch('/api/reports/wet-stock/email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ year: view.year, month: view.month, recipients, comment })
      })
      const data: unknown = await res.json().catch(() => ({}))
      if (!res.ok) {
        setSendResult({ ok: false, text: (data as { error?: string }).error || 'Could not send the email.' })
        return
      }
      try {
        window.localStorage.setItem(EMAIL_STORAGE_KEY, recipients.trim())
      } catch {
        /* not saving the address is fine */
      }
      const sentTo = (data as { sentTo?: string[] }).sentTo ?? []
      setSendResult({ ok: true, text: `Sent to ${sentTo.join(', ')}.` })
      await load()
    } catch {
      setSendResult({ ok: false, text: 'Could not send the email.' })
    } finally {
      setSending(false)
    }
  }

  return (
    <div className="min-h-full bg-gray-50 p-4 sm:p-6">
      <div className="mx-auto max-w-6xl">
        <h1 className="text-2xl font-bold text-blue-950">Wet stock</h1>
        <p className="mt-1 max-w-3xl text-sm text-gray-600">
          Rubis&apos;s monthly reconciliation for Total Auto. Click deliveries, metered sales, or the physical stick
          and type on the row. Enter moves down. A blank stick stays blank. An edited row is marked; hover Edited
          to see what Cstore had. A correction here does not change Cstore.
        </p>

        <div className="mt-4 flex flex-wrap items-end gap-3">
          <label className="text-sm text-gray-700">
            Month
            <select
              className="mt-1 block rounded-md border border-gray-300 bg-white px-3 py-2 text-sm"
              value={view ? `${view.year}-${view.month}` : ''}
              onChange={(event) => {
                const [year, month] = event.target.value.split('-')
                setSendResult(null)
                router.replace(`/reports/wet-stock?year=${year}&month=${month}`, { scroll: false })
              }}
            >
              {(view?.months ?? []).map((option) => (
                <option key={`${option.year}-${option.month}`} value={`${option.year}-${option.month}`}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        {error ? <p className="mt-4 rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p> : null}
        {loading && !view ? <p className="mt-6 text-sm text-gray-500">Loading the month…</p> : null}

        {view && month ? (
          <>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              {(['gasoline', 'diesel'] as const).map((key) => {
                const summary = view[key].summary
                const active = product === key
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setProduct(key)}
                    className={`rounded-lg border bg-white p-4 text-left ${active ? 'border-blue-700 ring-1 ring-blue-700' : 'border-gray-200'}`}
                  >
                    <div className="text-sm font-semibold text-blue-950">{PRODUCT_LABEL[key]}</div>
                    <div className="mt-2 text-2xl font-semibold text-gray-900">
                      {formatSignedLitres(summary.variance)} L
                    </div>
                    <div className={`text-sm ${summary.pass ? 'text-emerald-700' : 'text-red-700'}`}>
                      {summary.pct == null ? '—' : formatWetPct(summary.pct)} · {summary.pass ? 'Inside 0.50%' : 'Over 0.50%'}
                    </div>
                    <div className="mt-1 text-xs text-gray-500">
                      Sales {formatLitres(summary.sales, 0)} L · Deliveries {formatLitres(summary.delivered, 0)} L
                      {summary.missingDays.length ? ` · Stick needed on ${summary.missingDays.join(', ')}` : ''}
                    </div>
                  </button>
                )
              })}
            </div>

            <div className="mt-4 overflow-x-auto rounded-lg border border-gray-200 bg-white">
              <table className="min-w-full text-sm">
                <thead className="bg-gray-50 text-left text-xs uppercase tracking-wide text-gray-500">
                  <tr>
                    {['Day', 'Opening', 'Deliveries', 'Metered', 'Book', 'Physical', 'Variance', 'Running %'].map((heading) => (
                      <th key={heading} className="px-2 py-2 font-medium">
                        {heading}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {month.days.map((row) => {
                    const rowEdited = row.edited.delivery || row.edited.sales || row.edited.physical || row.edited.opening
                    return (
                    <tr
                      key={row.day}
                      className={`border-t border-gray-100 focus-within:bg-blue-50 ${row.look ? 'bg-amber-50' : rowEdited ? 'bg-blue-50' : ''}`}
                    >
                      <td className={`px-2 py-1 font-medium text-gray-900 ${rowEdited ? 'border-l-4 border-l-blue-600' : ''}`}>
                        <span className="inline-flex items-center gap-1.5">
                          {row.day}
                          {rowEdited ? <EditedMark row={row} /> : null}
                        </span>
                      </td>
                      <td className="px-2 py-1 text-gray-700">
                        {row.open == null ? '—' : formatLitres(row.open, 0)}
                        {row.openCarried ? <span className="ml-1 text-xs text-amber-700">carried</span> : null}
                      </td>
                      <SheetCellTd row={row} field="delivery" onCommit={commitCell} />
                      <SheetCellTd row={row} field="sales" onCommit={commitCell} />
                      <td className="px-2 py-1 text-gray-700">{row.book == null ? '—' : formatLitres(row.book, 0)}</td>
                      <SheetCellTd row={row} field="physical" onCommit={commitCell} />
                      <td className={`px-2 py-1 ${row.variance != null && row.variance < 0 ? 'text-red-700' : 'text-gray-900'}`}>
                        {row.variance == null ? '—' : formatSignedLitres(row.variance)}
                      </td>
                      <td className="px-2 py-1 text-gray-700">{row.cumPct == null ? '—' : formatWetPct(row.cumPct)}</td>
                    </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>

            <div className="mt-6 rounded-lg border border-gray-200 bg-white p-4">
              <h2 className="text-base font-semibold text-blue-950">Send to Rubis</h2>
              <p className="mt-1 text-sm text-gray-600">
                Sends both workbooks when you press Send. Nothing is scheduled.
              </p>
              <label className="mt-3 block text-sm text-gray-700">
                To
                <input
                  className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
                  value={recipients}
                  placeholder="name@rubis.com"
                  onChange={(event) => setRecipients(event.target.value)}
                />
              </label>
              <label className="mt-3 block text-sm text-gray-700">
                Comment
                <textarea
                  className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
                  rows={3}
                  value={comment}
                  placeholder="Required when a product is over 0.50%. This is written on the Recap."
                  onChange={(event) => setComment(event.target.value)}
                  onBlur={() => void saveComment()}
                />
              </label>
              <ul className="mt-3 list-disc pl-5 text-xs text-gray-500">
                <li>{WET_STOCK_ATTACHMENT.gasoline}</li>
                <li>{WET_STOCK_ATTACHMENT.diesel}</li>
              </ul>
              {view.sendNote ? <p className="mt-3 text-sm text-amber-800">{view.sendNote}</p> : null}
              {sendBlock ? <p className="mt-3 text-sm text-amber-800">{sendBlock}</p> : null}
              {sendResult ? (
                <p className={`mt-3 text-sm ${sendResult.ok ? 'text-emerald-700' : 'text-red-700'}`}>{sendResult.text}</p>
              ) : null}
              <button
                type="button"
                className="mt-3 rounded-md bg-blue-700 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
                disabled={sending || Boolean(sendBlock) || !recipients.trim()}
                onClick={() => void sendEmail()}
              >
                {sending ? 'Sending…' : `Send ${view.label}`}
              </button>
            </div>
          </>
        ) : null}
      </div>
    </div>
  )
}

function cstoreFigure(field: SheetField | 'opening', source: number | null): string {
  if (source == null || (field !== 'delivery' && field !== 'sales' && source <= 0)) return 'blank'
  return field === 'sales' ? formatLitres(source, 1) : formatLitres(source, 0)
}

function EditedMark({ row }: { row: WetDay }) {
  const [tip, setTip] = useState<{ left: number; top: number; above: boolean } | null>(null)
  const lines: Array<{ label: string; value: string }> = []
  if (row.edited.opening) lines.push({ label: 'Opening', value: cstoreFigure('opening', row.sourceOpening) })
  if (row.edited.delivery) lines.push({ label: 'Deliveries', value: cstoreFigure('delivery', row.sourceDelivery) })
  if (row.edited.sales) lines.push({ label: 'Metered', value: cstoreFigure('sales', row.sourceSales) })
  if (row.edited.physical) lines.push({ label: 'Physical', value: cstoreFigure('physical', row.sourcePhysical) })

  const show = (target: HTMLElement) => {
    const rect = target.getBoundingClientRect()
    const above = rect.bottom + 96 > window.innerHeight
    setTip({
      left: Math.max(8, Math.min(rect.left, window.innerWidth - 216)),
      top: above ? rect.top - 6 : rect.bottom + 6,
      above
    })
  }

  return (
    <span
      className="cursor-help rounded bg-blue-700 px-1 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white"
      onMouseEnter={(event) => show(event.currentTarget)}
      onMouseLeave={() => setTip(null)}
    >
      Edited
      {tip ? (
        <span
          className={`pointer-events-none fixed z-50 w-52 rounded-md bg-blue-950 px-2.5 py-2 text-left text-xs font-normal normal-case tracking-normal text-white shadow-lg ${
            tip.above ? '-translate-y-full' : ''
          }`}
          style={{ left: tip.left, top: tip.top }}
        >
          <span className="block font-semibold">Cstore had</span>
          {lines.map((line) => (
            <span key={line.label} className="mt-1 flex justify-between gap-3">
              <span className="text-blue-200">{line.label}</span>
              <span>{line.value}</span>
            </span>
          ))}
        </span>
      ) : null}
    </span>
  )
}

function SheetCellTd({
  row,
  field,
  onCommit
}: {
  row: WetDay
  field: SheetField
  onCommit: (row: WetDay, field: SheetField, typed: string) => void
}) {
  const value = fieldValue(row, field)
  const source = fieldSource(row, field)
  const edited = row.edited[field]
  const raw = inputLitres(value)
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState(raw)
  const draft = useRef(raw)
  const skip = useRef(false)
  const cstore =
    source == null
      ? 'Cstore had no figure'
      : `Cstore had ${field === 'sales' ? formatLitres(source, 1) : formatLitres(source, 0)}`

  return (
    <td className="px-1 py-1">
      <div className="flex items-center gap-1">
        <input
          data-wet-day={row.day}
          data-wet-field={field}
          inputMode="decimal"
          aria-label={`${field === 'sales' ? 'Metered sales' : field === 'delivery' ? 'Deliveries' : 'Physical stick'}, day ${row.day}`}
          title={edited ? cstore : undefined}
          placeholder={field === 'physical' && value == null ? 'Needed' : undefined}
          className={`w-full min-w-[5.5rem] rounded border px-1.5 py-1 text-right tabular-nums outline-none ${
            edited ? 'border-blue-300 bg-blue-50' : 'border-transparent bg-transparent'
          } hover:border-gray-300 focus:border-blue-700 focus:bg-white ${
            field === 'physical' && value == null ? 'placeholder:font-medium placeholder:text-amber-700' : ''
          }`}
          value={editing ? text : displayLitres(field, value)}
          onFocus={(event) => {
            const input = event.currentTarget
            draft.current = raw
            setText(raw)
            setEditing(true)
            requestAnimationFrame(() => input.select())
          }}
          onChange={(event) => {
            draft.current = event.target.value
            setText(event.target.value)
          }}
          onBlur={() => {
            setEditing(false)
            if (skip.current) {
              skip.current = false
              return
            }
            onCommit(row, field, draft.current)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              skip.current = true
              event.currentTarget.blur()
              return
            }
            if (event.key === 'Enter') {
              event.preventDefault()
              const dir = event.shiftKey ? -1 : 1
              const next = event.currentTarget
                .closest('tbody')
                ?.querySelector<HTMLInputElement>(`input[data-wet-day="${row.day + dir}"][data-wet-field="${field}"]`)
              event.currentTarget.blur()
              next?.focus()
            }
          }}
        />
        {edited ? (
          <button
            type="button"
            tabIndex={-1}
            className="shrink-0 text-xs text-blue-700"
            title={`Use the Cstore figure. ${cstore}.`}
            onClick={() => onCommit(row, field, source == null ? '' : inputLitres(source))}
          >
            ×
          </button>
        ) : null}
      </div>
    </td>
  )
}

export default function WetStockReportPage() {
  return (
    <Suspense fallback={<div className="min-h-full bg-gray-50 p-6 text-sm text-gray-500">Loading wet stock…</div>}>
      <WetStockPage />
    </Suspense>
  )
}
