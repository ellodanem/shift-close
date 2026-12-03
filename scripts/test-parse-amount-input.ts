import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { parseAmountInput } from '../lib/fuelPayments'

describe('parseAmountInput', () => {
  it('reads a dollar amount with thousands separators', () => {
    assert.equal(parseAmountInput('$1,948.77'), 1948.77)
    assert.equal(parseAmountInput('1,948.77'), 1948.77)
    assert.equal(parseAmountInput('1948.77'), 1948.77)
    assert.equal(parseAmountInput(' $ 1,948.77 '), 1948.77)
  })

  it('rejects blank and non-numeric amounts', () => {
    assert.equal(Number.isNaN(parseAmountInput('')), true)
    assert.equal(Number.isNaN(parseAmountInput('$')), true)
    assert.equal(Number.isNaN(parseAmountInput('rent')), true)
  })
})
