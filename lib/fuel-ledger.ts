/**
 * Daily fuel ledger. Pure functions, no database access. Litres throughout (Cstore labels fuel "gal" but the
 * figures are litres).
 *
 * One line per day per grade:
 *
 *   Opening   the previous morning's reading (the Cstore stick, or the reading saved here)
 *   Delivered what was logged as received that day
 *   Sold      litres through the pumps (Cstore daily report, or the Sales Log when that report is not saved yet)
 *   Should be Opening + Delivered - Sold
 *   Reading   the next morning's Veeder-Root reading (that is this day's close)
 *   Difference Reading - Should be
 *
 * Reconciled against Cstore's tank report for November 2026: Sold equals the Sales Log, Delivered equals the
 * Purchase Log, and the arithmetic holds on every row. What went wrong in practice was people-entered data:
 * a delivery not logged (or logged on the wrong day) and a morning reading not entered.
 *
 * Rules that fall out of that:
 *   - A day more than LEDGER_LOOK_AT_L from its reading needs a look.
 *   - A missing reading does not reset the book to zero. The next day starts from this day's Should be.
 *   - Consecutive days that need a look are read together. If they net to nothing, one delivery was logged on the
 *     wrong day. If they do not, a delivery was never logged.
 */
import { addCalendarDaysYmd } from '@/lib/datetime-policy'

/** A day this far from its reading needs a look. Normal days run within about 55 L on 7,000 to 10,000 L sold. */
export const LEDGER_LOOK_AT_L = 100

/** First day the ledger lists. Earlier days were never pulled into Shift Close. */
export const LEDGER_FROM = '2026-11-01'

export type LedgerGrade = 'unleaded' | 'diesel'
export const LEDGER_GRADES: LedgerGrade[] = ['unleaded', 'diesel']

export type LedgerStatus = 'ok' | 'check' | 'missing'

export const LEDGER_STATUS_LABEL: Record<LedgerStatus, string> = {
  ok: 'Matches',
  check: 'Check delivery',
  missing: 'Reading needed'
}

export type LedgerGradeInput = {
  /** Cstore's own opening for the day. 0 means Cstore had no reading to open from. */
  cstoreOpening: number | null
  /** Litres logged as delivered that day. */
  delivered: number | null
  /** Litres sold that day. */
  sold: number | null
  /** Cstore's stick for the end of the day. 0 or blank means not entered. */
  stick: number | null
  /** The reading saved here for the end of the day (the opening saved for the next morning). */
  savedReading: number | null
  /** True when this day has no Cstore report, so sold and delivered are unknown. */
  missingReport?: boolean
  /** Sold came from Gas → Reports → Sales Log because the daily report is not saved yet. */
  soldFromLog?: boolean
}

export type LedgerDayInput = {
  date: string
  unleaded: LedgerGradeInput
  diesel: LedgerGradeInput
}

export type LedgerGradeRow = {
  /** Null when there is no starting level to work from. */
  open: number | null
  /** True when the opening is the day before's Should be, because that day's reading was missing. */
  openCarried: boolean
  delivered: number
  sold: number
  book: number | null
  reading: number | null
  variance: number | null
  status: LedgerStatus
  /** What the tank gained, from the reading: Reading - Opening + Sold. Null without a reading and an opening. */
  seen: number | null
  /** Plain-English line for days that are not simply fine. Empty for days that match. */
  message: string
  /** Today: the day is still open, so there is no reading to compare with yet. Built by the page, not by buildLedger. */
  inProgress?: boolean
  /** Today only: the morning the opening reading is from, when it is older than today (this morning's was not entered). */
  openFrom?: string
  /** The Cstore report for this day has not come in. Sold and delivered are unknown, not zero. */
  missingReport?: boolean
  /** Sold is the Sales Log figure. The daily report, and usually the next morning's stick, are still out. */
  soldFromLog?: boolean
}

