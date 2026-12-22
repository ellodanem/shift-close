import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { ensureHarvestSchema, harvestPresence, upsertHarvestHeartbeat } from '@/lib/harvest-agent'
import {
  currentHarvestSyncMonth,
  harvestSyncMonthLabel,
  previousHarvestSyncMonth
} from '@/lib/harvest-sync-month'

export { currentHarvestSyncMonth, harvestSyncMonthLabel, previousHarvestSyncMonth }

export const HARVEST_SYNC_KIND_MONTH = 'month'
export const HARVEST_SYNC_KIND_FUEL = 'fuel'

export const HARVEST_SYNC_STEPS = [
  { taskKey: 'fuel_invoices', label: 'Fuel invoices' },
  { taskKey: 'lpg_invoices', label: 'LPG invoices' },
  { taskKey: 'vendor_invoices', label: 'Vendor invoices' },
  { taskKey: 'customer_accounts', label: 'Customer accounts' },
  // Last: reads the Cstore daily reports once everything else is in.
  { taskKey: 'cstore_day_reports', label: 'Cstore day reports' }
] as const

/** Fuel expectancy only: deliveries, tank sticks, then today's litres. */
export const HARVEST_FUEL_SYNC_STEPS = [
  { taskKey: 'fuel_invoices', label: 'Fuel invoices' },
  { taskKey: 'cstore_day_reports', label: 'Cstore day reports' },
  { taskKey: 'cstore_sales_log', label: 'Cstore sales log' }
] as const

/** Sales log as a sync step landed in harvest agent 0.2.19. */
export const HARVEST_FUEL_SALES_LOG_MIN_VERSION = '0.2.19'

export type HarvestSyncKind = typeof HARVEST_SYNC_KIND_MONTH | typeof HARVEST_SYNC_KIND_FUEL
export type HarvestSyncTaskKey =
  | (typeof HARVEST_SYNC_STEPS)[number]['taskKey']
  | (typeof HARVEST_FUEL_SYNC_STEPS)[number]['taskKey']

/** Claim polls only refresh the agent heartbeat this often (presence goes stale after 16h). */
const CLAIM_HEARTBEAT_REFRESH_MS = 10 * 60 * 1000

const TASK_KEYS = new Set<string>([
  ...HARVEST_SYNC_STEPS.map((step) => step.taskKey),
  ...HARVEST_FUEL_SYNC_STEPS.map((step) => step.taskKey)
])

export function isHarvestSyncTaskKey(value: string): value is HarvestSyncTaskKey {
  return TASK_KEYS.has(value)
}

export function isHarvestSyncKind(value: string): value is HarvestSyncKind {
  return value === HARVEST_SYNC_KIND_MONTH || value === HARVEST_SYNC_KIND_FUEL
}

export function harvestAgentVersionAtLeast(
  version: string | null | undefined,
  minimum: string
): boolean {
  const parse = (value: string) =>
    value
      .trim()
      .split('.')
      .map((part) => Number.parseInt(part, 10) || 0)
  const current = parse(version || '0')
  const needed = parse(minimum)
  for (let i = 0; i < 3; i++) {
    const left = current[i] || 0
    const right = needed[i] || 0
    if (left > right) return true
    if (left < right) return false
  }
  return true
}

export function harvestFuelSyncSteps(agentVersions: Array<string | null | undefined>) {
  const salesLog = agentVersions.some((version) =>
    harvestAgentVersionAtLeast(version, HARVEST_FUEL_SALES_LOG_MIN_VERSION)
  )
  return salesLog
    ? HARVEST_FUEL_SYNC_STEPS
    : HARVEST_FUEL_SYNC_STEPS.filter((step) => step.taskKey !== 'cstore_sales_log')
}

export function harvestSyncStepsForKind(
  kind: HarvestSyncKind,
  agentVersions: Array<string | null | undefined> = []
) {
  return kind === HARVEST_SYNC_KIND_FUEL ? harvestFuelSyncSteps(agentVersions) : HARVEST_SYNC_STEPS
}

export function harvestSyncRunLabel(kind: string, year: number, month: number): string {
  if (kind === HARVEST_SYNC_KIND_FUEL) return 'Fuel'
  return harvestSyncMonthLabel(year, month)
}

export class HarvestSyncActiveError extends Error {
  constructor() {
    super('A sync is already waiting or running')
    this.name = 'HarvestSyncActiveError'
  }
}

type StepRow = {
  id: string
  position: number
  taskKey: string
  status: string
  message: string | null
  startedAt: Date | null
  finishedAt: Date | null
}

type RunRow = {
  id: string
  year: number
  month: number
  kind: string
  status: string
  claimedAt: Date | null
  finishedAt: Date | null
  createdAt: Date
  steps: StepRow[]
}

