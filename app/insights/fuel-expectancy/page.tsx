'use client'

import Link from 'next/link'
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAuth } from '@/app/components/AuthContext'
import FuelQuickSync from '@/app/components/FuelQuickSync'
import { TankReadingControls } from '@/app/fuel-payments/components/FuelTankInventoryCard'
import { addCalendarDaysYmd, businessTodayYmd, formatDateOnlyForDisplay } from '@/lib/datetime-policy'
import {
  DIESEL_UNUSABLE_LITRES,
  UNLEADED_UNUSABLE_LITRES,
  formatLitres,
  weekdayIndexFromYmd,
  type DaysOfCover,
  type FuelExpectancyComputed,
  type FuelHorizon,
  type WeekdayAverages
} from '@/lib/fuel-inventory'
import {
  LEDGER_GRADES,
  LEDGER_LOOK_AT_L,
  LEDGER_STATUS_LABEL,
  monthDayLabel,
  summarizeLedger,
  todayLedgerDay,
  weekEndYmd,
  weekStartYmd,
  type LedgerAttention,
  type LedgerDay,
  type LedgerGrade,
  type LedgerGradeRow,
  type LedgerStatus
} from '@/lib/fuel-ledger'
import type { FuelBaseline } from '@/lib/fuel-inventory-data'
import type { CstoreTankCheckPayload } from '@/lib/tank-check-data'
import { TANK_ROUNDING_LITRES, type TankCheckGrade } from '@/lib/tank-check'

type Payload = FuelExpectancyComputed & {
  canManage: boolean
  ledger: LedgerDay[]
  attention: LedgerAttention[]
  baseline: FuelBaseline
  cstoreCheck: CstoreTankCheckPayload
  recentReadings: Array<{
    id: string
    date: string
    kind: string
    unleadedLitres: number
    dieselLitres: number
    unleadedDelta: number
    dieselDelta: number
    notes: string
    createdBy: string
    createdAt: string
  }>
}

function coverLabel(cover: DaysOfCover): string {
  if (cover.days <= 0) return cover.runsOutOn ? `Empty today (${cover.runsOutOn})` : 'Empty'
  const days = cover.days >= 10 ? cover.days.toFixed(0) : cover.days.toFixed(1)
  if (!cover.runsOutOn) return `${days} days+`
  return `${days} days (runs out ${cover.runsOutOn})`
}

function enoughClass(enough: boolean): string {
  return enough ? 'text-emerald-800' : 'text-red-700'
}