export type LedgerDay = {
  date: string
  unleaded: LedgerGradeRow
  diesel: LedgerGradeRow
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "2026-12-01" -> "Dec 1". */
export function monthDayLabel(ymd: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd)
  if (!m) return ymd
  return `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}`
}

function litres(n: number): string {
  return `${Math.round(n).toLocaleString('en-US')} L`
}

function signed(n: number): string {
  const r = Math.round(n)
  return `${r > 0 ? '+' : r < 0 ? '-' : ''}${Math.abs(r).toLocaleString('en-US')}`
}

function entered(n: number | null | undefined): n is number {
  return n != null && Number.isFinite(n) && n > 0
}

/** The reading for the end of the day: Cstore's stick, else the one saved here. */
export function readingFor(input: LedgerGradeInput): number | null {
  if (entered(input.stick)) return input.stick
  if (entered(input.savedReading)) return input.savedReading
  return null
}

function buildGrade(
  days: LedgerDayInput[],
  grade: LedgerGrade
): LedgerGradeRow[] {
  const rows: LedgerGradeRow[] = []
  let prevDate: string | null = null
  let prevReading: number | null = null
  let prevBook: number | null = null

  for (const day of days) {
    const input = day[grade]
    // A gap in the days (no report for the day before) breaks the chain.
    if (prevDate == null || addCalendarDaysYmd(prevDate, 1) !== day.date) {
      prevReading = null
      prevBook = null
    }

    let open: number | null = null
    let openCarried = false
    if (prevReading != null) {
      open = prevReading
    } else if (prevBook != null) {
      open = prevBook
      openCarried = true
    } else if (entered(input.cstoreOpening)) {
      open = input.cstoreOpening
    }

    const delivered = input.delivered != null && Number.isFinite(input.delivered) ? input.delivered : 0
    const sold = input.sold != null && Number.isFinite(input.sold) ? input.sold : 0
    const reading = readingFor(input)
    const book: number | null = open != null ? open + delivered - sold : null
    const variance: number | null = reading != null && book != null ? reading - book : null
    const seen: number | null = reading != null && open != null ? reading - open + sold : null

    const missingReport = input.missingReport === true
    let status: LedgerStatus = 'ok'
    if (missingReport || reading == null || open == null) status = 'missing'
    else if (variance != null && Math.abs(variance) > LEDGER_LOOK_AT_L) status = 'check'

    rows.push({
      open,
      openCarried,
      delivered,
      sold,
      book,
      reading,
      variance,
      status,
      seen,
      message: '',
      ...(missingReport ? { missingReport: true } : {}),
      ...(input.soldFromLog ? { soldFromLog: true } : {})
    })

    prevDate = day.date
    prevReading = reading
    prevBook = book
  }

  // Read consecutive "check" days together.
  let i = 0
  while (i < rows.length) {
    if (rows[i].status !== 'check') {
      i++
      continue
    }
    let j = i
    while (j + 1 < rows.length && rows[j + 1].status === 'check') j++
    const group = rows.slice(i, j + 1)
    const net = group.reduce((s, g) => s + (g.variance as number), 0)
    group.forEach((g) => {
      const logged = g.delivered > 0 ? litres(g.delivered) : 'no delivery'
      g.message = `The tank gained ${litres(g.seen as number)}, but ${logged} was logged.`
    })
    if (group.length > 1) {
      group[group.length - 1].message +=
        Math.abs(net) > LEDGER_LOOK_AT_L
          ? ` Over these ${group.length} days, ${litres(net)} was never logged.`
          : ` Over these ${group.length} days it nets to ${signed(net)} L, so a delivery was logged on the wrong day.`
    }
    i = j + 1
  }

  rows.forEach((r, idx) => {
    if (r.message) return
    if (r.missingReport) {
      r.message = "No Cstore report for this day, so the sales and the next morning's reading are not in yet."
      return
    }
    const date = days[idx].date
    const fromLog = days[idx][grade].soldFromLog === true
    if (r.open == null && r.reading != null) {
      r.message = 'There is no starting level for this day, so it cannot be checked.'
    } else if (r.reading == null && fromLog) {
      r.message = `Sold is from the Sales Log. The morning reading for ${monthDayLabel(addCalendarDaysYmd(date, 1))} has not been entered, so this day cannot be checked.`
    } else if (r.reading == null) {
      r.message = `The morning reading for ${monthDayLabel(addCalendarDaysYmd(date, 1))} has not been entered, so this day cannot be checked.`
    } else if (r.openCarried) {
      r.message = "Started from the day before's expected level, because that day's reading was missing."
    }
  })

  return rows
}

