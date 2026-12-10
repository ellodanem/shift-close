/**
 * cstoreSalesLog.js — read Cstore Gas → Reports → Sales Log.
 *
 * Read-only. The daily report run is left alone: this only fills fuel litres for days
 * that report has not been saved yet. One report for the recent window, then the HTML
 * is handed to Shift Close.
 */

const { launchContext, ensureLoggedIn, waitForSession, isCstoreLoginUrl } = require('./cstoreKeepalive')
const { zonedParts } = require('./schedule')
const { recentDates, cstoreDate } = require('./cstoreDayReport')

const REPORT_PATH = '/EmagineNETCOSM/Content/Reports/GasPrivateProfitReport.aspx?enetFoundationMenuID=1328'

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

function rangeLabel(fromYmd, toYmd) {
  return `${cstoreDate(fromYmd)} - ${cstoreDate(toYmd)}`
}

/**
 * options.onReport  async ({ html, from, to }) => { ok, count, message }
 * options.dates     YYYY-MM-DD list. Default: the last 7 days through today.
 * options.hooks     login hooks
 * options.log       (message) => void
 */
async function runCstoreSalesLog(config, options = {}) {
  const log = typeof options.log === 'function' ? options.log : () => {}
  const { ymd: today } = zonedParts(config.timeZone || 'America/St_Lucia')
  const dates =
    options.dates && options.dates.length
      ? [...options.dates].filter(Boolean).sort()
      : [...recentDates(today, 7)].sort()
  if (dates.length === 0) return { ok: false, message: 'No dates to read' }
  const from = dates[0]
  const to = dates[dates.length - 1]
  const hooks = options.hooks || {}

  const context = await launchContext(config)
  const page = context.pages()[0] || (await context.newPage())

  try {
    const login = await ensureLoggedIn(page, config, hooks)
    if (!login.ok) return { ...login, taskKey: 'cstore_sales_log' }

    const url = new URL(REPORT_PATH, page.url()).href
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 })
    if (isCstoreLoginUrl(page.url())) {
      const relog = await waitForSession(page, config, hooks)
      if (!relog.ok) return { ...relog, taskKey: 'cstore_sales_log' }
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 })
    }
    await page.waitForSelector('#GasPrivateprofitReport_Form_enetreportviewtype', { timeout: 20_000 })
    await page.selectOption('#GasPrivateprofitReport_Form_enetreportviewtype', 'SalesLog')
    const label = rangeLabel(from, to)
    await page.evaluate(
      ({ fromUs, toUs, label }) => {
        const fromEl = document.querySelector('#GasPrivateprofitReport_Form_reportDateFrom')
        const toEl = document.querySelector('#GasPrivateprofitReport_Form_reportDateTo')
        const visible = document.querySelector('#GasPrivateprofitReport_Form_reportDate_EnetDRS')
        if (fromEl) fromEl.value = fromUs
        if (toEl) toEl.value = toUs
        if (visible) visible.value = label
      },
      { fromUs: cstoreDate(from), toUs: cstoreDate(to), label }
    )
    await page.click('#btnGasPrivateprofitReport_Filter_Search')
    await page
      .waitForSelector('#frmGasPrivateprofitReportOpForm_enetTable tbody tr', { timeout: 20_000 })
      .catch(() => {})
    await sleep(800)
    const html = await page.content()
    const imported = await options.onReport({ html, from, to })
    const count = imported && Number(imported.count) > 0 ? Number(imported.count) : 0
    log(`Sales Log ${from} to ${to}: ${imported.message || `${count} day(s)`}`)
    return {
      ok: imported.ok !== false,
      loginRequired: false,
      url: page.url(),
      from,
      to,
      count,
      message: imported.message || `${count} day(s) from the Sales Log`
    }
  } catch (err) {
    return { ok: false, loginRequired: false, url: page.url(), message: err.message || String(err) }
  } finally {
    await context.close()
  }
}

module.exports = { runCstoreSalesLog, REPORT_PATH, rangeLabel }
