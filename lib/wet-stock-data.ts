import { prisma } from '@/lib/prisma'
import { addCalendarDaysYmd, businessTodayYmd } from '@/lib/datetime-policy'
import {
  WET_STOCK_FROM,
  buildWetMonth,
  daysInMonth,
  monthLabel,
  pad2,
  visibleDayCount,
  wetStockSendBlock,
  wetStockSendNote,
  ymd,
  type WetCellEdits,
  type WetField,
  type WetProduct,
  type WetSourceDay,
  type WetStockMonthOption,
  type WetStockView
} from '@/lib/wet-stock'

export type { WetStockMonthOption, WetStockView }

function num(value: unknown): number | null {
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function grade(product: WetProduct): 'regular' | 'diesel' {
  return product === 'gasoline' ? 'regular' : 'diesel'
}

function tankSide(tank: unknown, product: WetProduct): { opening: number | null; purchase: number | null; stick: number | null } {
  const empty = { opening: null, purchase: null, stick: null }
  if (!tank || typeof tank !== 'object') return empty
  const side = (tank as Record<string, unknown>)[grade(product)]
  if (!side || typeof side !== 'object') return empty
  const pick = (key: string) => {
    const raw = (side as Record<string, unknown>)[key]
    const n = typeof raw === 'number' ? raw : Number(raw)
    return Number.isFinite(n) ? n : null
  }
  return { opening: pick('opening'), purchase: pick('purchase'), stick: pick('stick') }
}

export async function listWetStockMonths(today = businessTodayYmd()): Promise<WetStockMonthOption[]> {
  const from = ymd(WET_STOCK_FROM.year, WET_STOCK_FROM.month, 1)
  const reports = await prisma.cstoreDayReport.findMany({
    where: { date: { gte: from, lte: today } },
    select: { date: true },
    orderBy: { date: 'asc' }
  })
  const seen = new Set<string>()
  const months: WetStockMonthOption[] = []
  for (const report of reports) {
    const year = Number(report.date.slice(0, 4))
    const month = Number(report.date.slice(5, 7))
    const key = `${year}-${pad2(month)}`
    if (seen.has(key)) continue
    seen.add(key)
    months.push({ year, month, label: monthLabel(year, month) })
  }
  return months
}

function groupEdits(
  rows: Array<{ product: string; day: number; field: string; value: number | null }>
): Record<WetProduct, Record<number, WetCellEdits>> {
  const grouped: Record<WetProduct, Record<number, WetCellEdits>> = { gasoline: {}, diesel: {} }
  for (const row of rows) {
    if (row.product !== 'gasoline' && row.product !== 'diesel') continue
    if (row.field !== 'delivery' && row.field !== 'sales' && row.field !== 'physical' && row.field !== 'opening') continue
    const dayEdits = grouped[row.product][row.day] ?? {}
    dayEdits[row.field] = row.value
    grouped[row.product][row.day] = dayEdits
  }
  return grouped
}

export async function loadWetStockMonth(year: number, month: number, today = businessTodayYmd()): Promise<WetStockView> {
  const dim = daysInMonth(year, month)
  const dayCount = visibleDayCount(year, month, today)
  const start = ymd(year, month, 1)
  const end = ymd(year, month, dim)
  const nextMorning = addCalendarDaysYmd(end, 1)

  const [reports, readings, edits, note, months] = await Promise.all([
    prisma.cstoreDayReport.findMany({
      where: { date: { gte: start, lte: end } },
      orderBy: { date: 'asc' }
    }),
    prisma.fuelTankReading.findMany({
      where: { kind: 'opening', date: { gt: start, lte: nextMorning } },
      orderBy: [{ date: 'asc' }, { createdAt: 'desc' }]
    }),
    prisma.wetStockEdit.findMany({ where: { year, month } }),
    prisma.wetStockMonthNote.findUnique({ where: { year_month: { year, month } } }),
    listWetStockMonths(today)
  ])

  const latestReading = new Map<string, (typeof readings)[number]>()
  for (const reading of readings) {
    if (!latestReading.has(reading.date)) latestReading.set(reading.date, reading)
  }
  const reportByDate = new Map(reports.map((report) => [report.date, report]))
  const grouped = groupEdits(edits)

  function sources(product: WetProduct): WetSourceDay[] {
    const out: WetSourceDay[] = []
    for (let day = 1; day <= dayCount; day++) {
      const date = ymd(year, month, day)
      const report = reportByDate.get(date)
      const figures = tankSide(report?.tankJson, product)
      const saved = latestReading.get(addCalendarDaysYmd(date, 1))
      const savedLitres = saved ? (product === 'gasoline' ? saved.unleadedLitres : saved.dieselLitres) : null
      const stick = figures.stick
      out.push({
        date,
        delivery: figures.purchase,
        sales: num(product === 'gasoline' ? report?.regularLitres : report?.dieselLitres),
        physical: stick != null && stick > 0 ? stick : savedLitres,
        cstoreOpening: figures.opening,
        hasReport: Boolean(report)
      })
    }
    return out
  }

  const gasoline = buildWetMonth({ product: 'gasoline', year, month, dayCount, sources: sources('gasoline'), edits: grouped.gasoline })
  const diesel = buildWetMonth({ product: 'diesel', year, month, dayCount, sources: sources('diesel'), edits: grouped.diesel })
  const comment = note?.comment ?? ''
  const label = monthLabel(year, month)
  if (!months.some((option) => option.year === year && option.month === month)) {
    months.push({ year, month, label })
    months.sort((a, b) => a.year - b.year || a.month - b.month)
  }
  const complete = dayCount === dim && gasoline.summary.noReportDays.length === 0 && diesel.summary.noReportDays.length === 0

  return {
    year,
    month,
    label,
    today,
    dayCount,
    daysInFullMonth: dim,
    complete,
    comment,
    months,
    gasoline,
    diesel,
    sendBlock: wetStockSendBlock({
      monthLabel: label,
      dayCount,
      daysInFullMonth: dim,
      gasoline: gasoline.summary,
      diesel: diesel.summary,
      comment
    }),
    sendNote: wetStockSendNote({
      monthLabel: label,
      dayCount,
      daysInFullMonth: dim,
      gasoline: gasoline.summary,
      diesel: diesel.summary,
      comment
    })
  }
}

export async function defaultWetStockMonth(today = businessTodayYmd()): Promise<{ year: number; month: number }> {
  const months = await listWetStockMonths(today)
  const last = months[months.length - 1]
  if (!last) return { year: WET_STOCK_FROM.year, month: WET_STOCK_FROM.month }
  for (let i = months.length - 1; i >= 0; i--) {
    const option = months[i]
    const view = await loadWetStockMonth(option.year, option.month, today)
    if (view.complete) return option
  }
  return last
}

export function assertWetStockField(field: string): WetField {
  if (field === 'delivery' || field === 'sales' || field === 'physical' || field === 'opening') return field
  throw new Error('Choose deliveries, sales, the stick, or the opening.')
}

export function assertWetStockValue(field: WetField, day: number, value: number | null): number | null {
  if (field === 'opening' && day !== 1) throw new Error('Only the first day of the month has a typed opening.')
  if (value == null) {
    if (field === 'physical') return null
    throw new Error('Enter a number, or clear the correction.')
  }
  if (!Number.isFinite(value) || value < 0) throw new Error('Enter a number of litres.')
  if ((field === 'physical' || field === 'opening') && value <= 0) {
    throw new Error('A stick of 0 is a missing reading. Leave it blank.')
  }
  return value
}

export async function saveWetStockCell(input: {
  year: number
  month: number
  product: WetProduct
  day: number
  field: WetField
  value: number | null
}): Promise<void> {
  await prisma.wetStockEdit.upsert({
    where: {
      year_month_product_day_field: {
        year: input.year,
        month: input.month,
        product: input.product,
        day: input.day,
        field: input.field
      }
    },
    create: input,
    update: { value: input.value }
  })
}

export async function clearWetStockCell(input: {
  year: number
  month: number
  product: WetProduct
  day: number
  field?: WetField
}): Promise<void> {
  await prisma.wetStockEdit.deleteMany({
    where: {
      year: input.year,
      month: input.month,
      product: input.product,
      day: input.day,
      ...(input.field ? { field: input.field } : {})
    }
  })
}

export async function saveWetStockComment(year: number, month: number, comment: string): Promise<void> {
  await prisma.wetStockMonthNote.upsert({
    where: { year_month: { year, month } },
    create: { year, month, comment },
    update: { comment }
  })
}
