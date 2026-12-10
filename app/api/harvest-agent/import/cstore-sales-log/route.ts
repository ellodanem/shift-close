import { NextRequest, NextResponse } from 'next/server'
import { harvestAgentSecretOk } from '@/lib/harvest-agent'
import { parseSalesLogImport, saveCstoreSalesLogDays } from '@/lib/cstore-sales-log'
import type { SalesLogDay } from '@/lib/parse-cstore-sales-log'

export const dynamic = 'force-dynamic'

/**
 * POST /api/harvest-agent/import/cstore-sales-log
 * Litres from Gas → Reports → Sales Log. Does not write a daily report.
 *
 * { html } — the report page. Or { days: [{ date, regularLitres, plusLitres, superLitres, dieselLitres }] }.
 * Sending a date again replaces that day. Other days are left alone.
 */
export async function POST(request: NextRequest) {
  if (!harvestAgentSecretOk(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const body = await request.json().catch(() => ({}))
    let days: SalesLogDay[]
    if (typeof body.html === 'string') {
      const parsed = parseSalesLogImport(body.html)
      if (!parsed.ok) {
        return NextResponse.json({ error: 'not_a_sales_log', message: parsed.message }, { status: 422 })
      }
      days = parsed.days
    } else if (Array.isArray(body.days)) {
      days = body.days
        .filter((row: unknown) => row && typeof row === 'object')
        .map((row: Record<string, unknown>) => ({
          date: typeof row.date === 'string' ? row.date.trim() : '',
          regularLitres: Number(row.regularLitres) || 0,
          plusLitres: Number(row.plusLitres) || 0,
          superLitres: Number(row.superLitres) || 0,
          dieselLitres: Number(row.dieselLitres) || 0
        }))
    } else {
      return NextResponse.json({ error: 'Send the Sales Log page or a days list' }, { status: 400 })
    }

    const saved = await saveCstoreSalesLogDays(days, typeof body.source === 'string' ? body.source : 'agent')
    return NextResponse.json({
      saved: true,
      count: saved.length,
      days: saved.map((day) => ({
        date: day.date,
        unleadedLitres: day.unleadedLitres,
        dieselLitres: day.dieselLitres
      }))
    })
  } catch (error) {
    console.error('Cstore sales log import error:', error)
    return NextResponse.json({ error: 'Failed to save the Sales Log' }, { status: 500 })
  }
}
