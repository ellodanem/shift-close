/**
 * shopStock.js — Cstore Item inventory, Item Sales Summary, and invoice item lines.
 *
 * Read-only. Never clicks Finish Retailing, Add To Invoice, or Delete.
 */

const fs = require('fs')
const os = require('os')
const path = require('path')
const { launchContext, ensureLoggedIn, waitForSession, isCstoreLoginUrl } = require('./cstoreKeepalive')
const { zonedParts } = require('./schedule')
const { cstoreDate, recentDates } = require('./cstoreDayReport')
const {
  inventoryTableRows,
  receiptLineFromScrape,
  purchaseIdFromHtml,
  usDateToYmd,
  isFuelVendor
} = require('./shopStockRows')

const INVENTORY_PATH = '/EmagineNETCOSM/Content/POSManagement/POSReports/InventorySummary.aspx?enetFoundationMenuID=1848'
const SALES_PATH = '/EmagineNETCOSM/Content/POSManagement/POSReports/POSItemsSalesLog.aspx?enetFoundationMenuID=1794'
const PURCHASES_PATH = '/EmagineNETCOSM/Content/Grocery/GroceryPurchase.aspx?enetFoundationMenuID=2050'
const RETAIL_PATH = '/EmagineNETCOSM/Content/POSManagement/POSPurchase/POSPurchaseCaseRetailing.aspx'

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

function addDays(ymd, delta) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ''))
  if (!m) return ymd
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + delta, 12)).toISOString().slice(0, 10)
}

async function openCstorePage(page, config, hooks, pathname) {
  const url = new URL(pathname, page.url()).href
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 })
  if (isCstoreLoginUrl(page.url())) {
    const relog = await waitForSession(page, config, hooks)
    if (!relog.ok) return relog
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 })
  }
  return { ok: true }
}

async function withCstore(config, hooks, work) {
  const context = await launchContext(config)
  const page = context.pages()[0] || (await context.newPage())
  try {
    const login = await ensureLoggedIn(page, config, hooks)
    if (!login.ok) return login
    return await work(page)
  } catch (err) {
    return { ok: false, loginRequired: false, url: page.url(), message: err.message || String(err) }
  } finally {
    await context.close()
  }
}

async function runShopStockSnapshot(config, options = {}) {
  const log = typeof options.log === 'function' ? options.log : () => {}
  const { ymd: today, hour } = zonedParts(config.timeZone || 'America/St_Lucia')
  const businessDate = options.date || (hour === 0 ? addDays(today, -1) : today)
  const hooks = options.hooks || {}

  if (options.skipIfPresent && typeof options.hasSnapshot === 'function') {
    const present = await options.hasSnapshot(businessDate)
    if (present) {
      return {
        ok: true,
        skipped: true,
        businessDate,
        message: `Snapshot for ${businessDate} is already saved`
      }
    }
  }

  return withCstore(config, hooks, async (page) => {
    const opened = await openCstorePage(page, config, hooks, INVENTORY_PATH)
    if (!opened.ok) return { ...opened, taskKey: 'shop_stock_snapshot' }
    await page.waitForSelector('#btnInventorySummary_Filter_Search', { timeout: 20_000 })
    await page.click('#btnInventorySummary_Filter_Search')
    await page.waitForSelector('#frmInventorySummaryOpForm_enetTable tbody tr', { timeout: 30_000 })
    await sleep(800)
    const data = await page.evaluate(() => {
      const $ = window.jQuery
      if (!$ || !$('#frmInventorySummaryOpForm_enetTable').dataTable) {
        throw new Error('Item inventory table is not ready')
      }
      return $('#frmInventorySummaryOpForm_enetTable').dataTable().fnGetData()
    })
    const rows = inventoryTableRows(data)
    if (rows.length < 11) throw new Error('Item inventory has too few items to save')
    const imported = await options.onReport({ businessDate, rows })
    log(`Shop stock snapshot ${businessDate}: ${imported.message || `${rows.length - 1} items`}`)
    return {
      ok: imported.ok !== false,
      skipped: Boolean(imported.skipped),
      businessDate,
      count: rows.length - 1,
      message: imported.message || `${rows.length - 1} items saved for ${businessDate}`
    }
  })
}

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December'
]

