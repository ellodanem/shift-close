/**
 * shopStockRows.js — turn Cstore invoice and inventory scrapes into Shift Close rows.
 */

function text(value) {
  return String(value ?? '')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function num(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  const raw = text(value).replace(/[$,]/g, '')
  if (!raw) return 0
  const n = Number(raw)
  return Number.isFinite(n) ? n : 0
}

function firstMoney(value) {
  const m = text(value).match(/-?\$?\d+(?:\.\d+)?/)
  return m ? num(m[0]) : 0
}

function usDateToYmd(value) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text(value))
  if (!m) return null
  return `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`
}

function isFuelVendor(name) {
  return /rubis west indies/i.test(text(name))
}

function inventoryTableRows(data) {
  const header = ['Scan Code', 'Item Name', 'Department', 'Vendor', 'Count', 'Cost', 'Price', '@Cost', '@Retail']
  const rows = [header]
  for (const row of data || []) {
    if (!Array.isArray(row) || row.length < 5) continue
    rows.push(row.map((cell) => text(cell)))
  }
  return rows
}

/**
 * One Retail by Item line. Quantity on screen is cases; shelf units = qty × units per case.
 */
function receiptLineFromScrape(row) {
  const itemName = text(row.itemName)
  const scanCode = text(row.scanCode)
  const cases = num(row.qty)
  const unitsPerCase = num(row.unitsPerCase) || 1
  const quantity = cases * unitsPerCase
  const caseCost = firstMoney(row.caseCost)
  if (!itemName || quantity === 0) return null
  return {
    scanCode,
    itemName,
    quantity,
    unitCost: unitsPerCase ? caseCost / unitsPerCase : caseCost
  }
}

function purchaseIdFromHtml(html) {
  const textHtml = String(html || '')
  const fromUpload = /uploader-instance(\d+)/i.exec(textHtml)
  if (fromUpload) return fromUpload[1]
  const fromEdit = /PurchaseID=(\d+)/i.exec(textHtml)
  return fromEdit ? fromEdit[1] : ''
}

module.exports = {
  text,
  num,
  firstMoney,
  usDateToYmd,
  isFuelVendor,
  inventoryTableRows,
  receiptLineFromScrape,
  purchaseIdFromHtml
}
