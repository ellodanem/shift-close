import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import fs from 'node:fs'
import * as XLSX from 'xlsx'
import {
  alignToInventory,
  buildStockCheck,
  compareSnapshots,
  itemKey,
  parseInventoryRows,
  parseSalesRows,
  readShopWorkbook
} from '../lib/shop-stock'

function inventoryRows(): unknown[][] {
  const rows: unknown[][] = [
    ['Inventory Summary'],
    [''],
    ['Current inventory by item report'],
    [''],
    ['Scan Code', 'Item Name', 'Department', 'Vendor', 'Count', 'Cost', 'Price', '@Cost', '@Retail']
  ]
  for (let i = 1; i <= 12; i++) {
    rows.push([1000 + i, `Item ${i}`, 'GROCERY', '', i, 1.5, 2, i * 1.5, i * 2])
  }
  rows.push(['Total', '', '', '', 78, '', '', 117, 156])
  return rows
}

function salesRows(): unknown[][] {
  return [
    ['Item Sales Summary'],
    ['Rubis Total Auto'],
    ['Report Date is 12/01/2026 - 12/01/2026'],
    [''],
    ['Store Name', 'Scan Code', 'Description', 'Dept', 'Primary Vendor', '# Sold', '$ Sold', 'Avg Price', 'Cost', 'Avg Cost', 'Margin', 'Total Profit'],
    ['Rubis Total Auto', 1001, 'Item 1', 'GROCERY', '', 3, 6, 2, 4.5, 1.5, '25%', 1.5],
    ['Rubis Total Auto', 81003602427, '12Cnt-Blue water 710ml', 'DRINKS', '', 2, 4, 2, 1, 0.5, '50%', 3],
    ['', '', '', '', '', 5, 10, '', 5.5, '', '', 4.5]
  ]
}

describe('shop stock parsers', () => {
  it('reads Item inventory and skips the total row', () => {
    const parsed = parseInventoryRows(inventoryRows())
    assert.equal(parsed.lines.length, 12)
    assert.equal(parsed.lines[0].itemName, 'Item 1')
    assert.equal(parsed.totalCount, 78)
  })

  it('reads Item Sales Summary dates and quantities', () => {
    const parsed = parseSalesRows(salesRows())
    assert.equal(parsed.fromDate, '2026-12-01')
    assert.equal(parsed.toDate, '2026-12-01')
    assert.equal(parsed.lines.length, 2)
    assert.equal(parsed.totalSold, 5)
  })

  it('matches a pack sale to the single inventory item when the scan is unique', () => {
    const inventory = [
      { itemKey: itemKey(81003602427, 'Blue water 710ml'), scanCode: '81003602427', itemName: 'Blue water 710ml' }
    ]
    const aligned = alignToInventory(inventory, [
      { itemKey: itemKey(81003602427, '12Cnt-Blue water 710ml'), scanCode: '81003602427', itemName: '12Cnt-Blue water 710ml', qty: 2 }
    ])
    assert.equal(aligned[0].itemName, 'Blue water 710ml')
  })
})

describe('shop stock math', () => {
  it('flags an item when start plus received minus sold does not match the later count', () => {
    const rows = buildStockCheck({
      start: [{ itemKey: 'lpg', scanCode: '1', itemName: 'LPG 20 lb', count: 10 }],
      end: [{ itemKey: 'lpg', scanCode: '1', itemName: 'LPG 20 lb', count: 28 }],
      receipts: [{ itemKey: 'lpg', scanCode: '1', itemName: 'LPG 20 lb', qty: 30 }],
      sales: [{ itemKey: 'lpg', scanCode: '1', itemName: 'LPG 20 lb', qty: 8 }]
    })
    assert.equal(rows[0].expected, 32)
    assert.equal(rows[0].difference, -4)
  })

  it('compares two snapshots and counts the items that moved', () => {
    const compared = compareSnapshots(
      [{ itemKey: 'a', scanCode: '1', itemName: 'Magnum', count: -15, costValue: -75 }],
      [{ itemKey: 'a', scanCode: '1', itemName: 'Magnum', count: 129, costValue: 642.7 }]
    )
    assert.equal(compared.changed, 1)
    assert.equal(compared.rows[0].change, 144)
  })
})

describe('shop stock sample files', () => {
  const inventoryPath = 'C:/Users/Dane/Desktop/myReport (4).xls'
  const salesPath = 'C:/Users/Dane/Desktop/myReport (1).xls'

  it('parses the 30 December Item inventory export when it is on the Desktop', { skip: !fs.existsSync(inventoryPath) }, () => {
    const parsed = parseInventoryRows(readShopWorkbook(fs.readFileSync(inventoryPath)))
    assert.ok(parsed.lines.length > 800)
    const coke = parsed.lines.find((line) => line.itemName === 'CoCa Cola 500ml')
    assert.equal(coke?.count, 265)
  })

  it('parses the November Item Sales Summary when it is on the Desktop', { skip: !fs.existsSync(salesPath) }, () => {
    const parsed = parseSalesRows(readShopWorkbook(fs.readFileSync(salesPath)))
    assert.equal(parsed.fromDate, '2026-11-01')
    assert.equal(parsed.toDate, '2026-11-30')
    assert.ok(parsed.lines.length > 300)
    assert.equal(Math.round(parsed.totalAmount * 100) / 100, 99254.81)
  })

  it('can round-trip a generated workbook', () => {
    const sheet = XLSX.utils.aoa_to_sheet(inventoryRows())
    const book = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(book, sheet, 'Report')
    const buffer = XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer
    const parsed = parseInventoryRows(readShopWorkbook(buffer))
    assert.equal(parsed.lines.length, 12)
  })
})
