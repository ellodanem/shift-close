import { NextRequest, NextResponse } from 'next/server'
import { harvestAgentSecretOk } from '@/lib/harvest-agent'
import { saveHarvestReceipts, type HarvestReceiptInvoice } from '@/lib/shop-stock-data'

export const dynamic = 'force-dynamic'

/**
 * POST /api/harvest-agent/import/shop-stock-receipts
 * Invoice item lines from Retail by Item. { invoices: [{ receivedOn, vendor, invoiceNumber, lines }] }
 */
export async function POST(request: NextRequest) {
  if (!harvestAgentSecretOk(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const body = await request.json().catch(() => ({}))
    if (!Array.isArray(body.invoices)) {
      return NextResponse.json({ error: 'Send the invoice item lines.' }, { status: 400 })
    }
    const invoices = body.invoices.filter((row: unknown) => row && typeof row === 'object') as HarvestReceiptInvoice[]
    const result = await saveHarvestReceipts(invoices)
    return NextResponse.json({ ok: true, ...result })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not save the invoice item lines.'
    return NextResponse.json({ error: message }, { status: 400 })
  }
}
