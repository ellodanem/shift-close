-- Litres from Cstore Gas → Reports → Sales Log. Separate from the daily report.
CREATE TABLE IF NOT EXISTS "cstore_sales_log_days" (
  "id" TEXT NOT NULL,
  "date" TEXT NOT NULL,
  "regular_litres" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "plus_litres" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "super_litres" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "diesel_litres" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "source" TEXT NOT NULL DEFAULT 'agent',
  "pulled_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "cstore_sales_log_days_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "cstore_sales_log_days_date_key" ON "cstore_sales_log_days"("date");
