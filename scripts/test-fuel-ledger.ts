import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { addCalendarDaysYmd } from '../lib/datetime-policy'
import {
  buildLedger,
  dayStatus,
  latestLedgerBaseline,
  ledgerAttention,
  monthDayLabel,
  readingFor,
  summarizeLedger,
  todayLedgerDay,
  weekEndYmd,
  weekStartYmd,
  type LedgerDayInput
} from '../lib/fuel-ledger'

// Cstore's tank reports for Nov 1 to Dec 4 2026, as exported: [logged delivery, sold, next-morning reading].
// A reading of null was never entered (Cstore shows 0.000).
type Day = [number, number, number | null]

const GAS: Day[] = [
  [0, 3368.09, 11350], [0, 7573.349, 3763], [15138, 6567.266, 12346], [0, 7677.336, 4663], [1877, 7197.798, 12580],
  [15138, 9258.863, 22289], [0, 7547.091, 14729], [0, 3222.726, 11501], [0, 8599.844, 2873], [15138, 7207.995, 10832],
  [15138, 6831.189, 19151], [0, 7589.084, 11557], [15138, 9970.606, 16721], [0, 7661.12, 9054], [0, 3588.934, 5459],
  [15138, 8493.348, null], [0, 7564.953, 4517], [15138, 7485.229, 12172], [15138, 7215.492, 20110], [9092, 9286.778, 19911],
  [0, 8728.822, 11173], [0, 3974.118, 7197], [18934, 7283.645, 18831], [0, 7842.507, 10982], [15138, 7568.892, 18545],
  [0, 10005.481, 8526], [15138, 10151.518, 13511], [0, 8158.951, 5344], [0, 3605.548, 1685], [15138, 7848.271, null],
  [15138, 7707.341, 16493], [0, 7216.95, 9269], [0, 8044.617, 16284], [0, 9341.82, 6999]
]

const DIESEL: Day[] = [
  [0, 959.778, 8167], [0, 4219.589, 3927], [7592, 3637.837, 7906], [0, 3942.209, 3947], [3805, 4399.858, 7155],
  [11338, 4977.684, 9791], [0, 2563.132, 7218], [0, 1205.734, 6008], [0, 3940.946, 2050], [7592, 4569.713, 5096],
  [7592, 4503.929, 8209], [0, 4654.579, 3538], [7592, 4296.444, 6852], [0, 2482.94, 4360], [0, 1341.501, 3014],
  [7592, 4410.068, null], [0, 5092.195, 1089], [7592, 3339.292, 5380], [7592, 4914.91, 8072], [9092, 3710.468, 13427],
  [0, 3312.542, 10149], [0, 1233.761, 8914], [3796, 4368.907, 8347], [0, 3496.277, 4833], [7592, 3747.167, 8697],
  [0, 4272.274, 4407], [7592, 4859.402, 7153], [0, 3053.228, 4088], [0, 1407.311, 2673], [7592, 4082.996, null],
  [7592, 3811.831, 10010], [0, 4304.107, 5693], [0, 4868.856, 8440], [0, 4729.94, 3690]
]

function realInputs(): LedgerDayInput[] {
  return GAS.map((g, i) => {
    const d = DIESEL[i]
    const date = addCalendarDaysYmd('2026-11-01', i)
    return {
      date,
      unleaded: {
        cstoreOpening: i === 0 ? 14725 : 0,
        delivered: g[0],
        sold: g[1],
        stick: g[2],
        savedReading: null
      },
      diesel: {
        cstoreOpening: i === 0 ? 9130 : 0,
        delivered: d[0],
        sold: d[1],
        stick: d[2],
        savedReading: null
      }
    }
  })
}

const NOV_1 = '2026-11-01'
const at = (rows: ReturnType<typeof buildLedger>, ymd: string) => {
  const row = rows.find((r) => r.date === ymd)
  assert.ok(row, `no row for ${ymd}`)
  return row
}