async function closeSalesOverlay(page) {
  const backdrop = page.locator('.cdk-overlay-backdrop-showing')
  if ((await backdrop.count()) > 0) {
    await page.keyboard.press('Escape').catch(() => {})
    await sleep(200)
  }
  if ((await backdrop.count()) > 0) {
    await backdrop.first().click({ force: true }).catch(() => {})
    await sleep(200)
  }
}

async function calendarHeader(page) {
  return page.evaluate(() => {
    const overlay = document.querySelector('.cdk-overlay-container') || document
    const text = (overlay.innerText || '').replace(/\s+/g, ' ')
    const m = /(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{4})/.exec(text)
    return m ? { month: m[1], year: Number(m[2]) } : null
  })
}

async function moveCalendarTo(page, year, month) {
  for (let i = 0; i < 24; i++) {
    const header = await calendarHeader(page)
    if (header && header.year === year && header.month === MONTH_NAMES[month - 1]) return
    const current = header ? header.year * 12 + MONTH_NAMES.indexOf(header.month) : 0
    const target = year * 12 + (month - 1)
    const dir = current > target ? 'prev' : 'next'
    const clicked = await page.evaluate((dir) => {
      const overlay = document.querySelector('.cdk-overlay-container') || document
      const buttons = Array.from(overlay.querySelectorAll('button, [role="button"], .arrow, .prev, .next'))
      const match = buttons.find((el) => {
        const label = `${el.getAttribute('aria-label') || ''} ${el.className || ''} ${el.innerText || ''}`.toLowerCase()
        return dir === 'prev' ? /prev|previous|left/.test(label) : /next|right/.test(label)
      })
      if (match) {
        match.click()
        return true
      }
      const arrows = Array.from(overlay.querySelectorAll('button'))
      if (arrows.length >= 2) {
        arrows[dir === 'prev' ? 0 : arrows.length - 1].click()
        return true
      }
      return false
    }, dir)
    if (!clicked) break
    await sleep(250)
  }
}

async function readSalesDate(page, label) {
  return page.evaluate((label) => {
    const group = Array.from(document.querySelectorAll('div.form-group')).find((el) => {
      const visible = !!(el.offsetWidth || el.offsetHeight)
      return visible && (el.querySelector('label')?.innerText || '').trim() === label
    })
    return (group?.querySelector('.pdi-date-picker__value')?.innerText || '').replace(/\s+/g, ' ').trim()
  }, label)
}

async function pickSalesDate(page, label, ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd)
  if (!m) throw new Error(`Bad sales date ${ymd}`)
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  const us = cstoreDate(ymd).replace(/\//g, ' / ')
  await closeSalesOverlay(page)
  if ((await readSalesDate(page, label)) === us) return
  const group = page.locator('div.form-group', { has: page.locator('label', { hasText: label }) }).filter({ visible: true }).first()
  await group.locator('.pdi-date-picker__container').click({ timeout: 8000 })
  await sleep(400)
  await moveCalendarTo(page, year, month)
  const dayCell = page.locator('.cdk-overlay-container .day', { hasText: new RegExp(`^\\s*${day}\\s*$`) }).first()
  if ((await dayCell.count()) === 0) {
    await page.locator('.day', { hasText: new RegExp(`^\\s*${day}\\s*$`) }).first().click({ timeout: 5000 })
  } else {
    await dayCell.click({ timeout: 5000 })
  }
  await sleep(300)
  await closeSalesOverlay(page)
}

async function setNewSalesDay(page, ymd) {
  await pickSalesDate(page, 'From Report Date', ymd)
  await pickSalesDate(page, 'To Report Date', ymd)
  const shown = {
    from: await readSalesDate(page, 'From Report Date'),
    to: await readSalesDate(page, 'To Report Date')
  }
  const us = cstoreDate(ymd).replace(/\//g, ' / ')
  if (shown.from !== us || shown.to !== us) {
    throw new Error(`Could not set Item Sales dates to ${us}. Screen shows ${shown.from || 'nothing'} to ${shown.to || 'nothing'}.`)
  }
  await closeSalesOverlay(page)
  const run = page.locator('button', { hasText: /Run Report/i }).first()
  await run.click({ timeout: 10_000 }).catch(async () => {
    await run.click({ force: true, timeout: 5_000 })
  })
}

async function exportSalesFile(page, dest) {
  const exportBtn = page.getByText(/export report/i).first()
  if ((await exportBtn.count()) === 0) {
    const excel = page.locator('[id*="ToolTables_"][class*="xls"], a.DTTT_button_xls').first()
    if ((await excel.count()) === 0) throw new Error('Item Sales Summary has no export button')
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 30_000 }),
      excel.click()
    ])
    await download.saveAs(dest)
    return download.suggestedFilename()
  }
  await exportBtn.click()
  await sleep(500)
  const excel = page.getByText(/export to excel/i).first()
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 30_000 }),
    (await excel.count()) > 0 ? excel.click() : Promise.resolve()
  ])
  await download.saveAs(dest)
  return download.suggestedFilename()
}

