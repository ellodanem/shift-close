/**
 * Rubis wet stock month. Litres.
 *
 * One row per day: opening, invoice deliveries, metered sales, book, physical stick, variance.
 * Book = opening + deliveries − sales. Variance = physical − book.
 * The running percent is cumulative variance ÷ cumulative sales. Rubis accepts 0.50%.
 *
 * A stick of 0 was not entered. It stays blank. The next day opens from the book, so a missed
 * reading does not reset the tank to zero. The workbook leaves that cell blank too. Rubis's own
 * formula treats a blank as zero. Send is still allowed; the page says which days are blank.
 */

export const WET_STOCK_THRESHOLD = 0.005
export const WET_STOCK_LOOK_AT_L = 100
/** First month Cstore daily reports are in Shift Close. Earlier months stay as Rubis already has them. */
export const WET_STOCK_FROM = { year: 2026, month: 11 }

export const WET_STOCK_PRODUCTS = ['gasoline', 'diesel'] as const
export type WetProduct = (typeof WET_STOCK_PRODUCTS)[number]

/** The filenames Rubis already receives. The diesel name has two spaces before Westline. */
export const WET_STOCK_ATTACHMENT: Record<WetProduct, string> = {
  gasoline: 'Wet Stock GASOLINE - Westline-Total Auto.xlsx',
  diesel: 'Wet Stock DIESEL -  Westline - Total Auto.xlsx'
}

export const WET_STOCK_FIELDS = ['delivery', 'sales', 'physical', 'opening'] as const
export type WetField = (typeof WET_STOCK_FIELDS)[number]

export const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December'
] as const

export function daysInMonth(year: number, month: number): number {
  return new Date(year, month, 0).getDate()
}

export function monthLabel(year: number, month: number): string {
  return `${MONTH_NAMES[month - 1]} ${year}`
}

export function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

export function ymd(year: number, month: number, day: number): string {
  return `${year}-${pad2(month)}-${pad2(day)}`
}

/** How many days of this month to show. A month still in progress stops at today. */
export function visibleDayCount(year: number, month: number, todayYmd: string): number {
  const dim = daysInMonth(year, month)
  const start = ymd(year, month, 1)
  if (start > todayYmd) return 0
  const prefix = `${year}-${pad2(month)}`
  if (!todayYmd.startsWith(prefix)) return dim
  return Math.min(dim, Number(todayYmd.slice(8, 10)))
}

/** A reading of 0 or blank was not taken. */
export function positiveReading(n: number | null | undefined): number | null {
  if (n == null || !Number.isFinite(n) || n <= 0) return null
  return n
}

export type WetSourceDay = {
  date: string
  delivery: number | null
  sales: number | null
  /** Cstore stick, or the next morning's saved reading when Cstore's stick is 0. */
  physical: number | null
  /** Cstore's opening. Used on day 1. */
  cstoreOpening: number | null
  hasReport: boolean
}

export type WetCellEdits = {
  delivery?: number | null
  sales?: number | null
  physical?: number | null
  opening?: number | null
}

export type WetDay = {
  day: number
  date: string
  open: number | null
  openCarried: boolean
  delivery: number
  sales: number
  book: number | null
  physical: number | null
  variance: number | null
  cumVariance: number
  cumSales: number
  cumPct: number | null
  missingReading: boolean
  noReport: boolean
  look: boolean
  edited: { delivery: boolean; sales: boolean; physical: boolean; opening: boolean }
  sourceDelivery: number
  sourceSales: number
  sourcePhysical: number | null
  sourceOpening: number | null
}

export type WetSummary = {
  sales: number
  delivered: number
  variance: number
  pct: number | null
  pass: boolean
  missingDays: number[]
  noReportDays: number[]
  missingOpening: boolean
}

export type WetProductMonth = {
  product: WetProduct
  days: WetDay[]
  summary: WetSummary
}

export type WetStockMonthOption = { year: number; month: number; label: string }

export type WetStockView = {
  year: number
  month: number
  label: string
  today: string
  dayCount: number
  daysInFullMonth: number
  complete: boolean
  comment: string
  months: WetStockMonthOption[]
  gasoline: WetProductMonth
  diesel: WetProductMonth
  sendBlock: string | null
  /** Missing days or sticks. Shown on the page. It does not stop Send. */
  sendNote: string | null
}

export function formatLitres(n: number, digits = 0): string {
  return n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })
}

export function formatSignedLitres(n: number): string {
  const r = Math.round(n)
  return `${r > 0 ? '+' : ''}${r.toLocaleString('en-US')}`
}

export function formatWetPct(p: number): string {
  const body = `${Math.abs(p * 100).toFixed(2)}%`
  return p > 0 ? `+${body}` : p < 0 ? `-${body}` : body
}

function finiteOrZero(n: number | null | undefined): number {
  return n != null && Number.isFinite(n) ? n : 0
}

