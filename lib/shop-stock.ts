/**
 * Shop stock check.
 *
 * End-of-day snapshot on the start date, plus receipts, minus sales, should
 * equal the end snapshot. A closed count compares the shelf with Cstore.
 */

import * as XLSX from 'xlsx'

export type ShopStockItemRef = {
  itemKey: string
  scanCode: string
  itemName: string
}

export type InventoryLine = ShopStockItemRef & {
  department: string
  vendor: string
  count: number
  unitCost: number
  price: number
  costValue: number
  retailValue: number
}

export type SalesLine = ShopStockItemRef & {
  department: string
  vendor: string
  qtySold: number
  amountSold: number
  cost: number
  unitCost: number
}

export type ParsedInventory = {
  lines: InventoryLine[]
  totalCount: number
  totalCost: number
}

export type ParsedSales = {
  fromDate: string
  toDate: string
  lines: SalesLine[]
  totalSold: number
  totalAmount: number
}

export type CheckQty = ShopStockItemRef & { qty: number }

export type StockCheckRow = ShopStockItemRef & {
  startCount: number
  received: number
  sold: number
  expected: number
  endCount: number
  difference: number
}

export type CountLineView = ShopStockItemRef & {
  department: string
  cstoreCount: number
  countedCount: number | null
  unitCost: number
  difference: number | null
  countedCost: number | null
}

const YMD = /^\d{4}-\d{2}-\d{2}$/

export function isShopYmd(value: string): boolean {
  return YMD.test(value)
}

export function readShopWorkbook(buffer: Buffer): unknown[][] {
  const workbook = XLSX.read(buffer, { type: 'buffer' })
  const first = workbook.Sheets[workbook.SheetNames[0]]
  if (!first) throw new Error('The spreadsheet is empty.')
  return XLSX.utils.sheet_to_json(first, { header: 1, raw: true, defval: '' }) as unknown[][]
}

export function normalizeScan(value: unknown): string {
  if (value == null || value === '') return ''
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(Math.trunc(value))
  }
  const text = String(value).trim()
  if (!text) return ''
  if (/^\d+\.0+$/.test(text)) return text.replace(/\.0+$/, '')
  if (/^\d+$/.test(text)) return text.replace(/^0+(?=\d)/, '')
  return text
}

export function itemKey(scanCode: unknown, itemName: unknown): string {
  const scan = normalizeScan(scanCode)
  const name = String(itemName || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
  return `${scan}|${name}`
}

function num(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  const text = String(value ?? '')
    .replace(/[$,]/g, '')
    .trim()
  if (!text || text.toLowerCase() === 'nan') return 0
  const n = Number(text)
  return Number.isFinite(n) ? n : 0
}

function text(value: unknown): string {
  return String(value ?? '')
    .replace(/\u00a0/g, ' ')
    .trim()
}

function headerIndex(row: unknown[], names: string[]): number {
  const cells = row.map((cell) => text(cell).toLowerCase())
  for (const name of names) {
    const idx = cells.indexOf(name)
    if (idx >= 0) return idx
  }
  return -1
}

function usDateToYmd(value: string): string | null {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value.trim())
  if (!m) return null
  return `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`
}

export function parseReportPeriod(rows: unknown[][]): { fromDate: string; toDate: string } | null {
  for (const row of rows.slice(0, 8)) {
    const joined = row.map((cell) => text(cell)).join(' ')
    const m = /Report Date is\s+(\d{1,2}\/\d{1,2}\/\d{4})\s*-\s*(\d{1,2}\/\d{1,2}\/\d{4})/i.exec(joined)
    if (!m) continue
    const fromDate = usDateToYmd(m[1])
    const toDate = usDateToYmd(m[2])
    if (fromDate && toDate) return { fromDate, toDate }
  }
  return null
}