async function runShopStockSales(config, options = {}) {
  const log = typeof options.log === 'function' ? options.log : () => {}
  const { ymd: today, hour } = zonedParts(config.timeZone || 'America/St_Lucia')
  const dates = options.dates && options.dates.length
    ? [...options.dates]
    : [options.date || (hour < 8 ? addDays(today, -1) : today)]
  const hooks = options.hooks || {}

  return withCstore(config, hooks, async (page) => {
    const opened = await openCstorePage(page, config, hooks, SALES_PATH)
    if (!opened.ok) return { ...opened, taskKey: 'shop_stock_sales' }
    await sleep(1500)
    const saved = []
    for (const businessDate of dates) {
      await setNewSalesDay(page, businessDate)
      await page
        .waitForFunction(
          () => {
            const text = document.body.innerText || ''
            return /# Sold|do not have any data|no data exists for this report/i.test(text)
          },
          { timeout: 25_000 }
        )
        .catch(() => {})
      await sleep(800)
      const pageText = await page.evaluate(() => document.body.innerText || '')
      if (/no data exists for this report|do not have any data/i.test(pageText) && !/# Sold/i.test(pageText)) {
        throw new Error(`Item Sales Summary has no rows for ${businessDate}`)
      }
      const tmp = path.join(os.tmpdir(), `shop-stock-sales-${businessDate}.xlsx`)
      const fileName = await exportSalesFile(page, tmp)
      const fileBase64 = fs.readFileSync(tmp).toString('base64')
      fs.unlinkSync(tmp)
      const imported = await options.onReport({ businessDate, fileBase64, fileName })
      if (imported.ok === false) {
        return { ok: false, businessDate, message: imported.message || `Could not save sales for ${businessDate}` }
      }
      saved.push(businessDate)
      log(`Shop stock sales ${businessDate}: ${imported.message || 'saved'}`)
    }
    return {
      ok: true,
      dates: saved,
      count: saved.length,
      message: saved.length === 1 ? `Sales saved for ${saved[0]}` : `Sales saved for ${saved.join(', ')}`
    }
  })
}

async function setPurchaseRange(page, fromYmd, toYmd) {
  const fromVal = cstoreDate(fromYmd)
  const toVal = cstoreDate(toYmd)
  const range = `${fromVal} - ${toVal}`
  await page.evaluate(
    ({ fromVal, toVal, range }) => {
      const vis = document.getElementById('GroceryPurchases_Form_PurchaseDate_EnetDRS')
      const fromEl = document.getElementById('GroceryPurchases_Form_PurchaseDateFrom')
      const toEl = document.getElementById('GroceryPurchases_Form_PurchaseDateTo')
      if (vis) vis.value = range
      if (fromEl) fromEl.value = fromVal
      if (toEl) toEl.value = toVal
    },
    { fromVal, toVal, range }
  )
  const search = page.locator('#btnGroceryPurchases_Filter_Search')
  if ((await search.count()) > 0) await search.click()
  await sleep(1500)
}

async function readPurchasePage(page) {
  return page.evaluate(() => {
    const text = (el) => (el.innerText || '').replace(/\s+/g, ' ').trim()
    return Array.from(document.querySelectorAll('#frmGroceryPurchasesOpForm_enetTable tbody tr'))
      .map((tr) => {
        const cells = Array.from(tr.querySelectorAll('td')).map((td) => text(td))
        return {
          date: cells[0] || '',
          vendor: cells[1] || '',
          invoiceNumber: cells[3] || '',
          purchaseId: '',
          html: tr.innerHTML
        }
      })
      .filter((row) => row.invoiceNumber)
  })
}

