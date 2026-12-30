import { NextRequest, NextResponse } from 'next/server'
import { saveInventorySnapshot } from '@/lib/shop-stock-data'

export const dynamic = 'force-dynamic'

const MAX_BYTES = 8 * 1024 * 1024

export async function POST(request: NextRequest) {
  try {
    const form = await request.formData()
    const file = form.get('file')
    if (!(file instanceof File)) {
      return NextResponse.json({ error: 'Choose the Item inventory Excel file.' }, { status: 400 })
    }
    if (file.size === 0 || file.size > MAX_BYTES) {
      return NextResponse.json({ error: 'The file must be under 8 MB.' }, { status: 400 })
    }
    const dateField = form.get('businessDate')
    const snapshot = await saveInventorySnapshot({
      buffer: Buffer.from(await file.arrayBuffer()),
      fileName: file.name,
      businessDate: typeof dateField === 'string' ? dateField : undefined
    })
    return NextResponse.json(snapshot)
  } catch (error) {
    console.error('shop stock snapshot', error)
    const message = error instanceof Error ? error.message : 'Could not save that Item inventory file.'
    return NextResponse.json({ error: message }, { status: 400 })
  }
}