export default function FuelExpectancyPage() {
  const { isFullAccess } = useAuth()
  const [data, setData] = useState<Payload | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [ledgerFocus, setLedgerFocus] = useState<{ date: string; nonce: number } | null>(null)

  // The ledger lists finished days. Today's line (this morning's opening, so far, running now) is added to it.
  const ledgerRows = useMemo<LedgerDay[]>(() => {
    if (!data) return []
    if (!data.book) return data.ledger
    const { opening, delivered, sold, onHand } = data.book
    return [
      ...data.ledger.filter((r) => r.date < data.asOfDate),
      todayLedgerDay(data.asOfDate, {
        unleaded: {
          opening: opening.unleadedLitres,
          delivered: delivered.unleaded,
          sold: sold.unleaded,
          running: onHand.unleaded
        },
        diesel: {
          opening: opening.dieselLitres,
          delivered: delivered.diesel,
          sold: sold.diesel,
          running: onHand.diesel
        }
      },
      opening.date
    )
    ]
  }, [data])

  const load = useCallback(async (opts?: { silent?: boolean }) => {
    if (!opts?.silent) setLoading(true)
    try {
      const res = await fetch('/api/insights/fuel-expectancy', { cache: 'no-store' })
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        throw new Error((err as { error?: string }).error || 'Failed to load')
      }
      setData((await res.json()) as Payload)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load')
      setData(null)
    } finally {
      setLoading(false)
    }
  }, [])

  const reloadAfterSync = useCallback(() => {
    void load({ silent: true })
  }, [load])

  useEffect(() => {
    void load()
  }, [load])

  return (
    <div className="min-h-screen bg-gradient-to-b from-slate-100/90 to-gray-50 p-4 sm:p-6">
      <div className="mx-auto max-w-5xl">
        <div className="mb-4 flex flex-wrap gap-2 text-sm">
          <span className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 font-semibold text-emerald-900">
            Fuel expectancy
          </span>
          <Link
            href="/insights/expected-revenue"
            className="rounded-lg border border-gray-200 bg-white px-3 py-1.5 font-medium text-gray-700 hover:bg-gray-50"
          >
            Expected revenue
          </Link>
          {isFullAccess ? (
            <Link
              href="/fuel-payments/invoices"
              className="rounded-lg border border-gray-200 bg-white px-3 py-1.5 font-medium text-gray-700 hover:bg-gray-50"
            >
              Fuel invoices
            </Link>
          ) : null}
        </div>

        <div className="flex flex-wrap items-start justify-between gap-3">
          <h1 className="text-2xl font-bold tracking-tight text-gray-900 sm:text-3xl">Fuel expectancy</h1>
          <FuelQuickSync onSynced={reloadAfterSync} />
        </div>
        <p className="mt-2 max-w-3xl text-sm leading-relaxed text-gray-600">
          On-hand litres start from the newest tank reading (the Cstore stick, or a reading saved
          here), plus Fuel invoice volumes, minus shift-close sales, from that morning forward.
          A delivery that was never logged before that reading cannot throw it off. The true tank
          figure is shown; “will we last?” uses usable litres (unleaded −{' '}
          {formatLitres(UNLEADED_UNUSABLE_LITRES)} L, diesel − {formatLitres(DIESEL_UNUSABLE_LITRES)} L).
          Typical is the last 12 of that weekday; busy is a high day in that same window. Forecasts
          assume no more trucks.
        </p>

        {loading ? <p className="mt-6 text-sm text-gray-500">Loading…</p> : null}
        {error ? (
          <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
            {error}
          </div>
        ) : null}

        {data && data.attention.length > 0 ? (
          <NeedsAttentionSection
            items={data.attention}
            onView={(date) => setLedgerFocus((prev) => ({ date, nonce: (prev?.nonce ?? 0) + 1 }))}
          />
        ) : null}

        {data && !data.book && !data.canManage ? (
          <div className="mt-6 rounded-xl border border-amber-200 bg-amber-50 p-5 text-sm text-amber-950">
            No opening tank reading yet. Ask a manager to set an opening reading and enter invoice litres.
          </div>
        ) : null}

        {data?.book ? (
          <div className="mt-6 space-y-6">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <OnHandCard
                title="Unleaded"
                accent="border-green-200 bg-green-50/80"
                onHand={data.book.onHand.unleaded}
                usable={data.book.usable.unleaded}
                reserve={UNLEADED_UNUSABLE_LITRES}
                cover={data.daysOfCoverTypical.unleaded}
                busyCover={data.daysOfCoverBusy.unleaded}
                strip={{
                  opening: data.book.opening.unleadedLitres,
                  delivered: data.book.delivered.unleaded,
                  sold: data.book.sold.unleaded,
                  adjust: data.book.dipAdjust.unleaded
                }}
              />
              <OnHandCard
                title="Diesel"
                accent="border-green-800/30 bg-emerald-50/80"
                onHand={data.book.onHand.diesel}
                usable={data.book.usable.diesel}
                reserve={DIESEL_UNUSABLE_LITRES}
                cover={data.daysOfCoverTypical.diesel}
                busyCover={data.daysOfCoverBusy.diesel}
                strip={{
                  opening: data.book.opening.dieselLitres,
                  delivered: data.book.delivered.diesel,
                  sold: data.book.sold.diesel,
                  adjust: data.book.dipAdjust.diesel
                }}
              />
            </div>

            <p className="text-xs text-gray-500">
              Opening {formatDateOnlyForDisplay(data.book.opening.date)} ({baselineLabel(data.baseline)}).{' '}
              {data.weekdayName} {data.asOfDate}. Sold today {formatLitres(data.soldToday.unleaded)} L unleaded /{' '}
              {formatLitres(data.soldToday.diesel)} L diesel. Typical remaining today{' '}
              {formatLitres(data.remainingTodayTypical.unleaded)} / {formatLitres(data.remainingTodayTypical.diesel)} L.
            </p>

            <HorizonTable horizons={data.horizons} />
          </div>
        ) : null}

        {data ? <DailyLedgerSection ledger={ledgerRows} focus={ledgerFocus} /> : null}

        {data?.canManage ? (
          <TankInventorySection data={data} onSaved={() => void load()} />
        ) : null}

        {data && (data.cstoreCheck.days.length > 0 || data.cstoreCheck.suggestion) ? (
          <details className="group mt-6 rounded-xl border border-emerald-200 bg-white shadow-sm">
            <summary className="flex min-h-[44px] cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 sm:px-5">
              <span className="text-lg font-semibold text-gray-900">Cstore stick against saved readings</span>
              <span className="text-xs font-medium text-gray-500 group-open:hidden">Show</span>
              <span className="hidden text-xs font-medium text-gray-500 group-open:inline">Hide</span>
            </summary>
            <CstoreCheckSection
              check={data.cstoreCheck}
              canManage={data.canManage}
              onSaved={() => void load()}
            />
          </details>
        ) : null}

        {data ? (
          <div className="mt-6">
            <WeekdayTable rows={data.weekdayAverages} today={data.weekday} />
          </div>
        ) : null}

        {!loading && !error && !data ? (
          <p className="mt-6 text-sm text-gray-500">No data.</p>
        ) : null}
      </div>
    </div>
  )
}

function baselineLabel(baseline: FuelBaseline): string {
  if (baseline.source === 'cstore' && baseline.fromDate) return `Cstore stick for ${monthDayLabel(baseline.fromDate)}`
  if (baseline.source === 'saved') return 'saved reading'
  return 'tank reading'
}

const STATUS_DOT: Record<LedgerStatus, string> = {
  ok: 'bg-emerald-500',
  check: 'bg-red-500',
  missing: 'bg-amber-500'
}

