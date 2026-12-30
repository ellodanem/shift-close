/**
 * index.js — harvest agent entry.
 * Daemon: local dashboard + scheduled keep-alive at 7am/7pm St. Lucia.
 * One-shot: node src/index.js --once --task=customer_accounts
 *            node src/index.js --once --task=vendor_invoices --month=2026-08 --vendor=Acado
 *            node src/index.js --once --task=fuel_invoices --month=2026-09
 *            node src/index.js --once --task=lpg_invoices --month=2026-08
 *            node src/index.js --once --task=cstore_day_reports [--date=2026-11-06]
 *            node src/index.js --once --task=cstore_sales_log
 *            node src/index.js --once --task=shop_stock_snapshot [--date=2026-12-30]
 *            node src/index.js --once --task=shop_stock_sales [--date=2026-12-30]
 *            node src/index.js --once --task=shop_stock_receipts
 *            node src/index.js --once --task=shop_stock
 */

require('dotenv').config()

const { loadConfig } = require('./config')
const { runCstoreKeepalive, runCstoreSignIn } = require('./cstoreKeepalive')
const { runFirstCustomerCreditReport } = require('./customerAccounts')
const { runVendorInvoices } = require('./vendorInvoices')
const { runFuelDeliveries } = require('./fuelDeliveries')
const { runCstoreDayReports, monthDates } = require('./cstoreDayReport')
const { runCstoreSalesLog } = require('./cstoreSalesLog')
const { runShopStockSnapshot, runShopStockSales, runShopStockReceipts, addDays } = require('./shopStock')
const { sendHeartbeat, sendTask, sendCustomerCreditImport, sendVendorInvoiceImport, sendVendorCheckImport, sendFuelInvoiceImport, sendCstoreDayReportImport, sendCstoreSalesLogImport, sendShopStockSnapshotImport, sendShopStockSalesImport, sendShopStockReceiptsImport, fetchShopStockStatus, fetchCstoreSaveEligibleDates, claimHarvestSync, reportHarvestSyncStep } = require('./shiftCloseClient')
const { executeSyncRun } = require('./syncRunner')
const { startSlotWatcher, startJobScheduleWatcher, zonedParts, monthForScope, nextKeepaliveLabel, describeCustomerSchedule, describeVendorSchedule, describeFuelSchedule, describeLpgSchedule, formatSlotHours } = require('./schedule')
const { isPaused, pauseAgent, getPauseInfo } = require('./agentState')
const { notifyCloudPaused } = require('./pauseNotify')
const ActivityLog = require('./activityLog')

const once = process.argv.includes('--once')
const noDashboard = process.argv.includes('--no-dashboard')
const taskArg = process.argv.find((a) => a.startsWith('--task='))
const taskName = taskArg ? taskArg.slice('--task='.length) : 'cstore_keepalive'
const monthArg = process.argv.find((a) => a.startsWith('--month='))
const monthKey = monthArg ? monthArg.slice('--month='.length) : null
const parsedMonth = monthKey && /^(\d{4})-(\d{2})$/.test(monthKey)
  ? { year: Number(monthKey.slice(0, 4)), month: Number(monthKey.slice(5, 7)) }
  : null
const customerArg = process.argv.find((a) => a.startsWith('--customer='))
const customerQuery = customerArg ? customerArg.slice('--customer='.length).trim() : ''
const vendorArg = process.argv.find((a) => a.startsWith('--vendor='))
const vendorQuery = vendorArg ? vendorArg.slice('--vendor='.length).trim() : ''
const fromArg = process.argv.find((a) => a.startsWith('--from='))
const fromQuery = fromArg ? fromArg.slice('--from='.length).trim() : ''
const harvestAll = process.argv.includes('--all')
const invoicesOnly = process.argv.includes('--invoices-only')

let httpServer = null
let stopSlotWatcher = null
let stopCustomerMonthly = null
let stopVendorMonthly = null
let stopFuelMonthly = null
let stopLpgMonthly = null
let stopShopStock = null
let stopSyncPoll = null
let running = false
let syncExecuting = false
let pauseNotified = false
let activityLog = null
let status = null

/**
 * How often to ask Shift Close whether a manual Sync is waiting. Every poll is a Vercel
 * function call plus database reads, so keep it slow: a Sync click starts within a minute.
 */
const SYNC_POLL_MS = 60_000

/** Skip the sync poll 11:00pm–5:30am (business time) so Vercel and Neon can idle overnight. */
const SYNC_QUIET_START_MIN = 23 * 60
const SYNC_QUIET_END_MIN = 5 * 60 + 30

function inSyncQuietHours(timeZone, now = new Date()) {
  if (process.env.QUIET_HOURS_DISABLED === '1') return false
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timeZone || 'America/St_Lucia',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(now)
  const hour = Number(parts.find((p) => p.type === 'hour')?.value || 0)
  const minute = Number(parts.find((p) => p.type === 'minute')?.value || 0)
  const mins = hour * 60 + minute
  return mins >= SYNC_QUIET_START_MIN || mins < SYNC_QUIET_END_MIN
}

/** True when Chrome is taken. Sync-owned calls may proceed while a sync run is between steps. */
function chromeBusy(options) {
  if (running) return true
  if (options && options.owned) return false
  return syncExecuting
}

function scheduleSummaryLabel(config) {
  const keep = nextKeepaliveLabel(config.timeZone, config.slotHours)
  const cust = describeCustomerSchedule(config.customerAccountsSchedule, config.timeZone)
  const vend = describeVendorSchedule(config.vendorInvoicesSchedule, config.timeZone)
  const fuel = describeFuelSchedule(config.fuelInvoicesSchedule, config.timeZone)
  const lpg = describeLpgSchedule(config.lpgInvoicesSchedule, config.timeZone)
  return `${keep} · ${cust} · ${vend} · ${fuel} · ${lpg} · Shop stock 10:00 PM, 11:00 PM, midnight, 7:00 AM`
}

function createLoginHooks(config) {
  return {
    onCloudflareWaiting: async ({ message }) => {
      if (activityLog) activityLog.add(message)
      if (status) {
        status.cloudflarePending = true
        status.cloudflareMessage = message
      }
    },
    onCloudflareCleared: async () => {
      if (status) {
        status.cloudflarePending = false
        status.cloudflareMessage = null
      }
    },
    onLoginFailure: async ({ reason, message }) => {
      if (isPaused() && pauseNotified) return
      pauseAgent(reason, message)
      pauseNotified = true
      if (activityLog) activityLog.add(`PAUSED: ${message}`)
      if (status) {
        status.paused = true
        status.cstoreSessionOk = false
        status.cstoreSessionAt = new Date().toISOString()
        if (reason === 'cloudflare_pending') {
          status.cloudflarePending = true
          status.cloudflareMessage = message
        }
      }
      await notifyCloudPaused(config, { reason, message })
    }
  }
}

function pushRecentTask(taskKey, taskStatus, message) {
  if (!status) return
  status.recentTasks.unshift({
    at: new Date().toISOString(),
    key: taskKey,
    status: taskStatus,
    message: message || ''
  })
  status.recentTasks = status.recentTasks.slice(0, 20)
}

