/**
 * Gas → Reports → Sales Log. One row per day: Regular, Plus, Super, and Diesel volume.
 * Cstore labels the column "Volume" and the unit "gal"; the figures are litres.
 */

export type SalesLogDay = {
  date: string
  regularLitres: number
  plusLitres: number
  superLitres: number
  dieselLitres: number
}

export type SalesLogParseResult =
  | { ok: true; days: SalesLogDay[] }
  | { ok: false; message: string }

function cleanCell(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim()
}

function rowCells(rowHtml: string): string[] {
  return [...rowHtml.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((match) => cleanCell(match[1]))
}

function volume(value: string): number | null {
  const n = Number(value.replace(/[$,\s]/g, ''))
  if (!Number.isFinite(n) || n < 0) return null
  return Math.round(n * 1000) / 1000
}

function ymdFromUs(value: string): string | null {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value.trim())
  if (!m) return null
  const month = Number(m[1])
  const day = Number(m[2])
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  return `${m[3]}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/** Unleaded is Regular + Plus + Super, the same rollup as the daily report. */
export function salesLogUnleaded(day: Pick<SalesLogDay, 'regularLitres' | 'plusLitres' | 'superLitres'>): number {
  return Math.round((day.regularLitres + day.plusLitres + day.superLitres) * 1000) / 1000
}

export function parseCstoreSalesLogHtml(html: string): SalesLogParseResult {
  if (!/sales\s+log/i.test(html) || !/volume/i.test(html)) {
    return { ok: false, message: 'Page does not look like the Cstore Sales Log' }
  }

  const days: SalesLogDay[] = []
  const seen = new Set<string>()
  for (const match of html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = rowCells(match[1])
    const date = ymdFromUs(cells[0] || '')
    if (!date || seen.has(date)) continue
    // Date, weekday, then Volume/Amount/Price for Regular, Plus, Super, Diesel.
    if (cells.length < 12) continue
    const regular = volume(cells[2] || '')
    const plus = volume(cells[5] || '')
    const superGrade = volume(cells[8] || '')
    const diesel = volume(cells[11] || '')
    if (regular == null || plus == null || superGrade == null || diesel == null) continue
    seen.add(date)
    days.push({
      date,
      regularLitres: regular,
      plusLitres: plus,
      superLitres: superGrade,
      dieselLitres: diesel
    })
  }

  days.sort((a, b) => (a.date < b.date ? -1 : 1))
  return { ok: true, days }
}
