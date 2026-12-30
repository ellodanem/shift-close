const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const {
  inventoryTableRows,
  receiptLineFromScrape,
  purchaseIdFromHtml,
  usDateToYmd,
  isFuelVendor
} = require('./shopStockRows')

describe('shop stock harvest rows', () => {
  it('keeps the inventory header the Shift Close parser expects', () => {
    const rows = inventoryTableRows([
      ['112', 'Sam Coconut cake', 'PACKAGED BREAD', '', '-71.00', '$3.28', '$4.00', '-$232.88', '-$284.00']
    ])
    assert.deepEqual(rows[0], [
      'Scan Code',
      'Item Name',
      'Department',
      'Vendor',
      'Count',
      'Cost',
      'Price',
      '@Cost',
      '@Retail'
    ])
    assert.equal(rows[1][1], 'Sam Coconut cake')
    assert.equal(rows.length, 2)
  })

  it('turns case quantity into shelf units', () => {
    const line = receiptLineFromScrape({
      itemName: 'frootsy seamos oat barley - 1 Cnt',
      scanCode: '67145930016',
      qty: '12.0000',
      unitsPerCase: '1',
      caseCost: '$4.1800 $4.7025'
    })
    assert.equal(line.quantity, 12)
    assert.equal(line.unitCost, 4.18)
    assert.equal(line.scanCode, '67145930016')
  })

  it('reads the purchase id from the invoice row', () => {
    assert.equal(
      purchaseIdFromHtml('<section id="uploader-instance19820035-container"></section>'),
      '19820035'
    )
    assert.equal(usDateToYmd('12/28/2026'), '2026-12-28')
    assert.equal(isFuelVendor('Rubis West Indies'), true)
    assert.equal(isFuelVendor('Frootsy Foods Limited'), false)
  })
})
