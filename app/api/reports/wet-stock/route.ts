import { NextRequest, NextResponse } from 'next/server'
import {
  assertWetStockField,
  assertWetStockValue,
  clearWetStockCell,
  defaultWetStockMonth,
  loadWetStockMonth,
  saveWetStockCell,
  saveWetStockComment
} from '@/lib/wet-stock-data'
import { WET_STOCK_FROM, type WetProduct } from '@/lib/wet-stock'

export const dynamic = 'force-dynamic'

function readMonth(yearRaw: unknown, monthRaw: unknown): { year: number; month: number } | { error: string } {
  const year = Number(yearRaw)
  const month = Number(monthRaw)
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
    return { error: 'Choose a month.' }
  }
  if (year < WET_STOCK_FROM.year || (year === WET_STOCK_FROM.year && month < WET_STOCK_FROM.month)) {
    return { error: 'Wet stock in Shift Close starts in November 2026. Earlier months stay in the Rubis file.' }
  }
  return { year, month }
}

function readProduct(value: unknown): WetProduct | null {
  return value === 'gasoline' || value === 'diesel' ? value : null
}

export async function GET(request: NextRequest) {
  try {
    const url = new URL(request.url)
    const yearRaw = url.searchParams.get('year')
    const monthRaw = url.searchParams.get('month')
    const chosen =
      yearRaw && monthRaw
        ? readMonth(yearRaw, monthRaw)
        : await defaultWetStockMonth()
    if ('error' in chosen) return NextResponse.json({ error: chosen.error }, { status: 400 })
    const view = await loadWetStockMonth(chosen.year, chosen.month)
    return NextResponse.json(view)
  } catch (error) {
    console.error('wet stock report', error)
    return NextResponse.json({ error: 'Could not load wet stock.' }, { status: 500 })
  }
}

export async function PUT(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      action?: unknown
      year?: unknown
      month?: unknown
      product?: unknown
      day?: unknown
      field?: unknown
      value?: unknown
      comment?: unknown
    }
    const chosen = readMonth(body.year, body.month)
    if ('error' in chosen) return NextResponse.json({ error: chosen.error }, { status: 400 })

    if (body.action === 'note') {
      const comment = typeof body.comment === 'string' ? body.comment.trim() : ''
      if (comment.length > 2000) return NextResponse.json({ error: 'Keep the comment under 2,000 characters.' }, { status: 400 })
      await saveWetStockComment(chosen.year, chosen.month, comment)
      return NextResponse.json(await loadWetStockMonth(chosen.year, chosen.month))
    }

    const product = readProduct(body.product)
    const day = Number(body.day)
    if (!product || !Number.isInteger(day) || day < 1 || day > 31) {
      return NextResponse.json({ error: 'Choose a day and a product.' }, { status: 400 })
    }

    if (body.action === 'clear') {
      const field = body.field == null || body.field === '' ? undefined : assertWetStockField(String(body.field))
      await clearWetStockCell({ ...chosen, product, day, field })
      return NextResponse.json(await loadWetStockMonth(chosen.year, chosen.month))
    }

    if (body.action === 'set') {
      const field = assertWetStockField(String(body.field ?? ''))
      const value = assertWetStockValue(field, day, body.value == null ? null : Number(body.value))
      await saveWetStockCell({ ...chosen, product, day, field, value })
      return NextResponse.json(await loadWetStockMonth(chosen.year, chosen.month))
    }

    return NextResponse.json({ error: 'Unknown change.' }, { status: 400 })
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    if (message && !message.includes('prisma') && message.length < 180) {
      return NextResponse.json({ error: message }, { status: 400 })
    }
    console.error('wet stock edit', error)
    return NextResponse.json({ error: 'Could not save the change.' }, { status: 500 })
  }
}
