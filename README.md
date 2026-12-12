# 💰 Sumio

**Sumio** is a personal expense tracking Progressive Web App (PWA) that I built to replace my own habit of tracking expenses manually in notes and spreadsheets.

I wanted something **fast**, **offline-first**, and **visually clean**, without unnecessary complexity, so I built Sumio exactly the way I wanted to use it.

---

## ✨ Why Sumio?

Most expense apps are either:
- Too complex for daily use  
- Too minimal to be actually useful  

Sumio sits in the middle — structured, flexible, and calm to use.

---

## Features

- **Overview** shows the wallet balance, money distributed across partitions,
  un-sectioned funds, available amounts, and recorded spends and credits.
- **Analytics** includes trends, category breakdowns, period comparisons, the
  spending calendar, and rule-based insights. Select chart points, calendar
  days, or insights to inspect the corresponding saved records.
- **History** combines timestamped and undated spends and credits. Search by
  remark or category and filter by period, type, and category. Open an entry
  to see it in its expense.
- **Expense tracking** organizes each partition into expenses and sub-details.
  Add funds, allocate or reallocate them, and record, edit, or delete entries.
- **Settings** switches between Dark and Ivory, exports JSON backups, and
  previews backup files before restoring. Restoration replaces the saved
  financial records, so export a backup first if you want to keep both copies.

## Architecture and tests

Sumio runs in the browser with vanilla HTML, CSS, and JavaScript. It has no
backend, account system, or runtime package dependencies. `finance.js` reads
current financial balances. `analytics.js`, `date-ranges.js`, and
`spending-analytics.js` project saved entries and share filter and aggregation
logic with the view modules. `backup.js` validates backups and journals writes.
`financial-coordination.js` manages snapshot fingerprints and recovery under a
shared Web Lock. `app-shell.js` handles overlay focus, navigation visibility,
and viewport changes. `pwa-setup.js` handles service-worker readiness.

Use Node.js 24 to run the same unit and regression tests as CI.

```sh
node --test --test-isolation=none
```

## Spending calendar and insights

The Monday-start calendar uses device-local dates, the selected Analytics
period, and category filters. Shading and bar markers use four monetary bands
based on the highest recorded daily spend among the dates shown. The legend
updates with the month and filters. A day opens matching spends and credits in
History. Future days and days outside the selected period have distinct markers.
Undated records stay outside the calendar and may appear in all-recorded totals.

Spending insights appear in this priority order:

1. **Leading category** shows the highest positive category total and its share.
   Concentration is flagged at 60% or more when multiple categories contribute.
2. **Period comparison** shows both date ranges and the difference when both
   contain dated activity and recorded spending changed. A zero prior spending
   total has no percentage change.
3. **Frequency** requires seven elapsed days and spends on three distinct dates.
   It shows days with and without spend records and recorded spending per elapsed
   day. A busiest day is shown when it has at least two recorded spends.
4. **Highest-spending day** requires spends on at least three distinct dates and
   a positive daily peak. Day ties use the earliest local date.
5. **Largest recorded spend** requires at least two spends and a positive largest
   amount.

At most five observations are shown, including up to two **current partition
balances** ranked by utilization. These use the current saved allocations across
all partitions. Valid positive allocations are flagged at 80% utilization or
higher, and zero remaining is fully utilized. Zero allocations and inconsistent
partition balances are skipped. Unassigned funds appear when supported by the
saved amounts.

Calendar and insight totals reflect saved transactions. A date with zero
recorded spending can still have credits or activity that was never recorded.
Sparse periods may have few observations. Eligibility and priority determine
which insights appear, and drill-downs are revalidated against the current
snapshot.

---

## Obsidian & Champagne themes

The Dark and Ivory palettes live in [theme-dark.css](theme-dark.css) and
[theme-ivory.css](theme-ivory.css). Use the shared CSS tokens in new components.