const runInclude = { steps: { orderBy: { position: 'asc' as const } } }

function stepLabel(taskKey: string): string {
  return (
    HARVEST_SYNC_STEPS.find((step) => step.taskKey === taskKey)?.label ??
    HARVEST_FUEL_SYNC_STEPS.find((step) => step.taskKey === taskKey)?.label ??
    taskKey
  )
}

export function serializeHarvestSyncRun(run: RunRow) {
  const kind = isHarvestSyncKind(run.kind) ? run.kind : HARVEST_SYNC_KIND_MONTH
  return {
    id: run.id,
    year: run.year,
    month: run.month,
    kind,
    label: harvestSyncRunLabel(kind, run.year, run.month),
    status: run.status,
    claimedAt: run.claimedAt?.toISOString() ?? null,
    finishedAt: run.finishedAt?.toISOString() ?? null,
    createdAt: run.createdAt.toISOString(),
    steps: [...run.steps]
      .sort((a, b) => a.position - b.position)
      .map((step) => ({
        taskKey: step.taskKey,
        label: stepLabel(step.taskKey),
        position: step.position,
        status: step.status,
        message: step.message,
        startedAt: step.startedAt?.toISOString() ?? null,
        finishedAt: step.finishedAt?.toISOString() ?? null
      }))
  }
}

function trimMessage(message: string | null | undefined): string | null {
  if (typeof message !== 'string') return null
  const trimmed = message.trim()
  if (!trimmed) return null
  return trimmed.slice(0, 2000)
}

export async function createHarvestSyncRun(input?: {
  year?: number
  month?: number
  kind?: string
}) {
  await ensureHarvestSchema()
  const current = currentHarvestSyncMonth()
  const kind = input?.kind === HARVEST_SYNC_KIND_FUEL ? HARVEST_SYNC_KIND_FUEL : HARVEST_SYNC_KIND_MONTH
  const year = kind === HARVEST_SYNC_KIND_FUEL ? current.year : (input?.year ?? current.year)
  const month = kind === HARVEST_SYNC_KIND_FUEL ? current.month : (input?.month ?? current.month)
  if (!Number.isInteger(year) || year < 2000 || year > 2100) {
    throw new Error('Year is out of range')
  }
  if (!Number.isInteger(month) || month < 1 || month > 12) {
    throw new Error('Month is out of range')
  }
  const agentVersions =
    kind === HARVEST_SYNC_KIND_FUEL
      ? (
          await prisma.harvestAgent.findMany({
            select: { version: true, lastHeartbeatAt: true, paused: true }
          })
        )
          .filter(
            (agent) => harvestPresence(agent.lastHeartbeatAt) === 'online' && !agent.paused
          )
          .map((agent) => agent.version)
      : []
  const steps = harvestSyncStepsForKind(kind, agentVersions)

  try {
    const run = await prisma.$transaction(async (tx) => {
      const active = await tx.harvestSyncRun.findFirst({
        where: { status: { in: ['pending', 'running'] } }
      })
      if (active) throw new HarvestSyncActiveError()
      return tx.harvestSyncRun.create({
        data: {
          year,
          month,
          kind,
          status: 'pending',
          steps: {
            create: steps.map((step, position) => ({
              position,
              taskKey: step.taskKey,
              status: 'waiting'
            }))
          }
        },
        include: runInclude
      })
    })
    return serializeHarvestSyncRun(run)
  } catch (error) {
    if (error instanceof HarvestSyncActiveError) throw error
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new HarvestSyncActiveError()
    }
    throw error
  }
}

export async function getHarvestSyncView() {
  await ensureHarvestSchema()
  const now = new Date()
  const month = currentHarvestSyncMonth(now)
  const [agents, active, lastFinished] = await Promise.all([
    prisma.harvestAgent.findMany({ orderBy: { lastHeartbeatAt: 'desc' } }),
    prisma.harvestSyncRun.findFirst({
      where: { status: { in: ['pending', 'running'] } },
      orderBy: { createdAt: 'asc' },
      include: runInclude
    }),
    prisma.harvestSyncRun.findFirst({
      where: { status: { in: ['pass', 'fail', 'paused'] } },
      orderBy: { createdAt: 'desc' },
      include: runInclude
    })
  ])
  const online = agents.filter((agent) => harvestPresence(agent.lastHeartbeatAt, now) === 'online')
  const run = active ?? lastFinished
  return {
    month: { ...month, label: harvestSyncMonthLabel(month.year, month.month) },
    run: run ? serializeHarvestSyncRun(run) : null,
    lastFinished: lastFinished ? serializeHarvestSyncRun(lastFinished) : null,
    agentOnline: online.length > 0,
    agentPaused: online.length > 0 && online.every((agent) => agent.paused)
  }
}