describe('fuel ledger on the real Nov 1 to Dec 4 figures', () => {
  const ledger = buildLedger(realInputs())

  it('lists a row for every day', () => {
    assert.equal(ledger.length, 34)
    assert.equal(ledger[0].date, NOV_1)
    assert.equal(ledger[33].date, '2026-12-04')
  })

  it('matches on a normal day', () => {
    const r = at(ledger, '2026-11-02').unleaded
    assert.equal(r.status, 'ok')
    assert.ok(Math.abs((r.variance as number) - -13.651) < 0.001)
    assert.equal(r.message, '')
  })

  it('flags Nov 5 and Nov 6 for Regular as a delivery never logged', () => {
    const nov5 = at(ledger, '2026-11-05').unleaded
    const nov6 = at(ledger, '2026-11-06').unleaded
    assert.equal(nov5.status, 'check')
    assert.equal(nov6.status, 'check')
    assert.ok(nov5.message.includes('gained 15,115 L'))
    assert.ok(nov5.message.includes('1,877 L was logged'))
    assert.ok(nov6.message.includes('17,068 L was never logged'))
  })

  it('reads Nov 5 and Nov 6 for Diesel as a delivery on the wrong day', () => {
    const nov5 = at(ledger, '2026-11-05').diesel
    const nov6 = at(ledger, '2026-11-06').diesel
    assert.equal(nov5.status, 'check')
    assert.equal(nov6.status, 'check')
    assert.ok(nov6.message.includes('logged on the wrong day'))
    assert.ok(nov6.message.includes('+79 L'))
  })

  it('carries the book across a missing reading instead of resetting to zero', () => {
    const nov16 = at(ledger, '2026-11-16').unleaded
    const nov17 = at(ledger, '2026-11-17').unleaded
    assert.equal(nov16.status, 'missing')
    assert.equal(nov16.variance, null)
    assert.equal(nov17.openCarried, true)
    assert.ok(Math.abs((nov17.open as number) - (nov16.book as number)) < 1e-9)
    assert.equal(nov17.status, 'ok')
    assert.ok(Math.abs((nov17.variance as number) - -21.699) < 0.001)

    const dieselNov17 = at(ledger, '2026-11-17').diesel
    assert.equal(dieselNov17.status, 'ok')
    assert.ok(Math.abs((dieselNov17.variance as number) - -14.737) < 0.001)
  })

  it('asks for the Nov 30 reading by date and carries into Dec 1', () => {
    const nov30 = at(ledger, '2026-11-30').unleaded
    assert.equal(nov30.status, 'missing')
    assert.ok(nov30.message.includes('Dec 1'))
    const dec1 = at(ledger, '2026-12-01').unleaded
    assert.equal(dec1.openCarried, true)
    assert.equal(dec1.status, 'ok')
    assert.ok(Math.abs((dec1.variance as number) - 87.6) < 0.1)
    assert.equal(at(ledger, '2026-12-01').diesel.status, 'ok')
  })

  it('flags the Dec 3 delivery that was never logged', () => {
    const dec3 = at(ledger, '2026-12-03')
    assert.equal(dec3.unleaded.status, 'check')
    assert.equal(dec3.diesel.status, 'check')
    assert.ok(dec3.unleaded.message.includes('gained 15,060 L'))
    assert.ok(dec3.unleaded.message.includes('no delivery was logged'))
    assert.ok(dec3.diesel.message.includes('gained 7,616 L'))
    assert.equal(dayStatus(dec3), 'check')
  })

  it('sums the differences on matching days only', () => {
    const regular = summarizeLedger(ledger, 'unleaded', '2026-11-01', '2026-11-30')
    assert.ok(regular)
    assert.ok(Math.abs(regular.offBy - -164.088) < 0.001)
    assert.equal(regular.checkDays, 2)
    assert.equal(regular.missingDays, 2)
    assert.ok(Math.abs(regular.sold - 219074.844) < 0.001)
    assert.equal(regular.delivered, 196421)
    assert.equal(regular.started, 14725)
    assert.equal(regular.tankEnd, null)
  })

  it('lists what needs attention in the last 7 days, newest first', () => {
    const items = ledgerAttention(ledger, '2026-12-04', 7)
    assert.deepEqual(
      items.map((i) => [i.date, i.status]),
      [
        ['2026-12-03', 'check'],
        ['2026-11-30', 'missing']
      ]
    )
    assert.ok(items[0].detail.includes('Unleaded gained about 15,060 L (none logged)'))
    assert.ok(items[1].detail.includes('Dec 1'))
  })
})

