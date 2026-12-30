const test = require('node:test')
const assert = require('node:assert/strict')
const {
  addDays,
  parseEntryTitleDate,
  parseSavedBannerDate,
  planSaves,
  shouldCopyPos,
  canContinueAfterMiss,
  editPath
} = require('./cstoreDaySave')

test('shouldCopyPos fills an empty box from a POS badge and never overwrites a typed value', () => {
  assert.equal(shouldCopyPos(0, 4254.85), true)
  assert.equal(shouldCopyPos(null, 4254.85), true)
  assert.equal(shouldCopyPos(4254.85, 4254.85), false)
  assert.equal(shouldCopyPos(2195.31, 2484.29), false)
  assert.equal(shouldCopyPos(0, 0), false)
  assert.equal(shouldCopyPos(0, null), false)
})

test('editPath opens the entry form for a saved day by date', () => {
  assert.equal(
    editPath('2026-11-16'),
    '/EmagineNETCOSM/Content/Daily/DailyReportGetData.aspx?inReportDate=11/16/2026'
  )
})

test('addDays crosses month and year boundaries', () => {
  assert.equal(addDays('2026-11-01', -1), '2026-10-31')
  assert.equal(addDays('2027-01-01', -1), '2026-12-31')
  assert.equal(addDays('nope', -1), '')
})

test('parseEntryTitleDate reads the day Cstore opened', () => {
  assert.equal(parseEntryTitleDate('Enter daily report for Monday 11/9/2026'), '2026-11-09')
  assert.equal(parseEntryTitleDate('xx Enter daily report for Friday 12/25/2026 xx'), '2026-12-25')
  assert.equal(parseEntryTitleDate('Daily reports'), null)
})

test('parseSavedBannerDate reads the saved confirmation', () => {
  assert.equal(parseSavedBannerDate('Daily Report for 11/9/2026 has been saved successful'), '2026-11-09')
  assert.equal(parseSavedBannerDate('Daily Report for 11/9/2026 could not be saved'), null)
})

const base = { today: '2026-11-10', max: 3 }

test('planSaves never plans today or later', () => {
  const r = planSaves({
    ...base,
    windowDates: ['2026-11-10', '2026-11-09'],
    unsavedDates: ['2026-11-10'],
    savedDates: ['2026-11-09'],
    eligibleDates: ['2026-11-10']
  })
  assert.deepEqual(r.toSave, [])
})

test('planSaves: the 9th becomes eligible on the 10th', () => {
  const r = planSaves({
    ...base,
    windowDates: ['2026-11-09', '2026-11-08'],
    unsavedDates: ['2026-11-09'],
    savedDates: ['2026-11-08'],
    eligibleDates: ['2026-11-09']
  })
  assert.deepEqual(r.toSave, ['2026-11-09'])
  const sameDay = planSaves({ ...base, today: '2026-11-09', windowDates: ['2026-11-09', '2026-11-08'], unsavedDates: ['2026-11-09'], savedDates: ['2026-11-08'], eligibleDates: ['2026-11-09'] })
  assert.deepEqual(sameDay.toSave, [])
})

test('planSaves skips days that are not in the eligible window', () => {
  const r = planSaves({
    ...base,
    windowDates: ['2026-11-09', '2026-11-08'],
    unsavedDates: ['2026-11-09'],
    savedDates: ['2026-11-08'],
    eligibleDates: []
  })
  assert.deepEqual(r.toSave, [])
  assert.match(r.skipped[0].reason, /save window/)
})

test('planSaves goes oldest first and chains consecutive days', () => {
  const r = planSaves({
    ...base,
    windowDates: ['2026-11-09', '2026-11-08', '2026-11-07', '2026-11-06'],
    unsavedDates: ['2026-11-09', '2026-11-08', '2026-11-07'],
    savedDates: ['2026-11-06'],
    eligibleDates: ['2026-11-09', '2026-11-08', '2026-11-07']
  })
  assert.deepEqual(r.toSave, ['2026-11-07', '2026-11-08', '2026-11-09'])
})

test('planSaves leaves no gap: an unfinished earlier day blocks later days', () => {
  const r = planSaves({
    ...base,
    windowDates: ['2026-11-09', '2026-11-08', '2026-11-07'],
    unsavedDates: ['2026-11-09', '2026-11-08'],
    savedDates: ['2026-11-07'],
    eligibleDates: ['2026-11-09']
  })
  assert.deepEqual(r.toSave, [])
  assert.equal(r.skipped.length, 2)
})

test('planSaves still plans a later day when an earlier hole is not the day before', () => {
  const r = planSaves({
    today: '2026-12-30',
    max: 3,
    windowDates: ['2026-12-29', '2026-12-28', '2026-12-27', '2026-12-26', '2026-12-25', '2026-12-24'],
    unsavedDates: ['2026-12-25', '2026-12-28', '2026-12-29'],
    savedDates: ['2026-12-24', '2026-12-26', '2026-12-27'],
    eligibleDates: ['2026-12-25', '2026-12-28', '2026-12-29']
  })
  assert.deepEqual(r.toSave, ['2026-12-25', '2026-12-28', '2026-12-29'])
})

test('canContinueAfterMiss lets a later day run after a closed or already-started day', () => {
  assert.equal(canContinueAfterMiss({ ok: true, saved: false, stop: false }), true)
  assert.equal(canContinueAfterMiss({ ok: true, saved: true, stop: false }), true)
  assert.equal(canContinueAfterMiss({ ok: false, saved: false, stop: true }), false)
  assert.equal(canContinueAfterMiss({ ok: true, saved: false, stop: true }), false)
})

test('planSaves caps the number of days per run', () => {
  const r = planSaves({
    ...base,
    max: 2,
    windowDates: ['2026-11-09', '2026-11-08', '2026-11-07', '2026-11-06'],
    unsavedDates: ['2026-11-09', '2026-11-08', '2026-11-07'],
    savedDates: ['2026-11-06'],
    eligibleDates: ['2026-11-09', '2026-11-08', '2026-11-07']
  })
  assert.deepEqual(r.toSave, ['2026-11-07', '2026-11-08'])
})