async function recordJob(config, taskKey, startedAt, result, extraDetails = {}) {
  const finishedAt = new Date()
  const taskStatus = result.ok ? 'pass' : 'fail'
  console.log(`[Harvest] ${taskKey} ${taskStatus}: ${result.message}`)

  if (status) {
    status.lastJobKey = taskKey
    status.lastJobStatus = taskStatus
    status.lastJobMessage = result.message
    status.lastJobAt = finishedAt.toISOString()
    if (typeof result.loginRequired === 'boolean' || result.ok) {
      status.cstoreSessionOk = result.ok || result.loginRequired === false
      status.cstoreSessionAt = finishedAt.toISOString()
    }
    pushRecentTask(taskKey, taskStatus, result.message)
  }
  if (activityLog) {
    activityLog.add(`${taskKey} ${taskStatus}: ${result.message}`)
  }

  try {
    await sendTask(config, {
      taskKey,
      status: taskStatus,
      message: result.message,
      details: {
        url: result.url || null,
        loginRequired: Boolean(result.loginRequired),
        loginFailed: Boolean(result.loginFailed),
        cloudflarePending: Boolean(result.cloudflarePending),
        account: result.account || null,
        code: result.code || null,
        ...extraDetails
      },
      startedAt: startedAt.toISOString(),
      finishedAt: finishedAt.toISOString(),
      cstoreSessionOk: result.ok || result.loginRequired === false,
      paused: isPaused(),
      pauseReason: getPauseInfo()?.reason || null
    })
  } catch (err) {
    console.error('[Harvest] Failed to record task:', err.message)
    try {
      await sendHeartbeat(config, {
        cstoreSessionOk: Boolean(result.ok),
        paused: isPaused(),
        pauseReason: getPauseInfo()?.reason || null
      })
    } catch (hbErr) {
      console.error('[Harvest] Follow-up heartbeat failed:', hbErr.message)
    }
  }
}

async function runKeepaliveCycle(reason) {
  if (chromeBusy()) {
    console.log(`[Harvest] Skip ${reason} — a job is already running`)
    return
  }
  if (isPaused()) {
    const info = getPauseInfo()
    console.log(`[Harvest] Skip ${reason} — paused (${info?.reason || 'paused'})`)
    if (activityLog) activityLog.add(`Skipped keep-alive (${info?.message || 'paused'})`)
    return
  }

  running = true
  if (status) status.jobRunning = true
  const config = loadConfig()
  const startedAt = new Date()
  console.log(`[Harvest] Starting cstore_keepalive (${reason})`)
  if (activityLog) activityLog.add(`Keep-alive started (${reason})`)

  try {
    await sendHeartbeat(config, {
      paused: false,
      pauseReason: null
    })
    if (status) status.lastHeartbeatAt = new Date().toISOString()
  } catch (err) {
    console.error('[Harvest] Heartbeat failed:', err.message)
    if (status) status.lastHeartbeatError = err.message
  }

  let result
  try {
    result = await runCstoreKeepalive(config, createLoginHooks(config))
  } catch (err) {
    result = { ok: false, loginRequired: false, message: err.message || String(err) }
  }

  await recordJob(config, 'cstore_keepalive', startedAt, result, { reason })
  running = false
  if (status) status.jobRunning = false
  return result
}

/**
 * Read the Cstore printable Daily Report for the last few days (read-only) and send each page's HTML
 * to Shift Close for End of Day V2. Days the manager has not saved yet are skipped quietly.
 */
async function runCstoreDayReportsCycle(reason, options = {}) {
  if (chromeBusy(options)) {
    console.log(`[Harvest] Skip ${reason} — a job is already running`)
    return
  }
  if (isPaused()) {
    const info = getPauseInfo()
    console.log(`[Harvest] Skip ${reason} — paused (${info?.reason || 'paused'})`)
    if (activityLog) activityLog.add(`Skipped Cstore day reports (${info?.message || 'paused'})`)
    return
  }

  running = true
  if (status) status.jobRunning = true
  const config = loadConfig()
  const startedAt = new Date()
  console.log(`[Harvest] Starting cstore_day_reports (${reason})`)
  if (activityLog) activityLog.add(`Cstore day reports started (${reason})`)

  async function onDay({ date, html }) {
    try {
      const res = await sendCstoreDayReportImport(config, { date, html })
      if (res.saved) {
        return {
          ok: true,
          saved: true,
          complete: Boolean(res.complete),
          message: res.complete ? 'saved' : 'saved, waiting for deposits'
        }
      }
      return { ok: true, saved: false, reason: res.reason, message: res.message || 'not saved in Cstore yet' }
    } catch (err) {
      return { ok: false, saved: false, message: err.message || String(err) }
    }
  }

  let result
  try {
    result = await runCstoreDayReports(config, {
      ...(options.dates ? { dates: options.dates } : {}),
      onDay,
      // Only used when cstoreDayReportAutoSave is 'dry-run' or 'on' (off by default).
      getEligibleDates: async (dates) => {
        const sorted = [...dates].sort()
        return fetchCstoreSaveEligibleDates(config, sorted[0], sorted[sorted.length - 1])
      },
      log: (message) => {
        console.log(`[Harvest] ${message}`)
        if (activityLog) activityLog.add(message)
      },
      hooks: createLoginHooks(config)
    })
  } catch (err) {
    result = { ok: false, loginRequired: false, message: err.message || String(err) }
  }

  const days = Array.isArray(result.days) ? result.days : []
  await recordJob(config, 'cstore_day_reports', startedAt, { ...result, days: undefined }, { reason, days })
  running = false
  if (status) status.jobRunning = false
  return result
}

/**
 * Read Gas → Reports → Sales Log for the recent days and store the litres.
 * Separate from the day-report run: it does not start or save a day.
 */
async function runCstoreSalesLogCycle(reason, options = {}) {
  if (chromeBusy(options)) {
    console.log(`[Harvest] Skip ${reason} — a job is already running`)
    return
  }
  if (isPaused()) {
    const info = getPauseInfo()
    console.log(`[Harvest] Skip ${reason} — paused (${info?.reason || 'paused'})`)
    if (activityLog) activityLog.add(`Skipped Cstore sales log (${info?.message || 'paused'})`)
    return
  }

  running = true
  if (status) status.jobRunning = true
  const config = loadConfig()
  const startedAt = new Date()
  console.log(`[Harvest] Starting cstore_sales_log (${reason})`)
  if (activityLog) activityLog.add(`Cstore sales log started (${reason})`)

  let result
  try {
    result = await runCstoreSalesLog(config, {
      ...(options.dates ? { dates: options.dates } : {}),
      onReport: async ({ html }) => {
        const res = await sendCstoreSalesLogImport(config, { html })
        const count = Number(res.count) || 0
        return {
          ok: true,
          count,
          message: count ? `${count} day(s) saved` : 'no sales rows in that range'
        }
      },
      log: (message) => {
        console.log(`[Harvest] ${message}`)
        if (activityLog) activityLog.add(message)
      },
      hooks: createLoginHooks(config)
    })
  } catch (err) {
    result = { ok: false, loginRequired: false, message: err.message || String(err) }
  }

  await recordJob(config, 'cstore_sales_log', startedAt, result, { reason })
  running = false
  if (status) status.jobRunning = false
  return result
}

