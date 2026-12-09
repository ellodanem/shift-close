import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import JSZip from 'jszip'
import { buildWetMonth, positiveReading, wetStockSendBlock, wetStockSendNote, type WetSourceDay } from '../lib/wet-stock'
import { buildWetStockWorkbook, fillWetStockMonthSheet, setWetStockCell } from '../lib/wet-stock-workbook'

function source(partial: Partial<WetSourceDay> & { date: string }): WetSourceDay {
  return {
    delivery: 0,
    sales: 0,
    physical: null,
    cstoreOpening: null,
    hasReport: true,
    ...partial
  }
}

describe('wet stock month', () => {
  it('treats a zero stick as not entered', () => {
    assert.equal(positiveReading(0), null)
    assert.equal(positiveReading(8167), 8167)
  })

  it('carries the book when a stick is missing, and the next reading absorbs both days', () => {
    const month = buildWetMonth({
      product: 'diesel',
      year: 2026,
      month: 11,
      dayCount: 2,
      sources: [
        source({ date: '2026-11-01', sales: 10, cstoreOpening: 100 }),
        source({ date: '2026-11-02', sales: 5, physical: 80 })
      ],
      edits: {}
    })
    assert.equal(month.days[0].book, 90)
    assert.equal(month.days[0].physical, null)
    assert.equal(month.days[0].variance, null)
    assert.equal(month.days[1].openCarried, true)
    assert.equal(month.days[1].open, 90)
    assert.equal(month.days[1].variance, -5)
    assert.equal(month.summary.variance, -5)
    assert.equal(month.summary.missingDays.join(','), '1')
  })

  it('uses an edited stick and keeps the month variance', () => {
    const month = buildWetMonth({
      product: 'diesel',
      year: 2026,
      month: 11,
      dayCount: 2,
      sources: [
        source({ date: '2026-11-01', sales: 10, cstoreOpening: 100 }),
        source({ date: '2026-11-02', sales: 5, physical: 80 })
      ],
      edits: { 1: { physical: 88 } }
    })
    assert.equal(month.days[0].variance, -2)
    assert.equal(month.days[1].open, 88)
    assert.equal(month.days[1].variance, -3)
    assert.equal(month.summary.variance, -5)
    assert.equal(month.summary.missingDays.length, 0)
  })

  it('asks for the Rubis comment when a product is over 0.50%', () => {
    const over = { sales: 1000, delivered: 0, variance: 20, pct: 0.02, pass: false, missingDays: [], noReportDays: [], missingOpening: false }
    const inside = { sales: 1000, delivered: 0, variance: 1, pct: 0.001, pass: true, missingDays: [], noReportDays: [], missingOpening: false }
    const blocked = wetStockSendBlock({
      monthLabel: 'November 2026',
      dayCount: 30,
      daysInFullMonth: 30,
      gasoline: over,
      diesel: inside,
      comment: '  '
    })
    assert.match(blocked ?? '', /Gasoline is over 0.50%/)
    const ready = wetStockSendBlock({
      monthLabel: 'November 2026',
      dayCount: 30,
      daysInFullMonth: 30,
      gasoline: over,
      diesel: inside,
      comment: 'Delivery on the 5th was logged the next day.'
    })
    assert.equal(ready, null)
  })

  it('sends a month that is still open or missing a stick', () => {
    const ok = { sales: 1, delivered: 0, variance: 0, pct: 0, pass: true, missingDays: [], noReportDays: [], missingOpening: false }
    const openMonth = {
      monthLabel: 'December 2026',
      dayCount: 9,
      daysInFullMonth: 31,
      gasoline: ok,
      diesel: ok,
      comment: ''
    }
    assert.equal(wetStockSendBlock(openMonth), null)
    assert.match(wetStockSendNote(openMonth) ?? '', /still open/)
    const missing = {
      monthLabel: 'November 2026',
      dayCount: 30,
      daysInFullMonth: 30,
      gasoline: { ...ok, missingDays: [16, 30] },
      diesel: { ...ok, missingDays: [16] },
      comment: ''
    }
    assert.equal(wetStockSendBlock(missing), null)
    assert.match(wetStockSendNote(missing) ?? '', /gasoline 16, 30/)
  })
})

