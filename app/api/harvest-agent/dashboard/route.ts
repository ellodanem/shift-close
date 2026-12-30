import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import {
  HARVEST_DASHBOARD_JOBS,
  HARVEST_RECENT_HIDDEN_TASKS,
  buildHarvestDashboard
} from '@/lib/harvest-dashboard'
import { getHarvestSyncView } from '@/lib/harvest-sync'
import { canUseHarvestSync } from '@/lib/roles'
import { getSessionFromRequest } from '@/lib/session'

export const dynamic = 'force-dynamic'

const RECENT_LIMIT = 10

const taskSelect = { id: true, taskKey: true, status: true, message: true, finishedAt: true }

/**
 * GET /api/harvest-agent/dashboard
 * Agent health, open problems, last result per job, latest sync and recent jobs.
 */
export async function GET(request: NextRequest) {
  const session = await getSessionFromRequest(request)
  if (!session || !canUseHarvestSync(session.role)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    // Runs first: it also makes sure the harvest tables are in place.
    const sync = await getHarvestSyncView()
    const [agents, latest, recentTasks, lastCustomerPass] = await Promise.all([
      prisma.harvestAgent.findMany(),
      Promise.all(
        HARVEST_DASHBOARD_JOBS.map((job) =>
          prisma.harvestTaskRun.findFirst({
            where: { taskKey: job.taskKey },
            orderBy: { finishedAt: 'desc' },
            select: taskSelect
          })
        )
      ),
      prisma.harvestTaskRun.findMany({
        where: { taskKey: { notIn: HARVEST_RECENT_HIDDEN_TASKS } },
        orderBy: { finishedAt: 'desc' },
        take: RECENT_LIMIT,
        select: taskSelect
      }),
      prisma.harvestTaskRun.findFirst({
        where: { taskKey: 'customer_accounts', status: 'pass' },
        orderBy: { finishedAt: 'desc' },
        select: { finishedAt: true }
      })
    ])

    const dashboard = buildHarvestDashboard({
      agents,
      latestTasks: latest.flatMap((task) => (task ? [task] : [])),
      recentTasks,
      lastCustomerPassAt: lastCustomerPass?.finishedAt ?? null,
      syncSteps: sync.run?.steps ?? []
    })
    return NextResponse.json({ ...dashboard, sync })
  } catch (error) {
    console.error('Harvest dashboard error:', error)
    return NextResponse.json({ error: 'Failed to load the harvest dashboard' }, { status: 500 })
  }
}
