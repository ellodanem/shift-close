import { addCalendarDaysYmd, businessTodayYmd } from '@/lib/datetime-policy'
import { invoiceDateToInputValue } from '@/lib/invoiceHelpers'
import {
  computeBook,
  computeFuelExpectancy,
  withSalesLog,
  type FuelDeliveryRow,
  type FuelDipRow,
  type FuelExpectancyComputed,
  type FuelOpeningRow,
  type FuelSaleRow
} from '@/lib/fuel-inventory'
import { prisma } from '@/lib/prisma'
import { loadCstoreSnapshots } from '@/lib/cstore-day-report'
import { loadCstoreSalesLog, type SalesLogSnapshot } from '@/lib/cstore-sales-log'
import type { CstoreSnapshot } from '@/lib/day-reconcile'
import {
  LEDGER_FROM,
  buildLedger,
  latestLedgerBaseline,
  ledgerAttention,
  type LedgerAttention,
  type LedgerDay,
  type LedgerDayInput
} from '@/lib/fuel-ledger'
import {
  endOfDayReadingFor,
  openingDateFromStickNote,
  recentTankReadings,
  type StickReadingDay
} from '@/lib/tank-check'
import { loadCstoreTankCheck, type CstoreTankCheckPayload } from '@/lib/tank-check-data'

const HISTORY_DAYS = 180
/** The ledger never reaches back further than this, so the page stays quick as the months add up. */
const LEDGER_MAX_DAYS = 120

export type FuelBaseline = {
  /** Where the tank level the forecast starts from came from. */
  source: 'cstore' | 'saved' | null
  /** The morning it opens. */
  date: string | null
  /** For a Cstore baseline, the day whose end-of-day stick it is. */
  fromDate: string | null
}

function salesLogInput(
  date: string,
  log: SalesLogSnapshot,
  saved: { unleaded: number; diesel: number } | null
): LedgerDayInput {
  const grade = (sold: number, savedReading: number | null) => ({
    cstoreOpening: null,
    delivered: null,
    sold,
    stick: null,
    savedReading,
    soldFromLog: true as const
  })
  return {
    date,
    unleaded: grade(log.unleadedLitres, saved?.unleaded ?? null),
    diesel: grade(log.dieselLitres, saved?.diesel ?? null)
  }
}

function missingReportInput(date: string): LedgerDayInput {
  const blank = {
    cstoreOpening: null,
    delivered: null,
    sold: null,
    stick: null,
    savedReading: null,
    missingReport: true
  }
  return { date, unleaded: blank, diesel: { ...blank } }
}

function ledgerInputFor(
  date: string,
  snap: CstoreSnapshot,
  saved: { unleaded: number; diesel: number } | null
): LedgerDayInput {
  const tank = snap.tank
  return {
    date,
    unleaded: {
      cstoreOpening: tank?.regular?.opening ?? null,
      delivered: tank?.regular?.purchase ?? null,
      sold: snap.regularLitres,
      stick: tank?.regular?.stick ?? null,
      savedReading: saved?.unleaded ?? null
    },
    diesel: {
      cstoreOpening: tank?.diesel?.opening ?? null,
      delivered: tank?.diesel?.purchase ?? null,
      sold: snap.dieselLitres,
      stick: tank?.diesel?.stick ?? null,
      savedReading: saved?.diesel ?? null
    }
  }
}

export type FuelExpectancyPayload = FuelExpectancyComputed & {
  canManage: boolean
  /** One line per day, oldest first: Opening, Delivered, Sold, Should be, Reading, Difference. */
  ledger: LedgerDay[]
  /** Days in the last week that need a person (a delivery not logged, a reading not entered). */
  attention: LedgerAttention[]
  baseline: FuelBaseline
  /** Cstore's stick against the readings saved here, plus a stick waiting to be saved as an opening. */
  cstoreCheck: CstoreTankCheckPayload
  recentReadings: Array<{
    id: string
    date: string
    kind: string
    unleadedLitres: number
    dieselLitres: number
    unleadedDelta: number
    dieselDelta: number
    notes: string
    createdBy: string
    createdAt: string
  }>
}

function toIso(d: Date): string {
  return d.toISOString()
}

/**
 * A stick note names the night the reading was taken. The opening date is the next morning.
 * Rows saved under the wrong year (the note says 2026, the date says 2025) are moved onto that morning
 * so the ledger and the tank check see the same day.
 */