function shopStockLog(message) {
  console.log(`[Harvest] ${message}`)
  if (activityLog) activityLog.add(message)
}

async function runShopStockSnapshotCycle(reason, options = {}) {
  if (chromeBusy(options)) {
    console.log(`[Harvest] Skip ${reason} — a job is already running`)
    return
  }
  if (isPaused()) {
    const info = getPauseInfo()
    console.log(`[Harvest] Skip ${reason} — paused (${info?.reason || 'paused'})`)
    if (activityLog) activityLog.add(`Skipped shop stock snapshot (${info?.message || 'paused'})`)
    return
  }

  running = true
  if (status) status.jobRunning = true
  const config = loadConfig()
  const startedAt = new Date()
  console.log(`[Harvest] Starting shop_stock_snapshot (${reason})`)
  if (activityLog) activityLog.add(`Shop stock snapshot started (${reason})`)

  let result
  try {
    if (options.flagIfMissing) {
      const date = options.date
      const statusRow = await fetchShopStockStatus(config, date).catch(() => null)
      if (statusRow && statusRow.harvestSnapshot) {
        result = { ok: true, message: `Snapshot for ${date} is already saved` }
      } else {
        result = {
          ok: false,
          message: `No Item inventory snapshot was saved for ${date}. Last night's count cannot be rebuilt.`
        }
      }
    } else {
      result = await runShopStockSnapshot(config, {
        date: options.date,
        skipIfPresent: options.skipIfPresent !== false,
        hasSnapshot: async (date) => {
          const statusRow = await fetchShopStockStatus(config, date).catch(() => null)
          return Boolean(statusRow && statusRow.harvestSnapshot)
        },
        onReport: async ({ businessDate, rows }) => {
          const res = await sendShopStockSnapshotImport(config, {
            businessDate,
            rows,
            skipIfPresent: options.skipIfPresent !== false,
            fileName: 'Cstore Item inventory'
          })
          if (res.skipped) {
            return { ok: true, skipped: true, message: res.message || `Snapshot for ${businessDate} is already saved` }
          }
          return {
            ok: true,
            message: `${res.itemCount || rows.length - 1} items saved for ${businessDate}`
          }
        },
        log: shopStockLog,
        hooks: createLoginHooks(config)
      })
    }
  } catch (err) {
    result = { ok: false, loginRequired: false, message: err.message || String(err) }
  }

  await recordJob(config, 'shop_stock_snapshot', startedAt, result, { reason, date: options.date || result?.businessDate || null })
  running = false
  if (status) status.jobRunning = false
  return result
}

async function runShopStockSalesCycle(reason, options = {}) {
  if (chromeBusy(options)) {
    console.log(`[Harvest] Skip ${reason} — a job is already running`)
    return
  }
  if (isPaused()) {
    const info = getPauseInfo()
    console.log(`[Harvest] Skip ${reason} — paused (${info?.reason || 'paused'})`)
    if (activityLog) activityLog.add(`Skipped shop stock sales (${info?.message || 'paused'})`)
    return
  }

  running = true
  if (status) status.jobRunning = true
  const config = loadConfig()
  const startedAt = new Date()
  console.log(`[Harvest] Starting shop_stock_sales (${reason})`)
  if (activityLog) activityLog.add(`Shop stock sales started (${reason})`)

  let result
  try {
    result = await runShopStockSales(config, {
      ...(options.dates ? { dates: options.dates } : {}),
      ...(options.date ? { date: options.date } : {}),
      onReport: async ({ businessDate, fileBase64, fileName }) => {
        const res = await sendShopStockSalesImport(config, { businessDate, fileBase64, fileName })
        return {
          ok: true,
          message: `${res.itemCount || 0} items, ${res.totalSold || 0} sold`
        }
      },
      log: shopStockLog,
      hooks: createLoginHooks(config)
    })
  } catch (err) {
    result = { ok: false, loginRequired: false, message: err.message || String(err) }
  }

  await recordJob(config, 'shop_stock_sales', startedAt, result, { reason })
  running = false
  if (status) status.jobRunning = false
  return result
}

async function runShopStockReceiptsCycle(reason, options = {}) {
  if (chromeBusy(options)) {
    console.log(`[Harvest] Skip ${reason} — a job is already running`)
    return
  }
  if (isPaused()) {
    const info = getPauseInfo()
    console.log(`[Harvest] Skip ${reason} — paused (${info?.reason || 'paused'})`)
    if (activityLog) activityLog.add(`Skipped shop stock receipts (${info?.message || 'paused'})`)
    return
  }

  running = true
  if (status) status.jobRunning = true
  const config = loadConfig()
  const startedAt = new Date()
  console.log(`[Harvest] Starting shop_stock_receipts (${reason})`)
  if (activityLog) activityLog.add(`Shop stock receipts started (${reason})`)

  let result
  try {
    result = await runShopStockReceipts(config, {
      onReport: async ({ invoices }) => {
        const res = await sendShopStockReceiptsImport(config, { invoices })
        return {
          ok: true,
          saved: res.saved || 0,
          message: `${res.saved || 0} item line(s) from ${invoices.length} invoice(s)`
        }
      },
      log: shopStockLog,
      hooks: createLoginHooks(config)
    })
  } catch (err) {
    result = { ok: false, loginRequired: false, message: err.message || String(err) }
  }

  await recordJob(config, 'shop_stock_receipts', startedAt, result, { reason })
  running = false
  if (status) status.jobRunning = false
  return result
}

async function runShopStockWindow(reason) {
  const config = loadConfig()
  const { ymd: today, hour } = zonedParts(config.timeZone || 'America/St_Lucia')
  if (hour === 7) {
    const yesterday = addDays(today, -1)
    await runShopStockSnapshotCycle(`${reason}:morning`, { date: yesterday, flagIfMissing: true })
    await runShopStockSalesCycle(`${reason}:morning`, { dates: [yesterday] })
    await runShopStockReceiptsCycle(`${reason}:morning`)
    return
  }
  const businessDate = hour === 0 ? addDays(today, -1) : today
  await runShopStockSnapshotCycle(reason, { date: businessDate, skipIfPresent: true })
  const salesDates = hour === 0 ? [businessDate, today] : [businessDate]
  await runShopStockSalesCycle(reason, { dates: salesDates })
  await runShopStockReceiptsCycle(reason)
}

function startShopStockWatcher(timeZone) {
  const seen = new Set()
  const hours = [0, 7, 22, 23]
  const timer = setInterval(() => {
    const parts = zonedParts(timeZone)
    if (!hours.includes(parts.hour) || parts.minute > 20) return
    const key = `${parts.ymd}-${String(parts.hour).padStart(2, '0')}`
    if (seen.has(key)) return
    if (chromeBusy() || isPaused()) return
    seen.add(key)
    runShopStockWindow(`shop-stock:${key}`).catch((err) => {
      console.error('[Harvest] Shop stock error:', err)
    })
    if (seen.size > 20) {
      const keep = [...seen].slice(-10)
      seen.clear()
      keep.forEach((k) => seen.add(k))
    }
  }, 30_000)
  return () => clearInterval(timer)
}

