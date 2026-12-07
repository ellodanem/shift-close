# Shift Close — briefing for a Saint Lucia accounting product

**Date:** 5 December 2026
**Repo:** Shift Close (`shift-close`)
**How to read this:** Status words mean what the code does today. “Built” is in the app. “Partial” exists but is thinner than the screen name suggests. “Planned” is a note, a disabled tile, or an explicit gap. Older docs in this repo disagree with the code; this brief follows the code and the November 2026 payroll handoff.

## Product intent

The market is **Saint Lucia**. The pitch being copied is **LazyBooks**: QuickBooks is miserable, including in the Caribbean, so the books stay small enough that a person will actually use them.

LazyBooks is the angle, not the feature list and not the country. Do not design a US or Canada app. Do not drop payroll because LazyBooks omits it. NIS, PAYE, TD5/TD4, VAT, credit unions, and cheques are why a Saint Lucia product is worth building.

Shift Close today is the working system for **one gas station** (Total Auto, Cul de Sac). It is the source of the books, the payroll rules, and the daily cash habit. The station itself (shift close, tanks, roster, fingerprint clocks, C-store import) is not the product for every Saint Lucia business.

## What the app is

A Next.js operations and books app for one station:

- End-of-shift and end-of-day close
- A two-bank cashbook, reconciliation, and cheque clearing
- Fuel and vendor bills, with purchase VAT
- Customer account balances imported from the station POS
- Accountant screens that assemble those records into a month view
- Saint Lucia payroll (gross, NIS, PAYE, payslips, filings, banking)

It is **not** a multi-company double-entry ledger. There is no chart-of-accounts table, no journal, and no journal-line table.

## Technology

- Next.js 14 App Router, React 18, TypeScript, Tailwind
- Prisma 5 on PostgreSQL (82 models)
- Vercel, including cron jobs
- Files in Vercel Blob and S3
- Auth: bcrypt password hashes, HS256 session cookie via `jose`
- Mail: Nodemailer (SMTP) and IMAP (`imapflow`)
- PDF: jsPDF. Spreadsheets: `xlsx`
- Attendance: Windows agent plus `zk-attendance-sdk` (ZKTeco)
- POS import: separate Windows “harvest” agent for C-store
- Twilio is a dependency
- **Money is `Float`**, including invoices and payroll
- Currency is inconsistent: several screens label amounts **XCD**; the shared formatter in `lib/format.ts` still formats as **USD**

## Database shape (accounting and payroll)

There is **no `companyId`**. One database is one station.

Cash and books:

- `CashbookCategory` — name, optional code (for example `8021`), type `expense` | `income` | `other`
- `CashbookEntry` — the transaction. Date, description, debit/credit amounts, payment method, bank account key `westline` | `service_station`, links back to a shift, fuel batch, vendor batch, customer payment, or payroll line
- `CashbookAllocation` — split of an entry across categories
- `CashbookAccountRule` — “this customer or vendor normally uses this bank account”
- `CashbookUpload`, `CashbookTask` — compare an accountant spreadsheet to the cashbook and track the differences
- `BankReconciliation`, `BankReconciliationLine` — statement end balance, ticked lines, finish when the difference is zero
- `Balance` — a single row of live bank balances. The balance sheet reads this, not the cashbook replay

Payables and receivables:

- `Invoice`, `PaymentBatch`, `PaidInvoice` — fuel (and similar) bills. Status `pending` | `simulated` | `paid`. Simulated fuel is a forecast and is kept off accounts payable
- `Vendor`, `VendorInvoice`, `VendorPaymentBatch`, `PaidVendorInvoice` — vendor bills, with a VAT amount
- Customer AR: `CustomerArDirectory`, `CustomerArLedgerLine`, `CustomerArPayment`, `CustomerAccountBalance`, `CustomerArAccountSnapshot`, plus import logs. Charges come from C-store. The app does not issue customer invoices

Payroll:

- `Staff` — pay cycle (`weekly` | `biweekly` | `semimonthly` | `monthly`), pay type (`hourly` | `salaried` | `excluded`), rate or salary, tax code, tax number, NIS exempt, PAYE exempt, bank, NIC number
- `PayPeriod` — saved attendance extract. `entityName` defaults to `Total Auto Service Station`
- `PayRun`, `PayRunLine` — draft | processed | void. Stores hours, gross, NIS, PAYE, loan, medical, shortage, net
- `StaffLoan` — principal minus deductions taken on processed runs

