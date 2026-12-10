import { prisma } from '@/lib/prisma'
import { isYmd } from '@/lib/datetime-policy'
import {
  parseCstoreSalesLogHtml,
  salesLogUnleaded,
  type SalesLogDay
} from '@/lib/parse-cstore-sales-log'

export type SalesLogSnapshot = SalesLogDay & {
  unleadedLitres: number
  pulledAt: string
  source: string
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000
}

export function salesLogSnapshotsFromDays(
  days: SalesLogDay[],
  source = 'agent'
): Array<SalesLogDay & { source: string }> {
  return days
    .filter((day) => isYmd(day.date))
    .map((day) => ({
      date: day.date,
      regularLitres: round3(day.regularLitres),
      plusLitres: round3(day.plusLitres),
      superLitres: round3(day.superLitres),
      dieselLitres: round3(day.dieselLitres),
      source
    }))
}

/** Replace the stored Sales Log row for each date. Days not in the list are left as they are. */
export async function saveCstoreSalesLogDays(
  days: SalesLogDay[],
  source = 'agent'
): Promise<SalesLogSnapshot[]> {
  const rows = salesLogSnapshotsFromDays(days, source)
  const saved: SalesLogSnapshot[] = []
  for (const row of rows) {
    const written = await prisma.cstoreSalesLogDay.upsert({
      where: { date: row.date },
      create: row,
      update: {
        regularLitres: row.regularLitres,
        plusLitres: row.plusLitres,
        superLitres: row.superLitres,
        dieselLitres: row.dieselLitres,
        source: row.source,
        pulledAt: new Date()
      }
    })
    saved.push({
      date: written.date,
      regularLitres: written.regularLitres,
      plusLitres: written.plusLitres,
      superLitres: written.superLitres,
      dieselLitres: written.dieselLitres,
      unleadedLitres: salesLogUnleaded(written),
      pulledAt: written.pulledAt.toISOString(),
      source: written.source
    })
  }
  return saved
}

export async function loadCstoreSalesLog(dates: string[]): Promise<Map<string, SalesLogSnapshot>> {
  const out = new Map<string, SalesLogSnapshot>()
  if (dates.length === 0) return out
  try {
    const rows = await prisma.cstoreSalesLogDay.findMany({ where: { date: { in: dates } } })
    for (const row of rows) {
      out.set(row.date, {
        date: row.date,
        regularLitres: row.regularLitres,
        plusLitres: row.plusLitres,
        superLitres: row.superLitres,
        dieselLitres: row.dieselLitres,
        unleadedLitres: salesLogUnleaded(row),
        pulledAt: row.pulledAt.toISOString(),
        source: row.source
      })
    }
  } catch (error) {
    console.error('Cstore sales log unavailable (has the migration run?):', error)
  }
  return out
}

export function parseSalesLogImport(html: string): { ok: true; days: SalesLogDay[] } | { ok: false; message: string } {
  return parseCstoreSalesLogHtml(html)
}