async function runCstoreSignInCycle(reason) {
  if (chromeBusy()) {
    console.log(`[Harvest] Skip ${reason} — a job is already running`)
    return
  }

  running = true
  if (status) status.jobRunning = true
  const config = loadConfig()
  const startedAt = new Date()
  console.log(`[Harvest] Starting cstore_sign_in (${reason})`)
  if (activityLog) activityLog.add(`Cstore sign-in started (${reason})`)

  let result
  try {
    result = await runCstoreSignIn(config)
  } catch (err) {
    result = { ok: false, loginRequired: true, message: err.message || String(err) }
  }

  if (result.ok && status) {
    status.cstoreSessionOk = true
    status.cstoreSessionAt = new Date().toISOString()
  }

  await recordJob(config, 'cstore_sign_in', startedAt, result, { reason })
  running = false
  if (status) status.jobRunning = false
  return result
}

async function runCustomerAccountsCycle(reason, options = {}) {
  if (chromeBusy(options)) {
    console.log(`[Harvest] Skip ${reason} — a job is already running`)
    return
  }
  if (isPaused()) {
    const info = getPauseInfo()
    console.log(`[Harvest] Skip ${reason} — paused (${info?.reason || 'paused'})`)
    if (activityLog) activityLog.add(`Skipped customer accounts (${info?.message || 'paused'})`)
    return
  }

  running = true
  if (status) status.jobRunning = true
  const config = loadConfig()
  const startedAt = new Date()

  let monthOpts = parsedMonth
  if (options.year && options.month) {
    monthOpts = { year: Number(options.year), month: Number(options.month) }
  } else if (options.month && /^(\d{4})-(\d{2})$/.test(options.month)) {
    monthOpts = {
      year: Number(options.month.slice(0, 4)),
      month: Number(options.month.slice(5, 7))
    }
  }
  const runAll =
    Boolean(options.customer)
      ? false
      : options.all === true ||
        options.from ||
        harvestAll ||
        // Manual dashboard / scheduled runs default to the full customer list
        String(reason).startsWith('manual') ||
        String(reason).startsWith('sched') ||
        String(reason).startsWith('monthly')

  console.log(
    `[Harvest] Starting customer_accounts (${reason}${monthOpts ? ` ${monthOpts.year}-${String(monthOpts.month).padStart(2, '0')}` : ''}${
      options.customer || customerQuery
        ? ` ${options.customer || customerQuery}`
        : options.from || fromQuery
          ? ` from ${options.from || fromQuery}`
          : runAll
            ? ' all'
            : ''
    })`
  )
  if (activityLog) activityLog.add(`Customer accounts started (${reason})`)

  try {
    await sendHeartbeat(config, {
      paused: false,
      pauseReason: null
    })
    if (status) status.lastHeartbeatAt = new Date().toISOString()
  } catch (err) {
    console.error('[Harvest] Heartbeat failed:', err.message)
  }

  let extra = { reason }
  const summaries = []

  async function importCaptured(captured) {
    if (!captured.ok || !captured.html) {
      summaries.push({
        account: captured.account,
        ok: false,
        message: captured.message,
        added: Boolean(captured.added)
      })
      return captured
    }
    try {
      const imported = await sendCustomerCreditImport(config, {
        account: captured.account,
        year: captured.year,
        month: captured.month,
        html: captured.html,
        updateSnapshot: true
      })
      const message = imported.empty
        ? `${captured.account}: no activity this month (opening ${imported.opening})`
        : `${captured.account}: imported ${imported.imported} line(s)`
      console.log(`[Harvest] ${message}`)
      summaries.push({
        account: captured.account,
        ok: true,
        imported: imported.imported,
        empty: imported.empty,
        opening: imported.opening,
        added: Boolean(captured.added)
      })
      return { ...captured, ok: true, message, html: undefined }
    } catch (err) {
      const message = `Cstore report captured but Shift Close import failed: ${err.message}`
      console.error(`[Harvest] ${captured.account}: ${message}`)
      summaries.push({
        account: captured.account,
        ok: false,
        message,
        added: Boolean(captured.added)
      })
      return { ...captured, ok: false, message, html: undefined }
    }
  }

  let result
  try {
    result = await runFirstCustomerCreditReport(config, {
      ...(monthOpts || {}),
      customer: options.customer || customerQuery || undefined,
      from: options.from || fromQuery || undefined,
      all: runAll,
      onAccount: importCaptured,
      hooks: createLoginHooks(config)
    })
  } catch (err) {
    result = { ok: false, loginRequired: false, message: err.message || String(err) }
  }

  if (summaries.length > 0) {
    extra = { reason, accounts: summaries }
    const failed = summaries.filter((s) => !s.ok)
    const addedCount = summaries.filter((s) => s.added).length
    const importedCount = summaries.filter((s) => s.ok).length
    result = {
      ...result,
      ok: failed.length === 0 && result.ok !== false,
      html: undefined,
      message:
        summaries.length === 1
          ? summaries[0].message || result.message
          : `${importedCount} imported, ${failed.length} failed${
              addedCount ? `, ${addedCount} new name(s)` : ''
            }`
    }
  } else if (result.ok && result.html) {
    result = await importCaptured(result)
    extra = { reason, accounts: summaries }
  }

  await recordJob(config, 'customer_accounts', startedAt, result, extra)
  running = false
  if (status) status.jobRunning = false
  return result
}

