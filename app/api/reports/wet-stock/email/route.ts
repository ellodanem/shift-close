import { NextRequest, NextResponse } from 'next/server'
import { sendMail } from '@/lib/email'
import { parseRecipientEmails } from '@/lib/eod-email'
import { WET_STOCK_FROM, wetStockEmail } from '@/lib/wet-stock'
import { loadWetStockMonth, saveWetStockComment } from '@/lib/wet-stock-data'
import { WET_STOCK_ATTACHMENT, buildWetStockWorkbook } from '@/lib/wet-stock-workbook'

export const dynamic = 'force-dynamic'

const MAX_RECIPIENTS = 10
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

/**
 * POST { year, month, recipients, comment }
 * Rebuilds both Rubis workbooks from Cstore plus saved corrections, then emails them.
 * Nothing is scheduled. The numbers are never taken from the browser.
 */
export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      year?: unknown
      month?: unknown
      recipients?: unknown
      comment?: unknown
    }
    const year = Number(body.year)
    const month = Number(body.month)
    if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
      return NextResponse.json({ error: 'Choose a month.' }, { status: 400 })
    }
    if (year < WET_STOCK_FROM.year || (year === WET_STOCK_FROM.year && month < WET_STOCK_FROM.month)) {
      return NextResponse.json({ error: 'Wet stock in Shift Close starts in November 2026.' }, { status: 400 })
    }

    const recipients = parseRecipientEmails(typeof body.recipients === 'string' ? body.recipients : '')
    if (recipients.length === 0) {
      return NextResponse.json({ error: 'Add at least one valid email address.' }, { status: 400 })
    }
    if (recipients.length > MAX_RECIPIENTS) {
      return NextResponse.json({ error: `Send to ${MAX_RECIPIENTS} addresses or fewer.` }, { status: 400 })
    }

    const comment = typeof body.comment === 'string' ? body.comment.trim() : ''
    if (comment.length > 2000) {
      return NextResponse.json({ error: 'Keep the comment under 2,000 characters.' }, { status: 400 })
    }
    await saveWetStockComment(year, month, comment)

    const views = []
    let cursorYear = WET_STOCK_FROM.year
    let cursorMonth = WET_STOCK_FROM.month
    while (cursorYear < year || (cursorYear === year && cursorMonth <= month)) {
      const view = await loadWetStockMonth(cursorYear, cursorMonth)
      if (view.sendBlock) {
        const prefix = view.year === year && view.month === month ? '' : `${view.label}: `
        return NextResponse.json({ error: `${prefix}${view.sendBlock}` }, { status: 400 })
      }
      views.push(view)
      cursorMonth += 1
      if (cursorMonth > 12) {
        cursorMonth = 1
        cursorYear += 1
      }
    }

    const selected = views[views.length - 1]
    const filled = views.map((view) => ({
      month: view.month,
      comment: view.comment,
      gasoline: view.gasoline.days,
      diesel: view.diesel.days
    }))
    const [gasoline, diesel] = await Promise.all([
      buildWetStockWorkbook(
        'gasoline',
        filled.map((month) => ({ month: month.month, days: month.gasoline, comment: month.comment }))
      ),
      buildWetStockWorkbook(
        'diesel',
        filled.map((month) => ({ month: month.month, days: month.diesel, comment: month.comment }))
      )
    ])
    const email = wetStockEmail({
      label: selected.label,
      comment: selected.comment,
      gasoline: selected.gasoline.summary,
      diesel: selected.diesel.summary
    })

    await sendMail({
      to: recipients.join(', '),
      subject: email.subject,
      html: email.html,
      text: email.text,
      attachments: [
        { filename: WET_STOCK_ATTACHMENT.gasoline, content: gasoline, contentType: XLSX },
        { filename: WET_STOCK_ATTACHMENT.diesel, content: diesel, contentType: XLSX }
      ]
    })

    return NextResponse.json({ success: true, sentTo: recipients, subject: email.subject })
  } catch (error) {
    console.error('wet stock email', error)
    const message = error instanceof Error ? error.message : ''
    return NextResponse.json(
      { error: message.startsWith('Email not configured') ? message : 'Could not send the email.' },
      { status: 500 }
    )
  }
}
