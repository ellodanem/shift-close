'use client'

import { useCallback, useEffect, useState } from 'react'
import { useAuth } from '@/app/components/AuthContext'
import type { HarvestDashboardData } from '@/lib/harvest-dashboard'
import { isFullAccessRole, isOperationsManagerRole } from '@/lib/roles'
import HarvestDashboardView, {
  type HarvestDashboardSync,
  type HarvestSyncRequest
} from './HarvestDashboardView'

type DashboardResponse = HarvestDashboardData & { sync: HarvestDashboardSync }

const ACTIVE_REFRESH_MS = 3000
/** Scheduled jobs on the harvest PC start without anyone clicking here. */
const IDLE_REFRESH_MS = 60_000

export default function HarvestDashboardPage() {
  const { user } = useAuth()
  const role = user?.role ?? ''
  const [view, setView] = useState<DashboardResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [syncError, setSyncError] = useState<string | null>(null)
  const [starting, setStarting] = useState(false)

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/harvest-agent/dashboard', { cache: 'no-store' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Failed to load')
      setView(data)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load')
    }
  }, [])

  const runStatus = view?.sync.run?.status
  const active = runStatus === 'pending' || runStatus === 'running'

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    const timer = setInterval(() => void load(), active ? ACTIVE_REFRESH_MS : IDLE_REFRESH_MS)
    return () => clearInterval(timer)
  }, [active, load])

  const startSync = async (request: HarvestSyncRequest) => {
    setStarting(true)
    setSyncError(null)
    try {
      const res = await fetch('/api/harvest-agent/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request)
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Failed to start sync')
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : 'Failed to start sync')
    } finally {
      await load()
      setStarting(false)
    }
  }

  // A failed refresh keeps the last numbers on screen, so say they are old.
  const message = syncError ?? (error && view ? `${error}. Showing the last loaded status.` : error)

  return (
    <div className="min-h-screen bg-gray-50 p-4 sm:p-8">
      <div className="max-w-5xl mx-auto">
        {view ? (
          <HarvestDashboardView
            data={view}
            sync={view.sync}
            starting={starting}
            error={message}
            canManageSettings={isFullAccessRole(role) || isOperationsManagerRole(role)}
            onSync={(request) => void startSync(request)}
          />
        ) : (
          <p className={error ? 'text-red-700' : 'text-gray-600'}>{message ?? 'Loading...'}</p>
        )}
      </div>
    </div>
  )
}
