import { NextRequest, NextResponse } from 'next/server'
import { saveSalesBatch } from '@/lib/shop-stock-data'

export const dynamic = 'force-dynamic'

const MAX_BYTES = 8 * 1024 * 1024

export async function POST(request: NextRequest) {
  try {
    const form = await request.formData()
    const file = form.get('file')
    if (!(file instanceof File)) {
      return NextResponse.json({ error: 'Choose the Item Sales Summary Excel file.' }, { status: 400 })
    }
    if (file.size === 0 || file.size > MAX_BYTES) {
      return NextResponse.json({ error: 'The file must be under 8 MB.' }, { status: 400 })
    }
    const batch = await saveSalesBatch({
      buffer: Buffer.from(await file.arrayBuffer()),
      fileName: file.name
    })
    return NextResponse.json(batch)
  } catch (error) {
    console.error('shop stock sales', error)
    const message = error instanceof Error ? error.message : 'Could not save that Item Sales Summary.'
    return NextResponse.json({ error: message }, { status: 400 })
  }
}