async function runVendorInvoicesCycle(reason, options = {}) {
  if (chromeBusy(options)) {
    console.log(`[Harvest] Skip ${reason} — a job is already running`)
    return
  }
  if (isPaused()) {
    const info = getPauseInfo()
    console.log(`[Harvest] Skip ${reason} — paused (${info?.reason || 'paused'})`)
    if (activityLog) activityLog.add(`Skipped vendor invoices (${info?.message || 'paused'})`)
    return
  }

  running = true
  if (status) status.jobRunning = true
  const config = loadConfig()
  const startedAt = new Date()

  let monthOpts = parsedMonth
  if (options.year && options.month) {
    monthOpts = { year: Number(options.year), month: Number(options.month) }
  } else if (options.month && /^(\d{4})-(\d{2})$/.test(options.month)) {
    monthOpts = {
      year: Number(options.month.slice(0, 4)),
      month: Number(options.month.slice(5, 7))
    }
  }
  const vendorName = (options.vendor || vendorQuery || '').trim()
  const harvestVendorsAll = options.all === true || (harvestAll && !vendorName)

  console.log(
    `[Harvest] Starting vendor_invoices (${reason}${monthOpts ? ` ${monthOpts.year}-${String(monthOpts.month).padStart(2, '0')}` : ''}${
      vendorName ? ` ${vendorName}` : harvestVendorsAll ? ' all' : ''
    })`
  )
  if (activityLog) activityLog.add(`Vendor invoices started (${reason})`)

  try {
    await sendHeartbeat(config, {
      paused: false,
      pauseReason: null
    })
    if (status) status.lastHeartbeatAt = new Date().toISOString()
  } catch (err) {
    console.error('[Harvest] Heartbeat failed:', err.message)
  }

  let extra = { reason }
  const summaries = []
  let checkTabError = null

  function sameVendor(summary, vendorName) {
    const key = String(vendorName || '').trim().toLowerCase()
    if (!key) return false
    return [summary.cstoreName, summary.vendor].some(
      (name) => String(name || '').trim().toLowerCase() === key
    )
  }

  function appendNote(summary, note) {
    if (!note) return
    summary.message = summary.message ? `${summary.message}; ${note}` : note
  }

  async function importCaptured(captured) {
    const cstoreCount = captured.invoices?.length ?? 0
    if (!captured.ok) {
      summaries.push({
        vendor: captured.vendor,
        cstoreName: captured.vendor,
        ok: false,
        message: captured.message,
        cstoreCount,
        shiftCloseCount: undefined,
        created: 0,
        skipped: 0,
        suffixed: [],
        vendorCreated: false,
        checks: []
      })
      return captured
    }
    if (!captured.invoices || captured.invoices.length === 0) {
      let shiftCloseCount
      let message = captured.message || `${captured.vendor}: no invoices this month`
      try {
        const imported = await sendVendorInvoiceImport(config, {
          vendor: captured.vendor,
          year: captured.year,
          month: captured.month,
          invoices: []
        })
        shiftCloseCount = imported.shiftCloseCount
        if (imported.shiftCloseCount > 0) {
          message = `${captured.vendor}: Cstore 0, Shift Close ${imported.shiftCloseCount} (no new invoices this month)`
        }
      } catch {
        shiftCloseCount = undefined
      }
      console.log(`[Harvest] ${message}`)
      summaries.push({
        vendor: captured.vendor,
        cstoreName: captured.vendor,
        ok: true,
        message,
        cstoreCount: 0,
        shiftCloseCount,
        created: 0,
        skipped: 0,
        suffixed: [],
        vendorCreated: false,
        checks: []
      })
      return { ...captured, message, invoices: undefined }
    }
    try {
      const imported = await sendVendorInvoiceImport(config, {
        vendor: captured.vendor,
        year: captured.year,
        month: captured.month,
        invoices: captured.invoices || []
      })
      const message =
        imported.message ||
        `${imported.vendorName || captured.vendor}: Cstore ${imported.cstoreCount ?? cstoreCount}, Shift Close ${imported.shiftCloseCount}, added ${imported.created}, skipped ${imported.skipped}`
      console.log(`[Harvest] ${message}`)
      summaries.push({
        vendor: imported.vendorName || captured.vendor,
        cstoreName: captured.vendor,
        ok: imported.errors && imported.errors.length > 0 ? false : true,
        message,
        cstoreCount: imported.cstoreCount ?? cstoreCount,
        shiftCloseCount: imported.shiftCloseCount,
        created: imported.created,
        skipped: imported.skipped,
        suffixed: imported.suffixed || [],
        vendorCreated: Boolean(imported.vendorCreated),
        checks: []
      })
      return { ...captured, ok: !imported.errors?.length, message, invoices: undefined }
    } catch (err) {
      const message = `Cstore invoices captured but Shift Close import failed: ${err.message}`
      console.error(`[Harvest] ${captured.vendor}: ${message}`)
      summaries.push({
        vendor: captured.vendor,
        cstoreName: captured.vendor,
        ok: false,
        message,
        cstoreCount,
        shiftCloseCount: undefined,
        created: 0,
        skipped: 0,
        suffixed: [],
        vendorCreated: false,
        checks: []
      })
      return { ...captured, ok: false, message, invoices: undefined }
    }
  }

  async function importChecks(captured) {
    if (!captured.ok && !captured.vendor) {
      checkTabError = captured.message || 'Could not open By Check/EFT'
      return captured
    }

    let summary = summaries.find((row) => sameVendor(row, captured.vendor))
    if (!summary) {
      summary = {
        vendor: captured.vendor,
        cstoreName: captured.vendor,
        ok: true,
        message: '',
        cstoreCount: 0,
        created: 0,
        skipped: 0,
        suffixed: [],
        vendorCreated: false,
        checks: []
      }
      summaries.push(summary)
    }
    if (!summary.checks) summary.checks = []

    if (!captured.ok) {
      summary.ok = false
      appendNote(summary, captured.message || 'Check scrape failed')
      return captured
    }

    const eftNote = captured.skippedEft ? `${captured.skippedEft} EFT skipped` : ''
    const otherNote = captured.skippedOther ? `${captured.skippedOther} row(s) were not checks` : ''
    if (!captured.checks || captured.checks.length === 0) {
      const note = [eftNote, otherNote].filter(Boolean).join(', ')
      appendNote(summary, note)
      return captured
    }

    try {
      const imported = await sendVendorCheckImport(config, {
        vendor: captured.vendor,
        year: captured.year,
        month: captured.month,
        checks: captured.checks
      })
      summary.checks = imported.checks || []
      const note = [imported.message, eftNote, otherNote].filter(Boolean).join('; ')
      appendNote(summary, note)
      if (imported.errors && imported.errors.length) summary.ok = false
      console.log(`[Harvest] ${imported.message || note}`)
    } catch (err) {
      summary.ok = false
      appendNote(summary, `checks failed: ${err.message}`)
      console.error(`[Harvest] ${captured.vendor}: checks failed: ${err.message}`)
    }
    return captured
  }

  let result
  try {
    result = await runVendorInvoices(config, {
      ...(monthOpts || {}),
      vendor: vendorName || undefined,
      all: harvestVendorsAll || !vendorName,
      onVendor: importCaptured,
      onVendorChecks: invoicesOnly ? undefined : importChecks,
      hooks: createLoginHooks(config)
    })
  } catch (err) {
    result = { ok: false, loginRequired: false, message: err.message || String(err) }
  }

  if (summaries.length > 0) {
    extra = { reason, vendors: summaries }
    const failed = summaries.filter((s) => !s.ok)
    const addedCount = summaries.filter((s) => s.vendorCreated).length
    const suffixedCount = summaries.reduce((n, s) => n + (s.suffixed?.length || 0), 0)
    const importedCount = summaries.filter((s) => s.ok).length
    const checksPrepared = summaries.reduce(
      (count, summary) => count + (summary.checks || []).filter((check) => check.action === 'create').length,
      0
    )
    const checksHeld = summaries.reduce(
      (count, summary) =>
        count + (summary.checks || []).filter((check) => check.action === 'skip_mismatch').length,
      0
    )
    const checkNote = [
      checksPrepared ? `${checksPrepared} check(s) prepared` : '',
      checksHeld ? `${checksHeld} check(s) not created` : '',
      checkTabError || ''
    ]
      .filter(Boolean)
      .join(', ')
    result = {
      ...result,
      ok: failed.length === 0 && result.ok !== false && !checkTabError,
      invoices: undefined,
      message:
        summaries.length === 1
          ? [summaries[0].message || result.message, checkTabError].filter(Boolean).join('; ')
          : `${importedCount} imported, ${failed.length} failed${
              addedCount ? `, ${addedCount} new vendor(s)` : ''
            }${suffixedCount ? `, ${suffixedCount} numbered with a letter` : ''}${
              checkNote ? `, ${checkNote}` : ''
            }`
    }
  }

  if (checkTabError && summaries.length === 0 && result) {
    result = {
      ...result,
      ok: false,
      message: [result.message, checkTabError].filter(Boolean).join('; ')
    }
  }

  await recordJob(config, 'vendor_invoices', startedAt, result, extra)
  running = false
  if (status) status.jobRunning = false
  return result
}

