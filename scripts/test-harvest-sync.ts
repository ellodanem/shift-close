import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  HARVEST_FUEL_SYNC_STEPS,
  HARVEST_SYNC_STEPS,
  currentHarvestSyncMonth,
  harvestAgentVersionAtLeast,
  harvestFuelSyncSteps,
  harvestSyncMonthLabel,
  harvestSyncRunLabel,
  harvestSyncStepsForKind,
  isHarvestSyncKind,
  isHarvestSyncTaskKey,
  previousHarvestSyncMonth
} from '../lib/harvest-sync'

describe('harvest sync month', () => {
  it('labels a calendar month', () => {
    assert.equal(harvestSyncMonthLabel(2026, 10), 'October 2026')
  })

  it('uses the St. Lucia calendar month', () => {
    const month = currentHarvestSyncMonth(new Date('2026-10-03T03:30:00.000Z'))
    assert.deepEqual(month, { year: 2026, month: 10 })
  })

  it('rolls to the next St. Lucia month after midnight there', () => {
    const month = currentHarvestSyncMonth(new Date('2026-11-01T04:30:00.000Z'))
    assert.deepEqual(month, { year: 2026, month: 11 })
  })

  it('steps back one calendar month', () => {
    assert.deepEqual(previousHarvestSyncMonth(2026, 10), { year: 2026, month: 9 })
    assert.deepEqual(previousHarvestSyncMonth(2026, 1), { year: 2025, month: 12 })
  })

  it('accepts only the sync jobs, with Cstore day reports last', () => {
    assert.equal(isHarvestSyncTaskKey('customer_accounts'), true)
    assert.equal(isHarvestSyncTaskKey('cstore_day_reports'), true)
    assert.equal(HARVEST_SYNC_STEPS.at(-1)?.taskKey, 'cstore_day_reports')
    assert.equal(isHarvestSyncTaskKey('cstore_keepalive'), false)
  })
})

describe('harvest fuel sync', () => {
  it('queues invoices, day reports, then the sales log', () => {
    assert.deepEqual(
      HARVEST_FUEL_SYNC_STEPS.map((step) => step.taskKey),
      ['fuel_invoices', 'cstore_day_reports', 'cstore_sales_log']
    )
    assert.equal(isHarvestSyncTaskKey('cstore_sales_log'), true)
    assert.deepEqual(
      harvestSyncStepsForKind('fuel', ['0.2.19']).map((step) => step.taskKey),
      ['fuel_invoices', 'cstore_day_reports', 'cstore_sales_log']
    )
    assert.equal(harvestSyncStepsForKind('month').length, HARVEST_SYNC_STEPS.length)
  })

  it('leaves the sales log off until the harvest agent can run it', () => {
    assert.equal(harvestAgentVersionAtLeast('0.2.16', '0.2.19'), false)
    assert.equal(harvestAgentVersionAtLeast('0.2.19', '0.2.19'), true)
    assert.deepEqual(
      harvestFuelSyncSteps(['0.2.16']).map((step) => step.taskKey),
      ['fuel_invoices', 'cstore_day_reports']
    )
    assert.deepEqual(
      harvestFuelSyncSteps(['0.2.19']).map((step) => step.taskKey),
      ['fuel_invoices', 'cstore_day_reports', 'cstore_sales_log']
    )
  })

  it('labels a fuel run without using the month name', () => {
    assert.equal(isHarvestSyncKind('fuel'), true)
    assert.equal(isHarvestSyncKind('month'), true)
    assert.equal(isHarvestSyncKind('lpg'), false)
    assert.equal(harvestSyncRunLabel('fuel', 2026, 12), 'Fuel')
    assert.equal(harvestSyncRunLabel('month', 2026, 12), 'December 2026')
  })
})
