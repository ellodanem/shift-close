import { NextRequest, NextResponse } from 'next/server'
import { harvestAgentSecretOk } from '@/lib/harvest-agent'
import { saveSalesBatch } from '@/lib/shop-stock-data'
import { isYmd } from '@/lib/datetime-policy'

export const dynamic = 'force-dynamic'

const MAX_BYTES = 8 * 1024 * 1024

/**
 * POST /api/harvest-agent/import/shop-stock-sales
 * Daily Item Sales Summary Excel. { businessDate, fileBase64, fileName }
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
    const fileBase64 = typeof body.fileBase64 === 'string' ? body.fileBase64 : ''
    if (!fileBase64) {
      return NextResponse.json({ error: 'Send the Item Sales Summary file.' }, { status: 400 })
    }
    const buffer = Buffer.from(fileBase64, 'base64')
    if (buffer.length === 0 || buffer.length > MAX_BYTES) {
      return NextResponse.json({ error: 'The file must be under 8 MB.' }, { status: 400 })
    }
    const batch = await saveSalesBatch({
      buffer,
      fileName: typeof body.fileName === 'string' ? body.fileName : 'Item Sales Summary.xlsx',
      expectDate: businessDate
    })
    return NextResponse.json({ saved: true, ...batch })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not save the Item Sales Summary.'
    return NextResponse.json({ error: message }, { status: 400 })
  }
}