async function runFuelInvoicesCycle(reason, options = {}) {
  if (chromeBusy(options)) {
    console.log(`[Harvest] Skip ${reason} — a job is already running`)
    return
  }
  if (isPaused()) {
    const info = getPauseInfo()
    console.log(`[Harvest] Skip ${reason} — paused (${info?.reason || 'paused'})`)
    if (activityLog) activityLog.add(`Skipped fuel invoices (${info?.message || 'paused'})`)
    return
  }

  running = true
  if (status) status.jobRunning = true
  const config = loadConfig()
  const startedAt = new Date()

  let monthOpts = parsedMonth
  if (options.year && options.month) {
    monthOpts = { year: Number(options.year), month: Number(options.month) }
  } else if (options.month && /^(\d{4})-(\d{2})$/.test(options.month)) {
    monthOpts = {
      year: Number(options.month.slice(0, 4)),
      month: Number(options.month.slice(5, 7))
    }
  }

  console.log(
    `[Harvest] Starting fuel_invoices (${reason}${monthOpts ? ` ${monthOpts.year}-${String(monthOpts.month).padStart(2, '0')}` : ''})`
  )
  if (activityLog) activityLog.add(`Fuel invoices started (${reason})`)

  try {
    await sendHeartbeat(config, {
      paused: false,
      pauseReason: null
    })
    if (status) status.lastHeartbeatAt = new Date().toISOString()
  } catch (err) {
    console.error('[Harvest] Heartbeat failed:', err.message)
  }

  let result
  try {
    result = await runFuelDeliveries(config, {
      ...(monthOpts || {}),
      hooks: createLoginHooks(config)
    })
  } catch (err) {
    result = { ok: false, loginRequired: false, message: err.message || String(err) }
  }

  const extra = { reason }
  if (result?.ok && Array.isArray(result.invoices)) {
    try {
      const imported = await sendFuelInvoiceImport(config, {
        year: result.year,
        month: result.month,
        type: 'Fuel',
        invoices: result.invoices
      })
      result = {
        ...result,
        ok: !imported.errors?.length,
        message:
          imported.message ||
          `Fuel: Cstore unpaid ${imported.cstoreCount}, added ${imported.created}, skipped ${imported.skipped}` +
            (imported.volumesUpdated ? `, volumes ${imported.volumesUpdated}` : ''),
        invoices: undefined
      }
      extra.created = imported.created
      extra.skipped = imported.skipped
      extra.cstoreCount = imported.cstoreCount
      extra.volumesUpdated = imported.volumesUpdated
    } catch (err) {
      result = {
        ...result,
        ok: false,
        message: `Cstore fuel deliveries captured but Shift Close import failed: ${err.message}`,
        invoices: undefined
      }
    }
  }

  await recordJob(config, 'fuel_invoices', startedAt, result, extra)
  running = false
  if (status) status.jobRunning = false
  return result
}

async function runLpgInvoicesCycle(reason, options = {}) {
  if (chromeBusy(options)) {
    console.log(`[Harvest] Skip ${reason} — a job is already running`)
    return
  }
  if (isPaused()) {
    const info = getPauseInfo()
    console.log(`[Harvest] Skip ${reason} — paused (${info?.reason || 'paused'})`)
    if (activityLog) activityLog.add(`Skipped LPG invoices (${info?.message || 'paused'})`)
    return
  }

  running = true
  if (status) status.jobRunning = true
  const config = loadConfig()
  const startedAt = new Date()

  let monthOpts = parsedMonth
  if (options.year && options.month) {
    monthOpts = { year: Number(options.year), month: Number(options.month) }
  } else if (options.month && /^(\d{4})-(\d{2})$/.test(options.month)) {
    monthOpts = {
      year: Number(options.month.slice(0, 4)),
      month: Number(options.month.slice(5, 7))
    }
  }

  console.log(
    `[Harvest] Starting lpg_invoices (${reason}${monthOpts ? ` ${monthOpts.year}-${String(monthOpts.month).padStart(2, '0')}` : ''})`
  )
  if (activityLog) activityLog.add(`LPG invoices started (${reason})`)

  try {
    await sendHeartbeat(config, {
      paused: false,
      pauseReason: null
    })
    if (status) status.lastHeartbeatAt = new Date().toISOString()
  } catch (err) {
    console.error('[Harvest] Heartbeat failed:', err.message)
  }

  let result
  try {
    result = await runVendorInvoices(config, {
      ...(monthOpts || {}),
      rubisLpg: true,
      hooks: createLoginHooks(config)
    })
  } catch (err) {
    result = { ok: false, loginRequired: false, message: err.message || String(err) }
  }

  const extra = { reason, vendor: result?.vendor || 'Rubis West Indies' }
  const invoices = Array.isArray(result?.invoices)
    ? result.invoices
    : Array.isArray(result?.results?.[0]?.invoices)
      ? result.results[0].invoices
      : null

  if (result?.ok && Array.isArray(invoices)) {
    try {
      const imported = await sendFuelInvoiceImport(config, {
        year: result.year || monthOpts?.year,
        month: result.month || monthOpts?.month,
        type: 'LPG',
        invoices
      })
      result = {
        ...result,
        ok: !imported.errors?.length,
        message:
          imported.message ||
          `LPG: Cstore ${imported.cstoreCount}, added ${imported.created}, skipped ${imported.skipped}`,
        invoices: undefined,
        results: undefined
      }
      extra.created = imported.created
      extra.skipped = imported.skipped
      extra.cstoreCount = imported.cstoreCount
    } catch (err) {
      result = {
        ...result,
        ok: false,
        message: `Cstore Rubis invoices captured but Shift Close import failed: ${err.message}`,
        invoices: undefined,
        results: undefined
      }
    }
  } else if (result?.ok) {
    result = {
      ...result,
      invoices: undefined,
      results: undefined
    }
  }

  await recordJob(config, 'lpg_invoices', startedAt, result, extra)
  running = false
  if (status) status.jobRunning = false
  return result
}

/**
 * LPG deliveries land on the last days of a month, often after that month was
 * synced. Read the month before the sync month first so late invoices are not lost.
 * Invoices already in Shift Close are skipped by the import.
 */
async function runLpgSyncJob(options) {
  const prevDate = new Date(Date.UTC(options.year, options.month - 2, 1, 12))
  const prev = { year: prevDate.getUTCFullYear(), month: prevDate.getUTCMonth() + 1 }
  const prevLabel = `${prev.year}-${String(prev.month).padStart(2, '0')}`

  const earlier = await runLpgInvoicesCycle('sync', { ...options, ...prev })
  if (!earlier) return earlier
  if (earlier.cloudflarePending || earlier.loginFailed) return earlier

  const current = await runLpgInvoicesCycle('sync', options)
  if (!current) return current
  const message = `${prevLabel}: ${earlier.message || (earlier.ok ? 'ok' : 'failed')} | ${current.message || ''}`.trim()
  return { ...current, ok: Boolean(earlier.ok && current.ok), message }
}

/**
 * Last sync step: read the Cstore daily reports. The sync month is the current month in the
 * usual case, so use the normal recent-days window (it also reaches back across a month change
 * and picks up days saved late). For any other month, read every day of that month.
 */
