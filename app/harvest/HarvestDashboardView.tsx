import Link from 'next/link'
import type { HarvestDashboardData, HarvestRerun } from '@/lib/harvest-dashboard'
import { previousHarvestSyncMonth, harvestSyncMonthLabel } from '@/lib/harvest-sync-month'

export type HarvestDashboardSync = {
  month: { year: number; month: number; label: string }
  run: {
    label: string
    status: string
    steps: Array<{ taskKey: string; label: string; status: string; message: string | null }>
  } | null
  agentOnline: boolean
  agentPaused: boolean
}

export type HarvestSyncRequest = { kind: 'fuel' } | { year: number; month: number }

const STATUS_PILL: Record<string, { label: string; className: string }> = {
  pass: { label: 'Pass', className: 'bg-green-100 text-green-800' },
  fail: { label: 'Fail', className: 'bg-red-100 text-red-800' },
  running: { label: 'Running', className: 'bg-amber-100 text-amber-800' },
  waiting: { label: 'Waiting', className: 'bg-gray-100 text-gray-600' },
  none: { label: 'No run yet', className: 'bg-gray-100 text-gray-600' }
}

const STEP_BAR: Record<string, string> = {
  pass: 'bg-green-500',
  fail: 'bg-red-500',
  running: 'bg-amber-400'
}

const RUN_CAPTION: Record<string, string> = {
  pending: 'Waiting for the agent',
  running: 'Running',
  pass: 'Complete',
  fail: 'Finished with a failed step',
  paused: 'Paused'
}

const CARD = 'bg-white rounded-lg shadow-sm border border-gray-200'

function formatWhen(value: string | null) {
  if (!value) return '—'
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return '—'
  return d.toLocaleString('en-US', {
    timeZone: 'America/St_Lucia',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  })
}

function Pill({ status }: { status: string }) {
  const pill = STATUS_PILL[status] ?? STATUS_PILL.none
  return (
    <span
      className={`inline-flex shrink-0 whitespace-nowrap px-2 py-0.5 rounded text-xs font-semibold ${pill.className}`}
    >
      {pill.label}
    </span>
  )
}

function agentBadge(agent: HarvestDashboardData['agent']) {
  if (!agent) return { label: 'No agent', className: 'bg-gray-100 text-gray-700' }
  if (agent.presence !== 'online') {
    return {
      label: agent.presence === 'stale' ? 'Stale' : 'Offline',
      className: 'bg-gray-200 text-gray-800'
    }
  }
  if (agent.paused) return { label: 'Paused', className: 'bg-red-100 text-red-800' }
  return { label: 'Online', className: 'bg-green-100 text-green-800' }
}

