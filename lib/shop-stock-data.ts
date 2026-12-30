import { prisma } from '@/lib/prisma'
import { addCalendarDaysYmd, businessTodayYmd, isYmd } from '@/lib/datetime-policy'
import {
  alignToInventory,
  buildStockCheck,
  compareSnapshots,
  countLineView,
  itemKey,
  parseInventoryRows,
  parseSalesRows,
  readShopWorkbook,
  yearEndTotals,
  type CheckQty,
  type SalesLine
} from '@/lib/shop-stock'

export { readShopWorkbook }

let shopStockSchemaReady = false

export async function ensureShopStockSchema() {
  if (shopStockSchemaReady) return
  const statements = [
    `CREATE TABLE IF NOT EXISTS "shop_stock_snapshots" (
      "id" TEXT NOT NULL,
      "business_date" TEXT NOT NULL,
      "taken_at" TIMESTAMP(3) NOT NULL,
      "kind" TEXT NOT NULL DEFAULT 'manual',
      "file_name" TEXT NOT NULL DEFAULT '',
      "item_count" INTEGER NOT NULL,
      "total_count" DOUBLE PRECISION NOT NULL,
      "total_cost" DOUBLE PRECISION NOT NULL,
      "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "shop_stock_snapshots_pkey" PRIMARY KEY ("id")
    )`,
    `CREATE INDEX IF NOT EXISTS "shop_stock_snapshots_business_date_taken_at_idx" ON "shop_stock_snapshots"("business_date", "taken_at")`,
    `CREATE TABLE IF NOT EXISTS "shop_stock_snapshot_lines" (
      "id" TEXT NOT NULL,
      "snapshot_id" TEXT NOT NULL,
      "item_key" TEXT NOT NULL,
      "scan_code" TEXT NOT NULL,
      "item_name" TEXT NOT NULL,
      "department" TEXT NOT NULL DEFAULT '',
      "vendor" TEXT NOT NULL DEFAULT '',
      "count" DOUBLE PRECISION NOT NULL,
      "unit_cost" DOUBLE PRECISION NOT NULL,
      "price" DOUBLE PRECISION NOT NULL,
      "cost_value" DOUBLE PRECISION NOT NULL,
      "retail_value" DOUBLE PRECISION NOT NULL,
      CONSTRAINT "shop_stock_snapshot_lines_pkey" PRIMARY KEY ("id")
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "shop_stock_snapshot_lines_snapshot_id_item_key_key" ON "shop_stock_snapshot_lines"("snapshot_id", "item_key")`,
    `CREATE INDEX IF NOT EXISTS "shop_stock_snapshot_lines_item_key_idx" ON "shop_stock_snapshot_lines"("item_key")`,
    `CREATE TABLE IF NOT EXISTS "shop_stock_sales_batches" (
      "id" TEXT NOT NULL,
      "from_date" TEXT NOT NULL,
      "to_date" TEXT NOT NULL,
      "file_name" TEXT NOT NULL DEFAULT '',
      "item_count" INTEGER NOT NULL,
      "total_sold" DOUBLE PRECISION NOT NULL,
      "total_amount" DOUBLE PRECISION NOT NULL,
      "imported_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "shop_stock_sales_batches_pkey" PRIMARY KEY ("id")
    )`,
    `CREATE INDEX IF NOT EXISTS "shop_stock_sales_batches_from_date_to_date_idx" ON "shop_stock_sales_batches"("from_date", "to_date")`,
    `CREATE TABLE IF NOT EXISTS "shop_stock_sales_lines" (
      "id" TEXT NOT NULL,
      "batch_id" TEXT NOT NULL,
      "item_key" TEXT NOT NULL,
      "scan_code" TEXT NOT NULL,
      "item_name" TEXT NOT NULL,
      "department" TEXT NOT NULL DEFAULT '',
      "vendor" TEXT NOT NULL DEFAULT '',
      "qty_sold" DOUBLE PRECISION NOT NULL,
      "amount_sold" DOUBLE PRECISION NOT NULL,
      "cost" DOUBLE PRECISION NOT NULL,
      "unit_cost" DOUBLE PRECISION NOT NULL,
      CONSTRAINT "shop_stock_sales_lines_pkey" PRIMARY KEY ("id")
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "shop_stock_sales_lines_batch_id_item_key_key" ON "shop_stock_sales_lines"("batch_id", "item_key")`,
    `CREATE INDEX IF NOT EXISTS "shop_stock_sales_lines_item_key_idx" ON "shop_stock_sales_lines"("item_key")`,
    `CREATE TABLE IF NOT EXISTS "shop_stock_receipts" (
      "id" TEXT NOT NULL,
      "received_on" TEXT NOT NULL,
      "vendor" TEXT NOT NULL DEFAULT '',
      "invoice_number" TEXT NOT NULL DEFAULT '',
      "item_key" TEXT NOT NULL,
      "scan_code" TEXT NOT NULL DEFAULT '',
      "item_name" TEXT NOT NULL,
      "quantity" DOUBLE PRECISION NOT NULL,
      "unit_cost" DOUBLE PRECISION,
      "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "shop_stock_receipts_pkey" PRIMARY KEY ("id")
    )`,
    `CREATE INDEX IF NOT EXISTS "shop_stock_receipts_received_on_idx" ON "shop_stock_receipts"("received_on")`,
    `CREATE INDEX IF NOT EXISTS "shop_stock_receipts_item_key_idx" ON "shop_stock_receipts"("item_key")`,
    `CREATE TABLE IF NOT EXISTS "shop_stock_count_sessions" (
      "id" TEXT NOT NULL,
      "count_date" TEXT NOT NULL,
      "status" TEXT NOT NULL DEFAULT 'open',
      "baseline_snapshot_id" TEXT NOT NULL,
      "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "closed_at" TIMESTAMP(3),
      CONSTRAINT "shop_stock_count_sessions_pkey" PRIMARY KEY ("id")
    )`,
    `CREATE INDEX IF NOT EXISTS "shop_stock_count_sessions_count_date_idx" ON "shop_stock_count_sessions"("count_date")`,
    `CREATE TABLE IF NOT EXISTS "shop_stock_count_lines" (
      "id" TEXT NOT NULL,
      "session_id" TEXT NOT NULL,
      "item_key" TEXT NOT NULL,
      "scan_code" TEXT NOT NULL,
      "item_name" TEXT NOT NULL,
      "department" TEXT NOT NULL DEFAULT '',
      "cstore_count" DOUBLE PRECISION NOT NULL,
      "counted_count" DOUBLE PRECISION,
      "unit_cost" DOUBLE PRECISION NOT NULL,
      CONSTRAINT "shop_stock_count_lines_pkey" PRIMARY KEY ("id")
    )`,
    `CREATE UNIQUE INDEX IF NOT EXISTS "shop_stock_count_lines_session_id_item_key_key" ON "shop_stock_count_lines"("session_id", "item_key")`,
    `DO $$ BEGIN
      ALTER TABLE "shop_stock_snapshot_lines" ADD CONSTRAINT "shop_stock_snapshot_lines_snapshot_id_fkey"
        FOREIGN KEY ("snapshot_id") REFERENCES "shop_stock_snapshots"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$`,
    `DO $$ BEGIN
      ALTER TABLE "shop_stock_sales_lines" ADD CONSTRAINT "shop_stock_sales_lines_batch_id_fkey"
        FOREIGN KEY ("batch_id") REFERENCES "shop_stock_sales_batches"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$`,
    `DO $$ BEGIN
      ALTER TABLE "shop_stock_count_lines" ADD CONSTRAINT "shop_stock_count_lines_session_id_fkey"
        FOREIGN KEY ("session_id") REFERENCES "shop_stock_count_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$`
  ]
  for (const sql of statements) {
    await prisma.$executeRawUnsafe(sql)
  }
  shopStockSchemaReady = true
}

