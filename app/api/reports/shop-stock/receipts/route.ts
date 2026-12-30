import { NextRequest, NextResponse } from 'next/server'
import { deleteReceipt, saveReceipt } from '@/lib/shop-stock-data'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
    const quantity = Number(body.quantity)
    const unitCost = body.unitCost == null || body.unitCost === '' ? null : Number(body.unitCost)
    const row = await saveReceipt({
      receivedOn: String(body.receivedOn || ''),
      vendor: typeof body.vendor === 'string' ? body.vendor : '',
      invoiceNumber: typeof body.invoiceNumber === 'string' ? body.invoiceNumber : '',
      scanCode: typeof body.scanCode === 'string' ? body.scanCode : '',
      itemName: typeof body.itemName === 'string' ? body.itemName : '',
      quantity,
      unitCost
    })
    return NextResponse.json(row)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not save that receipt line.'
    return NextResponse.json({ error: message }, { status: 400 })
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const id = new URL(request.url).searchParams.get('id')
    if (!id) return NextResponse.json({ error: 'Choose the receipt line to remove.' }, { status: 400 })
    await deleteReceipt(id)
    return NextResponse.json({ ok: true })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not remove that receipt line.'
    return NextResponse.json({ error: message }, { status: 400 })
  }
}