export default function HarvestDashboardView({
  data,
  sync,
  starting,
  error,
  canManageSettings,
  onSync
}: {
  data: HarvestDashboardData
  sync: HarvestDashboardSync
  starting: boolean
  error: string | null
  canManageSettings: boolean
  onSync: (request: HarvestSyncRequest) => void
}) {
  const { agent, attention, jobs, recent } = data
  const run = sync.run
  const active = run?.status === 'pending' || run?.status === 'running'
  const blocked = !sync.agentOnline || sync.agentPaused || active || starting
  const previous = previousHarvestSyncMonth(sync.month.year, sync.month.month)
  const badge = agentBadge(agent)
  const rerunLabel: Record<HarvestRerun, string> = {
    fuel: 'Sync Fuel',
    month: `Sync ${sync.month.label}`
  }

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-4 mb-5">
        <div>
          <h1 className="text-3xl font-bold text-gray-900">Harvest</h1>
          <p className="text-gray-600">Cstore jobs and sync status</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => onSync({ kind: 'fuel' })}
            disabled={blocked}
            className="px-4 py-2 rounded-md text-sm font-semibold bg-emerald-700 text-white hover:bg-emerald-800 disabled:bg-gray-200 disabled:text-gray-500"
          >
            Sync Fuel
          </button>
          <button
            type="button"
            onClick={() => onSync({ year: sync.month.year, month: sync.month.month })}
            disabled={blocked}
            className="px-4 py-2 rounded-md text-sm font-semibold bg-blue-600 text-white hover:bg-blue-700 disabled:bg-gray-200 disabled:text-gray-500"
          >
            Sync {sync.month.label}
          </button>
          <button
            type="button"
            onClick={() => onSync(previous)}
            disabled={blocked}
            className="px-4 py-2 rounded-md text-sm font-semibold bg-white border border-gray-300 text-gray-800 hover:bg-gray-50 disabled:text-gray-400"
          >
            Sync {harvestSyncMonthLabel(previous.year, previous.month)}
          </button>
        </div>
      </div>

      {error && (
        <div className="mb-4 p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-800">
          {error}
        </div>
      )}

      <section className={`${CARD} px-5 py-4 mb-4 flex flex-wrap items-center gap-x-8 gap-y-2 text-sm text-gray-700`}>
        <span className={`inline-flex px-3 py-1 rounded-full text-sm font-semibold ${badge.className}`}>
          {badge.label}
        </span>
        {agent && (
          <>
            <span
              className={
                agent.cstoreSessionOk === false
                  ? 'font-medium text-red-700'
                  : agent.cstoreSessionOk
                    ? 'font-medium text-green-700'
                    : ''
              }
            >
              {agent.cstoreSessionOk == null
                ? 'Cstore sign-in not checked'
                : agent.cstoreSessionOk
                  ? 'Cstore signed in'
                  : 'Cstore needs sign-in'}
            </span>
            <span>Last ping {formatWhen(agent.lastHeartbeatAt)}</span>
            <span className="text-gray-500">
              Agent {agent.agentKey}
              {agent.version ? ` · ${agent.version}` : ''}
            </span>
          </>
        )}
      </section>

      {attention.length === 0 ? (
        <section className="mb-4 rounded-lg border border-green-200 bg-green-50 px-5 py-4 text-sm font-medium text-green-800">
          Nothing needs attention.
        </section>
      ) : (
        <section className="mb-4">
          <h2 className="text-lg font-semibold text-gray-900 mb-2">
            Needs attention ({attention.length})
          </h2>
          <ul className="space-y-2">
            {attention.map((item) => (
              <li
                key={item.id}
                className={`rounded-lg border px-5 py-3 flex flex-wrap items-start justify-between gap-x-4 gap-y-1 ${
                  item.severity === 'error' ? 'border-red-200 bg-red-50' : 'border-amber-200 bg-amber-50'
                }`}
              >
                <div className="min-w-0 flex-1">
                  <div
                    className={`font-semibold ${item.severity === 'error' ? 'text-red-800' : 'text-amber-900'}`}
                  >
                    {item.title}
                  </div>
                  <p className="text-sm text-gray-700 break-words">{item.message}</p>
                  {item.rerun && (
                    <p className="text-xs text-gray-500 mt-1">
                      To run it again, use {rerunLabel[item.rerun]}.
                    </p>
                  )}
                </div>
                {item.at && (
                  <span className="text-sm text-gray-600 whitespace-nowrap">{formatWhen(item.at)}</span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className={`${CARD} p-5 mb-4`}>
        <h2 className="text-lg font-semibold text-gray-900 mb-3">Last result by job</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {jobs.map((job) => (
            <div key={job.taskKey} className="rounded-lg border border-gray-200 p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="font-medium text-gray-900">{job.label}</div>
                <Pill status={job.status} />
              </div>
              <div className="text-xs text-gray-500 mt-1">{formatWhen(job.finishedAt)}</div>
              {job.message && (
                <p className="text-sm text-gray-600 mt-1 line-clamp-2 break-words" title={job.message}>
                  {job.message}
                </p>
              )}
            </div>
          ))}
        </div>
      </section>

      <section className={`${CARD} p-5 mb-4`}>
        <h2 className="text-lg font-semibold text-gray-900">
          Latest sync{run ? ` · ${run.label}` : ''}
        </h2>
        {!run ? (
          <p className="text-sm text-gray-600 mt-1">No sync has been run yet.</p>
        ) : (
          <>
            <p className="text-sm text-gray-500 mb-3">{RUN_CAPTION[run.status] ?? run.status}</p>
            <div className="flex gap-1 mb-2" aria-hidden="true">
              {run.steps.map((step) => (
                <div
                  key={step.taskKey}
                  className={`h-2 flex-1 rounded-full ${STEP_BAR[step.status] ?? 'bg-gray-200'}`}
                />
              ))}
            </div>
            <ul className="divide-y divide-gray-100">
              {run.steps.map((step) => (
                <li key={step.taskKey} className="flex items-start justify-between gap-4 py-2">
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-gray-900">{step.label}</div>
                    {step.message && step.status !== 'waiting' && (
                      <p className="text-xs text-gray-500 break-words">{step.message}</p>
                    )}
                  </div>
                  <Pill status={step.status} />
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      <section className={`${CARD} p-5`}>
        <div className="flex flex-wrap items-baseline justify-between gap-2 mb-3">
          <h2 className="text-lg font-semibold text-gray-900">Recent jobs</h2>
          {canManageSettings && (
            <Link
              href="/settings/harvest-agent"
              prefetch={false}
              className="text-sm font-semibold text-blue-600 hover:underline"
            >
              Full log and email settings
            </Link>
          )}
        </div>
        {recent.length === 0 ? (
          <p className="text-sm text-gray-600">No jobs recorded yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead>
                <tr className="text-left text-gray-500 border-b">
                  <th className="py-2 pr-4 font-medium">When</th>
                  <th className="py-2 pr-4 font-medium">Job</th>
                  <th className="py-2 pr-4 font-medium">Result</th>
                  <th className="py-2 font-medium">Message</th>
                </tr>
              </thead>
              <tbody>
                {recent.map((task) => (
                  <tr key={task.id} className="border-b last:border-0 align-top">
                    <td className="py-2 pr-4 whitespace-nowrap">{formatWhen(task.finishedAt)}</td>
                    <td className="py-2 pr-4 whitespace-nowrap font-medium text-gray-900">{task.label}</td>
                    <td className="py-2 pr-4">
                      <Pill status={task.status} />
                    </td>
                    <td className="py-2 text-gray-700">{task.message || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  )
}