async function runCstoreDayReportsSyncJob(month) {
  const config = loadConfig()
  const { ymd: today } = zonedParts(config.timeZone || 'America/St_Lucia')
  const isCurrentMonth = today.slice(0, 7) === `${month.year}-${String(month.month).padStart(2, '0')}`
  const options = { owned: true }
  if (!isCurrentMonth) {
    const dates = monthDates(month.year, month.month, today)
    if (dates.length === 0) return { ok: true, message: 'No days to read yet in that month' }
    options.dates = dates
  }
  return runCstoreDayReportsCycle('sync', options)
}

async function runSyncJob(taskKey, month) {
  const options = { year: month.year, month: month.month, all: true, owned: true }
  if (taskKey === 'customer_accounts') return runCustomerAccountsCycle('sync', options)
  if (taskKey === 'vendor_invoices') return runVendorInvoicesCycle('sync', options)
  if (taskKey === 'fuel_invoices') return runFuelInvoicesCycle('sync', options)
  if (taskKey === 'lpg_invoices') return runLpgSyncJob(options)
  if (taskKey === 'cstore_day_reports') return runCstoreDayReportsSyncJob(month)
  if (taskKey === 'cstore_sales_log') return runCstoreSalesLogCycle('sync', { owned: true })
  return { ok: false, message: `Unknown sync step ${taskKey}` }
}

async function pollSyncOnce() {
  if (syncExecuting || running || isPaused()) return
  const config = loadConfig()
  if (!config.vercelUrl || !config.agentSecret) return
  if (inSyncQuietHours(config.timeZone)) return
  syncExecuting = true
  try {
    const claimed = await claimHarvestSync(config)
    if (!claimed?.run) return
    const month = `${claimed.run.year}-${String(claimed.run.month).padStart(2, '0')}`
    console.log(`[Harvest] Sync claimed ${month} (${claimed.run.id})`)
    if (activityLog) activityLog.add(`Sync claimed ${month}`)
    await executeSyncRun({
      run: claimed.run,
      isPaused,
      pauseMessage: () => getPauseInfo()?.message || getPauseInfo()?.reason || 'Paused',
      reportStep: (step) => reportHarvestSyncStep(config, step),
      runJob: runSyncJob
    })
  } catch (err) {
    console.error('[Harvest] Sync poll failed:', err.message)
    if (activityLog) activityLog.add(`Sync poll failed: ${err.message}`)
  } finally {
    syncExecuting = false
  }
}

function startDashboard(config) {
  const { createDashboardServer } = require('./dashboard/server')
  const app = createDashboardServer(config, activityLog, status, {
    runKeepalive: runKeepaliveCycle,
    runCstoreSignIn: runCstoreSignInCycle,
    runCustomerAccounts: runCustomerAccountsCycle,
    runVendorInvoices: runVendorInvoicesCycle,
    runFuelInvoices: runFuelInvoicesCycle,
    runLpgInvoices: runLpgInvoicesCycle,
    runCstoreDayReports: runCstoreDayReportsCycle,
    runCstoreSalesLog: runCstoreSalesLogCycle,
    runShopStockSnapshot: runShopStockSnapshotCycle,
    runShopStockSales: runShopStockSalesCycle,
    runShopStockReceipts: runShopStockReceiptsCycle,
    onResume: () => {
      pauseNotified = false
      if (status) {
        status.paused = false
        status.cloudflarePending = false
        status.cloudflareMessage = null
      }
      const cfg = loadConfig()
      sendHeartbeat(cfg, { paused: false, pauseReason: null }).catch(() => {})
    }
  })
  const port = config.dashboardPort || 3921
  httpServer = app.listen(port, '127.0.0.1', () => {
    console.log(`[Harvest] Dashboard at http://127.0.0.1:${port}`)
    activityLog.add('Harvest agent started')
  })
  httpServer.on('error', (err) => {
    console.error('[Harvest] Dashboard listen error:', err)
  })
}

function start() {
  const config = loadConfig()
  activityLog = new ActivityLog()
  status = {
    cstoreSessionOk: null,
    cstoreSessionAt: null,
    lastJobKey: null,
    lastJobStatus: null,
    lastJobMessage: null,
    lastJobAt: null,
    lastHeartbeatAt: null,
    lastHeartbeatError: null,
    jobRunning: false,
    paused: isPaused(),
    cloudflarePending: false,
    cloudflareMessage: null,
    recentTasks: [],
    nextSlotLabel: scheduleSummaryLabel(config)
  }

  console.log(
    `[Harvest] agentKey=${config.agentKey} vercelUrl=${config.vercelUrl || '(not set)'} slots=${formatSlotHours(config.slotHours)} ${config.timeZone}`
  )

  if (!config.vercelUrl || !config.agentSecret) {
    console.warn(
      '[Harvest] Open the dashboard to set vercelUrl and harvest secret, or copy config.example.json'
    )
  }

  if (!noDashboard) {
    startDashboard(config)
  }

  if (isPaused()) {
    const info = getPauseInfo()
    console.warn(`[Harvest] Agent is PAUSED: ${info?.message || info?.reason}`)
    activityLog.add(`Paused: ${info?.message || info?.reason}`)
  }

  if (config.runOnStart && !isPaused() && config.vercelUrl && config.agentSecret) {
    runKeepaliveCycle('startup').catch((err) => {
      console.error('[Harvest] Startup keep-alive error:', err)
    })
  }

  stopSlotWatcher = startSlotWatcher({
    timeZone: config.timeZone,
    getSlotHours: () => loadConfig().slotHours,
    onSlot: async (key) => {
      const keep = await runKeepaliveCycle(`slot:${key}`)
      // Right after a good keep-alive the session is fresh: pick up the Cstore daily reports too.
      if (keep && keep.ok) {
        await runCstoreDayReportsCycle(`slot:${key}`).catch((err) => {
          console.error('[Harvest] Cstore day reports error:', err)
        })
        await runCstoreSalesLogCycle(`slot:${key}`).catch((err) => {
          console.error('[Harvest] Cstore sales log error:', err)
        })
      }
    }
  })

  stopCustomerMonthly = startJobScheduleWatcher({
    timeZone: config.timeZone,
    getSchedule: () => loadConfig().customerAccountsSchedule,
    onFire: ({ key, frequency }) => {
      const cfg = loadConfig()
      const sched = cfg.customerAccountsSchedule
      const target = monthForScope(cfg.timeZone, sched.monthScope)
      const month = `${target.year}-${String(target.month).padStart(2, '0')}`
      activityLog?.add(`Scheduled customer accounts (${frequency}, ${month})`)
      return runCustomerAccountsCycle(`sched:${key}`, {
        year: target.year,
        month: target.month,
        all: sched.all !== false
      })
    }
  })

  stopVendorMonthly = startJobScheduleWatcher({
    timeZone: config.timeZone,
    getSchedule: () => loadConfig().vendorInvoicesSchedule,
    onFire: ({ key, frequency }) => {
      const cfg = loadConfig()
      const sched = cfg.vendorInvoicesSchedule
      const target = monthForScope(cfg.timeZone, sched.monthScope)
      const month = `${target.year}-${String(target.month).padStart(2, '0')}`
      activityLog?.add(`Scheduled vendor invoices (${frequency}, ${month})`)
      return runVendorInvoicesCycle(`sched:${key}`, {
        year: target.year,
        month: target.month,
        all: sched.all !== false
      })
    }
  })

  stopFuelMonthly = startJobScheduleWatcher({
    timeZone: config.timeZone,
    getSchedule: () => loadConfig().fuelInvoicesSchedule,
    onFire: ({ key, frequency }) => {
      const cfg = loadConfig()
      const sched = cfg.fuelInvoicesSchedule
      const target = monthForScope(cfg.timeZone, sched.monthScope)
      const month = `${target.year}-${String(target.month).padStart(2, '0')}`
      activityLog?.add(`Scheduled fuel invoices (${frequency}, ${month})`)
      return runFuelInvoicesCycle(`sched:${key}`, {
        year: target.year,
        month: target.month
      })
    }
  })

  stopShopStock = startShopStockWatcher(config.timeZone)

  stopLpgMonthly = startJobScheduleWatcher({
    timeZone: config.timeZone,
    getSchedule: () => loadConfig().lpgInvoicesSchedule,
    onFire: ({ key, frequency }) => {
      const cfg = loadConfig()
      const sched = cfg.lpgInvoicesSchedule
      const target = monthForScope(cfg.timeZone, sched.monthScope)
      const month = `${target.year}-${String(target.month).padStart(2, '0')}`
      activityLog?.add(`Scheduled LPG invoices (${frequency}, ${month})`)
      return runLpgInvoicesCycle(`sched:${key}`, {
        year: target.year,
        month: target.month
      })
    }
  })

  setInterval(() => {
    if (status) status.nextSlotLabel = scheduleSummaryLabel(loadConfig())
  }, 60_000)

  stopSyncPoll = setInterval(() => {
    pollSyncOnce().catch((err) => console.error('[Harvest] Sync poll error:', err))
  }, SYNC_POLL_MS)
  pollSyncOnce().catch((err) => console.error('[Harvest] Sync poll error:', err))

  console.log(
    `[Harvest] Keep-alive: ${formatSlotHours(config.slotHours)} ${config.timeZone}. ` +
      `${describeCustomerSchedule(config.customerAccountsSchedule, config.timeZone)}. ` +
      `${describeVendorSchedule(config.vendorInvoicesSchedule, config.timeZone)}. ` +
      `${describeFuelSchedule(config.fuelInvoicesSchedule, config.timeZone)}. ` +
      `${describeLpgSchedule(config.lpgInvoicesSchedule, config.timeZone)}. ` +
      `Shop stock: 10:00 PM, 11:00 PM, midnight, 7:00 AM. ` +
      `Use dashboard Schedule to change.`
  )
}