/** Ledger lines for consecutive days, oldest first. `days` must be sorted ascending by date. */
export function buildLedger(days: LedgerDayInput[]): LedgerDay[] {
  const unleaded = buildGrade(days, 'unleaded')
  const diesel = buildGrade(days, 'diesel')
  return days.map((d, i) => ({ date: d.date, unleaded: unleaded[i], diesel: diesel[i] }))
}

/* ------------------------------------------------------------------ */
/* Summaries                                                           */
/* ------------------------------------------------------------------ */

export type LedgerSummary = {
  days: number
  /** Days that are over and can be compared with a reading (today is left out). */
  settledDays: number
  started: number | null
  delivered: number
  sold: number
  /** Reading on the last day of the range, if it was entered. */
  tankEnd: number | null
  /** Should be on the last day of the range. */
  bookEnd: number | null
  /** Sum of the differences on days that match. Days to check are left out and counted separately. */
  offBy: number
  offByPercent: number
  checkDays: number
  missingDays: number
}

export function summarizeLedger(rows: LedgerDay[], grade: LedgerGrade, from: string, to: string): LedgerSummary | null {
  const slice = rows.filter((r) => r.date >= from && r.date <= to)
  if (slice.length === 0) return null
  const g = slice.map((r) => r[grade])
  const sold = g.reduce((s, r) => s + r.sold, 0)
  const offBy = g.filter((r) => r.status === 'ok' && r.variance != null).reduce((s, r) => s + (r.variance as number), 0)
  const last = g[g.length - 1]
  return {
    days: slice.length,
    settledDays: g.filter((r) => !r.inProgress).length,
    started: g[0].open,
    delivered: g.reduce((s, r) => s + r.delivered, 0),
    sold,
    tankEnd: last.reading,
    bookEnd: last.book,
    offBy,
    offByPercent: sold > 0 ? (Math.abs(offBy) / sold) * 100 : 0,
    checkDays: g.filter((r) => r.status === 'check').length,
    missingDays: g.filter((r) => r.status === 'missing').length
  }
}

export type TodayGradeFigures = { opening: number; delivered: number; sold: number; running: number }

/**
 * Today's line: this morning's opening, what has come in and gone out so far, and where the tank should be now.
 * There is no reading to compare with until tomorrow morning, so it is marked in progress.
 */
export function todayLedgerDay(
  date: string,
  figures: Record<LedgerGrade, TodayGradeFigures>,
  openingDate: string = date
): LedgerDay {
  const row = (f: TodayGradeFigures): LedgerGradeRow => ({
    open: f.opening,
    openCarried: false,
    delivered: f.delivered,
    sold: f.sold,
    book: f.running,
    reading: null,
    variance: null,
    status: 'ok',
    seen: null,
    message: '',
    inProgress: true,
    ...(openingDate < date ? { openFrom: openingDate } : {})
  })
  return { date, unleaded: row(figures.unleaded), diesel: row(figures.diesel) }
}

/** The worst status across both grades for a day. */
export function dayStatus(day: LedgerDay): LedgerStatus {
  const statuses = [day.unleaded.status, day.diesel.status]
  if (statuses.includes('check')) return 'check'
  if (statuses.includes('missing')) return 'missing'
  return 'ok'
}

/* ------------------------------------------------------------------ */
/* Needs attention                                                     */
/* ------------------------------------------------------------------ */

export type LedgerAttention = {
  date: string
  status: Exclude<LedgerStatus, 'ok'>
  title: string
  detail: string
}

