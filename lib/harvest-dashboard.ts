/**
 * Rules behind the Harvest dashboard: what needs a person, and the last result of each Cstore job.
 * No database access here — the API route loads the rows and passes them in.
 */
import { harvestPresence, type HarvestPresence } from '@/lib/harvest-agent'
import { CUSTOMER_SYNC_STALE_HOURS, describePauseReason, formatAge } from '@/lib/harvest-health'

/** Which header button re-runs a job. The agent cannot retry a single job on its own. */
export type HarvestRerun = 'fuel' | 'month'

export const HARVEST_DASHBOARD_JOBS: ReadonlyArray<{
  taskKey: string
  label: string
  rerun: HarvestRerun | null
}> = [
  { taskKey: 'fuel_invoices', label: 'Fuel invoices', rerun: 'fuel' },
  { taskKey: 'lpg_invoices', label: 'LPG invoices', rerun: 'month' },
  { taskKey: 'vendor_invoices', label: 'Vendor invoices', rerun: 'month' },
  { taskKey: 'customer_accounts', label: 'Customer accounts', rerun: 'month' },
  { taskKey: 'cstore_day_reports', label: 'Cstore day reports', rerun: 'fuel' },
  { taskKey: 'cstore_sales_log', label: 'Cstore sales log', rerun: 'fuel' },
  { taskKey: 'shop_stock_snapshot', label: 'Shop stock snapshot', rerun: null },
  { taskKey: 'shop_stock_sales', label: 'Shop stock sales', rerun: null },
  { taskKey: 'shop_stock_receipts', label: 'Shop stock receipts', rerun: null }
]

/** Keep-alive runs twice a day and would bury the real jobs. Session state is shown up top instead. */
export const HARVEST_RECENT_HIDDEN_TASKS = ['cstore_keepalive']

const OTHER_TASK_LABELS: Record<string, string> = {
  cstore_sign_in: 'Cstore sign-in',
  cstore_keepalive: 'Cstore keep-alive',
  agent_paused: 'Agent paused'
}

export function harvestTaskLabel(taskKey: string): string {
  return (
    HARVEST_DASHBOARD_JOBS.find((job) => job.taskKey === taskKey)?.label ??
    OTHER_TASK_LABELS[taskKey] ??
    taskKey.replace(/_/g, ' ')
  )
}

export type HarvestAgentInput = {
  agentKey: string
  version: string | null
  lastHeartbeatAt: Date
  cstoreSessionOk: boolean | null
  paused: boolean
  pauseReason: string | null
  pausedAt: Date | null
}

export type HarvestTaskInput = {
  id: string
  taskKey: string
  status: string
  message: string | null
  finishedAt: Date
}

export type HarvestSyncStepInput = {
  taskKey: string
  status: string
  message: string | null
  startedAt: string | null
  finishedAt: string | null
}

export type HarvestJobResult = {
  taskKey: string
  label: string
  rerun: HarvestRerun | null
  status: 'pass' | 'fail' | 'running' | 'none'
  message: string | null
  finishedAt: string | null
}

export type HarvestAttention = {
  id: string
  severity: 'error' | 'warn'
  title: string
  message: string
  at: string | null
  /** Set when a header Sync button re-runs the failed job. */
  rerun: HarvestRerun | null
}

export type HarvestDashboardData = {
  agent: {
    agentKey: string
    version: string | null
    presence: HarvestPresence
    paused: boolean
    cstoreSessionOk: boolean | null
    lastHeartbeatAt: string
  } | null
  attention: HarvestAttention[]
  jobs: HarvestJobResult[]
  recent: Array<{
    id: string
    label: string
    status: 'pass' | 'fail'
    message: string | null
    finishedAt: string
  }>
}

/**
 * Latest outcome of one job. A sync step counts on its own only when the job never wrote a task
 * row for it, e.g. "Job did not start".
 */
function latestResult(
  task: HarvestTaskInput | undefined,
  step: HarvestSyncStepInput | undefined
): Pick<HarvestJobResult, 'status' | 'message' | 'finishedAt'> {
  if (step?.status === 'running') {
    return { status: 'running', message: step.message, finishedAt: null }
  }
  if (step && (step.status === 'pass' || step.status === 'fail') && step.finishedAt) {
    const stepStart = new Date(step.startedAt ?? step.finishedAt).getTime()
    if (!task || task.finishedAt.getTime() < stepStart) {
      return { status: step.status, message: step.message, finishedAt: step.finishedAt }
    }
  }
  if (!task) return { status: 'none', message: null, finishedAt: null }
  return {
    status: task.status === 'pass' ? 'pass' : 'fail',
    message: task.message,
    finishedAt: task.finishedAt.toISOString()
  }
}