describe('fuel ledger rules', () => {
  const day = (date: string, over: Partial<LedgerDayInput['unleaded']> = {}): LedgerDayInput => {
    const grade = { cstoreOpening: null, delivered: 0, sold: 1000, stick: null, savedReading: null, ...over }
    return { date, unleaded: grade, diesel: { ...grade } }
  }

  it('starts from Cstore opening on the first day', () => {
    const [r] = buildLedger([day('2026-12-01', { cstoreOpening: 5000, stick: 4000 })])
    assert.equal(r.unleaded.open, 5000)
    assert.equal(r.unleaded.book, 4000)
    assert.equal(r.unleaded.status, 'ok')
  })

  it('cannot check a first day with no opening', () => {
    const [r] = buildLedger([day('2026-12-01', { cstoreOpening: 0, stick: 4000 })])
    assert.equal(r.unleaded.open, null)
    assert.equal(r.unleaded.status, 'missing')
    assert.ok(r.unleaded.message.includes('no starting level'))
  })

  it('falls back to the reading saved here when Cstore has no stick', () => {
    assert.equal(readingFor({ cstoreOpening: 0, delivered: 0, sold: 0, stick: 0, savedReading: 4200 }), 4200)
    assert.equal(readingFor({ cstoreOpening: 0, delivered: 0, sold: 0, stick: 4100, savedReading: 4200 }), 4100)
    assert.equal(readingFor({ cstoreOpening: 0, delivered: 0, sold: 0, stick: 0, savedReading: null }), null)
  })

  it('breaks the chain when a day has no report', () => {
    const rows = buildLedger([
      day('2026-12-01', { cstoreOpening: 5000, stick: 4000 }),
      day('2026-12-03', { cstoreOpening: 0, stick: 3000 })
    ])
    assert.equal(rows[1].unleaded.open, null)
    assert.equal(rows[1].unleaded.status, 'missing')
  })

  it('keeps a day with no Cstore report in the book instead of skipping it', () => {
    const rows = buildLedger([
      day('2026-12-08', { cstoreOpening: 21022, sold: 8678, stick: 12333 }),
      day('2026-12-09', { sold: null, delivered: null, stick: null, savedReading: null, missingReport: true })
    ])
    assert.equal(rows[1].unleaded.open, 12333)
    assert.equal(rows[1].unleaded.missingReport, true)
    assert.equal(rows[1].unleaded.status, 'missing')
    assert.match(rows[1].unleaded.message, /No Cstore report/)
    const items = ledgerAttention(rows, '2026-12-09', 7)
    assert.equal(items[0].title, 'Dec 9: no Cstore report')
  })

  it('uses the Sales Log litres when the day report is missing and still asks for the reading', () => {
    const rows = buildLedger([
      day('2026-12-08', { cstoreOpening: 21022, sold: 8678.1, stick: 12333 }),
      day('2026-12-09', { sold: 7793.907, delivered: null, stick: null, savedReading: null, soldFromLog: true })
    ])
    assert.equal(rows[1].unleaded.open, 12333)
    assert.equal(rows[1].unleaded.sold, 7793.907)
    assert.equal(rows[1].unleaded.missingReport, undefined)
    assert.equal(rows[1].unleaded.soldFromLog, true)
    assert.equal(rows[1].unleaded.status, 'missing')
    assert.match(rows[1].unleaded.message, /Sales Log/)
    const items = ledgerAttention(rows, '2026-12-09', 7)
    assert.equal(items[0].title, 'Dec 9: morning reading not entered')
    assert.match(items[0].detail, /Sales Log/)
  })

  it('treats a gap of exactly the limit as matching and one litre over as a check', () => {
    const base = { cstoreOpening: 5000, delivered: 0, sold: 1000 }
    const exact = buildLedger([day('2026-12-01', { ...base, stick: 4100 })])[0].unleaded
    assert.equal(exact.status, 'ok')
    const over = buildLedger([day('2026-12-01', { ...base, stick: 4101 })])[0].unleaded
    assert.equal(over.status, 'check')
  })
})

