-- Shop stock snapshots, sales, receipts, and closed counts.
CREATE TABLE "shop_stock_snapshots" (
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
);

CREATE INDEX "shop_stock_snapshots_business_date_taken_at_idx" ON "shop_stock_snapshots"("business_date", "taken_at");

CREATE TABLE "shop_stock_snapshot_lines" (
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
);

CREATE UNIQUE INDEX "shop_stock_snapshot_lines_snapshot_id_item_key_key" ON "shop_stock_snapshot_lines"("snapshot_id", "item_key");
CREATE INDEX "shop_stock_snapshot_lines_item_key_idx" ON "shop_stock_snapshot_lines"("item_key");

CREATE TABLE "shop_stock_sales_batches" (
  "id" TEXT NOT NULL,
  "from_date" TEXT NOT NULL,
  "to_date" TEXT NOT NULL,
  "file_name" TEXT NOT NULL DEFAULT '',
  "item_count" INTEGER NOT NULL,
  "total_sold" DOUBLE PRECISION NOT NULL,
  "total_amount" DOUBLE PRECISION NOT NULL,
  "imported_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "shop_stock_sales_batches_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "shop_stock_sales_batches_from_date_to_date_idx" ON "shop_stock_sales_batches"("from_date", "to_date");

CREATE TABLE "shop_stock_sales_lines" (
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
);

CREATE UNIQUE INDEX "shop_stock_sales_lines_batch_id_item_key_key" ON "shop_stock_sales_lines"("batch_id", "item_key");
CREATE INDEX "shop_stock_sales_lines_item_key_idx" ON "shop_stock_sales_lines"("item_key");

CREATE TABLE "shop_stock_receipts" (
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
);

CREATE INDEX "shop_stock_receipts_received_on_idx" ON "shop_stock_receipts"("received_on");
CREATE INDEX "shop_stock_receipts_item_key_idx" ON "shop_stock_receipts"("item_key");

CREATE TABLE "shop_stock_count_sessions" (
  "id" TEXT NOT NULL,
  "count_date" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'open',
  "baseline_snapshot_id" TEXT NOT NULL,
  "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "closed_at" TIMESTAMP(3),
  CONSTRAINT "shop_stock_count_sessions_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "shop_stock_count_sessions_count_date_idx" ON "shop_stock_count_sessions"("count_date");

CREATE TABLE "shop_stock_count_lines" (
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
);

CREATE UNIQUE INDEX "shop_stock_count_lines_session_id_item_key_key" ON "shop_stock_count_lines"("session_id", "item_key");

ALTER TABLE "shop_stock_snapshot_lines" ADD CONSTRAINT "shop_stock_snapshot_lines_snapshot_id_fkey" FOREIGN KEY ("snapshot_id") REFERENCES "shop_stock_snapshots"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "shop_stock_sales_lines" ADD CONSTRAINT "shop_stock_sales_lines_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "shop_stock_sales_batches"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "shop_stock_count_lines" ADD CONSTRAINT "shop_stock_count_lines_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "shop_stock_count_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