export function parseInventoryRows(rows: unknown[][]): ParsedInventory {
  const headerAt = rows.findIndex(
    (row) => headerIndex(row, ['scan code']) >= 0 && headerIndex(row, ['count']) >= 0
  )
  if (headerAt < 0) throw new Error('This file is not an Item inventory report.')
  const header = rows[headerAt]
  const scanAt = headerIndex(header, ['scan code'])
  const nameAt = headerIndex(header, ['item name', 'description'])
  const deptAt = headerIndex(header, ['department', 'dept'])
  const vendorAt = headerIndex(header, ['vendor', 'primary vendor'])
  const countAt = headerIndex(header, ['count'])
  const costAt = headerIndex(header, ['cost'])
  const priceAt = headerIndex(header, ['price'])
  const costValueAt = headerIndex(header, ['@cost'])
  const retailAt = headerIndex(header, ['@retail'])
  if (nameAt < 0 || countAt < 0) throw new Error('Item inventory is missing the item name or count.')

  const lines: InventoryLine[] = []
  const seen = new Set<string>()
  for (const row of rows.slice(headerAt + 1)) {
    const scanCode = normalizeScan(row[scanAt])
    const itemName = text(row[nameAt])
    if (!itemName || /^total$/i.test(scanCode) || /^total$/i.test(itemName)) continue
    const key = itemKey(scanCode, itemName)
    if (seen.has(key)) continue
    seen.add(key)
    const count = num(row[countAt])
    const unitCost = costAt >= 0 ? num(row[costAt]) : 0
    const price = priceAt >= 0 ? num(row[priceAt]) : 0
    lines.push({
      itemKey: key,
      scanCode,
      itemName,
      department: deptAt >= 0 ? text(row[deptAt]) : '',
      vendor: vendorAt >= 0 ? text(row[vendorAt]) : '',
      count,
      unitCost,
      price,
      costValue: costValueAt >= 0 ? num(row[costValueAt]) : count * unitCost,
      retailValue: retailAt >= 0 ? num(row[retailAt]) : count * price
    })
  }
  if (lines.length < 10) throw new Error('Item inventory has too few items to save.')
  return {
    lines,
    totalCount: lines.reduce((sum, line) => sum + line.count, 0),
    totalCost: lines.reduce((sum, line) => sum + line.costValue, 0)
  }
}

export function parseSalesRows(rows: unknown[][]): ParsedSales {
  const period = parseReportPeriod(rows)
  if (!period) throw new Error('Item Sales Summary is missing the report dates.')
  const headerAt = rows.findIndex(
    (row) => headerIndex(row, ['# sold', 'sale count']) >= 0 && headerIndex(row, ['scan code']) >= 0
  )
  if (headerAt < 0) throw new Error('This file is not an Item Sales Summary.')
  const header = rows[headerAt]
  const scanAt = headerIndex(header, ['scan code'])
  const nameAt = headerIndex(header, ['description', 'item name'])
  const deptAt = headerIndex(header, ['department', 'dept'])
  const vendorAt = headerIndex(header, ['primary vendor', 'vendor'])
  const soldAt = headerIndex(header, ['# sold', 'sale count'])
  const amountAt = headerIndex(header, ['$ sold'])
  const costAt = headerIndex(header, ['cost'])
  const unitCostAt = headerIndex(header, ['avg cost'])
  if (nameAt < 0 || soldAt < 0) throw new Error('Item Sales Summary is missing the item name or quantity sold.')

  const lines: SalesLine[] = []
  const seen = new Set<string>()
  for (const row of rows.slice(headerAt + 1)) {
    const scanCode = normalizeScan(row[scanAt])
    const itemName = text(row[nameAt])
    if (!itemName || /^total$/i.test(itemName) || /^totals$/i.test(itemName)) continue
    if (!scanCode && !itemName) continue
    const key = itemKey(scanCode, itemName)
    if (seen.has(key)) continue
    seen.add(key)
    const qtySold = num(row[soldAt])
    const amountSold = amountAt >= 0 ? num(row[amountAt]) : 0
    const cost = costAt >= 0 ? num(row[costAt]) : 0
    lines.push({
      itemKey: key,
      scanCode,
      itemName,
      department: deptAt >= 0 && text(row[deptAt]) !== 'NAN' ? text(row[deptAt]) : '',
      vendor: vendorAt >= 0 && text(row[vendorAt]) !== 'NAN' ? text(row[vendorAt]) : '',
      qtySold,
      amountSold,
      cost,
      unitCost: unitCostAt >= 0 ? num(row[unitCostAt]) : qtySold ? cost / qtySold : 0
    })
  }
  if (lines.length === 0) throw new Error('Item Sales Summary has no items.')
  return {
    ...period,
    lines,
    totalSold: lines.reduce((sum, line) => sum + line.qtySold, 0),
    totalAmount: lines.reduce((sum, line) => sum + line.amountSold, 0)
  }
}

function addQty(map: Map<string, CheckQty>, row: ShopStockItemRef, qty: number) {
  const current = map.get(row.itemKey)
  if (current) current.qty += qty
  else map.set(row.itemKey, { ...row, qty })
}