async function alignStickOpeningDates(
  readings: { id: string; kind: string; date: string; notes: string }[]
): Promise<void> {
  const repairs: { id: string; date: string }[] = []
  for (const row of readings) {
    if (row.kind !== 'opening') continue
    const morning = openingDateFromStickNote(row.notes)
    if (!morning || morning === row.date) continue
    repairs.push({ id: row.id, date: morning })
    row.date = morning
  }
  if (repairs.length === 0) return
  try {
    await prisma.$transaction(
      repairs.map((repair) =>
        prisma.fuelTankReading.update({ where: { id: repair.id }, data: { date: repair.date } })
      )
    )
  } catch (error) {
    console.error('Could not correct Cstore stick opening dates:', error)
  }
}

export async function loadFuelExpectancy(options: {
  asOfYmd?: string
  canManage: boolean
}): Promise<FuelExpectancyPayload> {
  const asOfYmd = options.asOfYmd ?? businessTodayYmd()
  const historyStart = addCalendarDaysYmd(asOfYmd, -HISTORY_DAYS)

  const [readings, invoices, sales] = await Promise.all([
    prisma.fuelTankReading.findMany({
      orderBy: [{ date: 'asc' }, { createdAt: 'asc' }]
    }),
    prisma.invoice.findMany({
      where: {
        type: 'Fuel',
        OR: [{ unleadedLitres: { not: null } }, { dieselLitres: { not: null } }]
      },
      select: {
        invoiceDate: true,
        unleadedLitres: true,
        dieselLitres: true
      }
    }),
    prisma.shiftClose.findMany({
      where: { date: { gte: historyStart, lte: asOfYmd } },
      select: { date: true, shift: true, unleaded: true, diesel: true }
    })
  ])

  await alignStickOpeningDates(readings)

  const openings: FuelOpeningRow[] = readings
    .filter((row) => row.kind === 'opening')
    .map((row) => ({
      id: row.id,
      date: row.date,
      createdAt: toIso(row.createdAt),
      unleadedLitres: row.unleadedLitres,
      dieselLitres: row.dieselLitres,
      notes: row.notes,
      createdBy: row.createdBy
    }))

  const dips: FuelDipRow[] = readings
    .filter((row) => row.kind === 'dip')
    .map((row) => ({
      id: row.id,
      date: row.date,
      createdAt: toIso(row.createdAt),
      unleadedLitres: row.unleadedLitres,
      dieselLitres: row.dieselLitres,
      unleadedDelta: row.unleadedDelta,
      dieselDelta: row.dieselDelta,
      notes: row.notes,
      createdBy: row.createdBy
    }))

  const deliveries: FuelDeliveryRow[] = invoices.map((row) => ({
    date: invoiceDateToInputValue(row.invoiceDate),
    unleadedLitres: row.unleadedLitres,
    dieselLitres: row.dieselLitres
  }))

  // The daily ledger comes from Cstore's daily reports. The Sales Log fills litres on days that report is not saved.
  const ledgerStart = [LEDGER_FROM, addCalendarDaysYmd(asOfYmd, -LEDGER_MAX_DAYS)].reduce((a, b) => (a > b ? a : b))
  const ledgerDates: string[] = []
  for (let d = ledgerStart; d < asOfYmd; d = addCalendarDaysYmd(d, 1)) ledgerDates.push(d)
  const [snapshots, salesLog] = await Promise.all([
    loadCstoreSnapshots(ledgerDates),
    loadCstoreSalesLog([...ledgerDates, asOfYmd])
  ])

  const saleRows: FuelSaleRow[] = withSalesLog(
    sales.map((row) => ({
      date: row.date,
      shift: row.shift,
      unleaded: row.unleaded || 0,
      diesel: row.diesel || 0
    })),
    [...salesLog.values()].map((row) => ({
      date: row.date,
      unleaded: row.unleadedLitres,
      diesel: row.dieselLitres
    })),
    [...snapshots.keys()]
  )
  const savedOpenings = openings.map((o) => ({
    date: o.date,
    createdAt: o.createdAt,
    unleadedLitres: o.unleadedLitres,
    dieselLitres: o.dieselLitres
  }))
  const knownDay = (d: string) => snapshots.has(d) || salesLog.has(d)
  const firstReported = ledgerDates.find((d) => knownDay(d)) ?? null
  const ledger = buildLedger(
    ledgerDates
      .filter((d) => knownDay(d) || (firstReported != null && d > firstReported))
      .map((d) => {
        const snap = snapshots.get(d)
        const saved = endOfDayReadingFor(d, savedOpenings)
        if (snap) return ledgerInputFor(d, snap, saved)
        const log = salesLog.get(d)
        if (log) return salesLogInput(d, log, saved)
        return missingReportInput(d)
      })
  )

  // Start the forecast from the newest end-of-day reading, not from an older opening plus invoices. A reading
  // saved here that is as new or newer wins.
  const latestSavedOpening = openings.reduce<string | null>((max, o) => (max == null || o.date > max ? o.date : max), null)
  const autoBaseline = latestLedgerBaseline(ledger, latestSavedOpening, asOfYmd)
  const bookOpenings: FuelOpeningRow[] = autoBaseline
    ? [
        ...openings,
        {
          id: `cstore-auto-${autoBaseline.fromDate}`,
          date: autoBaseline.date,
          createdAt: `${autoBaseline.date}T00:00:00.000Z`,
          unleadedLitres: autoBaseline.unleaded,
          dieselLitres: autoBaseline.diesel,
          notes: `Cstore stick for ${autoBaseline.fromDate}`,
          createdBy: 'cstore'
        }
      ]
    : openings
  const baseline: FuelBaseline = autoBaseline
    ? { source: 'cstore', date: autoBaseline.date, fromDate: autoBaseline.fromDate }
    : latestSavedOpening
      ? { source: 'saved', date: latestSavedOpening, fromDate: null }
      : { source: null, date: null, fromDate: null }

  const computed = computeFuelExpectancy(
    { openings: bookOpenings, dips, deliveries, sales: saleRows },
    asOfYmd,
    {
      reportedDates: [...new Set([...snapshots.keys(), ...salesLog.keys()])].filter((date) => date < asOfYmd)
    }
  )

  let cstoreCheck: CstoreTankCheckPayload = { days: [], suggestion: null }
  try {
    const bookInputs = { openings, dips, deliveries, sales: saleRows }
    cstoreCheck = await loadCstoreTankCheck(
      asOfYmd,
      openings.map((o) => ({
        date: o.date,
        createdAt: o.createdAt,
        unleadedLitres: o.unleadedLitres,
        dieselLitres: o.dieselLitres
      })),
      (ymd) => computeBook(bookInputs, ymd)?.onHand ?? null
    )
  } catch (error) {
    console.error('Cstore tank check unavailable:', error)
  }

  const sticks: StickReadingDay[] = ledgerDates.map((d) => {
    const tank = snapshots.get(d)?.tank
    return {
      date: d,
      unleaded: tank?.regular?.stick ?? null,
      diesel: tank?.diesel?.stick ?? null
    }
  })
  const recentReadings = recentTankReadings(
    readings.map((row) => ({
      id: row.id,
      date: row.date,
      kind: row.kind,
      unleadedLitres: row.unleadedLitres,
      dieselLitres: row.dieselLitres,
      unleadedDelta: row.unleadedDelta,
      dieselDelta: row.dieselDelta,
      notes: row.notes,
      createdBy: row.createdBy,
      createdAt: toIso(row.createdAt)
    })),
    sticks,
    asOfYmd
  )

  return {
    ...computed,
    canManage: options.canManage,
    ledger,
    attention: ledgerAttention(ledger, addCalendarDaysYmd(asOfYmd, -1), 7),
    baseline,
    cstoreCheck,
    recentReadings
  }
}