function snapshotSummary(row: {
  id: string
  businessDate: string
  takenAt: Date | string
  kind: string
  fileName: string
  itemCount: number
  totalCount: number
  totalCost: number
}) {
  return {
    id: row.id,
    businessDate: row.businessDate,
    takenAt: typeof row.takenAt === 'string' ? row.takenAt : row.takenAt.toISOString(),
    kind: row.kind,
    fileName: row.fileName,
    itemCount: row.itemCount,
    totalCount: row.totalCount,
    totalCost: row.totalCost
  }
}

export async function listShopStockHome() {
  await ensureShopStockSchema()
  const [snapshots, sales, receipts, openCount, closedCounts] = await Promise.all([
    prisma.shopStockSnapshot.findMany({ orderBy: [{ businessDate: 'desc' }, { takenAt: 'desc' }], take: 60 }),
    prisma.shopStockSalesBatch.findMany({ orderBy: { importedAt: 'desc' }, take: 40 }),
    prisma.shopStockReceipt.findMany({ orderBy: [{ receivedOn: 'desc' }, { createdAt: 'desc' }], take: 80 }),
    prisma.shopStockCountSession.findFirst({ where: { status: 'open' }, orderBy: { startedAt: 'desc' } }),
    prisma.shopStockCountSession.findMany({ where: { status: 'closed' }, orderBy: { closedAt: 'desc' }, take: 12 })
  ])
  return {
    today: businessTodayYmd(),
    snapshots: snapshots.map(snapshotSummary),
    sales: sales.map((row) => ({
      id: row.id,
      fromDate: row.fromDate,
      toDate: row.toDate,
      fileName: row.fileName,
      itemCount: row.itemCount,
      totalSold: row.totalSold,
      totalAmount: row.totalAmount,
      importedAt: row.importedAt.toISOString()
    })),
    receipts: receipts.map((row) => ({
      id: row.id,
      receivedOn: row.receivedOn,
      vendor: row.vendor,
      invoiceNumber: row.invoiceNumber,
      scanCode: row.scanCode,
      itemName: row.itemName,
      quantity: row.quantity,
      unitCost: row.unitCost
    })),
    openCount: openCount
      ? {
          id: openCount.id,
          countDate: openCount.countDate,
          status: openCount.status,
          baselineSnapshotId: openCount.baselineSnapshotId,
          startedAt: openCount.startedAt.toISOString()
        }
      : null,
    closedCounts: closedCounts.map((row) => ({
      id: row.id,
      countDate: row.countDate,
      closedAt: row.closedAt?.toISOString() ?? null
    }))
  }
}