function StatusDot({ status }: { status: LedgerStatus }) {
  return <span aria-hidden className={`inline-block h-2 w-2 shrink-0 rounded-full ${STATUS_DOT[status]}`} />
}

function StatusChip({ status }: { status: LedgerStatus }) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-gray-100 px-2.5 py-0.5 text-xs text-gray-700">
      <StatusDot status={status} />
      {LEDGER_STATUS_LABEL[status]}
    </span>
  )
}

const LEDGER_HINT: Record<'check' | 'missing', string> = {
  check: 'Enter the delivery in Cstore (Gas → Delivery → Add Delivery) so the book catches up.',
  missing: 'Enter the reading in Cstore, or save it under Tank inventory.'
}

function NeedsAttentionSection({
  items,
  onView
}: {
  items: LedgerAttention[]
  onView: (date: string) => void
}) {
  return (
    <section className="mt-6 overflow-hidden rounded-xl border border-amber-200 bg-white shadow-sm">
      <div className="flex items-center justify-between gap-3 border-b border-amber-100 bg-amber-50/60 px-4 py-3 sm:px-5">
        <h2 className="text-lg font-semibold text-gray-900">Needs attention</h2>
        <span className="text-xs text-gray-500">Last 7 days</span>
      </div>
      <ul className="divide-y divide-gray-100">
        {items.map((item) => (
          <li key={item.date} className="flex items-center gap-3 px-4 py-3 sm:px-5">
            <StatusDot status={item.status} />
            <div className="min-w-0 flex-1">
              <div className="text-sm font-semibold text-gray-900">{item.title}</div>
              <div className="text-sm text-gray-600">
                {item.detail} {LEDGER_HINT[item.status]}
              </div>
            </div>
            <button
              type="button"
              onClick={() => onView(item.date)}
              className="min-h-[44px] shrink-0 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 sm:min-h-0"
            >
              View day
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}

type LedgerView = 'day' | 'week' | 'range'

const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const LEDGER_GRADE_LABEL: Record<LedgerGrade, string> = { unleaded: 'Unleaded', diesel: 'Diesel' }

function dayLabel(ymd: string): string {
  return `${WEEKDAY_SHORT[weekdayIndexFromYmd(ymd)]} ${monthDayLabel(ymd)}`
}

function clampYmd(ymd: string, min: string, max: string): string {
  return ymd < min ? min : ymd > max ? max : ymd
}

const segButton = (active: boolean) =>
  `min-h-[36px] rounded-md px-3 py-1 text-xs font-semibold ${
    active ? 'bg-emerald-700 text-white' : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
  }`

const stepButton =
  'min-h-[36px] min-w-[36px] rounded-md border border-gray-300 bg-white px-2 text-base text-gray-700 hover:bg-gray-50 disabled:opacity-40'

const selectClass = 'min-h-[36px] rounded-md border border-gray-300 bg-white px-2 py-1.5 text-sm text-gray-900'

function DailyLedgerSection({
  ledger,
  focus
}: {
  ledger: LedgerDay[]
  focus: { date: string; nonce: number } | null
}) {
  const sectionRef = useRef<HTMLElement | null>(null)
  const dates = useMemo(() => ledger.map((r) => r.date), [ledger])
  const first = dates[0] ?? ''
  const last = dates[dates.length - 1] ?? ''

  const [view, setView] = useState<LedgerView>('day')
  const [grade, setGrade] = useState<LedgerGrade>('unleaded')
  const [day, setDay] = useState<string>(last)
  const [from, setFrom] = useState<string>(last ? clampYmd(addCalendarDaysYmd(last, -6), first, last) : '')
  const [to, setTo] = useState<string>(last)

  useEffect(() => {
    if (!focus) return
    setView('day')
    setDay(focus.date)
    sectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    // Only react to a new click, not to every re-render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus?.nonce])

  const weekStarts = useMemo(() => {
    const seen = new Set<string>()
    for (const d of dates) seen.add(weekStartYmd(d))
    return [...seen].sort().reverse()
  }, [dates])

  if (dates.length === 0) {
    return (
      <section className="mt-6 overflow-hidden rounded-xl border border-emerald-200 bg-white shadow-sm">
        <div className="border-b border-emerald-100 px-4 py-3 sm:px-5">
          <h2 className="text-lg font-semibold text-gray-900">Daily ledger</h2>
        </div>
        <p className="px-4 py-4 text-sm text-gray-600 sm:px-5">
          No Cstore daily reports yet. The harvest agent reads them each morning and evening.
        </p>
      </section>
    )
  }

  const dayEff = dates.includes(day) ? day : last
  const rangeFrom = from <= to ? from : to
  const rangeTo = from <= to ? to : from
  const [winFrom, winTo] =
    view === 'day'
      ? [dayEff, dayEff]
      : view === 'week'
        ? [weekStartYmd(dayEff), weekEndYmd(dayEff)]
        : [rangeFrom, rangeTo]
  const rows = ledger.filter((r) => r.date >= winFrom && r.date <= winTo)
  const summary = summarizeLedger(ledger, grade, winFrom, winTo)

  const dayIdx = dates.indexOf(dayEff)
  const weekStart = weekStartYmd(dayEff)
  const stepWeek = (delta: number) => setDay(clampYmd(addCalendarDaysYmd(weekStart, delta * 7), first, last))

  const monthStart = `${last.slice(0, 7)}-01`
  const prevMonthEnd = addCalendarDaysYmd(monthStart, -1)
  const presets: Array<{ id: string; label: string; from: string; to: string }> = [
    { id: 'last7', label: 'Last 7 days', from: clampYmd(addCalendarDaysYmd(last, -6), first, last), to: last },
    { id: 'month', label: 'This month', from: clampYmd(monthStart, first, last), to: last }
  ]
  if (prevMonthEnd >= first) {
    presets.push({
      id: 'prev',
      label: 'Last month',
      from: clampYmd(`${prevMonthEnd.slice(0, 7)}-01`, first, last),
      to: clampYmd(prevMonthEnd, first, last)
    })
  }
  presets.push({ id: 'all', label: 'All days', from: first, to: last })
  const activePreset = presets.find((p) => p.from === rangeFrom && p.to === rangeTo)?.id

  return (
    <section ref={sectionRef} className="mt-6 overflow-hidden rounded-xl border border-emerald-200 bg-white shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-emerald-100 px-4 py-3 sm:px-5">
        <div>
          <h2 className="text-lg font-semibold text-gray-900">Daily ledger</h2>
          <p className="text-xs text-gray-500">
            Opening, delivered, sold, and the next morning&apos;s tank reading, one line per day.
          </p>
        </div>
        <div className="flex gap-1.5" role="group" aria-label="Ledger view">
          {(['day', 'week', 'range'] as LedgerView[]).map((v) => (
            <button key={v} type="button" className={segButton(view === v)} onClick={() => setView(v)}>
              {v === 'day' ? 'Day' : v === 'week' ? 'Week' : 'Range'}
            </button>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 border-b border-gray-100 px-4 py-3 sm:px-5">
        <div className="flex gap-1.5" role="group" aria-label="Grade">
          {LEDGER_GRADES.map((g) => (
            <button key={g} type="button" className={segButton(grade === g)} onClick={() => setGrade(g)}>
              {LEDGER_GRADE_LABEL[g]}
            </button>
          ))}
        </div>
        <span className="w-2" />

        {view === 'day' ? (
          <>
            <button
              type="button"
              aria-label="Previous day"
              className={stepButton}
              disabled={dayIdx <= 0}
              onClick={() => setDay(dates[dayIdx - 1])}
            >
              ‹
            </button>
            <select
              aria-label="Day"
              className={selectClass}
              value={dayEff}
              onChange={(e) => setDay(e.target.value)}
            >
              {[...dates].reverse().map((d) => (
                <option key={d} value={d}>
                  {dayLabel(d)}
                </option>
              ))}
            </select>
            <button
              type="button"
              aria-label="Next day"
              className={stepButton}
              disabled={dayIdx >= dates.length - 1}
              onClick={() => setDay(dates[dayIdx + 1])}
            >
              ›
            </button>
          </>
        ) : null}

        {view === 'week' ? (
          <>
            <button
              type="button"
              aria-label="Previous week"
              className={stepButton}
              disabled={weekStart <= first}
              onClick={() => stepWeek(-1)}
            >
              ‹
            </button>
            <select
              aria-label="Week"
              className={selectClass}
              value={weekStart}
              onChange={(e) => setDay(clampYmd(e.target.value, first, last))}
            >
              {weekStarts.map((ws) => {
                const a = ws < first ? first : ws
                const b = weekEndYmd(ws) > last ? last : weekEndYmd(ws)
                return (
                  <option key={ws} value={ws}>
                    {a === b ? dayLabel(a) : `${monthDayLabel(a)} – ${monthDayLabel(b)}`}
                  </option>
                )
              })}
            </select>
            <button
              type="button"
              aria-label="Next week"
              className={stepButton}
              disabled={weekEndYmd(dayEff) >= last}
              onClick={() => stepWeek(1)}
            >
              ›
            </button>
            <span className="text-xs text-gray-500">Monday to Sunday</span>
          </>
        ) : null}

        {view === 'range' ? (
          <>
            <label className="flex items-center gap-1.5 text-sm text-gray-600">
              From
              <select className={selectClass} value={from} onChange={(e) => setFrom(e.target.value)}>
                {dates.map((d) => (
                  <option key={d} value={d}>
                    {dayLabel(d)}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-1.5 text-sm text-gray-600">
              to
              <select className={selectClass} value={to} onChange={(e) => setTo(e.target.value)}>
                {dates.map((d) => (
                  <option key={d} value={d}>
                    {dayLabel(d)}
                  </option>
                ))}
              </select>
            </label>
            <span className="flex flex-wrap gap-1.5 sm:ml-auto">
              {presets.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={segButton(activePreset === p.id)}
                  onClick={() => {
                    setFrom(p.from)
                    setTo(p.to)
                  }}
                >
                  {p.label}
                </button>
              ))}
            </span>
          </>
        ) : null}
      </div>

      {summary ? (
        <p className="px-4 pt-3 text-sm text-gray-700 sm:px-5">
          {summary.settledDays === 0
            ? "Today is still open. Its reading is taken tomorrow morning."
            : summary.checkDays === 0 && summary.missingDays === 0
            ? `All ${summary.settledDays} ${summary.settledDays === 1 ? 'day matches' : 'days match'} the tank.`
            : [
                summary.checkDays > 0
                  ? `${summary.checkDays} ${summary.checkDays === 1 ? 'day' : 'days'} to check`
                  : null,
                summary.missingDays > 0
                  ? `${summary.missingDays} ${summary.missingDays === 1 ? 'reading' : 'readings'} needed`
                  : null
              ]
                .filter(Boolean)
                .join(' · ')}
        </p>
      ) : null}

      {rows.length > 0 ? (
        <LedgerTable rows={rows} grade={grade} summary={summary} />
      ) : (
        <p className="px-4 py-4 text-sm text-gray-600 sm:px-5">No days in this range.</p>
      )}

      <p className="border-t border-gray-100 px-4 py-3 text-xs text-gray-500 sm:px-5">
        Opening is the previous morning&apos;s reading. Should be = Opening + Delivered − Sold. A day more than{' '}
        {LEDGER_LOOK_AT_L} L from its reading is flagged. A missing reading carries forward instead of resetting the
        book.
      </p>
    </section>
  )
}

function LedgerTable({
  rows,
  grade,
  summary
}: {
  rows: LedgerDay[]
  grade: LedgerGrade
  summary: ReturnType<typeof summarizeLedger>
}) {
  const litresOrDash = (n: number | null) => (n == null ? '—' : formatLitres(n))
  return (
    <div className="overflow-x-auto">
      <table className="min-w-full text-sm">
        <thead className="text-left text-xs font-semibold uppercase tracking-wide text-gray-500">
          <tr className="bg-gray-50">
            <th className="px-4 py-3">Day</th>
            <th className="px-4 py-3 text-right">Opening</th>
            <th className="px-4 py-3 text-right">+ Delivered</th>
            <th className="px-4 py-3 text-right">− Sold</th>
            <th className="px-4 py-3 text-right">= Should be</th>
            <th className="px-4 py-3 text-right">Reading</th>
            <th className="px-4 py-3">Difference</th>
          </tr>
        </thead>
        <tbody className="tabular-nums">
          {rows.map((day) => {
            const r: LedgerGradeRow = day[grade]
            return (
              <Fragment key={day.date}>
                <tr className="border-t border-gray-100">
                  <td className="whitespace-nowrap px-4 py-2.5 font-medium text-gray-900">
                    {dayLabel(day.date)}
                    {r.inProgress ? <span className="ml-1.5 text-xs font-normal text-gray-500">today</span> : null}
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono text-gray-700">
                    {litresOrDash(r.open)}
                    {r.openCarried ? <span className="ml-1 text-xs text-gray-400">(est.)</span> : null}
                    {r.openFrom ? (
                      <span className="ml-1 text-xs text-gray-400">(from {monthDayLabel(r.openFrom)})</span>
                    ) : null}
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono text-gray-900">
                    {r.delivered > 0 ? formatLitres(r.delivered) : <span className="text-gray-400">—</span>}
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono text-gray-700">
                    {r.missingReport ? (
                      <span className="text-gray-400">—</span>
                    ) : (
                      <>
                        {formatLitres(r.sold)}
                        {r.soldFromLog ? <span className="ml-1 text-xs text-gray-400">Sales Log</span> : null}
                      </>
                    )}
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono text-gray-700">
                    {r.missingReport ? <span className="text-gray-400">—</span> : litresOrDash(r.book)}
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono font-semibold text-gray-900">
                    {litresOrDash(r.reading)}
                  </td>
                  <td className="px-4 py-2.5">
                    <DifferenceCell row={r} />
                  </td>
                </tr>
                {r.status !== 'ok' ? (
                  <tr>
                    <td colSpan={7} className="px-4 pb-3">
                      <div className="flex items-start gap-3 rounded-lg bg-gray-50 px-3 py-2">
                        <span className="mt-1.5">
                          <StatusDot status={r.status} />
                        </span>
                        <div className="min-w-0 text-sm text-gray-700">
                          {r.message}{' '}
                          <span className="text-gray-500">{LEDGER_HINT[r.status]}</span>
                        </div>
                      </div>
                    </td>
                  </tr>
                ) : null}
              </Fragment>
            )
          })}
          {rows.length > 1 && summary ? (
            <tr className="border-t-2 border-gray-200 bg-gray-50/60 font-medium">
              <td className="px-4 py-3 text-gray-900">Total</td>
              <td className="px-4 py-3 text-right font-mono text-gray-900">{litresOrDash(summary.started)}</td>
              <td className="px-4 py-3 text-right font-mono text-gray-900">{formatLitres(summary.delivered)}</td>
              <td className="px-4 py-3 text-right font-mono text-gray-900">{formatLitres(summary.sold)}</td>
              <td className="px-4 py-3 text-right font-mono text-gray-900">{litresOrDash(summary.bookEnd)}</td>
              <td className="px-4 py-3 text-right font-mono text-gray-900">{litresOrDash(summary.tankEnd)}</td>
              <td className="px-4 py-3 text-xs font-normal text-gray-600">
                {Math.abs(summary.offBy) < 0.5 ? 'Same' : `${summary.offBy > 0 ? '+' : ''}${formatLitres(summary.offBy)} L`}{' '}
                on matching days ({summary.offByPercent.toFixed(2)}% of sold)
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
    </div>
  )
}

function DifferenceCell({ row }: { row: LedgerGradeRow }) {
  if (row.inProgress) {
    return (
      <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-sky-50 px-2.5 py-0.5 text-xs text-sky-800">
        <span aria-hidden className="inline-block h-2 w-2 rounded-full bg-sky-500" />
        Today, in progress
      </span>
    )
  }
  if (row.status !== 'ok') return <StatusChip status={row.status} />
  const v = row.variance ?? 0
  if (Math.abs(v) < 0.5) return <span className="font-mono text-emerald-800">Same</span>
  return (
    <span className="font-mono text-emerald-800">
      {v > 0 ? '+' : ''}
      {formatLitres(v)} L
    </span>
  )
}

function gapText(g: TankCheckGrade): { text: string; className: string } {
  if (g.status === 'pending') return { text: 'Stick not entered', className: 'text-amber-800' }
  if (g.diff === null) return { text: '', className: '' }
  if (Math.abs(g.diff) < 0.05) return { text: 'Same', className: 'text-emerald-800' }
  const text = `${g.diff > 0 ? '+' : ''}${formatLitres(g.diff)} L`
  return g.status === 'match'
    ? { text: `${text} (rounding)`, className: 'text-emerald-800' }
    : { text, className: 'text-red-700' }
}

function CstoreCheckSection({
  check,
  canManage,
  onSaved
}: {
  check: CstoreTankCheckPayload
  canManage: boolean
  onSaved: () => void
}) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const suggestion = check.suggestion

  const saveSuggestion = async () => {
    if (!suggestion) return
    setSaving(true)
    setError(null)
    try {
      const res = await fetch('/api/fuel-inventory/readings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: 'opening',
          date: suggestion.date,
          unleadedLitres: suggestion.unleaded,
          dieselLitres: suggestion.diesel,
          notes: `Cstore stick for ${suggestion.fromDate}`,
          // The stick is the end of the previous day, so this day's own sales and deliveries belong on top of it.
          confirmSameDay: true
        })
      })
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        throw new Error((body as { error?: string }).error || 'Could not save the opening reading.')
      }
      onSaved()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the opening reading.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="overflow-hidden border-t border-emerald-100">
      <div className="border-b border-emerald-100 px-4 py-3 sm:px-5">
        <h2 className="text-sm font-semibold text-gray-900">Cstore tank check</h2>
        <p className="mt-1 text-sm text-gray-600">
          Cstore&apos;s stick reading for each day against the tank reading saved here for the end of that day (the
          opening of the next morning). Cstore labels fuel &quot;gal&quot; but the figures are litres. A gap of{' '}
          {TANK_ROUNDING_LITRES} L or less is rounding.
        </p>
      </div>

      {suggestion ? (
        <div className="border-b border-emerald-100 bg-emerald-50/60 px-4 py-3 text-sm text-emerald-950 sm:px-5">
          <p>
            Cstore stick for {formatDateOnlyForDisplay(suggestion.fromDate)}: unleaded{' '}
            <span className="font-mono font-semibold">{formatLitres(suggestion.unleaded)} L</span>, diesel{' '}
            <span className="font-mono font-semibold">{formatLitres(suggestion.diesel)} L</span>.
            {suggestion.shiftCloseBook ? (
              <>
                {' '}
                Shift Close&apos;s own book for that night was{' '}
                <span className="font-mono">{formatLitres(suggestion.shiftCloseBook.unleaded)}</span> /{' '}
                <span className="font-mono">{formatLitres(suggestion.shiftCloseBook.diesel)}</span> L.
              </>
            ) : null}{' '}
            No tank reading is saved for the start of {formatDateOnlyForDisplay(suggestion.date)} yet.
          </p>
          {canManage ? (
            <div className="mt-2 flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={saving}
                onClick={() => void saveSuggestion()}
                className="min-h-[44px] rounded bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50 sm:min-h-0"
              >
                {saving ? 'Saving…' : `Use as opening for ${formatDateOnlyForDisplay(suggestion.date)}`}
              </button>
              {error ? <span className="text-red-700">{error}</span> : null}
            </div>
          ) : (
            <p className="mt-1 text-xs text-emerald-900">A manager can save this as the opening reading.</p>
          )}
        </div>
      ) : null}

      {check.days.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead className="bg-gray-50 text-left text-xs font-semibold uppercase tracking-wide text-gray-500">
              <tr>
                <th className="px-4 py-3">Day</th>
                <th className="px-4 py-3 text-right">Unleaded stick</th>
                <th className="px-4 py-3 text-right">Unleaded reading</th>
                <th className="px-4 py-3">Gap</th>
                <th className="px-4 py-3 text-right">Diesel stick</th>
                <th className="px-4 py-3 text-right">Diesel reading</th>
                <th className="px-4 py-3">Gap</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 tabular-nums">
              {check.days.map((day) => {
                const [u, d] = day.grades
                const uGap = gapText(u)
                const dGap = gapText(d)
                return (
                  <tr key={day.date}>
                    <td className="px-4 py-3 font-medium text-gray-900">{formatDateOnlyForDisplay(day.date)}</td>
                    <td className="px-4 py-3 text-right font-mono">
                      {u.cstoreStick !== null ? formatLitres(u.cstoreStick) : '—'}
                    </td>
                    <td className="px-4 py-3 text-right font-mono">{u.reading !== null ? formatLitres(u.reading) : '—'}</td>
                    <td className={`px-4 py-3 ${uGap.className}`}>{uGap.text}</td>
                    <td className="px-4 py-3 text-right font-mono">
                      {d.cstoreStick !== null ? formatLitres(d.cstoreStick) : '—'}
                    </td>
                    <td className="px-4 py-3 text-right font-mono">{d.reading !== null ? formatLitres(d.reading) : '—'}</td>
                    <td className={`px-4 py-3 ${dGap.className}`}>{dGap.text}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  )
}

function TankInventorySection({ data, onSaved }: { data: Payload; onSaved: () => void }) {
  const [open, setOpen] = useState(false)

  return (
    <section className="mt-6 overflow-hidden rounded-xl border border-emerald-200 bg-white shadow-sm">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className={`flex min-h-[44px] w-full items-center justify-between gap-3 px-4 py-3 text-left sm:px-5 ${
          open ? 'border-b border-emerald-100' : ''
        }`}
      >
        <h2 className="text-lg font-semibold text-gray-900">Tank inventory</h2>
        <span className="inline-flex items-center gap-2 text-xs font-medium text-gray-500">
          {open ? 'Hide' : 'Show'}
          <span
            aria-hidden
            className={`inline-block h-1.5 w-1.5 border-b-2 border-r-2 border-gray-500 ${
              open ? '-translate-y-px rotate-[225deg]' : 'translate-y-px rotate-45'
            }`}
          />
        </span>
      </button>
      {open ? (
        <div className="p-4 sm:p-5">
          <p className="text-sm text-gray-600">
            This is where openings and dip corrections are saved. An opening is the start of that
            date: earlier shift sales and fuel invoices stay behind it, and same-day invoices add
            while same-day shift sales subtract. A stick taken after those sales (last night’s close)
            belongs on the next morning, and that morning is filled in from the Cstore stick the same
            way the ledger is. Fuel invoices show these levels for reference while you pay.
          </p>
          {!data.book ? (
            <p className="mt-3 text-sm text-amber-800">
              No opening reading yet. Set one from this morning’s dip (or last night’s close).
            </p>
          ) : null}
          <TankReadingControls hasOpening={data.book != null} onSaved={onSaved} />
          {data.recentReadings.length > 0 ? <RecentReadings rows={data.recentReadings} /> : null}
        </div>
      ) : null}
    </section>
  )
}

function RecentReadings({ rows }: { rows: Payload['recentReadings'] }) {
  return (
    <div className="mt-5 overflow-x-auto">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500">Recent readings</h3>
      <table className="mt-2 min-w-full text-sm">
        <thead className="text-left text-xs font-semibold uppercase tracking-wide text-gray-500">
          <tr>
            <th className="py-2 pr-3">Date</th>
            <th className="py-2 pr-3">Kind</th>
            <th className="py-2 pr-3">Unleaded</th>
            <th className="py-2 pr-3">Diesel</th>
            <th className="py-2 pr-3">Notes</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100">
          {rows.map((row) => (
            <tr key={row.id}>
              <td className="py-2 pr-3 text-gray-800">{formatDateOnlyForDisplay(row.date)}</td>
              <td className="py-2 pr-3 capitalize text-gray-800">{row.kind}</td>
              <td className="py-2 pr-3 font-mono text-gray-900">
                {formatLitres(row.unleadedLitres)}
                {row.kind === 'dip' ? (
                  <span className="ml-1 text-xs text-gray-500">({formatLitres(row.unleadedDelta)})</span>
                ) : null}
              </td>
              <td className="py-2 pr-3 font-mono text-gray-900">
                {formatLitres(row.dieselLitres)}
                {row.kind === 'dip' ? (
                  <span className="ml-1 text-xs text-gray-500">({formatLitres(row.dieselDelta)})</span>
                ) : null}
              </td>
              <td className="py-2 pr-3 text-gray-600">{row.notes || '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function OnHandCard({
  title,
  accent,
  onHand,
  usable,
  reserve,
  cover,
  busyCover,
  strip
}: {
  title: string
  accent: string
  onHand: number
  usable: number
  reserve: number
  cover: DaysOfCover
  busyCover: DaysOfCover
  strip: { opening: number; delivered: number; sold: number; adjust: number }
}) {
  return (
    <div className={`rounded-xl border p-5 shadow-sm ${accent}`}>
      <h2 className="text-sm font-semibold uppercase tracking-wide text-gray-600">{title}</h2>
      <div className="mt-2 font-mono text-3xl font-bold text-gray-900">{formatLitres(onHand)} L</div>
      <div className="mt-1 text-sm text-gray-700">
        Usable {formatLitres(usable)} L
        <span className="text-gray-500"> (empty at {formatLitres(reserve)} L)</span>
      </div>
      <div className="mt-3 text-sm text-gray-800">Typical cover: {coverLabel(cover)}</div>
      <div className="text-sm text-gray-600">Busy-day cover: {coverLabel(busyCover)}</div>
      <dl className="mt-4 grid grid-cols-4 gap-2 border-t border-black/5 pt-3">
        <StripCell label="Opening" value={formatLitres(strip.opening)} />
        <StripCell
          label="+ Delivered"
          value={strip.delivered > 0 ? formatLitres(strip.delivered) : 'none'}
          muted={strip.delivered <= 0}
        />
        <StripCell label="− Sold" value={formatLitres(strip.sold)} muted={strip.sold <= 0} />
        <StripCell label="= Running" value={formatLitres(onHand)} />
      </dl>
      {Math.abs(strip.adjust) >= 1 ? (
        <p className="mt-2 text-xs text-gray-500">
          Includes a dip correction of {strip.adjust > 0 ? '+' : ''}
          {formatLitres(strip.adjust)} L.
        </p>
      ) : null}
    </div>
  )
}

function StripCell({ label, value, muted }: { label: string; value: string; muted?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] leading-4 text-gray-500">{label}</dt>
      <dd className={`font-mono text-sm font-semibold ${muted ? 'text-gray-400' : 'text-gray-900'}`}>{value}</dd>
    </div>
  )
}

function HorizonTable({ horizons }: { horizons: FuelHorizon[] }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white shadow-sm">
      <table className="min-w-full text-sm">
        <thead className="bg-gray-50 text-left text-xs font-semibold uppercase tracking-wide text-gray-500">
          <tr>
            <th className="px-4 py-3">Horizon</th>
            <th className="px-4 py-3">Unleaded typical</th>
            <th className="px-4 py-3">Unleaded busy</th>
            <th className="px-4 py-3">Diesel typical</th>
            <th className="px-4 py-3">Diesel busy</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100">
          {horizons.map((row) => (
            <tr key={row.id}>
              <td className="px-4 py-3">
                <div className="font-medium text-gray-900">{row.label}</div>
                <div className="text-xs text-gray-500">Through {row.throughDate}</div>
              </td>
              <HorizonCell result={row.typical.unleaded} />
              <HorizonCell result={row.busy.unleaded} />
              <HorizonCell result={row.typical.diesel} />
              <HorizonCell result={row.busy.diesel} />
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function HorizonCell({
  result
}: {
  result: FuelHorizon['typical']['unleaded']
}) {
  return (
    <td className={`px-4 py-3 ${enoughClass(result.enough)}`}>
      <div className="font-medium">{result.enough ? 'Enough' : `Short ${formatLitres(result.shortBy)} L`}</div>
      <div className="text-xs text-gray-500">
        Need {formatLitres(result.demand)} L · usable after {formatLitres(result.projectedUsable)} L
      </div>
    </td>
  )
}

function WeekdayTable({ rows, today }: { rows: WeekdayAverages[]; today: number }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white shadow-sm">
      <table className="min-w-full text-sm">
        <thead className="bg-gray-50 text-left text-xs font-semibold uppercase tracking-wide text-gray-500">
          <tr>
            <th className="px-4 py-3">Weekday</th>
            <th className="px-4 py-3">Samples</th>
            <th className="px-4 py-3">Typical unleaded</th>
            <th className="px-4 py-3">Busy unleaded</th>
            <th className="px-4 py-3">Typical diesel</th>
            <th className="px-4 py-3">Busy diesel</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100">
          {rows.map((row) => (
            <tr key={row.weekday} className={row.weekday === today ? 'bg-emerald-50/60' : ''}>
              <td className="px-4 py-3 font-medium text-gray-900">
                {row.weekdayName}
                {row.weekday === today ? ' (today)' : ''}
              </td>
              <td className="px-4 py-3 text-gray-600">{row.samples}</td>
              <td className="px-4 py-3 font-mono">{formatLitres(row.typical.unleaded)}</td>
              <td className="px-4 py-3 font-mono">{formatLitres(row.busy.unleaded)}</td>
              <td className="px-4 py-3 font-mono">{formatLitres(row.typical.diesel)}</td>
              <td className="px-4 py-3 font-mono">{formatLitres(row.busy.diesel)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="px-4 py-3 text-xs text-gray-500">
        Closed days (no fuel sold) are skipped. Averages exclude today. {businessTodayYmd()} is highlighted
        when it matches a row.
      </p>
    </div>
  )
}
