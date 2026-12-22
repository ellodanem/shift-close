-- Month sync stays the default. Fuel expectancy can queue a shorter run.
ALTER TABLE "harvest_sync_runs" ADD COLUMN IF NOT EXISTS "kind" TEXT NOT NULL DEFAULT 'month';