const GRADE_LABEL: Record<LedgerGrade, string> = { unleaded: 'Unleaded', diesel: 'Diesel' }

/** One line per day that needs a person, newest first, for the last `days` days of the ledger. */
export function ledgerAttention(rows: LedgerDay[], lastDate: string, days = 7): LedgerAttention[] {
  const from = addCalendarDaysYmd(lastDate, -(days - 1))
  const out: LedgerAttention[] = []
  for (const day of rows) {
    if (day.date < from || day.date > lastDate) continue
    const checks = LEDGER_GRADES.filter((g) => day[g].status === 'check')
    const missing = LEDGER_GRADES.filter((g) => day[g].status === 'missing')
    if (checks.length > 0) {
      out.push({
        date: day.date,
        status: 'check',
        title: `${monthDayLabel(day.date)}: delivery not logged or on the wrong day`,
        detail:
          checks
            .map((g) => {
              const r = day[g]
              const logged = r.delivered > 0 ? `${litres(r.delivered)} logged` : 'none logged'
              return `${GRADE_LABEL[g]} gained about ${litres(r.seen as number)} (${logged})`
            })
            .join(', ') + '.'
      })
    } else if (missing.length > 0) {
      const noReport = missing.some((g) => day[g].missingReport)
      const fromLog = missing.some((g) => day[g].soldFromLog)
      out.push({
        date: day.date,
        status: 'missing',
        title: noReport
          ? `${monthDayLabel(day.date)}: no Cstore report`
          : `${monthDayLabel(day.date)}: morning reading not entered`,
        detail: noReport
          ? `Sales for ${monthDayLabel(day.date)} are not in the book yet.`
          : fromLog
            ? `Sold is in from the Sales Log. The reading for ${monthDayLabel(addCalendarDaysYmd(day.date, 1))} is still missing for ${missing
                .map((g) => GRADE_LABEL[g])
                .join(' and ')}.`
            : `The reading for ${monthDayLabel(addCalendarDaysYmd(day.date, 1))} is missing for ${missing
                .map((g) => GRADE_LABEL[g])
                .join(' and ')}.`
      })
    }
  }
  return out.sort((a, b) => (a.date < b.date ? 1 : -1))
}

/* ------------------------------------------------------------------ */
/* Baseline for the forecast                                           */
/* ------------------------------------------------------------------ */

export type LedgerBaseline = {
  /** The morning the reading opens (the day after `fromDate`). */
  date: string
  /** The day whose end-of-day reading this is. */
  fromDate: string
  unleaded: number
  diesel: number
}

/**
 * The newest end-of-day reading (both grades) that can open a morning on or before `asOfYmd`. The forecast starts
 * from it instead of from an older opening plus invoices, so a delivery that was never logged cannot throw it off.
 * Returns null when a reading saved here is already as new or newer: that one wins.
 */
export function latestLedgerBaseline(
  rows: LedgerDay[],
  latestSavedOpeningDate: string | null,
  asOfYmd: string
): LedgerBaseline | null {
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i]
    const next = addCalendarDaysYmd(r.date, 1)
    if (next > asOfYmd) continue
    const unleaded = r.unleaded.reading
    const diesel = r.diesel.reading
    if (unleaded == null || diesel == null) continue
    if (latestSavedOpeningDate != null && next <= latestSavedOpeningDate) return null
    return { date: next, fromDate: r.date, unleaded, diesel }
  }
  return null
}

/* ------------------------------------------------------------------ */
/* Weeks (Monday to Sunday, like End of Day)                           */
/* ------------------------------------------------------------------ */

function weekdayIndex(ymd: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd)
  if (!m) return 0
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12)).getUTCDay()
}

export function weekStartYmd(ymd: string): string {
  const offset = (weekdayIndex(ymd) + 6) % 7
  return addCalendarDaysYmd(ymd, -offset)
}

export function weekEndYmd(ymd: string): string {
  return addCalendarDaysYmd(weekStartYmd(ymd), 6)
}