export function buildWetMonth(options: {
  product: WetProduct
  year: number
  month: number
  dayCount: number
  sources: WetSourceDay[]
  edits: Record<number, WetCellEdits>
}): WetProductMonth {
  const byDate = new Map(options.sources.map((s) => [s.date, s]))
  const days: WetDay[] = []
  let prevReading: number | null = null
  let prevBook: number | null = null
  let cumVariance = 0
  let cumSales = 0

  for (let day = 1; day <= options.dayCount; day++) {
    const date = ymd(options.year, options.month, day)
    const src = byDate.get(date)
    const edit = options.edits[day] ?? {}
    const sourceDelivery = finiteOrZero(src?.delivery)
    const sourceSales = finiteOrZero(src?.sales)
    const sourcePhysical = positiveReading(src?.physical)
    const sourceOpening = positiveReading(src?.cstoreOpening)

    const delivery = edit.delivery !== undefined ? finiteOrZero(edit.delivery) : sourceDelivery
    const sales = edit.sales !== undefined ? finiteOrZero(edit.sales) : sourceSales
    const physical = edit.physical !== undefined ? positiveReading(edit.physical) : sourcePhysical

    let open: number | null
    let openCarried = false
    if (day === 1) {
      open = edit.opening !== undefined ? positiveReading(edit.opening) : sourceOpening
    } else if (prevReading != null) {
      open = prevReading
    } else if (prevBook != null) {
      open = prevBook
      openCarried = true
    } else {
      open = null
    }

    const book: number | null = open == null ? null : open + delivery - sales
    const variance = physical != null && book != null ? physical - book : null
    cumSales += sales
    if (variance != null) cumVariance += variance

    days.push({
      day,
      date,
      open,
      openCarried,
      delivery,
      sales,
      book,
      physical,
      variance,
      cumVariance,
      cumSales,
      cumPct: cumSales === 0 ? null : cumVariance / cumSales,
      missingReading: physical == null,
      noReport: !src?.hasReport,
      look: variance != null && Math.abs(variance) > WET_STOCK_LOOK_AT_L,
      edited: {
        delivery: edit.delivery !== undefined,
        sales: edit.sales !== undefined,
        physical: edit.physical !== undefined,
        opening: edit.opening !== undefined
      },
      sourceDelivery,
      sourceSales,
      sourcePhysical,
      sourceOpening
    })

    prevReading = physical
    prevBook = book
  }

  const last = days[days.length - 1]
  const pct = last && last.cumSales !== 0 ? last.cumVariance / last.cumSales : null
  const summary: WetSummary = {
    sales: last?.cumSales ?? 0,
    delivered: days.reduce((s, d) => s + d.delivery, 0),
    variance: last?.cumVariance ?? 0,
    pct,
    pass: pct != null && Math.abs(pct) <= WET_STOCK_THRESHOLD,
    missingDays: days.filter((d) => d.missingReading).map((d) => d.day),
    noReportDays: days.filter((d) => d.noReport).map((d) => d.day),
    missingOpening: days.length > 0 && days[0].open == null
  }

  return { product: options.product, days, summary }
}

type WetStockSendInput = {
  monthLabel: string
  dayCount: number
  daysInFullMonth: number
  gasoline: WetSummary
  diesel: WetSummary
  comment: string
}

/** The only thing that stops Send: Rubis requires a comment when a product is over 0.50%. */
export function wetStockSendBlock(options: WetStockSendInput): string | null {
  const over: string[] = []
  if (options.gasoline.pct != null && !options.gasoline.pass) over.push('Gasoline')
  if (options.diesel.pct != null && !options.diesel.pass) over.push('Diesel')
  if (over.length && !options.comment.trim()) {
    return `${over.join(' and ')} ${over.length === 1 ? 'is' : 'are'} over 0.50%. Add the comment Rubis requires.`
  }
  return null
}

/** What is still missing. Send goes out anyway. A blank stick is not written as zero. */
export function wetStockSendNote(options: WetStockSendInput): string | null {
  const parts: string[] = []
  if (options.dayCount < options.daysInFullMonth) parts.push(`${options.monthLabel} is still open.`)
  if (options.gasoline.noReportDays.length || options.diesel.noReportDays.length) {
    parts.push('At least one day has no Cstore report.')
  }
  if (options.gasoline.missingOpening || options.diesel.missingOpening) parts.push('Day 1 has no opening.')
  const sticks: string[] = []
  if (options.gasoline.missingDays.length) {
    sticks.push(`gasoline ${options.gasoline.missingDays.join(', ')}`)
  }
  if (options.diesel.missingDays.length) {
    sticks.push(`diesel ${options.diesel.missingDays.join(', ')}`)
  }
  if (sticks.length) parts.push(`Stick still blank: ${sticks.join('; ')}.`)
  if (!parts.length) return null
  return `${parts.join(' ')} Rubis counts a blank stick as zero.`
}

export function wetStockEmail(input: {
  label: string
  comment: string
  gasoline: WetSummary
  diesel: WetSummary
}): { subject: string; text: string; html: string } {
  const line = (name: string, summary: WetSummary) => {
    const pct = summary.pct == null ? '—' : formatWetPct(summary.pct)
    const mark = summary.pass ? 'YES' : 'NO'
    return `${name}: ${formatSignedLitres(summary.variance)} L (${pct}) — ${mark}`
  }
  const gasoline = line('Gasoline', input.gasoline)
  const diesel = line('Diesel', input.diesel)
  const comment = input.comment.trim()
  const subject = `Wet stock ${input.label} — Total Auto`
  const text = [subject, '', gasoline, diesel, '', comment || 'Both products are inside 0.50%.', '', 'Both workbooks are attached.'].join('\n')
  const commentHtml = comment
    ? comment.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\n/g, '<br>')
    : 'Both products are inside 0.50%.'
  const html = `<p>${subject}</p><p>${gasoline}<br>${diesel}</p><p>${commentHtml}</p><p>Both workbooks are attached.</p>`
  return { subject, text, html }
}
