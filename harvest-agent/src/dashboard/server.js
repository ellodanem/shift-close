/**
 * dashboard/server.js — local harvest agent dashboard at http://127.0.0.1:3921
 */

const express = require('express')
const path = require('path')
const { loadConfig, saveConfig } = require('../config')
const { getStoredSecret, hasStoredSecret, setStoredSecret, clearStoredSecret } = require('../secrets')
const { isPaused, getPauseInfo, resumeAgent } = require('../agentState')

function createDashboardServer(config, activityLog, status, actions = {}) {
  const app = express()
  app.use(express.json())
  app.use(express.static(path.join(__dirname, 'public')))

  app.get('/api/status', (req, res) => {
    // Avoid loadConfig() here — it used to decrypt the secret via PowerShell on every
    // poll and blocked the Node event loop (dashboard stuck on "Starting…").
    const pause = getPauseInfo()
    const secretSet = hasStoredSecret() || !!config.agentSecret
    res.json({
      agentKey: config.agentKey,
      vercelUrl: config.vercelUrl,
      cstoreUrl: config.cstoreUrl,
      configured: !!(config.vercelUrl && secretSet),
      agentSecretSet: secretSet,
      paused: isPaused(),
      pauseReason: pause?.reason || null,
      pauseMessage: pause?.message || null,
      pausedAt: pause?.pausedAt || null,
      cstoreSessionOk: status.cstoreSessionOk,
      cstoreSessionAt: status.cstoreSessionAt,
      lastJobKey: status.lastJobKey,
      lastJobStatus: status.lastJobStatus,
      lastJobMessage: status.lastJobMessage,
      lastJobAt: status.lastJobAt,
      lastHeartbeatAt: status.lastHeartbeatAt,
      lastHeartbeatError: status.lastHeartbeatError,
      jobRunning: status.jobRunning === true,
      nextSlotLabel: status.nextSlotLabel || null,
      cloudflarePending: status.cloudflarePending === true,
      cloudflareMessage: status.cloudflareMessage || null,
      recentTasks: (status.recentTasks || []).slice(0, 10),
      activity: activityLog.getAll().slice(0, 25),
      uptime: Math.floor(process.uptime() / 60) + ' min',
      dashboardPort: config.dashboardPort || 3921
    })
  })

  app.get('/api/config', (req, res) => {
    const cfg = loadConfig()
    res.json({
      agentKey: cfg.agentKey,
      vercelUrl: cfg.vercelUrl,
      cstoreUrl: cfg.cstoreUrl,
      headed: cfg.headed,
      browserChannel: cfg.browserChannel,
      runOnStart: cfg.runOnStart,
      slotHours: cfg.slotHours,
      cstoreDayReportAutoSave: cfg.cstoreDayReportAutoSave,
      timeZone: cfg.timeZone,
      dashboardPort: cfg.dashboardPort,
      customerAccountsSchedule: cfg.customerAccountsSchedule,
      vendorInvoicesSchedule: cfg.vendorInvoicesSchedule,
      fuelInvoicesSchedule: cfg.fuelInvoicesSchedule,
      lpgInvoicesSchedule: cfg.lpgInvoicesSchedule,
      agentSecretSet: hasStoredSecret() || !!cfg.agentSecret
    })
  })

  app.post('/api/config', (req, res) => {
    const body = req.body || {}
    const updates = {}
    if (body.agentKey !== undefined) updates.agentKey = String(body.agentKey).trim()
    if (body.vercelUrl !== undefined) {
      updates.vercelUrl = String(body.vercelUrl).trim().replace(/\/$/, '')
    }
    if (body.cstoreUrl !== undefined) updates.cstoreUrl = String(body.cstoreUrl).trim()
    if (body.headed !== undefined) updates.headed = Boolean(body.headed)
    if (body.browserChannel !== undefined) {
      updates.browserChannel = String(body.browserChannel).trim()
    }
    if (body.runOnStart !== undefined) updates.runOnStart = Boolean(body.runOnStart)
    if (body.timeZone !== undefined) updates.timeZone = String(body.timeZone).trim()
    if (body.dashboardPort !== undefined) {
      const p = parseInt(body.dashboardPort, 10)
      if (!Number.isNaN(p) && p > 0 && p < 65536) updates.dashboardPort = p
    }
    if (Array.isArray(body.slotHours)) {
      updates.slotHours = body.slotHours.map((n) => Number(n)).filter((n) => n >= 0 && n <= 23)
    } else if (typeof body.slotHoursText === 'string') {
      updates.slotHours = body.slotHoursText
        .split(/[,;\s]+/)
        .map((s) => parseInt(s.replace(/:00$/, ''), 10))
        .filter((n) => Number.isFinite(n) && n >= 0 && n <= 23)
    }
    if (body.cstoreDayReportAutoSave !== undefined) {
      const v = String(body.cstoreDayReportAutoSave)
      updates.cstoreDayReportAutoSave = v === 'on' || v === 'dry-run' ? v : 'off'
    }
    if (body.customerAccountsSchedule !== undefined) {
      updates.customerAccountsSchedule = body.customerAccountsSchedule
    }
    if (body.vendorInvoicesSchedule !== undefined) {
      updates.vendorInvoicesSchedule = body.vendorInvoicesSchedule
    }
    if (body.fuelInvoicesSchedule !== undefined) {
      updates.fuelInvoicesSchedule = body.fuelInvoicesSchedule
    }
    if (body.lpgInvoicesSchedule !== undefined) {
      updates.lpgInvoicesSchedule = body.lpgInvoicesSchedule
    }

    saveConfig(updates)
    Object.assign(config, loadConfig())
    activityLog.add('Settings saved')
    res.json({ ok: true, config: {
      slotHours: config.slotHours,
      customerAccountsSchedule: config.customerAccountsSchedule,
      vendorInvoicesSchedule: config.vendorInvoicesSchedule,
      fuelInvoicesSchedule: config.fuelInvoicesSchedule,
      lpgInvoicesSchedule: config.lpgInvoicesSchedule,
      timeZone: config.timeZone,
      runOnStart: config.runOnStart
    }})
  })

  app.get('/api/secret', (req, res) => {
    try {
      const secret = getStoredSecret() || config.agentSecret || ''
      if (!secret) {
        return res.status(404).json({ ok: false, error: 'No harvest secret is stored' })
      }
      res.json({ ok: true, secret })
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message })
    }
  })

  app.post('/api/secret', (req, res) => {
    const secret = typeof req.body?.secret === 'string' ? req.body.secret.trim() : ''
    if (!secret) {
      return res.status(400).json({ ok: false, error: 'Secret is required' })
    }
    if (hasStoredSecret()) {
      return res.status(409).json({
        ok: false,
        error: 'Secret is already configured. Remove it first to set a new one.'
      })
    }
    try {
      setStoredSecret(secret)
      Object.assign(config, loadConfig())
      activityLog.add('Harvest secret saved (encrypted locally)')
      res.json({ ok: true })
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message })
    }
  })

  app.delete('/api/secret', (req, res) => {
    clearStoredSecret()
    Object.assign(config, loadConfig())
    activityLog.add('Harvest secret removed')
    res.json({ ok: true })
  })

  app.post('/api/resume', (req, res) => {
    if (!isPaused()) {
      return res.json({ ok: true, message: 'Agent was not paused' })
    }
    resumeAgent()
    activityLog.add('Agent resumed — scheduled jobs will run again')
    if (typeof actions.onResume === 'function') {
      actions.onResume()
    }
    res.json({ ok: true })
  })

  app.post('/api/test-shift-close', async (req, res) => {
    const cfg = loadConfig()
    if (!cfg.vercelUrl || !cfg.agentSecret) {
      return res.status(400).json({
        ok: false,
        error: 'Set Shift Close URL and harvest secret first'
      })
    }
    try {
      const { sendHeartbeat } = require('../shiftCloseClient')
      await sendHeartbeat(cfg, { test: true })
      activityLog.add('Shift Close connection test OK')
      res.json({ ok: true, message: 'Connected — harvest secret is valid' })
    } catch (err) {
      activityLog.add(`Shift Close connection test failed: ${err.message}`)
      res.status(502).json({ ok: false, error: err.message || String(err) })
    }
  })

  app.post('/api/run-cstore-sign-in', async (req, res) => {
    if (!actions.runCstoreSignIn) {
      return res.status(501).json({ ok: false, error: 'Not available' })
    }
    if (status.jobRunning === true) {
      return res.status(409).json({ ok: false, error: 'Another job is already running' })
    }
    activityLog.add('Manual Cstore sign-in triggered')
    actions.runCstoreSignIn('manual-dashboard').catch((err) => {
      activityLog.add(`Cstore sign-in error: ${err.message}`)
    })
    res.json({ ok: true, started: true })
  })

  app.post('/api/run-keepalive', async (req, res) => {
    if (!actions.runKeepalive) {
      return res.status(501).json({ ok: false, error: 'Not available' })
    }
    if (isPaused()) {
      return res.status(423).json({ ok: false, error: getPauseInfo()?.message || 'Agent is paused' })
    }
    activityLog.add('Manual keep-alive triggered')
    actions.runKeepalive('manual-dashboard').catch((err) => {
      activityLog.add(`Keep-alive error: ${err.message}`)
    })
    res.json({ ok: true, started: true })
  })

  app.post('/api/run-customer-accounts', async (req, res) => {
    if (!actions.runCustomerAccounts) {
      return res.status(501).json({ ok: false, error: 'Not available' })
    }
    if (isPaused()) {
      return res.status(423).json({ ok: false, error: getPauseInfo()?.message || 'Agent is paused' })
    }
    const month = typeof req.body?.month === 'string' ? req.body.month : null
    const customer = typeof req.body?.customer === 'string' ? req.body.customer.trim() : ''
    const from = typeof req.body?.from === 'string' ? req.body.from.trim() : ''
    activityLog.add(
      month
        ? `Manual customer accounts triggered (${month}${customer ? `, ${customer}` : from ? `, from ${from}` : ', all'})`
        : `Manual customer accounts triggered${customer ? ` (${customer})` : from ? ` (from ${from})` : ' (all)'}`
    )
    actions
      .runCustomerAccounts('manual-dashboard', {
        ...(month ? { month } : {}),
        ...(customer ? { customer } : {}),
        ...(from ? { from } : {}),
        // Dashboard default is the full Shift Close list unless a single customer is requested
        all: !customer
      })
      .catch((err) => {
        activityLog.add(`Customer accounts error: ${err.message}`)
      })
    res.json({ ok: true, started: true })
  })

  app.post('/api/run-vendor-invoices', async (req, res) => {
    if (!actions.runVendorInvoices) {
      return res.status(501).json({ ok: false, error: 'Not available' })
    }
    if (isPaused()) {
      return res.status(423).json({ ok: false, error: getPauseInfo()?.message || 'Agent is paused' })
    }
    const month = typeof req.body?.month === 'string' ? req.body.month : null
    const vendor = typeof req.body?.vendor === 'string' ? req.body.vendor.trim() : ''
    activityLog.add(
      month || vendor
        ? `Manual vendor invoices triggered (${[month, vendor].filter(Boolean).join(' ')})`
        : 'Manual vendor invoices triggered'
    )
    actions
      .runVendorInvoices('manual-dashboard', {
        month,
        vendor,
        all: !vendor
      })
      .catch((err) => {
        activityLog.add(`Vendor invoices error: ${err.message}`)
      })
    res.json({ ok: true, started: true })
  })

  app.post('/api/run-fuel-invoices', async (req, res) => {
    if (!actions.runFuelInvoices) {
      return res.status(501).json({ ok: false, error: 'Not available' })
    }
    if (isPaused()) {
      return res.status(423).json({ ok: false, error: getPauseInfo()?.message || 'Agent is paused' })
    }
    const month = typeof req.body?.month === 'string' ? req.body.month : null
    activityLog.add(
      month ? `Manual fuel invoices triggered (${month})` : 'Manual fuel invoices triggered'
    )
    actions
      .runFuelInvoices('manual-dashboard', {
        ...(month ? { month } : {})
      })
      .catch((err) => {
        activityLog.add(`Fuel invoices error: ${err.message}`)
      })
    res.json({ ok: true, started: true })
  })

  app.post('/api/run-lpg-invoices', async (req, res) => {
    if (!actions.runLpgInvoices) {
      return res.status(501).json({ ok: false, error: 'Not available' })
    }
    if (isPaused()) {
      return res.status(423).json({ ok: false, error: getPauseInfo()?.message || 'Agent is paused' })
    }
    const month = typeof req.body?.month === 'string' ? req.body.month : null
    activityLog.add(
      month ? `Manual LPG invoices triggered (${month})` : 'Manual LPG invoices triggered'
    )
    actions
      .runLpgInvoices('manual-dashboard', {
        ...(month ? { month } : {})
      })
      .catch((err) => {
        activityLog.add(`LPG invoices error: ${err.message}`)
      })
    res.json({ ok: true, started: true })
  })

  app.post('/api/run-cstore-day-reports', async (req, res) => {
    if (!actions.runCstoreDayReports) {
      return res.status(501).json({ ok: false, error: 'Not available' })
    }
    if (isPaused()) {
      return res.status(423).json({ ok: false, error: getPauseInfo()?.message || 'Agent is paused' })
    }
    const date = typeof req.body?.date === 'string' ? req.body.date.trim() : ''
    if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return res.status(400).json({ ok: false, error: 'Date must be YYYY-MM-DD' })
    }
    activityLog.add(date ? `Manual Cstore day report triggered (${date})` : 'Manual Cstore day reports triggered (last 7 days)')
    actions
      .runCstoreDayReports('manual-dashboard', date ? { dates: [date] } : {})
      .catch((err) => {
        activityLog.add(`Cstore day reports error: ${err.message}`)
      })
    res.json({ ok: true, started: true })
  })

  app.post('/api/run-shop-stock-snapshot', async (req, res) => {
    if (!actions.runShopStockSnapshot) {
      return res.status(501).json({ ok: false, error: 'Not available' })
    }
    if (isPaused()) {
      return res.status(423).json({ ok: false, error: getPauseInfo()?.message || 'Agent is paused' })
    }
    activityLog.add('Manual shop stock snapshot triggered')
    actions.runShopStockSnapshot('manual-dashboard', { skipIfPresent: false }).catch((err) => {
      activityLog.add(`Shop stock snapshot error: ${err.message}`)
    })
    res.json({ ok: true, started: true })
  })

  app.post('/api/run-shop-stock-sales', async (req, res) => {
    if (!actions.runShopStockSales) {
      return res.status(501).json({ ok: false, error: 'Not available' })
    }
    if (isPaused()) {
      return res.status(423).json({ ok: false, error: getPauseInfo()?.message || 'Agent is paused' })
    }
    activityLog.add('Manual shop stock sales triggered')
    actions.runShopStockSales('manual-dashboard', {}).catch((err) => {
      activityLog.add(`Shop stock sales error: ${err.message}`)
    })
    res.json({ ok: true, started: true })
  })

  app.post('/api/run-shop-stock-receipts', async (req, res) => {
    if (!actions.runShopStockReceipts) {
      return res.status(501).json({ ok: false, error: 'Not available' })
    }
    if (isPaused()) {
      return res.status(423).json({ ok: false, error: getPauseInfo()?.message || 'Agent is paused' })
    }
    activityLog.add('Manual shop stock receipts triggered')
    actions.runShopStockReceipts('manual-dashboard', {}).catch((err) => {
      activityLog.add(`Shop stock receipts error: ${err.message}`)
    })
    res.json({ ok: true, started: true })
  })

  app.post('/api/run-cstore-sales-log', async (req, res) => {
    if (!actions.runCstoreSalesLog) {
      return res.status(501).json({ ok: false, error: 'Not available' })
    }
    if (isPaused()) {
      return res.status(423).json({ ok: false, error: getPauseInfo()?.message || 'Agent is paused' })
    }
    activityLog.add('Manual Cstore sales log triggered (last 7 days)')
    actions.runCstoreSalesLog('manual-dashboard', {}).catch((err) => {
      activityLog.add(`Cstore sales log error: ${err.message}`)
    })
    res.json({ ok: true, started: true })
  })

  return app
}

module.exports = { createDashboardServer }
