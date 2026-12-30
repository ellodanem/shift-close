import { NextRequest, NextResponse } from 'next/server'
import {
  compareSavedSnapshots,
  listShopStockHome,
  loadCountSession,
  loadSnapshot,
  runStockCheck
} from '@/lib/shop-stock-data'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  try {
    const url = new URL(request.url)
    const snapshotId = url.searchParams.get('snapshot')
    const fromId = url.searchParams.get('from')
    const toId = url.searchParams.get('to')
    const countId = url.searchParams.get('count')
    const checkFrom = url.searchParams.get('checkFrom')
    const checkTo = url.searchParams.get('checkTo')

    if (snapshotId) {
      const snapshot = await loadSnapshot(snapshotId)
      if (!snapshot) return NextResponse.json({ error: 'That saved count was not found.' }, { status: 404 })
      return NextResponse.json(snapshot)
    }
    if (fromId && toId) {
      return NextResponse.json(await compareSavedSnapshots(fromId, toId))
    }
    if (countId) {
      const session = await loadCountSession(countId)
      if (!session) return NextResponse.json({ error: 'That count was not found.' }, { status: 404 })
      return NextResponse.json(session)
    }
    if (checkFrom && checkTo) {
      return NextResponse.json(await runStockCheck(checkFrom, checkTo))
    }
    return NextResponse.json(await listShopStockHome())
  } catch (error) {
    console.error('shop stock GET', error)
    const message = error instanceof Error ? error.message : 'Could not load shop stock.'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