async function nextPurchasePage(page) {
  const next = page.locator('a.EJS_Grid2_OpPage').filter({ has: page.locator('.fa-chevron-right') }).last()
  if ((await next.count()) === 0) return false
  const cls = (await next.getAttribute('class').catch(() => '')) || ''
  if (/disabled/i.test(cls)) return false
  const before = (await readPurchasePage(page))[0]
  await next.click({ timeout: 5000 }).catch(() => null)
  await sleep(1200)
  const after = (await readPurchasePage(page))[0]
  if (before && after && before.invoiceNumber === after.invoiceNumber && before.date === after.date) return false
  return true
}

async function scrapeRetailLines(page) {
  await page.waitForSelector('#frmPURRetailLogOpForm_enetTable', { timeout: 20_000 }).catch(() => {})
  return page.evaluate(() => {
    const text = (el) => (el && (el.innerText || '')).replace(/\s+/g, ' ').trim()
    const invoiceNo = document.querySelector('#POSPurchaseCaseRetailing_Form_hdnInVoiceNo')?.value || ''
    const invoiceDate = document.querySelector('#POSPurchaseCaseRetailing_Form_hdnInVoiceDate')?.value || ''
    const vendor = (document.body.innerText.match(/Vendor\s*:\s*([^\n]+)/i) || [])[1] || ''
    const rows = Array.from(document.querySelectorAll('#frmPURRetailLogOpForm_enetTable tbody tr')).map((tr) => {
      const cells = Array.from(tr.querySelectorAll('td'))
      if (cells.length < 6) return null
      const nameEl = tr.querySelector('.OF-table-row-truncate')
      const scanEl = tr.querySelector('[data-original-title="Sale item scan code."]')
      return {
        itemName: text(nameEl) || text(cells[0]),
        scanCode: text(scanEl),
        qty: text(cells[2]),
        unitsPerCase: text(cells[5]),
        caseCost: text(cells[7])
      }
    }).filter(Boolean)
    return { invoiceNo, invoiceDate, vendor: vendor.replace(/\s+/g, ' ').trim(), rows }
  })
}

async function runShopStockReceipts(config, options = {}) {
  const log = typeof options.log === 'function' ? options.log : () => {}
  const { ymd: today } = zonedParts(config.timeZone || 'America/St_Lucia')
  const to = options.to || today
  const from = options.from || recentDates(to, 14).slice(-1)[0]
  const hooks = options.hooks || {}

  return withCstore(config, hooks, async (page) => {
    const opened = await openCstorePage(page, config, hooks, PURCHASES_PATH)
    if (!opened.ok) return { ...opened, taskKey: 'shop_stock_receipts' }
    await sleep(1500)
    await setPurchaseRange(page, from, to)

    const purchases = []
    const seen = new Set()
    for (let i = 0; i < 40; i++) {
      const rows = await readPurchasePage(page)
      for (const row of rows) {
        const purchaseId = purchaseIdFromHtml(row.html)
        const key = `${row.invoiceNumber}|${row.date}|${purchaseId}`
        if (!purchaseId || seen.has(key) || isFuelVendor(row.vendor)) continue
        seen.add(key)
        purchases.push({ ...row, purchaseId })
      }
      if (!(await nextPurchasePage(page))) break
    }

    const invoices = []
    for (const purchase of purchases) {
      const url = `${new URL(page.url()).origin}${RETAIL_PATH}?PurchaseID=${purchase.purchaseId}`
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 })
      await sleep(800)
      const detail = await scrapeRetailLines(page)
      const lines = detail.rows.map(receiptLineFromScrape).filter(Boolean)
      if (lines.length === 0) continue
      invoices.push({
        receivedOn: usDateToYmd(detail.invoiceDate) || usDateToYmd(purchase.date),
        vendor: purchase.vendor,
        invoiceNumber: detail.invoiceNo || purchase.invoiceNumber,
        lines
      })
    }

    const imported = await options.onReport({ invoices, from, to })
    log(`Shop stock receipts ${from} to ${to}: ${imported.message || `${invoices.length} invoices`}`)
    return {
      ok: imported.ok !== false,
      from,
      to,
      count: imported.saved || invoices.length,
      message: imported.message || `${invoices.length} invoice(s) saved`
    }
  })
}

module.exports = {
  runShopStockSnapshot,
  runShopStockSales,
  runShopStockReceipts,
  INVENTORY_PATH,
  SALES_PATH,
  PURCHASES_PATH,
  addDays
}