async function writeInventorySnapshot(input: {
  parsed: ReturnType<typeof parseInventoryRows>
  fileName: string
  businessDate?: string
  kind?: string
}) {
  const businessDate = input.businessDate && isYmd(input.businessDate) ? input.businessDate : businessTodayYmd()
  const snapshot = await prisma.shopStockSnapshot.create({
    data: {
      businessDate,
      takenAt: new Date(),
      kind: input.kind || 'manual',
      fileName: input.fileName,
      itemCount: input.parsed.lines.length,
      totalCount: input.parsed.totalCount,
      totalCost: input.parsed.totalCost,
      lines: {
        create: input.parsed.lines.map((line) => ({
          itemKey: line.itemKey,
          scanCode: line.scanCode,
          itemName: line.itemName,
          department: line.department,
          vendor: line.vendor,
          count: line.count,
          unitCost: line.unitCost,
          price: line.price,
          costValue: line.costValue,
          retailValue: line.retailValue
        }))
      }
    }
  })
  return snapshotSummary(snapshot)
}

export async function saveInventorySnapshot(input: {
  buffer: Buffer
  fileName: string
  businessDate?: string
  kind?: string
}) {
  await ensureShopStockSchema()
  return writeInventorySnapshot({
    parsed: parseInventoryRows(readShopWorkbook(input.buffer)),
    fileName: input.fileName,
    businessDate: input.businessDate,
    kind: input.kind
  })
}

export async function saveInventorySnapshotRows(input: {
  rows: unknown[][]
  fileName?: string
  businessDate?: string
  kind?: string
}) {
  await ensureShopStockSchema()
  return writeInventorySnapshot({
    parsed: parseInventoryRows(input.rows),
    fileName: input.fileName || 'Cstore Item inventory',
    businessDate: input.businessDate,
    kind: input.kind || 'harvest'
  })
}

export async function harvestSnapshotExists(businessDate: string) {
  await ensureShopStockSchema()
  if (!isYmd(businessDate)) return false
  const row = await prisma.shopStockSnapshot.findFirst({
    where: { businessDate, kind: 'harvest' },
    select: { id: true }
  })
  return Boolean(row)
}