export type FuelExpectancyGlance = {
  asOfDate: string
  weekdayName: string
  hasOpening: boolean
  unleadedOnHand: number
  dieselOnHand: number
  unleadedUsable: number
  dieselUsable: number
  todayEnoughTypical: { unleaded: boolean; diesel: boolean }
  todayShortByTypical: { unleaded: number; diesel: number }
  daysOfCoverTypical: { unleaded: number; diesel: number }
}

export function toFuelExpectancyGlance(payload: FuelExpectancyPayload): FuelExpectancyGlance {
  const rest = payload.horizons.find((h) => h.id === 'restOfToday')
  return {
    asOfDate: payload.asOfDate,
    weekdayName: payload.weekdayName,
    hasOpening: payload.book != null,
    unleadedOnHand: payload.book?.onHand.unleaded ?? 0,
    dieselOnHand: payload.book?.onHand.diesel ?? 0,
    unleadedUsable: payload.book?.usable.unleaded ?? 0,
    dieselUsable: payload.book?.usable.diesel ?? 0,
    todayEnoughTypical: {
      unleaded: rest?.typical.unleaded.enough ?? false,
      diesel: rest?.typical.diesel.enough ?? false
    },
    todayShortByTypical: {
      unleaded: rest?.typical.unleaded.shortBy ?? 0,
      diesel: rest?.typical.diesel.shortBy ?? 0
    },
    daysOfCoverTypical: {
      unleaded: payload.daysOfCoverTypical.unleaded.days,
      diesel: payload.daysOfCoverTypical.diesel.days
    }
  }
}