| Token | Role | Dark | Ivory |
| --- | --- | --- | --- |
| `--bg-main` | App background | `#141413` | `#F7F4ED` |
| `--bg-card` | Cards and dialogs | `#20201E` | `#FFFDF8` |
| `--bg-raised` | Raised surfaces | `#292823` | `#F1ECE3` |
| `--text-primary` | Primary text | `#F5F0E7` | `#30291E` |
| `--text-secondary` | Supporting text | `#A8A397` | `#6C6256` |
| `--text-on-accent` | Text on solid action fills | `#141413` | `#FFFDF8` |
| `--accent-primary` | Champagne | `#D5B77D` | `#8F6B35` |
| `--accent-muted` | Selected and highlighted surfaces | `#3B3428` | `#EFE5D2` |
| `--accent-ink` | Text on muted accent surfaces | `#D5B77D` | `#755624` |
| `--border-soft` | Decorative dividers | `#37342E` | `#E4DED2` |
| `--border-input` | Control boundaries | `#827B6B` | `#8D8372` |
| `--accent-positive` | Credits and success | `#8CB5A0` | `#42765D` |
| `--accent-danger` | Spending, warnings and destructive actions | `#D58E85` | `#A65349` |
| `--positive-surface` / `--positive-ink` | Credit rows and success notices | `#26352E` / `#8CB5A0` | `#DFEBE4` / `#39684F` |
| `--danger-surface` / `--danger-ink` | Error and destructive tints | `#392B28` / `#D58E85` | `#F2DEDA` / `#984A40` |

Use neutral text for balances and allocations. Reserve champagne for primary
actions, focus, selection, and progress. Keep text labels for financial activity
and status. Check at least 4.5:1 for normal text and 3:1 for meaningful graphics
and control boundaries against their adjacent surfaces in both themes.

The distribution chart pairs `--fund-0` through `--fund-4` with its legend in
champagne, sage, taupe, slate, and sandstone. `--fund-free` marks un-sectioned
funds. Legend names and amounts carry the meaning, and pointer or keyboard focus
isolates the corresponding arc when colours repeat.

---

## Installation and offline use

1. Open [Sumio](https://sumio.netlify.app/) in a current browser over HTTPS.
2. On the first visit, stay online while Sumio prepares offline saving. The
   setup notice clears automatically when the service worker controls the page
   and the financial checkpoint and recovery checks succeed.
3. Use the browser’s **Install** or **Add to Home Screen** command when
   available. Overview, Analytics, and History are available from the bottom
   navigation in the browser and installed app.
4. If setup does not complete, follow the notice and use **Retry setup** when
   offered. Check the connection, allow site storage, and close any older
   Sumio tabs and installed windows.

After setup, the service worker serves the app offline from its versioned
cache. When a newer worker is waiting, Settings shows **Update ready**.
Finish any edits and close every Sumio tab and installed window before
reopening. The new cache activates once the older clients are gone.
Updating keeps the browser’s financial storage intact.

## Data, privacy, and compatibility

Financial data stays in LocalStorage on the current browser profile and
origin. There is no cloud sync or tracking. Clearing site data can delete
local records, so keep exported JSON backups somewhere separate. Backup
previews show the wallet balance, record counts, and date coverage. JSON
backups from older versions remain supported.

Saving and restoration require a secure context (HTTPS or localhost),
Web Locks, IndexedDB, Web Crypto, and a compatible service worker.
IndexedDB holds independent snapshot fingerprints for cross-tab checks.
LocalStorage holds the financial records and a temporary recovery journal,
which requires extra free storage during a write. If a write is interrupted,
Sumio checks the journal under the same lock before completing or undoing it.
If storage or a browser capability is unavailable, follow the read-only or
recovery notice. Export remains available from Settings when a consistent copy
can be read. If another tab changes the records, Sumio may reload the stale
view and ask you to retry.

Analytics describe recorded activity. Some older entries have no usable
timestamp and appear only in scopes that include undated entries. Current
balances and recorded activity answer different questions. Entries can be
edited or deleted, and some activity may never have been recorded.

---

## 🧠 Learnings

Building Sumio helped me deeply understand:

- State management without frameworks
- Offline-first application design
- Service workers & cache strategies
- Mobile UX constraints
- Scalable data modeling using plain JavaScript

This project pushed me to think carefully about **architecture**, **performance**, and **long-term maintainability**.

---

## 👤 About Me

I’m **Shah Zeeshan**, a Computer Science student at  
**College of Engineering Trivandrum**.

I enjoy building clean, thoughtful tools that solve real problems —  
especially the ones I personally use.

Sumio started as a personal need, and gradually evolved into a complete, polished product.

---

## 🔗 Links

- 🌐 **Live App:** https://sumio.netlify.app  
- 🧑‍💻 **GitHub:** https://github.com/Zeeshan-Zahoor  
- 💬 **Feedback / Issues:** https://github.com/Zeeshan-Zahoor/sumio/issues  