Other relevant models: roster, attendance punches, time off, sick leave, applications, promotions, inbox (mailbox, thread, message, attachment), app users, login events, page visits, public holidays (`countryCode` default `LC`), app settings (key/value).

Bank identity is **hardcoded** in `lib/cashbook-accounts.ts`:

- Westline, ledger code 101, account `200000316928`, opening `124,611.95` on 2026-10-01
- Service Station, ledger code 102, account `200000102146`, opening `30,063.25` on 2026-10-01

The printable payroll GL uses centre `CUL DE SAC` and department `004`.

## Accounting architecture

`lib/accounting-books.ts` function `buildAccountingBooks(month)` loads a month and returns a view. It does not post a trial balance.

Sources:

- Cash on the balance sheet: `Balance.currentBalance` (Westline) and `Balance.totalAutoCurrentBalance` (Service Station)
- General ledger screen: replay of `CashbookEntry` lines from the 1 Oct 2026 openings above. These two cash figures are not one posted balance
- Accounts receivable: customer ledger and snapshots
- Accounts payable: unpaid fuel invoices plus unpaid vendor invoices (amount + VAT), dated on or before the as-of date
- Payroll payable: **processed** pay runs whose **pay date is after** the as-of date, summed from net pay
- Profit and loss: this month’s `CashbookAllocation` totals by category. Net is income minus expense. Transfers are left out of the ledger income/expense totals
- Aging: FIFO. Payments clear the oldest charges. Buckets are 0–30, 31–60, 61–90, and over 90 days. A snapshot with no lines is “unaged”

Balance sheet accounts the screen actually shows:

- 101 Westline chequing
- 102 Service Station chequing
- 104 Accounts receivable
- 201 Accounts payable, fuel
- 202 Accounts payable, vendors
- 204 Payroll payable
- Assets minus liabilities, because **owner’s equity is not an account**

The journal screen (`POST /api/accounting/journal`) writes **one cashbook expense**: debit an expense category, credit Westline or Service Station. It cannot post income, receivables, payables, or a multi-line journal.

Patriot Software was the **layout model** for the payroll wizard and the accountant task list. US Patriot pieces were left out on purpose: Social Security, Medicare, 401(k), W-2, 1099, direct-deposit funding, and departments.

## Saint Lucia payroll (built)

Source of truth: `lib/pay-run.ts`, `lib/pay-run-deductions.ts`, `lib/payroll-print.ts`, `lib/paye-certificate.ts`, and `docs/payroll-and-roster-changes-nov-2026-for-simple-roster-plus.md`.

A run is: choose an extracted attendance period, enter hours and money, review, approve. Drafts can be deleted. An approved run is voided with a reason, who, and when. Voided amounts stay visible and stop counting toward NIS, year-to-date, and loans. One non-void run per attendance extract.

Who is paid: the pay cycle number wins, the date range is the fallback. Odd cycles 1–23 pay semi-monthly only. Even cycles 2–24 pay semi-monthly and monthly. People marked `excluded` are never paid. A salaried person with no salary amount is not auto-added.

Gross:

- Hourly: basic hours up to a cap, overtime above the cap. Caps are 40 weekly, 80 bi-weekly, 86.67 semi-monthly, 173.33 monthly. Overtime multiplier is a company setting, default **1.5**, allowed range 1 to 3
- Hourly vacation: days overlapping the period times hours-per-day (default **6**) times the rate. Straight time. Does not use the overtime cap
- Salaried: one cycle of salary, not an annual figure. Clock hours do not create overtime
- Salaried sick: day rate = salary / **26**. Sick days reduce basic pay. Employer share of **35%** is optional and on by default, added as “Sick pay (35%)”. NIC sickness benefit at **65%** is a memo only. It is not paid, not on the payslip, and there is **no filing export** for it
- Hourly sick is shown and unpaid
- An extra earning defaults to PAYE-taxable and NIS-eligible. Either flag can be turned off

NIS (labeled N.I.C. on screen and N.I.S. on payslips):

- 5% employee and 5% employer of NIS-eligible pay
- Each side capped at **$250** in the **pay date’s** calendar month, across approved runs
- Employer NIS is not deducted from net
- NIS-exempt staff: both sides zero, and no annual NIS allowance for PAYE