export async function loadSnapshot(id: string) {
  await ensureShopStockSchema()
  const snapshot = await prisma.shopStockSnapshot.findUnique({
    where: { id },
    include: { lines: { orderBy: { itemName: 'asc' } } }
  })
  if (!snapshot) return null
  return {
    ...snapshotSummary(snapshot),
    lines: snapshot.lines.map((line) => ({
      itemKey: line.itemKey,
      scanCode: line.scanCode,
      itemName: line.itemName,
      department: line.department,
      vendor: line.vendor,
      count: line.count,
      unitCost: line.unitCost,
      price: line.price,
      costValue: line.costValue,
      retailValue: line.retailValue
    }))
  }
}

async function snapshotLines(id: string) {
  const snapshot = await loadSnapshot(id)
  if (!snapshot) throw new Error('That saved count was not found.')
  return snapshot
}

export async function compareSavedSnapshots(fromId: string, toId: string) {
  const [from, to] = await Promise.all([snapshotLines(fromId), snapshotLines(toId)])
  const compared = compareSnapshots(from.lines, to.lines)
  return {
    from: snapshotSummary(from),
    to: snapshotSummary(to),
    changed: compared.changed,
    startCost: compared.startCost,
    endCost: compared.endCost,
    costChange: compared.endCost - compared.startCost,
    rows: compared.rows.filter((row) => row.change !== 0)
  }
}

export async function saveSalesBatch(input: { buffer: Buffer; fileName: string; expectDate?: string }) {
  await ensureShopStockSchema()
  const parsed = parseSalesRows(readShopWorkbook(input.buffer))
  if (input.expectDate) {
    if (parsed.fromDate !== input.expectDate || parsed.toDate !== input.expectDate) {
      throw new Error(
        `Item Sales Summary is for ${parsed.fromDate} to ${parsed.toDate}, not ${input.expectDate}.`
      )
    }
  }
  await prisma.shopStockSalesBatch.deleteMany({
    where: { fromDate: parsed.fromDate, toDate: parsed.toDate }
  })
  const batch = await prisma.shopStockSalesBatch.create({
    data: {
      fromDate: parsed.fromDate,
      toDate: parsed.toDate,
      fileName: input.fileName,
      itemCount: parsed.lines.length,
      totalSold: parsed.totalSold,
      totalAmount: parsed.totalAmount,
      lines: {
        create: parsed.lines.map((line: SalesLine) => ({
          itemKey: line.itemKey,
          scanCode: line.scanCode,
          itemName: line.itemName,
          department: line.department,
          vendor: line.vendor,
          qtySold: line.qtySold,
          amountSold: line.amountSold,
          cost: line.cost,
          unitCost: line.unitCost
        }))
      }
    }
  })
  return {
    id: batch.id,
    fromDate: batch.fromDate,
    toDate: batch.toDate,
    itemCount: batch.itemCount,
    totalSold: batch.totalSold,
    totalAmount: batch.totalAmount
  }
}

export async function saveReceipt(input: {
  receivedOn: string
  vendor?: string
  invoiceNumber?: string
  scanCode?: string
  itemName: string
  quantity: number
  unitCost?: number | null
}) {
  await ensureShopStockSchema()
  if (!isYmd(input.receivedOn)) throw new Error('Choose the date the goods arrived.')
  const itemName = input.itemName.trim()
  if (!itemName) throw new Error('Enter the item name.')
  if (!Number.isFinite(input.quantity) || input.quantity === 0) throw new Error('Enter the quantity received.')
  const scanCode = (input.scanCode || '').trim()
  const row = await prisma.shopStockReceipt.create({
    data: {
      receivedOn: input.receivedOn,
      vendor: (input.vendor || '').trim(),
      invoiceNumber: (input.invoiceNumber || '').trim(),
      scanCode,
      itemName,
      itemKey: itemKey(scanCode, itemName),
      quantity: input.quantity,
      unitCost: input.unitCost == null || !Number.isFinite(input.unitCost) ? null : input.unitCost
    }
  })
  return row
}

export async function deleteReceipt(id: string) {
  await ensureShopStockSchema()
  await prisma.shopStockReceipt.delete({ where: { id } })
}

