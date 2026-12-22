# Fuel ledger (Fuel expectancy page)

Added 2026-12-05. Code: `lib/fuel-ledger.ts`, `lib/fuel-inventory-data.ts`, `app/insights/fuel-expectancy/page.tsx`.
Tests: `npm run test:fuel-ledger`.

## What changed

- **Daily ledger** (Day / Week / Range): Opening, + Delivered, - Sold, = Should be, Reading, Difference, per grade.
  Fed by Cstore's daily report (already pulled by the harvest agent): tank stick, deliveries logged in Cstore, litres sold.
  Lists days from `LEDGER_FROM` (2026-11-01).
- **Needs attention**: last 7 days with a delivery that was not logged (or logged on the wrong day) or a morning
  reading that was not entered. A day more than `LEDGER_LOOK_AT_L` (100 L) from its reading is flagged.
- **On-hand starts from the newest reading**: the Cstore stick for the latest day (or a reading saved here, if it is as
  new or newer) opens the morning, instead of an older opening plus invoices. An unlogged delivery can no longer throw
  the forecast off. A missing reading carries the book forward instead of resetting it.
- **Today strip** on each card: Opening, + Delivered, - Sold, = Running.
- The old "Cstore tank check" is kept, collapsed, as "Cstore stick against saved readings".
- **Quick sync** on Fuel expectancy queues fuel invoices and Cstore day reports. It skips LPG, vendor invoices, and customer accounts. Harvest agent 0.2.19 also pulls the sales log in that same run.

## Revert

The code before this change is the git tag `pre-fuel-ledger` (commit `ee80302`).

- Undo just this change: `git revert <the fuel ledger commit>` and push.
- Put the old page and data code back without touching anything else:
  `git checkout pre-fuel-ledger -- app/insights/fuel-expectancy lib/fuel-inventory-data.ts`
  (then delete `lib/fuel-ledger.ts` and `scripts/test-fuel-ledger.ts` if you want them gone).

## Not done yet

- Recording a delivery inside Shift Close (it is entered in Cstore for now: Gas > Delivery > Add Delivery).
- A mid-morning harvest slot so the morning reading is picked up sooner (dashboard setting: `slotHours`).
- Reports → Wet stock is the Rubis month-end workbook. It fills from Cstore, keeps corrections on the month, and emails both files when someone presses Send, including a month that is still open or missing a stick. A blank stick is left blank. Rubis counts that as zero. A product over 0.50% still needs the Recap comment.