describe('wet stock workbook', () => {
  it('writes input cells and leaves formulas, January, and the chart in place', async () => {
    const blank = '<c r="H6" s="32"/>'
    const written = setWetStockCell(`<row>${blank}</row>`, 'H6', 8167)
    assert.equal(written, '<row><c r="H6" s="32"><v>8167</v></c></row>')
    const cleared = setWetStockCell('<row><c r="H6" s="32"><v>0</v></c></row>', 'H6', null)
    assert.equal(cleared, '<row><c r="H6" s="32"/></row>')

    const month = buildWetMonth({
      product: 'diesel',
      year: 2026,
      month: 11,
      dayCount: 1,
      sources: [source({ date: '2026-11-01', sales: 959.8, cstoreOpening: 9130, physical: 8167 })],
      edits: {}
    })
    const sample = fillWetStockMonthSheet(
      '<sheet><c r="D6" s="32"><v>1</v></c><c r="E6" s="32"/><c r="F6" s="35"/><c r="G6" s="6"><f>D6+E6-F6</f><v>0</v></c><c r="H6" s="32"><v>0</v></c></sheet>',
      month.days
    )
    assert.match(sample, /<c r="D6" s="32"><v>9130<\/v><\/c>/)
    assert.match(sample, /<c r="F6" s="35"><v>959\.8<\/v><\/c>/)
    assert.match(sample, /<c r="H6" s="32"><v>8167<\/v><\/c>/)
    assert.match(sample, /<f>D6\+E6-F6<\/f>/)

    const buffer = await buildWetStockWorkbook('diesel', [
      { month: 11, days: month.days, comment: 'Delivery on the 5th was logged the next day.' }
    ])
    assert.equal(buffer.subarray(0, 2).toString('utf8'), 'PK')
    const zip = await JSZip.loadAsync(buffer)
    assert.ok(zip.file('xl/charts/chart1.xml'), 'chart survived')
    const workbook = await zip.file('xl/workbook.xml')!.async('string')
    assert.match(workbook, /fullCalcOnLoad="1"/)
    const rels = await zip.file('xl/_rels/workbook.xml.rels')!.async('string')
    const november = workbook.match(/<sheet name="November"[^>]*r:id="(rId\d+)"/)
    assert.ok(november)
    const target = rels.match(new RegExp(`Id="${november[1]}"[^>]*Target="([^"]+)"`))
    assert.ok(target)
    const sheet = await zip.file(`xl/${target[1]}`)!.async('string')
    assert.match(sheet, /<c r="H6"[^>]*><v>8167<\/v><\/c>/)
    assert.match(sheet, /<c r="G6"[^>]*><f>D6\+E6-F6<\/f>/)
    const january = workbook.match(/<sheet name="January"[^>]*r:id="(rId\d+)"/)
    assert.ok(january)
    const januaryTarget = rels.match(new RegExp(`Id="${january[1]}"[^>]*Target="([^"]+)"`))
    assert.ok(januaryTarget)
    const januarySheet = await zip.file(`xl/${januaryTarget[1]}`)!.async('string')
    assert.match(januarySheet, /<c r="D6"[^>]*><v>13108<\/v><\/c>/)
    const recapId = workbook.match(/<sheet name="Recap"[^>]*r:id="(rId\d+)"/)
    assert.ok(recapId)
    const recapTarget = rels.match(new RegExp(`Id="${recapId[1]}"[^>]*Target="([^"]+)"`))
    assert.ok(recapTarget)
    const recap = await zip.file(`xl/${recapTarget[1]}`)!.async('string')
    assert.match(recap, /<c r="H20"[^>]*t="inlineStr"><is><t>Delivery on the 5th was logged the next day.<\/t><\/is><\/c>/)
    assert.match(recap, /<c r="H10" s="59"\/>/)
  })
})