PAYE (PayMS annualization, in the app since 26 Oct 2026):

- Periods per year: weekly 52, bi-weekly 26, semi-monthly 24, monthly 12
- Code allowance = max(numeric tax code, **254**) × $100
- Annual NIS allowance = this period’s employee NIS × periods, capped at **$3,000** (zero if NIS-exempt)
- Annual earnings = this period’s taxable pay × periods
- Chargeable = max(0, annual earnings − annual NIS allowance − code allowance)
- Bands: first $15,000 at 15%, next $15,000 at 20%, remainder at 30%
- This run’s PAYE = annual tax / periods
- PAYE does not look at earlier pays in the month
- PAYE-exempt staff: zero
- A typed deduction named `PAYE` is used only when calculated PAYE is zero (so older hand-filed years still appear on certificates)

Net = gross − (PAYE + employee NIS + staff loan + medical + shortage + other deductions). Net may be negative.

Printouts that exist: payroll register, payslips with year-to-date, NIS report (staff, employer, government total), PAYE report (people with non-zero PAYE only), banking list and Excel, credit-union allocation letters, TD5 (still employed) and TD4 (inactive) for one income year. The certificate tells the reader to file by **31 March** of the following year. A range that crosses 1 January is rejected.

The payroll “GL” is a **print layout** for Pay+. It does not create ledger lines.

## Modules

### Built

- **Shifts and end of day.** Paper-like shift entry, over/short, deposits, day reports (v1 and v2), a short stakeholder mini report. Shifts are immutable; corrections are added
- **Operations checklist.** Floating panel, derived due dates, acknowledgements. A few cutoff policies are still open in the spec
- **Cashbook.** Two accounts, categories, allocations, transfers between the accounts, description memory, spreadsheet compare, tasks
- **Bank reconciliation.** Statement end balance, tick lines, finish at a zero difference. Cleared lines stay off the next statement
- **Deposit comparisons.** Shift deposits and card slips versus what the bank shows
- **Fuel bills.** Invoices, batches, payment, revert, monthly report, a simulation/forecast that is not a real payable
- **Vendor bills.** Invoices, batches, VAT, statements, monthly report, uncashed cheques, bank statement review that can add a missing cheque
- **Payment desk.** Enter a fuel, vendor, or overhead bill and pay a selected group
- **Customer accounts.** Directory, ledger, payments, statements, FIFO aging. Fed by the harvest agent
- **Accountant month view.** Overview, customers, aging, bills, vendors, receipts, the partial ledger and balance sheet described above
- **Staff, roster, attendance, time off.** Including late/absent, pay-period hour extracts, vacation, sick, day off, call-outs
- **Payroll.** As specified above, including draft payroll cheques on the cashbook
- **Job applications and promotions**
- **Insights.** Fuel expectancy with a daily tank ledger (opening, delivered, sold, stick, difference) from C-store. Expected revenue. Deposit and debit scans
- **Reports that run.** Staff roster, late and absent, monthly, financial, over/short, daily summary, fuel comparison, vendor monthly, fuel monthly, pay period, end of day
- **Inbox, partial on send.** IMAP sync, compose, reply, forward, attachments. See partial list
- **Auth, roles, crons, harvest agent.** See security

Scheduled jobs already in `vercel.json`: end-of-day email, attendance summary email (hours for yesterday plus pay-period-to-date), missing deposit-slip digest, rent-due email, harvest health, prune page visits.

### Partial

- **General ledger.** A cashbook running balance. No journal lines, no trial balance
- **Journal entry.** One expense to the cashbook
- **Balance sheet and P&L.** The six lines above, plus category totals for the month. No equity, fixed assets, inventory, or cash-flow statement. No cash/accrual switch
- **Inbox.** Sending uses the station SMTP account. Still open: per-mailbox send-as, Gmail archive sync, cron auto-sync, who sees which mailbox
- **Stakeholder accounting.** Accounting URLs are allowed for the stakeholder role. The accounting sidebar tiles are disabled
- **Currency display.** XCD in some balances, USD in `lib/format.ts` and a few vendor and fuel screens
- **Fuel ledger.** Daily litres from C-store are built. Recording a delivery inside Shift Close is not. The Rubis month-end report is not

### Planned or absent