function stop() {
  if (stopSlotWatcher) {
    stopSlotWatcher()
    stopSlotWatcher = null
  }
  if (stopCustomerMonthly) {
    stopCustomerMonthly()
    stopCustomerMonthly = null
  }
  if (stopVendorMonthly) {
    stopVendorMonthly()
    stopVendorMonthly = null
  }
  if (stopFuelMonthly) {
    stopFuelMonthly()
    stopFuelMonthly = null
  }
  if (stopLpgMonthly) {
    stopLpgMonthly()
    stopLpgMonthly = null
  }
  if (stopShopStock) {
    stopShopStock()
    stopShopStock = null
  }
  if (stopSyncPoll) {
    clearInterval(stopSyncPoll)
    stopSyncPoll = null
  }
  if (httpServer) {
    httpServer.close()
    httpServer = null
  }
}

async function runCliOnce() {
  const config = loadConfig()
  console.log(
    `[Harvest] agentKey=${config.agentKey} vercelUrl=${config.vercelUrl || '(not set)'} task=${taskName} slots=${config.slotHours.join(',')} ${config.timeZone}`
  )

  if (!config.vercelUrl || !config.agentSecret) {
    console.warn(
      '[Harvest] Copy config.example.json to harvest-agent.config.json and set vercelUrl + agentSecret'
    )
  }

  if (isPaused()) {
    const info = getPauseInfo()
    console.error(`[Harvest] Agent is paused: ${info?.message || info?.reason}`)
    process.exit(1)
  }

  if (taskName === 'customer_accounts') {
    const result = await runCustomerAccountsCycle('once')
    process.exit(result?.ok ? 0 : 1)
    return
  }

  if (taskName === 'vendor_invoices') {
    const result = await runVendorInvoicesCycle('once')
    process.exit(result?.ok ? 0 : 1)
    return
  }

  if (taskName === 'fuel_invoices') {
    const result = await runFuelInvoicesCycle('once')
    process.exit(result?.ok ? 0 : 1)
    return
  }

  if (taskName === 'lpg_invoices') {
    const result = await runLpgInvoicesCycle('once')
    process.exit(result?.ok ? 0 : 1)
    return
  }

  if (taskName === 'cstore_day_reports') {
    const dateArg = process.argv.find((a) => a.startsWith('--date='))
    const dates = dateArg ? [dateArg.slice('--date='.length).trim()] : undefined
    const result = await runCstoreDayReportsCycle('once', { dates })
    process.exit(result?.ok ? 0 : 1)
    return
  }

  if (taskName === 'cstore_sales_log') {
    const dateArg = process.argv.find((a) => a.startsWith('--date='))
    const dates = dateArg ? [dateArg.slice('--date='.length).trim()] : undefined
    const result = await runCstoreSalesLogCycle('once', { dates })
    process.exit(result?.ok ? 0 : 1)
    return
  }

  if (taskName === 'shop_stock_snapshot') {
    const dateArg = process.argv.find((a) => a.startsWith('--date='))
    const date = dateArg ? dateArg.slice('--date='.length).trim() : undefined
    const result = await runShopStockSnapshotCycle('once', { date, skipIfPresent: false })
    process.exit(result?.ok ? 0 : 1)
    return
  }

  if (taskName === 'shop_stock_sales') {
    const dateArg = process.argv.find((a) => a.startsWith('--date='))
    const date = dateArg ? dateArg.slice('--date='.length).trim() : undefined
    const result = await runShopStockSalesCycle('once', date ? { dates: [date] } : {})
    process.exit(result?.ok ? 0 : 1)
    return
  }

  if (taskName === 'shop_stock_receipts') {
    const result = await runShopStockReceiptsCycle('once')
    process.exit(result?.ok ? 0 : 1)
    return
  }

  if (taskName === 'shop_stock') {
    await runShopStockWindow('once')
    process.exit(0)
    return
  }

  const keepResult = await runKeepaliveCycle('once')
  process.exit(keepResult?.ok ? 0 : 1)
}

if (require.main === module) {
  if (once) {
    activityLog = new ActivityLog()
    status = { recentTasks: [] }
    runCliOnce().catch((err) => {
      console.error('[Harvest] Fatal:', err)
      process.exit(1)
    })
  } else {
    start()
  }
}

module.exports = {
  start,
  stop,
  runKeepaliveCycle,
  runCstoreSignInCycle,
  runCstoreDayReportsCycle,
  runCstoreSalesLogCycle,
  runShopStockSnapshotCycle,
  runShopStockSalesCycle,
  runShopStockReceiptsCycle,
  runCustomerAccountsCycle,
  runVendorInvoicesCycle,
  runFuelInvoicesCycle,
  runLpgInvoicesCycle
}
