import { NextRequest, NextResponse } from 'next/server'
import { closeCountSession, saveCountLines, startCountSession } from '@/lib/shop-stock-data'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      action?: unknown
      countDate?: unknown
      snapshotId?: unknown
      sessionId?: unknown
      lines?: unknown
    }
    if (body.action === 'start') {
      const session = await startCountSession(
        String(body.countDate || ''),
        typeof body.snapshotId === 'string' ? body.snapshotId : undefined
      )
      return NextResponse.json(session)
    }
    if (body.action === 'save') {
      const sessionId = String(body.sessionId || '')
      const lines = Array.isArray(body.lines) ? body.lines : []
      const updates = lines.map((line) => {
        const row = line as { itemKey?: unknown; countedCount?: unknown }
        const counted =
          row.countedCount == null || row.countedCount === ''
            ? null
            : Number(row.countedCount)
        return { itemKey: String(row.itemKey || ''), countedCount: counted != null && Number.isFinite(counted) ? counted : null }
      })
      return NextResponse.json(await saveCountLines(sessionId, updates))
    }
    if (body.action === 'close') {
      return NextResponse.json(await closeCountSession(String(body.sessionId || '')))
    }
    return NextResponse.json({ error: 'Choose start, save, or close.' }, { status: 400 })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Could not update the count.'
    return NextResponse.json({ error: message }, { status: 400 })
  }
}