export type HarvestReceiptLine = {
  scanCode?: string
  itemName: string
  quantity: number
  unitCost?: number | null
}

export type HarvestReceiptInvoice = {
  receivedOn: string
  vendor?: string
  invoiceNumber?: string
  lines: HarvestReceiptLine[]
}

/** Replace the saved lines for each invoice so a later harvest can correct the same bill. */
export async function saveHarvestReceipts(invoices: HarvestReceiptInvoice[]) {
  await ensureShopStockSchema()
  let saved = 0
  let skipped = 0
  for (const invoice of invoices) {
    const receivedOn = String(invoice.receivedOn || '')
    const vendor = String(invoice.vendor || '').trim()
    const invoiceNumber = String(invoice.invoiceNumber || '').trim()
    const lines = (invoice.lines || []).filter(
      (line) => line.itemName && Number.isFinite(line.quantity) && line.quantity !== 0
    )
    if (!isYmd(receivedOn) || !invoiceNumber || lines.length === 0) {
      skipped += 1
      continue
    }
    await prisma.shopStockReceipt.deleteMany({
      where: { receivedOn, vendor, invoiceNumber }
    })
    await prisma.shopStockReceipt.createMany({
      data: lines.map((line) => {
        const scanCode = String(line.scanCode || '').trim()
        const itemName = line.itemName.trim()
        return {
          receivedOn,
          vendor,
          invoiceNumber,
          scanCode,
          itemName,
          itemKey: itemKey(scanCode, itemName),
          quantity: line.quantity,
          unitCost: line.unitCost == null || !Number.isFinite(line.unitCost) ? null : line.unitCost
        }
      })
    })
    saved += lines.length
  }
  return { saved, skipped, invoices: invoices.length }
}

function eachYmd(from: string, to: string): string[] {
  const days: string[] = []
  let cursor = from
  while (cursor <= to) {
    days.push(cursor)
    cursor = addCalendarDaysYmd(cursor, 1)
    if (days.length > 400) break
  }
  return days
}

async function salesForWindow(fromDate: string, toDate: string): Promise<{ sales: CheckQty[]; missingDays: string[]; usedRange: boolean }> {
  if (fromDate > toDate) return { sales: [], missingDays: [], usedRange: false }
  const days = eachYmd(fromDate, toDate)
  const daily = await prisma.shopStockSalesBatch.findMany({
    where: { fromDate: { in: days }, toDate: { in: days } },
    include: { lines: true }
  })
  const byDay = new Map(daily.filter((batch) => batch.fromDate === batch.toDate).map((batch) => [batch.fromDate, batch]))
  const missingDays = days.filter((day) => !byDay.has(day))
  if (missingDays.length === 0) {
    const sales: CheckQty[] = []
    for (const day of days) {
      for (const line of byDay.get(day)!.lines) {
        sales.push({ itemKey: line.itemKey, scanCode: line.scanCode, itemName: line.itemName, qty: line.qtySold })
      }
    }
    return { sales, missingDays: [], usedRange: false }
  }
  const range = await prisma.shopStockSalesBatch.findFirst({
    where: { fromDate, toDate },
    include: { lines: true },
    orderBy: { importedAt: 'desc' }
  })
  if (range) {
    return {
      sales: range.lines.map((line) => ({
        itemKey: line.itemKey,
        scanCode: line.scanCode,
        itemName: line.itemName,
        qty: line.qtySold
      })),
      missingDays: [],
      usedRange: true
    }
  }
  return { sales: [], missingDays, usedRange: false }
}

