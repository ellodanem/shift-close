/**
 * shiftCloseClient.js — heartbeat and task results to Shift Close.
 */

const os = require('os')
const { version } = require('../package.json')

function baseHeaders(config) {
  return {
    'Content-Type': 'application/json',
    'x-agent-secret': config.agentSecret
  }
}

function identity(config) {
  return {
    agentKey: config.agentKey,
    hostname: os.hostname(),
    version
  }
}

async function postJson(config, pathname, body) {
  if (!config.vercelUrl || !config.agentSecret) {
    throw new Error('vercelUrl or agentSecret is not configured')
  }
  const url = `${config.vercelUrl}${pathname}`
  const res = await fetch(url, {
    method: 'POST',
    headers: baseHeaders(config),
    body: JSON.stringify(body)
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    if (res.status === 401) {
      throw new Error(
        'Unauthorized — the harvest secret on this PC does not match HARVEST_AGENT_SECRET in Vercel. Remove the secret in the dashboard, paste it again, and save.'
      )
    }
    throw new Error(data.message || data.error || `HTTP ${res.status} from ${pathname}`)
  }
  return data
}

async function getJson(config, pathname) {
  if (!config.vercelUrl || !config.agentSecret) {
    throw new Error('vercelUrl or agentSecret is not configured')
  }
  const url = `${config.vercelUrl}${pathname}`
  const res = await fetch(url, {
    method: 'GET',
    headers: baseHeaders(config)
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    if (res.status === 401) {
      throw new Error(
        'Unauthorized — the harvest secret on this PC does not match HARVEST_AGENT_SECRET in Vercel. Remove the secret in the dashboard, paste it again, and save.'
      )
    }
    throw new Error(data.message || data.error || `HTTP ${res.status} from ${pathname}`)
  }
  return data
}

async function sendHeartbeat(config, extra = {}) {
  return postJson(config, '/api/harvest-agent/heartbeat', {
    ...identity(config),
    ...extra
  })
}

async function sendTask(config, task) {
  return postJson(config, '/api/harvest-agent/tasks', {
    ...identity(config),
    ...task
  })
}

async function sendCustomerCreditImport(config, body) {
  return postJson(config, '/api/harvest-agent/import/customer-credit-report', {
    ...identity(config),
    ...body
  })
}

async function sendVendorInvoiceImport(config, body) {
  return postJson(config, '/api/harvest-agent/import/vendor-invoices', {
    ...identity(config),
    ...body
  })
}

async function sendVendorCheckImport(config, body) {
  return postJson(config, '/api/harvest-agent/import/vendor-checks', {
    ...identity(config),
    ...body
  })
}

async function sendCstoreSalesLogImport(config, body) {
  return postJson(config, '/api/harvest-agent/import/cstore-sales-log', {
    ...identity(config),
    ...body
  })
}

async function sendShopStockSnapshotImport(config, body) {
  return postJson(config, '/api/harvest-agent/import/shop-stock-snapshot', {
    ...identity(config),
    ...body
  })
}

async function sendShopStockSalesImport(config, body) {
  return postJson(config, '/api/harvest-agent/import/shop-stock-sales', {
    ...identity(config),
    ...body
  })
}

async function sendShopStockReceiptsImport(config, body) {
  return postJson(config, '/api/harvest-agent/import/shop-stock-receipts', {
    ...identity(config),
    ...body
  })
}

async function fetchShopStockStatus(config, date) {
  const qs = new URLSearchParams({ date })
  return getJson(config, `/api/harvest-agent/shop-stock/status?${qs.toString()}`)
}

async function sendCstoreDayReportImport(config, body) {
  return postJson(config, '/api/harvest-agent/import/cstore-day-report', {
    ...identity(config),
    ...body
  })
}

async function sendFuelInvoiceImport(config, body) {
  return postJson(config, '/api/harvest-agent/import/fuel-invoices', {
    ...identity(config),
    ...body
  })
}

/** Days before today in the range that the agent may start and save. */
async function fetchCstoreSaveEligibleDates(config, from, to) {
  const qs = new URLSearchParams({ from, to })
  return getJson(config, `/api/harvest-agent/cstore-day-report/eligible?${qs.toString()}`)
}

async function fetchHarvestCustomers(config) {
  return getJson(config, '/api/harvest-agent/customers')
}

async function addHarvestCustomers(config, names) {
  return postJson(config, '/api/harvest-agent/customers', {
    ...identity(config),
    names
  })
}

async function claimHarvestSync(config) {
  return postJson(config, '/api/harvest-agent/sync/claim', identity(config))
}

async function reportHarvestSyncStep(config, step) {
  return postJson(config, '/api/harvest-agent/sync/step', {
    ...identity(config),
    ...step
  })
}

module.exports = {
  sendHeartbeat,
  sendTask,
  sendCustomerCreditImport,
  sendVendorInvoiceImport,
  sendVendorCheckImport,
  sendFuelInvoiceImport,
  sendCstoreDayReportImport,
  sendCstoreSalesLogImport,
  sendShopStockSnapshotImport,
  sendShopStockSalesImport,
  sendShopStockReceiptsImport,
  fetchShopStockStatus,
  fetchCstoreSaveEligibleDates,
  fetchHarvestCustomers,
  addHarvestCustomers,
  claimHarvestSync,
  reportHarvestSyncStep,
  identity
}
