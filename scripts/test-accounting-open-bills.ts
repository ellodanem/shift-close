import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { invoiceOnOrBeforeAsOf, openBillInvoiceDateFilter } from '../lib/accounting-books'
import { ymdToUtcNoonDate } from '../lib/datetime-policy'

describe('open bill invoice dates', () => {
  it('keeps a later invoice on the current month payment list', () => {
    assert.equal(openBillInvoiceDateFilter('2026-12-31', '2026-12-03'), undefined)
  })

  it('closes a past month at month-end', () => {
    const filter = openBillInvoiceDateFilter('2026-11-30', '2026-12-03')
    assert.ok(filter)
    assert.equal(filter.lte.toISOString(), '2026-11-30T23:59:59.999Z')
  })

  it('leaves a future-dated invoice out of the as-of payable balance', () => {
    assert.equal(invoiceOnOrBeforeAsOf(ymdToUtcNoonDate('2026-12-27'), '2026-12-03'), false)
    assert.equal(invoiceOnOrBeforeAsOf(ymdToUtcNoonDate('2026-12-03'), '2026-12-03'), true)
    assert.equal(invoiceOnOrBeforeAsOf(ymdToUtcNoonDate('2026-12-02'), '2026-12-03'), true)
  })
})