export async function runStockCheck(startId: string, endId: string) {
  await ensureShopStockSchema()
  const [start, end] = await Promise.all([snapshotLines(startId), snapshotLines(endId)])
  const salesFrom = addCalendarDaysYmd(start.businessDate, 1)
  const salesTo = end.businessDate
  const salesWindow = await salesForWindow(salesFrom, salesTo)
  const receipts =
    salesFrom <= salesTo
      ? await prisma.shopStockReceipt.findMany({
          where: { receivedOn: { gte: salesFrom, lte: salesTo } }
        })
      : []
  const inventory = end.lines.length ? end.lines : start.lines
  const alignedSales = alignToInventory(
    inventory,
    salesWindow.sales
  )
  const alignedReceipts = alignToInventory(
    inventory,
    receipts.map((row) => ({
      itemKey: row.itemKey,
      scanCode: row.scanCode,
      itemName: row.itemName,
      qty: row.quantity
    }))
  )
  const rows = buildStockCheck({
    start: start.lines,
    end: end.lines,
    sales: alignedSales,
    receipts: alignedReceipts
  })
  const problems = rows.filter((row) => Math.abs(row.difference) > 0.001)
  return {
    start: snapshotSummary(start),
    end: snapshotSummary(end),
    salesFrom,
    salesTo,
    missingSalesDays: salesWindow.missingDays,
    usedSalesRange: salesWindow.usedRange,
    receiptCount: receipts.length,
    problemCount: problems.length,
    problems: problems.slice(0, 200),
    rows: problems.slice(0, 200)
  }
}

export async function startCountSession(countDate: string, snapshotId?: string) {
  await ensureShopStockSchema()
  if (!isYmd(countDate)) throw new Error('Choose the count date.')
  const open = await prisma.shopStockCountSession.findFirst({ where: { status: 'open' } })
  if (open) throw new Error('A count is already open. Finish that count first.')
  const snapshot = snapshotId
    ? await prisma.shopStockSnapshot.findUnique({ where: { id: snapshotId }, include: { lines: true } })
    : await prisma.shopStockSnapshot.findFirst({
        orderBy: [{ takenAt: 'desc' }],
        include: { lines: true }
      })
  if (!snapshot) throw new Error('Save a Cstore Item inventory file before starting the count.')
  const session = await prisma.shopStockCountSession.create({
    data: {
      countDate,
      baselineSnapshotId: snapshot.id,
      lines: {
        create: snapshot.lines.map((line) => ({
          itemKey: line.itemKey,
          scanCode: line.scanCode,
          itemName: line.itemName,
          department: line.department,
          cstoreCount: line.count,
          unitCost: line.unitCost
        }))
      }
    }
  })
  return loadCountSession(session.id)
}

export async function loadCountSession(id: string) {
  await ensureShopStockSchema()
  const session = await prisma.shopStockCountSession.findUnique({
    where: { id },
    include: { lines: { orderBy: { itemName: 'asc' } } }
  })
  if (!session) return null
  const lines = session.lines.map((line) =>
    countLineView({
      itemKey: line.itemKey,
      scanCode: line.scanCode,
      itemName: line.itemName,
      department: line.department,
      cstoreCount: line.cstoreCount,
      countedCount: line.countedCount,
      unitCost: line.unitCost
    })
  )
  return {
    id: session.id,
    countDate: session.countDate,
    status: session.status,
    baselineSnapshotId: session.baselineSnapshotId,
    startedAt: session.startedAt.toISOString(),
    closedAt: session.closedAt?.toISOString() ?? null,
    totals: yearEndTotals(lines),
    lines
  }
}

export async function saveCountLines(sessionId: string, updates: Array<{ itemKey: string; countedCount: number | null }>) {
  await ensureShopStockSchema()
  const session = await prisma.shopStockCountSession.findUnique({ where: { id: sessionId } })
  if (!session) throw new Error('That count was not found.')
  if (session.status !== 'open') throw new Error('This count is already closed.')
  for (const update of updates) {
    await prisma.shopStockCountLine.update({
      where: { sessionId_itemKey: { sessionId, itemKey: update.itemKey } },
      data: { countedCount: update.countedCount }
    })
  }
  return loadCountSession(sessionId)
}

export async function closeCountSession(sessionId: string) {
  await ensureShopStockSchema()
  const session = await prisma.shopStockCountSession.findUnique({
    where: { id: sessionId },
    include: { lines: true }
  })
  if (!session) throw new Error('That count was not found.')
  if (session.status !== 'open') throw new Error('This count is already closed.')
  const missing = session.lines.filter((line) => line.countedCount == null).length
  if (missing > 0) throw new Error(`${missing} items still have no shelf count.`)
  await prisma.shopStockCountSession.update({
    where: { id: sessionId },
    data: { status: 'closed', closedAt: new Date() }
  })
  return loadCountSession(sessionId)
}
