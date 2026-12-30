# Shift Close Harvest Agent

Local browser agent that stays signed into Cstore Pro and reports job results to Shift Close.

This is **not** the ZKTeco attendance agent in `agent/`. It runs on a dedicated PC with a desktop (home PC, mini PC, or Pi with desktop).

## What it does

| Job | When | Result |
|---|---|---|
| Ping Shift Close | With every job | Last-seen on **Settings → Harvest agent** |
| `cstore_keepalive` | On start, then 7:00 and 19:00 America/St_Lucia | Pass if the Cstore dashboard is visible |
| `customer_accounts` | Manual or CLI | Imports customer credit reports into Shift Close |
| `vendor_invoices` | Manual or CLI | Scrapes Grocery → Purchases → Invoices, then prepares uncashed checks from By Check/EFT |
| `fuel_invoices` | Manual or CLI | Scrapes Gas → Delivery (unpaid only), reads B.O.L via Edit, adds **Fuel** invoices with Regular/Diesel litres |
| `lpg_invoices` | Manual or CLI | Scrapes Grocery → Purchases → **Rubis West Indies**, adds **LPG** invoices |
| Fuel sync | App **Quick sync** on Fuel expectancy | Fuel invoices and Cstore day reports; 0.2.19 also reads the Sales Log |
| `shop_stock_snapshot` | 10:00 PM, retries 11:00 PM and midnight; 7:00 AM flags a miss | Saves the Cstore Item inventory count |
| `shop_stock_sales` | Same shop-stock times | Saves Item Sales Summary for the day |
| `shop_stock_receipts` | Same shop-stock times | Reads Retail by Item lines from grocery invoices |

Vendor invoices have no export. The agent selects a vendor and the month from Sync (current month, or the previous month when that is selected), reads the table (including pagination), and posts rows to Shift Close. Purchases outside that month, or that belong to another vendor on the same list, are left out. If Cstore's purchase dates are not limited to that month, the job stops instead of importing the list on screen. Existing invoices (same vendor, number, date, and amount) are skipped. A pending invoice stored under the wrong vendor is moved when the correct vendor is harvested. An invoice already marked paid on that date is left paid. If a vendor reuses an invoice number, a letter is appended (`2062886A`) and that mapping is included in the harvest summary email. VAT-registered vendors in Shift Close split the Cstore amount using the global VAT rate; new Cstore-only vendors are created with VAT off.

Cstore **Check** and **EFT** payment text is applied on import, including when the invoices already exist as unpaid. The same job also opens **By Check/EFT** for that month. Numbered checks become uncashed vendor checks (available funds stay unchanged until the check is cleared). EFT becomes a completed vendor payment. Rubis West Indies stays skipped. A payment is updated when that reference is already on file and Cstore now includes more unpaid invoices. A payment is not created when every invoice on it is already paid, or when any invoice is missing or already paid on a different payment. The payment date is the latest purchase date on that payment.

**Fuel** invoices come from **Gas → Delivery** (unpaid only; B.O.L = invoice number; type **Fuel**). Unleaded litres = Regular + Plus + Super; diesel = Diesel. Those figures are read from the list columns or the Edit modal **Net volume purchased** (either is enough). Existing Fuel invoices with blank litres are filled on the next harvest; values already entered are left alone.

**LPG** invoices come from grocery **Rubis West Indies** (type **LPG**). That vendor stays skipped on the vendor job. Numbers already in Fuel Payments (any status) are skipped.

Cstore passwords stay in the local Chrome profile (`user-data/`). They are not stored in Shift Close. The **harvest secret** is stored encrypted on this PC (Windows DPAPI or Electron safeStorage) — enter it once in the dashboard; it cannot be viewed afterward.

### Login safety

- The agent clicks **Login at most once per job** (after Cloudflare if shown).
- If the Cloudflare **Verify you are human** box stays unchecked, the dashboard shows a warning; after **5 minutes** (`cloudflareWaitMs`) jobs **pause** until you check the box and click **Resume**.
- If Cstore rejects login or login fails after submit, **all jobs pause** until an admin verifies the password in Chrome and clicks **Resume** in the local dashboard.
- The agent never retries a failed password automatically.

