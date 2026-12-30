import { NextRequest, NextResponse } from 'next/server'
import { harvestAgentSecretOk } from '@/lib/harvest-agent'
import { harvestSnapshotExists } from '@/lib/shop-stock-data'
import { isYmd } from '@/lib/datetime-policy'

export const dynamic = 'force-dynamic'

/**
 * GET /api/harvest-agent/shop-stock/status?date=YYYY-MM-DD
 * Whether a harvest Item inventory snapshot is already saved for that day.
 */
export async function GET(request: NextRequest) {
  if (!harvestAgentSecretOk(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const businessDate = new URL(request.url).searchParams.get('date') || ''
  if (!isYmd(businessDate)) {
    return NextResponse.json({ error: 'Send the business date as YYYY-MM-DD.' }, { status: 400 })
  }
  const harvestSnapshot = await harvestSnapshotExists(businessDate)
  return NextResponse.json({ businessDate, harvestSnapshot })
}