- Report tiles marked coming soon, with no engine: **Weekly, Supervisor, Deposit, Exception**
- Staff self-service. Staff have no app login
- Output VAT and a VAT return. Purchase VAT on vendor bills exists. Sales VAT filing does not
- Customer invoices issued by the app
- Real double-entry, equity, cash flow
- More than one business
- NIC sickness-benefit filing export
- In-app fuel delivery entry, Rubis month-end report
- VPS + Coolify hosting. Documented only. Production is unchanged
- US payroll products. Out of scope on purpose

### Docs that are stale

Trust this brief and `docs/payroll-and-roster-changes-nov-2026-for-simple-roster-plus.md` over:

- `README.md` — still describes the original SQLite shift-close app
- `TODO.md` — still lists the cashbook, customer accounts, and hosting as not started
- `docs/FUTURE_IDEAS.md` section on payroll — still says PAYE stays in Pay+ and that the daily hours email is unbuilt. PAYE is calculated in the app. The attendance summary email cron exists

## Security and access

Roles: `admin`, `manager`, `operations_manager`, `senior_supervisor`, `supervisor`, `stakeholder`, `accountant`.

- Admin and manager: full access
- Operations manager: no financial module (cashbook, fuel, vendors, customer accounts, accounting, financial reports)
- Supervisor and senior supervisor: same financial block, and they cannot edit roster templates
- Accountant: lands on `/accounting`. Can post books, bills, cheques, and the shared bank balances. Cannot open payroll or the station menu
- Stakeholder: payroll is hidden. People, insights, deposit comparisons, the mini day report, and (by URL) the books are available. Sidebar accounting tiles are locked
- NIC, pay rates, and tax fields are redacted unless the role may see them
- Middleware checks every page and API, then applies a separate write check
- `sessionVersion` on the user must match the cookie. Bumping it signs every device out
- Login events and page visits are stored. A voided pay run stores who and why. There is **no general audit log** of cashbook or invoice edits
- Harvest and attendance agents authenticate with a shared secret, not a browser session. Crons use `CRON_SECRET`
- Public paths: login, forgot/reset password, job application pages, clock-device ingest

## Multi-company

Absent. `PayPeriod.entityName` and payslip company name, address, and phone (app settings) are labels. Every other row is global. A second Saint Lucia business would share staff, cash, vendors, and payroll. A product needs a business id on those models before the books are reused.

“Tenant” in the Microsoft OAuth helper is an Azure login directory, not a customer.

## What to carry into a Saint Lucia product

Keep:

- NIS, PAYE, TD5/TD4, payslips, exemptions, and the extra-earning tax flags
- Credit-union banking pack and cheque workflow
- Purchase VAT split at 12.5% (`lib/vendorVat.ts`, default rate 0.125)
- Cashbook lines, categories, allocations, and “remember this payee”
- Reconciliation (statement balance, tick, finish at zero) and statement review
- Enter bill, pay bill, open bills, vendors
- Roles shaped as owner, accountant, and viewer
- Auth, email, PDF, and Excel

Adapt:

- Customer ledger and FIFO aging, so the app **issues** the invoice instead of importing POS charges
- The month assembler, so reports come from posted journal lines an accountant can tie out

Rework before calling it accounting software:

- The single-sided journal
- The balance sheet plug (assets minus liabilities, no equity)
- The split between the live `Balance` row and the cashbook replay
- Float money, and one currency (XCD)

Leave in the station app:

- Shift close, tank ledger, roster, fingerprint clocks, promotions, C-store harvest

Still required for the Saint Lucia product, and not built here:

- Output VAT and a VAT return
- Invoices the business sends
- A real ledger (equity, balanced journals, reports an accountant will sign)
- Many businesses in one database
- Bank **statement import** as the way transactions arrive. A US bank-feed (Plaid) is the wrong first integration. Cheques still matter

## Suggested instruction to a model using this brief

Design a small cloud accounting app for Saint Lucia businesses. Copy LazyBooks’ simplicity: a person approves the day’s money and the books stay current, without learning QuickBooks. Use Saint Lucia rules already implemented in Shift Close for NIS, PAYE, TD forms, 12.5% VAT, and credit-union pay. Do not import the gas-station modules. Do not assume US sales tax, Plaid, Stripe, W-2, or 1099. Say clearly when a feature below is a proposal rather than something Shift Close already does.