## Setup

1. Apply database scripts once (Neon SQL editor):
   - `scripts/neon-apply-harvest-agent.sql`
   - `scripts/neon-apply-harvest-agent-paused.sql`
   - `scripts/neon-apply-vendor-cstore-name.sql`
2. In Vercel, set `HARVEST_AGENT_SECRET`
3. On the harvest PC, install with the Windows installer (recommended) or run from source.

### Windows installer (recommended)

```
cd harvest-agent
npm.cmd install
npm.cmd run build
```

Run `installer-release\Shift Close Harvest Agent Setup 0.2.10.exe` once. After that the tray app checks for a newer build on startup and every few hours. When one is downloaded it asks you to restart and install; if you choose Later, it installs the next time you quit. It waits until the current Cstore job finishes before asking. Config and the harvest secret stay under `%AppData%\shift-close-harvest-agent\`. Google Chrome must be installed (Cstore uses your Chrome profile).

To ship the next update, bump `version` in `package.json`, run `npm.cmd run build`, then replace the files on the GitHub release tagged `harvest-agent`:

```
gh release upload harvest-agent --clobber "installer-release\latest.yml" "installer-release\*.exe" "installer-release\*.exe.blockmap"
```

Installed copies download that build on their own. The app is unsigned, so Windows may still show a SmartScreen or UAC prompt when the new installer runs.

### Dev / Node dashboard

```
cd harvest-agent
copy config.example.json harvest-agent.config.json
npm.cmd install
npm.cmd start
```

Open **http://127.0.0.1:3921**, set Shift Close URL and paste the harvest secret once. Sign into Cstore in the Chrome window when prompted.

### Electron tray (dev, no installer)

```
npm.cmd run electron
```

### Scheduled Task at logon (Node only)

```
npm.cmd run install-task
```

## Schedule

All times use `timeZone` (default `America/St_Lucia`). Configure in the dashboard **Schedule** card.

| Job | Options |
|---|---|
| Cstore keep-alive | Daily at listed hours (`slotHours`), optional on start |
| Customer accounts | Off / Daily / Weekly (pick weekdays) / Monthly (day 1–28), plus time and which data month |
| Vendor invoices | Same as customer accounts |
| Fuel invoices | Same; defaults to **current** month (unpaid gas deliveries) |
| LPG invoices | Same; defaults to **previous** month (Rubis West Indies grocery) |
| Shop stock | Fixed: 10:00 PM snapshot, retries at 11:00 PM and midnight, 7:00 AM sales/receipts and a missing-snapshot flag | Overnight retries still run during quiet hours |

Examples: weekly **Tue at 16:00** current month; monthly **day 2 at 08:00** previous month. The agent process must stay running.

## CLI (one-shot jobs)

Stop the daemon first if it is using the same Chrome profile.

```
npm.cmd run once
npm.cmd run customer-one
npm.cmd run customer-august
npm.cmd run customer-august -- --customer="NAME"
npm.cmd run customer-august -- --from="CLEAN OPS COMPANY"
npm.cmd run customer-august -- --all
npm.cmd run vendor-august -- --vendor=Acado
npm.cmd run vendor-august -- --all
```

## Local dashboard

**http://127.0.0.1:3921** — status, recent jobs, activity log, manual triggers, settings, resume when paused.

Tray menu (Electron): Open dashboard, Open Cstore, Resume (when paused), Quit.

## Cloud status

**Settings → Harvest agent** in Shift Close — online/stale/offline, Cstore session, **Paused** badge, task log, email summaries.

Configure task summary email under the same page.

## Config

`harvest-agent.config.json` (or `%AppData%` when using Electron):

- `vercelUrl` — Shift Close URL
- `agentKey` — short name for this PC
- `dashboardPort` — default `3921`
- Do **not** leave `agentSecret` in the file long-term; use the dashboard to store it securely.

Override config directory: `HARVEST_CONFIG_DIR`