export function buildStockCheck(input: {
  start: Array<ShopStockItemRef & { count: number }>
  end: Array<ShopStockItemRef & { count: number }>
  sales: CheckQty[]
  receipts: CheckQty[]
}): StockCheckRow[] {
  const start = new Map(input.start.map((row) => [row.itemKey, row]))
  const end = new Map(input.end.map((row) => [row.itemKey, row]))
  const sales = new Map<string, CheckQty>()
  const receipts = new Map<string, CheckQty>()
  for (const row of input.sales) addQty(sales, row, row.qty)
  for (const row of input.receipts) addQty(receipts, row, row.qty)

  const keys = new Set<string>([
    ...start.keys(),
    ...end.keys(),
    ...sales.keys(),
    ...receipts.keys()
  ])
  const rows: StockCheckRow[] = []
  for (const key of keys) {
    const ref = end.get(key) || start.get(key) || sales.get(key) || receipts.get(key)
    if (!ref) continue
    const startCount = start.get(key)?.count ?? 0
    const endCount = end.get(key)?.count ?? 0
    const sold = sales.get(key)?.qty ?? 0
    const received = receipts.get(key)?.qty ?? 0
    const expected = startCount + received - sold
    rows.push({
      itemKey: key,
      scanCode: ref.scanCode,
      itemName: ref.itemName,
      startCount,
      received,
      sold,
      expected,
      endCount,
      difference: endCount - expected
    })
  }
  return rows.sort((a, b) => Math.abs(b.difference) - Math.abs(a.difference) || a.itemName.localeCompare(b.itemName))
}

export type CompareRow = ShopStockItemRef & {
  startCount: number
  endCount: number
  change: number
  startCost: number
  endCost: number
}

export function compareSnapshots(
  start: Array<ShopStockItemRef & { count: number; costValue: number }>,
  end: Array<ShopStockItemRef & { count: number; costValue: number }>
): { rows: CompareRow[]; changed: number; startCost: number; endCost: number } {
  const startMap = new Map(start.map((row) => [row.itemKey, row]))
  const endMap = new Map(end.map((row) => [row.itemKey, row]))
  const keys = new Set([...startMap.keys(), ...endMap.keys()])
  const rows: CompareRow[] = []
  for (const key of keys) {
    const a = startMap.get(key)
    const b = endMap.get(key)
    const ref = b || a
    if (!ref) continue
    const startCount = a?.count ?? 0
    const endCount = b?.count ?? 0
    rows.push({
      itemKey: key,
      scanCode: ref.scanCode,
      itemName: ref.itemName,
      startCount,
      endCount,
      change: endCount - startCount,
      startCost: a?.costValue ?? 0,
      endCost: b?.costValue ?? 0
    })
  }
  rows.sort((x, y) => Math.abs(y.change) - Math.abs(x.change) || x.itemName.localeCompare(y.itemName))
  return {
    rows,
    changed: rows.filter((row) => row.change !== 0).length,
    startCost: start.reduce((sum, row) => sum + row.costValue, 0),
    endCost: end.reduce((sum, row) => sum + row.costValue, 0)
  }
}

/** Prefer a unique scan-code match so pack and single names still meet the same stock item. */
export function alignToInventory(
  inventory: ShopStockItemRef[],
  incoming: Array<ShopStockItemRef & { qty: number }>
): CheckQty[] {
  const byScan = new Map<string, ShopStockItemRef[]>()
  for (const row of inventory) {
    if (!row.scanCode) continue
    const list = byScan.get(row.scanCode) || []
    list.push(row)
    byScan.set(row.scanCode, list)
  }
  const byKey = new Map(inventory.map((row) => [row.itemKey, row]))
  return incoming.map((row) => {
    const exact = byKey.get(row.itemKey)
    if (exact) return { ...exact, qty: row.qty }
    const scanHits = row.scanCode ? byScan.get(row.scanCode) : undefined
    if (scanHits && scanHits.length === 1) return { ...scanHits[0], qty: row.qty }
    return row
  })
}

export function formatShopCount(n: number): string {
  const rounded = Math.round(n * 1000) / 1000
  return rounded.toLocaleString('en-US', { maximumFractionDigits: 3 })
}

export function formatShopMoney(n: number): string {
  return n.toLocaleString('en-US', { style: 'currency', currency: 'USD' })
}

export function countLineView(line: {
  itemKey: string
  scanCode: string
  itemName: string
  department: string
  cstoreCount: number
  countedCount: number | null
  unitCost: number
}): CountLineView {
  const counted = line.countedCount
  return {
    ...line,
    difference: counted == null ? null : counted - line.cstoreCount,
    countedCost: counted == null ? null : counted * line.unitCost
  }
}

export function yearEndTotals(lines: CountLineView[]) {
  const counted = lines.filter((line) => line.countedCount != null)
  return {
    itemsCounted: counted.length,
    itemsMissing: lines.length - counted.length,
    countedCost: counted.reduce((sum, line) => sum + (line.countedCost || 0), 0),
    shortItems: counted.filter((line) => (line.difference || 0) < 0).length,
    overItems: counted.filter((line) => (line.difference || 0) > 0).length
  }
}
