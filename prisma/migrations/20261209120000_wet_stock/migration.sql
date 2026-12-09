-- Corrections on the Rubis wet stock month. Cstore daily reports stay as pulled.
CREATE TABLE "wet_stock_edits" (
  "id" TEXT NOT NULL,
  "year" INTEGER NOT NULL,
  "month" INTEGER NOT NULL,
  "product" TEXT NOT NULL,
  "day" INTEGER NOT NULL,
  "field" TEXT NOT NULL,
  "value" DOUBLE PRECISION,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "wet_stock_edits_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "wet_stock_edits_year_month_product_day_field_key" ON "wet_stock_edits"("year", "month", "product", "day", "field");
CREATE INDEX "wet_stock_edits_year_month_idx" ON "wet_stock_edits"("year", "month");

CREATE TABLE "wet_stock_month_notes" (
  "year" INTEGER NOT NULL,
  "month" INTEGER NOT NULL,
  "comment" TEXT NOT NULL DEFAULT '',
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "wet_stock_month_notes_pkey" PRIMARY KEY ("year", "month")
);