export async function claimHarvestSyncRun(params: {
  agentKey: string
  hostname?: string | null
  version?: string | null
}) {
  await ensureHarvestSchema()

  // This endpoint is polled by the agent all day. Keep the idle path to two cheap reads:
  // only write the heartbeat when it is stale, and bail out when no run is waiting or running.
  const agentKey = params.agentKey.trim()
  const known = agentKey
    ? await prisma.harvestAgent.findUnique({ where: { agentKey } })
    : null
  const agent =
    known && Date.now() - known.lastHeartbeatAt.getTime() < CLAIM_HEARTBEAT_REFRESH_MS
      ? known
      : await upsertHarvestHeartbeat({
        agentKey: params.agentKey,
        hostname: params.hostname,
        version: params.version
      })

  const anyActive = await prisma.harvestSyncRun.findFirst({
    where: { status: { in: ['running', 'pending'] } },
    select: { id: true }
  })
  if (!anyActive) return { run: null, busy: false }

  const own = await prisma.harvestSyncRun.findFirst({
    where: { status: 'running', agentId: agent.id },
    include: runInclude
  })
  if (own) return { run: serializeHarvestSyncRun(own), busy: false }

  const other = await prisma.harvestSyncRun.findFirst({
    where: { status: 'running' }
  })
  if (other) return { run: null, busy: true }

  const pending = await prisma.harvestSyncRun.findFirst({
    where: { status: 'pending' },
    orderBy: { createdAt: 'asc' }
  })
  if (!pending) return { run: null, busy: false }

  const updated = await prisma.harvestSyncRun.updateMany({
    where: { id: pending.id, status: 'pending' },
    data: { status: 'running', agentId: agent.id, claimedAt: new Date() }
  })
  if (updated.count === 0) return { run: null, busy: true }

  const run = await prisma.harvestSyncRun.findUnique({
    where: { id: pending.id },
    include: runInclude
  })
  return { run: run ? serializeHarvestSyncRun(run) : null, busy: !run }
}

export async function reportHarvestSyncStep(params: {
  agentKey: string
  hostname?: string | null
  version?: string | null
  runId: string
  taskKey: string
  status: string
  message?: string | null
}) {
  await ensureHarvestSchema()
  if (!isHarvestSyncTaskKey(params.taskKey)) {
    throw new Error('Unknown sync step')
  }
  if (!['running', 'pass', 'fail', 'paused'].includes(params.status)) {
    throw new Error('Unknown step status')
  }

  const agent = await upsertHarvestHeartbeat({
    agentKey: params.agentKey,
    hostname: params.hostname,
    version: params.version
  })
  const run = await prisma.harvestSyncRun.findFirst({
    where: { id: params.runId, agentId: agent.id },
    include: runInclude
  })
  if (!run || (run.status !== 'running' && run.status !== 'paused')) {
    throw new Error('Sync run is not active for this agent')
  }
  if (run.status === 'paused') return serializeHarvestSyncRun(run)

  const step = run.steps.find((row) => row.taskKey === params.taskKey)
  if (!step) throw new Error('Sync step not found')

  const now = new Date()
  const message = trimMessage(params.message)

  if (params.status === 'running') {
    if (step.status !== 'pass' && step.status !== 'fail') {
      await prisma.harvestSyncStep.update({
        where: { id: step.id },
        data: { status: 'running', message, startedAt: step.startedAt ?? now }
      })
    }
  } else if (params.status === 'paused') {
    await prisma.$transaction([
      prisma.harvestSyncStep.update({
        where: { id: step.id },
        data: {
          status: 'fail',
          message: message ?? 'Paused',
          startedAt: step.startedAt ?? now,
          finishedAt: now
        }
      }),
      prisma.harvestSyncRun.update({
        where: { id: run.id },
        data: { status: 'paused', finishedAt: now }
      })
    ])
  } else {
    await prisma.harvestSyncStep.update({
      where: { id: step.id },
      data: {
        status: params.status,
        message,
        startedAt: step.startedAt ?? now,
        finishedAt: now
      }
    })
    const steps = await prisma.harvestSyncStep.findMany({ where: { runId: run.id } })
    if (steps.every((row) => row.status === 'pass' || row.status === 'fail')) {
      await prisma.harvestSyncRun.update({
        where: { id: run.id },
        data: {
          status: steps.some((row) => row.status === 'fail') ? 'fail' : 'pass',
          finishedAt: now
        }
      })
    }
  }

  const fresh = await prisma.harvestSyncRun.findUnique({
    where: { id: run.id },
    include: runInclude
  })
  if (!fresh) throw new Error('Sync run disappeared')
  return serializeHarvestSyncRun(fresh)
}
