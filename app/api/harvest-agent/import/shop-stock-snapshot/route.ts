import { NextRequest, NextResponse } from 'next/server'
import { harvestAgentSecretOk } from '@/lib/harvest-agent'
import { harvestSnapshotExists, saveInventorySnapshotRows } from '@/lib/shop-stock-data'
import { isYmd } from '@/lib/datetime-policy'

export const dynamic = 'force-dynamic'

/**
 * POST /api/harvest-agent/import/shop-stock-snapshot
 * Nightly Cstore Item inventory. { businessDate, rows, skipIfPresent }
 */
export async function POST(request: NextRequest) {
  if (!harvestAgentSecretOk(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const body = await request.json().catch(() => ({}))
    const businessDate = typeof body.businessDate === 'string' ? body.businessDate.trim() : ''
    if (!isYmd(businessDate)) {
      return NextResponse.json({ error: 'Send the business date as YYYY-MM-DD.' }, { status: 400 })
    }
    if (body.skipIfPresent && (await harvestSnapshotExists(businessDate))) {
      return NextResponse.json({
        saved: false,
        skipped: true,
        businessDate,
        message: `A harvest snapshot for ${businessDate} is already saved.`
      })
    }
    if (!Array.isArray(body.rows)) {
      return NextResponse.json({ error: 'Send the Item inventory rows.' }, { status: 400 })
    }
    const snapshot = await saveInventorySnapshotRows({
      rows: body.rows,
      businessDate,
      kind: 'harvest',
      fileName: typeof body.fileName === 'string' ? body.fileName : 'Cstore Item inventory'
    })
    return NextResponse.json({ saved: true, skipped: false, ...snapshot })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not save the Item inventory snapshot.'
    return NextResponse.json({ error: message }, { status: 400 })
  }
}
