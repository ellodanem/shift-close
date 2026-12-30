import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { NextRequest } from 'next/server'
import { isPublicPath, pathnameAllowedForRole } from '../lib/access-control'
import { buildFilteredNavGroups, flattenNavItems } from '../lib/app-nav'
import { buildHarvestDashboard } from '../lib/harvest-dashboard'

const now = new Date('2026-12-30T14:00:00.000Z')
const hoursAgo = (hours: number) => new Date(now.getTime() - hours * 3_600_000)

const agent = {
  agentKey: 'harvest-pc',
  version: '0.2.19',
  lastHeartbeatAt: hoursAgo(1),
  cstoreSessionOk: true,
  paused: false,
  pauseReason: null,
  pausedAt: null
}

function task(taskKey: string, status: string, hours: number, message: string | null = null) {
  return { id: `${taskKey}-${hours}`, taskKey, status, message, finishedAt: hoursAgo(hours) }
}

function build(input: Partial<Parameters<typeof buildHarvestDashboard>[0]> = {}) {
  return buildHarvestDashboard({
    agents: [agent],
    latestTasks: [],
    recentTasks: [],
    lastCustomerPassAt: hoursAgo(2),
    syncSteps: [],
    now,
    ...input
  })
}

const ids = (data: ReturnType<typeof build>) => data.attention.map((item) => item.id)
const job = (data: ReturnType<typeof build>, key: string) =>
  data.jobs.find((row) => row.taskKey === key)!

describe('harvest dashboard attention', () => {
  it('is empty when the agent is healthy and jobs passed', () => {
    const data = build({ latestTasks: [task('fuel_invoices', 'pass', 3)] })
    assert.deepEqual(ids(data), [])
    assert.equal(job(data, 'fuel_invoices').status, 'pass')
    assert.equal(job(data, 'lpg_invoices').status, 'none')
  })

  it('lists a failed job with the button that re-runs it', () => {
    const data = build({
      latestTasks: [
        task('vendor_invoices', 'fail', 3, 'Month filter failed'),
        task('cstore_sales_log', 'fail', 3)
      ]
    })
    assert.deepEqual(ids(data), ['job-vendor_invoices', 'job-cstore_sales_log'])
    assert.equal(data.attention[0].message, 'Month filter failed')
    assert.equal(data.attention[0].rerun, 'month')
    assert.equal(data.attention[1].rerun, 'fuel')
  })

  it('reports no agent, an agent that stopped pinging, a pause and a signed-out Cstore', () => {
    assert.deepEqual(ids(build({ agents: [] })), ['no-agent'])
    assert.deepEqual(ids(build({ agents: [{ ...agent, lastHeartbeatAt: hoursAgo(40) }] })), [
      'offline'
    ])
    const paused = build({
      agents: [{ ...agent, paused: true, pauseReason: 'cloudflare_pending', cstoreSessionOk: false }]
    })
    assert.deepEqual(ids(paused), ['paused'])
    assert.match(paused.attention[0].message, /Cloudflare/)
    assert.deepEqual(ids(build({ agents: [{ ...agent, cstoreSessionOk: false }] })), [
      'cstore-session'
    ])
  })

  it('warns when customer accounts are over a day old', () => {
    const data = build({ lastCustomerPassAt: hoursAgo(30) })
    assert.deepEqual(ids(data), ['customers-stale'])
    assert.equal(data.attention[0].severity, 'warn')
  })
})

describe('harvest dashboard job results', () => {
  const step = (status: string, startHours: number, message: string | null) => ({
    taskKey: 'lpg_invoices',
    status,
    message,
    startedAt: hoursAgo(startHours).toISOString(),
    finishedAt: status === 'running' ? null : hoursAgo(startHours - 0.1).toISOString()
  })

  it('counts a sync step that never produced a task row', () => {
    const data = build({
      latestTasks: [task('lpg_invoices', 'pass', 30)],
      syncSteps: [step('fail', 2, 'Job did not start')]
    })
    assert.equal(job(data, 'lpg_invoices').status, 'fail')
    assert.equal(job(data, 'lpg_invoices').message, 'Job did not start')
  })

  it('lets a later run of the job replace an old failed sync step', () => {
    const data = build({
      latestTasks: [task('lpg_invoices', 'pass', 1)],
      syncSteps: [step('fail', 20, 'Job did not start')]
    })
    assert.equal(job(data, 'lpg_invoices').status, 'pass')
    assert.deepEqual(ids(data), [])
  })

  it('shows a job as running while its sync step runs', () => {
    const data = build({
      latestTasks: [task('lpg_invoices', 'fail', 30)],
      syncSteps: [step('running', 0.2, null)]
    })
    assert.equal(job(data, 'lpg_invoices').status, 'running')
    assert.deepEqual(ids(data), [])
  })
})

describe('harvest dashboard access', () => {
  it('keeps the data route behind login', () => {
    assert.equal(isPublicPath('/api/harvest-agent/dashboard'), false)
    assert.equal(isPublicPath('/api/harvest-agent/tasks'), true)
  })

  it('opens to the roles that can sync, and not to supervisors', () => {
    for (const role of ['admin', 'manager', 'operations_manager', 'stakeholder', 'accountant']) {
      assert.equal(pathnameAllowedForRole('/harvest', role), true, role)
      assert.equal(pathnameAllowedForRole('/api/harvest-agent/dashboard', role), true, role)
    }
    for (const role of ['supervisor', 'senior_supervisor']) {
      assert.equal(pathnameAllowedForRole('/harvest', role), false, role)
      assert.equal(pathnameAllowedForRole('/api/harvest-agent/dashboard', role), false, role)
    }
  })

  it('adds the menu item only for roles that manage operations', () => {
    const hasHarvest = (role: string) =>
      buildFilteredNavGroups(role).some((group) =>
        flattenNavItems(group.items).some((item) => item.href === '/harvest')
      )
    assert.equal(hasHarvest('admin'), true)
    assert.equal(hasHarvest('operations_manager'), true)
    assert.equal(hasHarvest('supervisor'), false)
  })
})
