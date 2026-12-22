'use client'

import { useCallback, useEffect, useState } from 'react'
import { useAuth } from './AuthContext'
import { canUseHarvestSync } from '@/lib/roles'

type SyncStep = {
  taskKey: string
  status: string
}

type SyncRun = {
  id: string
  kind?: string
  label: string
  status: string
  steps: SyncStep[]
}

type SyncView = {
  run: SyncRun | null
  lastFinished: SyncRun | null
  agentOnline: boolean
  agentPaused: boolean
}

function isActiveStatus(status: string | undefined) {
  return status === 'pending' || status === 'running'
}

function isFuelRun(run: SyncRun | null | undefined) {
  return run?.kind === 'fuel' || run?.label === 'Fuel'
}

function stepCaption(run: SyncRun) {
  if (run.status === 'pending') return 'Waiting for the agent'
  const runningAt = run.steps.findIndex((step) => step.status === 'running')
  const done = run.steps.filter((step) => step.status === 'pass' || step.status === 'fail').length
  const stepNo = runningAt >= 0 ? runningAt + 1 : Math.min(done + 1, run.steps.length)
  return `Step ${stepNo} of ${run.steps.length}`
}

export default function FuelQuickSync({ onSynced }: { onSynced: () => void }) {
  const { user } = useAuth()
  const allowed = Boolean(user) && canUseHarvestSync(user?.role ?? '')
  const [view, setView] = useState<SyncView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [starting, setStarting] = useState(false)
  const [awaitingReload, setAwaitingReload] = useState(false)

  const load = useCallback(async () => {
    const res = await fetch('/api/harvest-agent/sync')
    const data = await res.json().catch(() => ({}))
    if (res.status === 401) return
    if (!res.ok) throw new Error(data.error || 'Failed to load sync')
    setView(data)
    setError(null)
    return data as SyncView
  }, [])

  useEffect(() => {
    if (!allowed) return
    let cancelled = false
    load().catch((err) => {
      if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load sync')
    })
    return () => {
      cancelled = true
    }
  }, [allowed, load])

  const active = view?.run && isActiveStatus(view.run.status) ? view.run : null
  const fuelActive = active && isFuelRun(active) ? active : null
  const otherActive = active && !isFuelRun(active) ? active : null
  const activeKey = active ? `${active.id}:${active.status}` : null

  useEffect(() => {
    if (!allowed || !activeKey) return
    let cancelled = false
    const timer = setInterval(() => {
      load().catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load sync')
      })
    }, 3000)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [allowed, activeKey, load])

  useEffect(() => {
    if (!awaitingReload || active) return
    const finished = view?.lastFinished ?? view?.run
    if (!finished || isActiveStatus(finished.status) || !isFuelRun(finished)) return
    setAwaitingReload(false)
    onSynced()
  }, [awaitingReload, active, view, onSynced])

  const startFuelSync = async () => {
    setStarting(true)
    setError(null)
    try {
      const res = await fetch('/api/harvest-agent/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'fuel' })
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok && res.status !== 409) throw new Error(data.error || 'Failed to start fuel sync')
      if (data.month) setView(data)
      else await load()
      if (res.status === 409) {
        setError(data.error || 'A sync is already waiting or running')
        return
      }
      setAwaitingReload(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start fuel sync')
    } finally {
      setStarting(false)
    }
  }

  if (!allowed) return null

  const blocked = !view || !view.agentOnline || view.agentPaused || Boolean(active) || starting
  const hint = !view
    ? null
    : !view.agentOnline
      ? 'The harvest agent is offline.'
      : view.agentPaused
        ? 'The harvest agent is paused.'
        : otherActive
          ? `A ${otherActive.label} sync is already running.`
          : fuelActive
            ? fuelActive.status === 'pending'
              ? 'Waiting for the agent to pick this up.'
              : `Syncing Fuel · ${stepCaption(fuelActive)}`
            : 'Pulls fuel invoices and Cstore day reports.'

  return (
    <div className="flex flex-col items-stretch gap-1 sm:items-end">
      <button
        type="button"
        onClick={() => void startFuelSync()}
        disabled={blocked}
        className="min-h-[44px] rounded-lg border border-emerald-700 bg-emerald-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-emerald-800 disabled:cursor-not-allowed disabled:border-gray-200 disabled:bg-gray-200 disabled:text-gray-500 sm:min-h-0"
      >
        {starting || fuelActive ? 'Syncing Fuel…' : 'Quick sync'}
      </button>
      {hint ? <p className="max-w-xs text-xs text-gray-500 sm:text-right">{hint}</p> : null}
      {error ? <p className="max-w-xs text-xs text-red-700 sm:text-right">{error}</p> : null}
    </div>
  )
}