export function buildHarvestDashboard(input: {
  agents: HarvestAgentInput[]
  /** Newest task row per job. */
  latestTasks: HarvestTaskInput[]
  recentTasks: HarvestTaskInput[]
  lastCustomerPassAt: Date | null
  syncSteps: HarvestSyncStepInput[]
  now?: Date
}): HarvestDashboardData {
  const now = input.now ?? new Date()
  const newestFirst = [...input.agents].sort(
    (a, b) => b.lastHeartbeatAt.getTime() - a.lastHeartbeatAt.getTime()
  )
  const online = newestFirst.filter((a) => harvestPresence(a.lastHeartbeatAt, now) === 'online')
  const paused = online.length > 0 && online.every((a) => a.paused)
  // Show a working agent when there is one; otherwise whichever checked in last.
  const primary = online.find((a) => !a.paused) ?? online[0] ?? newestFirst[0]

  const jobs: HarvestJobResult[] = HARVEST_DASHBOARD_JOBS.map((job) => ({
    ...job,
    ...latestResult(
      input.latestTasks.find((task) => task.taskKey === job.taskKey),
      input.syncSteps.find((step) => step.taskKey === job.taskKey)
    )
  }))

  const attention: HarvestAttention[] = []
  const flag = (item: Omit<HarvestAttention, 'at' | 'rerun'> & Partial<HarvestAttention>) =>
    attention.push({ at: null, rerun: null, ...item })

  if (!primary) {
    flag({
      id: 'no-agent',
      severity: 'error',
      title: 'No harvest agent',
      message: 'No harvest PC has checked in yet.'
    })
  } else if (online.length === 0) {
    flag({
      id: 'offline',
      severity: 'error',
      title: 'Harvest agent is not online',
      message: `No ping for ${formatAge(primary.lastHeartbeatAt, now)}. Check that the harvest PC is on and the agent is running.`,
      at: primary.lastHeartbeatAt.toISOString()
    })
  } else if (paused) {
    flag({
      id: 'paused',
      severity: 'error',
      title: 'Harvest agent is paused',
      message: `Paused because ${describePauseReason(primary.pauseReason)}. Fix it on the harvest PC, then click Resume there.`,
      at: primary.pausedAt?.toISOString() ?? null
    })
  } else if (primary.cstoreSessionOk === false) {
    flag({
      id: 'cstore-session',
      severity: 'error',
      title: 'Cstore needs a sign-in',
      message: 'Sign in to Cstore in the browser on the harvest PC.'
    })
  }

  for (const job of jobs) {
    if (job.status !== 'fail') continue
    flag({
      id: `job-${job.taskKey}`,
      severity: 'error',
      title: job.label,
      message: job.message || 'The job failed without a message.',
      at: job.finishedAt,
      rerun: job.rerun
    })
  }

  const customers = jobs.find((job) => job.taskKey === 'customer_accounts')
  const staleCutoff = now.getTime() - CUSTOMER_SYNC_STALE_HOURS * 3_600_000
  if (
    primary &&
    customers?.status !== 'fail' &&
    customers?.status !== 'running' &&
    (!input.lastCustomerPassAt || input.lastCustomerPassAt.getTime() < staleCutoff)
  ) {
    flag({
      id: 'customers-stale',
      severity: 'warn',
      title: 'Customer balances may be out of date',
      message: input.lastCustomerPassAt
        ? `Customer accounts have not synced for ${formatAge(input.lastCustomerPassAt, now)}.`
        : 'Customer accounts have never synced from Cstore.',
      at: input.lastCustomerPassAt?.toISOString() ?? null,
      rerun: 'month'
    })
  }

  return {
    agent: primary
      ? {
          agentKey: primary.agentKey,
          version: primary.version,
          presence: harvestPresence(primary.lastHeartbeatAt, now),
          paused: primary.paused,
          cstoreSessionOk: primary.cstoreSessionOk,
          lastHeartbeatAt: primary.lastHeartbeatAt.toISOString()
        }
      : null,
    attention,
    jobs,
    recent: input.recentTasks.map((task) => ({
      id: task.id,
      label: harvestTaskLabel(task.taskKey),
      status: task.status === 'pass' ? 'pass' : 'fail',
      message: task.message,
      finishedAt: task.finishedAt.toISOString()
    }))
  }
}
