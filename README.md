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

## 🚀 Features

- 📊 **Partition-based expense tracking**
  - Organize money into sections (Scholarship, Personal, etc.)
  - Allocate and track balances independently

- 🧾 **Detailed expense breakdown**
  - Expenses → Sub-details → Individual entries
  - Clear visibility of where money goes

- 📴 **Offline-first (PWA)**
  - Works fully offline
  - Installable on mobile like a native app

- 🎨 **Multiple themes**
  - Dark theme (default)
  - Ivory theme (premium, soft look)
  - Theme persists across sessions

- 🔄 **Export / Import data**
  - Backup and restore your data using JSON

- ⚡ **Smooth & responsive UI**
  - Optimized for mobile usage
  - Minimal animations for clarity

---

## 🖼️ Screenshots

![Dashboard](./screenshots/dashboard-dark.jpeg)
![Expense Details](./screenshots/expense-details.jpeg)
![Ivory Theme](./screenshots/dashboard-ivory.jpeg)

## 🛠️ Tech Stack

Sumio is built entirely with **core web technologies**, without relying on any frameworks or libraries.

- **HTML**
- **CSS**
  - CSS Variables for dynamic theming (Dark / Ivory)
- **Vanilla JavaScript**
- **LocalStorage** (for persistent data)
- **Service Workers** (offline-first support)
- **PWA APIs**

> No frameworks.  
> No libraries.  
> Everything built from scratch.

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

## 📦 Installation

### 🌐 Web
You can use Sumio directly in your browser:

👉 **https://sumio.netlify.app**

---

### 📱 PWA (Mobile App Experience)

1. Open the app in your mobile browser  
2. Tap **Install** (or *Add to Home Screen*)  
3. Use Sumio like a native app — offline supported  

---

## 🔐 Data & Privacy

Your privacy is a core principle of Sumio.

- All data is stored **locally on your device**
- No servers
- No accounts
- No tracking
- No analytics

> Your data stays with you — always.

Saving changes and restoring backups require a secure context (HTTPS or
localhost), Web Locks, IndexedDB, and the current Sumio service worker. If these
are unavailable, Sumio opens in read-only mode. Current Chromium and Firefox
browsers and Safari 15.4 or later support Web Locks. IndexedDB stores snapshot
fingerprints for cross-tab checks. Financial records and the temporary recovery
journal are stored in LocalStorage. The journal requires extra storage while a
change is being saved.

During an upgrade, close all Sumio tabs and installed windows so the updated
service worker can take control. If another tab saves a change while yours is
open, Sumio may reload your tab and ask you to retry against the latest records.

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