describe('today line', () => {
  const today = todayLedgerDay('2026-12-07', {
    unleaded: { opening: 10221, delivered: 0, sold: 0, running: 10221 },
    diesel: { opening: 7573, delivered: 0, sold: 0, running: 7573 }
  })

  it('shows this morning\'s opening and is not compared with a reading', () => {
    assert.equal(today.unleaded.open, 10221)
    assert.equal(today.diesel.book, 7573)
    assert.equal(today.unleaded.reading, null)
    assert.equal(today.unleaded.inProgress, true)
    assert.equal(dayStatus(today), 'ok')
  })

  it('says where the opening is from when this morning\'s reading is missing', () => {
    assert.equal(today.unleaded.openFrom, undefined)
    const older = todayLedgerDay(
      '2026-12-07',
      {
        unleaded: { opening: 9000, delivered: 0, sold: 0, running: 9000 },
        diesel: { opening: 6000, delivered: 0, sold: 0, running: 6000 }
      },
      '2026-12-05'
    )
    assert.equal(older.unleaded.openFrom, '2026-12-05')
    assert.equal(older.diesel.openFrom, '2026-12-05')
  })

  it('counts in totals but not as a settled day', () => {
    const rows = [...buildLedger(realInputs()), today]
    const s = summarizeLedger(rows, 'unleaded', '2026-12-03', '2026-12-07')
    assert.ok(s)
    assert.equal(s.days, 3)
    assert.equal(s.settledDays, 2)
    assert.equal(s.checkDays, 1)
    assert.equal(s.missingDays, 0)
  })
})

describe('forecast baseline', () => {
  const ledger = buildLedger(realInputs())

  it('opens this morning from yesterday\'s reading', () => {
    const b = latestLedgerBaseline(ledger, null, '2026-12-05')
    assert.deepEqual(b, { date: '2026-12-05', fromDate: '2026-12-04', unleaded: 6999, diesel: 3690 })
  })

  it('skips the most recent days that have no reading', () => {
    const upTo30 = ledger.filter((r) => r.date <= '2026-11-30')
    const b = latestLedgerBaseline(upTo30, null, '2026-12-01')
    assert.equal(b?.fromDate, '2026-11-29')
    assert.equal(b?.date, '2026-11-30')
    assert.equal(b?.unleaded, 1685)
  })

  it('yields to a reading saved here that is as new or newer', () => {
    assert.equal(latestLedgerBaseline(ledger, '2026-12-05', '2026-12-05'), null)
    assert.equal(latestLedgerBaseline(ledger, '2026-12-08', '2026-12-05'), null)
  })

  it('uses the stick when the saved reading is older', () => {
    const b = latestLedgerBaseline(ledger, '2026-12-01', '2026-12-05')
    assert.equal(b?.date, '2026-12-05')
  })

  it('does not open a morning after the as-of date', () => {
    const b = latestLedgerBaseline(ledger, null, '2026-12-03')
    assert.equal(b?.date, '2026-12-03')
    assert.equal(b?.unleaded, 9269)
  })
})

describe('weeks', () => {
  it('run Monday to Sunday', () => {
    assert.equal(weekStartYmd('2026-11-01'), '2026-10-26')
    assert.equal(weekStartYmd('2026-11-02'), '2026-11-02')
    assert.equal(weekStartYmd('2026-12-05'), '2026-11-30')
    assert.equal(weekEndYmd('2026-12-05'), '2026-12-06')
    assert.equal(weekEndYmd('2026-11-08'), '2026-11-08')
  })

  it('formats month and day', () => {
    assert.equal(monthDayLabel('2026-12-01'), 'Dec 1')
    assert.equal(monthDayLabel('2026-11-30'), 'Nov 30')
  })
})
