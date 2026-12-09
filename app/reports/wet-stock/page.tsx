'use client'

import { Suspense, useCallback, useEffect, useState } from 'react'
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

function WetStockPage() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const yearParam = searchParams.get('year') ?? ''
  const monthParam = searchParams.get('month') ?? ''

  const [view, setView] = useState<WetStockView | null>(null)
  const [product, setProduct] = useState<WetProduct>('gasoline')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [selectedDay, setSelectedDay] = useState<number | null>(null)
  const [draft, setDraft] = useState({ delivery: '', sales: '', physical: '', opening: '' })
  const [saving, setSaving] = useState(false)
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
  const day = month?.days.find((row) => row.day === selectedDay) ?? null

  const openDay = (row: WetDay) => {
    setSelectedDay(row.day)
    setDraft({
      delivery: inputLitres(row.delivery),
      sales: inputLitres(row.sales),
      physical: inputLitres(row.physical),
      opening: inputLitres(row.open)
    })
    setError(null)
  }

  const applyView = (next: WetStockView) => {
    setView(next)
    setComment(next.comment)
    const row = next[product].days.find((item) => item.day === selectedDay)
    if (row) openDay(row)
  }

  const change = async (body: Record<string, unknown>): Promise<boolean> => {
    if (!view) return false
    setSaving(true)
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
      applyView(data as WetStockView)
      return true
    } catch {
      setError('Could not save the change.')
      return false
    } finally {
      setSaving(false)
    }
  }

  const saveDay = async () => {
    if (!day) return
    const fields: Array<{ field: 'delivery' | 'sales' | 'physical' | 'opening'; typed: string; source: number | null }> = [
      { field: 'delivery', typed: draft.delivery, source: day.sourceDelivery },
      { field: 'sales', typed: draft.sales, source: day.sourceSales },
      { field: 'physical', typed: draft.physical, source: day.sourcePhysical }
    ]
    if (day.day === 1) fields.push({ field: 'opening', typed: draft.opening, source: day.sourceOpening })

    for (const field of fields) {
      const value = parsedLitres(field.field, field.typed)
      if (value === 'bad') {
        setError('Enter litres as a number.')
        return
      }
      if (field.field === 'opening' && value == null) {
        if (field.source == null) {
          setError('Enter the opening stick.')
          return
        }
        if (day.edited.opening) {
          const cleared = await change({ action: 'clear', day: day.day, field: 'opening' })
          if (!cleared) return
        }
        continue
      }
      if (matchesSource(value, field.source)) {
        if (day.edited[field.field]) {
          const cleared = await change({ action: 'clear', day: day.day, field: field.field })
          if (!cleared) return
        }
        continue
      }
      const saved = await change({ action: 'set', day: day.day, field: field.field, value })
      if (!saved) return
    }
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
          Rubis&apos;s monthly reconciliation for Total Auto. Figures come from Cstore. A blank stick is left blank,
          never sent as zero. A correction here does not change Cstore.
        </p>

        <div className="mt-4 flex flex-wrap items-end gap-3">
          <label className="text-sm text-gray-700">
            Month
            <select
              className="mt-1 block rounded-md border border-gray-300 bg-white px-3 py-2 text-sm"
              value={view ? `${view.year}-${view.month}` : ''}
              onChange={(event) => {
                const [year, month] = event.target.value.split('-')
                setSelectedDay(null)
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
                    onClick={() => {
                      setProduct(key)
                      setSelectedDay(null)
                    }}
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
                    {['Day', 'Opening', 'Deliveries', 'Sales', 'Book', 'Physical', 'Variance', 'Running %'].map((heading) => (
                      <th key={heading} className="px-3 py-2 font-medium">
                        {heading}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {month.days.map((row) => (
                    <tr
                      key={row.day}
                      className={`cursor-pointer border-t border-gray-100 ${row.look ? 'bg-amber-50' : ''} ${selectedDay === row.day ? 'bg-blue-50' : ''}`}
                      onClick={() => openDay(row)}
                    >
                      <td className="px-3 py-2 font-medium text-gray-900">{row.day}</td>
                      <td className="px-3 py-2 text-gray-700">
                        {row.open == null ? '—' : formatLitres(row.open, 0)}
                        {row.openCarried ? <span className="ml-1 text-xs text-amber-700">carried</span> : null}
                      </td>
                      <td className="px-3 py-2 text-gray-700">
                        {formatLitres(row.delivery, 0)}
                        {row.edited.delivery ? <Edited /> : null}
                      </td>
                      <td className="px-3 py-2 text-gray-700">
                        {formatLitres(row.sales, 1)}
                        {row.edited.sales ? <Edited /> : null}
                      </td>
                      <td className="px-3 py-2 text-gray-700">{row.book == null ? '—' : formatLitres(row.book, 0)}</td>
                      <td className="px-3 py-2">
                        {row.physical == null ? (
                          <span className="font-medium text-amber-700">Needed</span>
                        ) : (
                          <span className="text-gray-900">{formatLitres(row.physical, 0)}</span>
                        )}
                        {row.edited.physical ? <Edited /> : null}
                      </td>
                      <td className={`px-3 py-2 ${row.variance != null && row.variance < 0 ? 'text-red-700' : 'text-gray-900'}`}>
                        {row.variance == null ? '—' : formatSignedLitres(row.variance)}
                      </td>
                      <td className="px-3 py-2 text-gray-700">{row.cumPct == null ? '—' : formatWetPct(row.cumPct)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {day ? (
              <div className="mt-4 rounded-lg border border-gray-200 bg-white p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-base font-semibold text-blue-950">
                    {PRODUCT_LABEL[product]} · {view.label} {day.day}
                  </h2>
                  <button
                    type="button"
                    className="text-sm text-blue-700"
                    disabled={saving}
                    onClick={() => void change({ action: 'clear', day: day.day })}
                  >
                    Use Cstore figures
                  </button>
                </div>
                <div className="mt-3 grid gap-3 sm:grid-cols-4">
                  {day.day === 1 ? (
                    <Field label="Opening" value={draft.opening} onChange={(opening) => setDraft({ ...draft, opening })} />
                  ) : null}
                  <Field label="Deliveries" value={draft.delivery} onChange={(delivery) => setDraft({ ...draft, delivery })} />
                  <Field label="Sales" value={draft.sales} onChange={(sales) => setDraft({ ...draft, sales })} />
                  <Field
                    label="Physical stick"
                    value={draft.physical}
                    placeholder="Blank if not taken"
                    onChange={(physical) => setDraft({ ...draft, physical })}
                  />
                </div>
                <p className="mt-2 text-xs text-gray-500">
                  Cstore had opening {day.sourceOpening == null ? '—' : formatLitres(day.sourceOpening, 0)}, deliveries{' '}
                  {formatLitres(day.sourceDelivery, 0)}, sales {formatLitres(day.sourceSales, 1)}, stick{' '}
                  {day.sourcePhysical == null ? 'blank' : formatLitres(day.sourcePhysical, 0)}.
                </p>
                <button
                  type="button"
                  className="mt-3 rounded-md bg-blue-700 px-3 py-2 text-sm font-medium text-white disabled:opacity-50"
                  disabled={saving}
                  onClick={() => void saveDay()}
                >
                  {saving ? 'Saving…' : 'Save this day'}
                </button>
              </div>
            ) : (
              <p className="mt-3 text-sm text-gray-500">Click a day to correct deliveries, sales, or the stick.</p>
            )}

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

function Field({
  label,
  value,
  placeholder,
  onChange
}: {
  label: string
  value: string
  placeholder?: string
  onChange: (value: string) => void
}) {
  return (
    <label className="block text-sm text-gray-700">
      {label}
      <input
        className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
        inputMode="decimal"
        value={value}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  )
}

function Edited() {
  return <span className="ml-1 text-xs text-blue-700">edited</span>
}

export default function WetStockReportPage() {
  return (
    <Suspense fallback={<div className="min-h-full bg-gray-50 p-6 text-sm text-gray-500">Loading wet stock…</div>}>
      <WetStockPage />
    </Suspense>
  )
}
