# Gym Management App (White-Label Desktop Suite)

An offline-first, white-label desktop application for private gyms, fitness studios, and personal trainers — built with **Tauri**, **Rust**, and **SQLite**.

Designed for speed, data privacy, and zero monthly cloud fees, it allows any studio to brand the software with its own name, logo, color theme, class schedule, and active modules in minutes.

---

## Key Features

- **2-Step White-Label Setup Wizard:** Configure studio name, tagline, custom or auto-generated logo (synced to the taskbar icon), 3-color custom themes or presets, admin PIN, and language/RTL support.
- **Dynamic Scheduling & Capacity:** Define custom time slots (45, 60, 75, 90, or 120 minutes), per-slot capacity (1 to 20 clients), custom program types, conflict detection, bulk rescheduling, and membership freeze logs.
- **Client Dossier & Workout Tracking:** Structured multi-day workout plans, quick session logging, automatic 1RM (Epley) & volume calculations, and interactive SVG progression charts.
- **Body Composition Analytics:** Track weight, SMM, PBF, visceral fat, waist circumference, BMI, and WHtR with reference gauges and trend charts.
- **Modular Finance & Expenses (Optional):** Toggleable tuition tracking, installment/debt management, payment method breakdowns, and gym expense logging.
- **A4 Print-Ready PDF Reports:** Branded, offline-font A4 reports (color & economical B&W modes) for Body Analysis, Client Schedules, Studio Management/Capacity, and Finance.
- **Security & Reliability:** PBKDF2-HMAC-SHA256 password hashing, role-based access control (RBAC), audit logs, NTP/offline clock-tampering protection, Excel import, and automatic SQLite `VACUUM INTO` backups.
- **Smart Holiday Management:** Built-in holiday calendar with bulk AI-assisted CSV/text import.

---

## Tech Stack

- **Backend:** Rust, Tauri v2, SQLite (`rusqlite` with WAL mode)
- **Frontend:** Vanilla JavaScript, HTML5, CSS3 (zero heavy framework overhead)
- **Security:** PBKDF2-HMAC-SHA256, Role-Based Access Control (RBAC)

---

## Getting Started (Development)

### Prerequisites
- [Node.js](https://nodejs.org/) (v18+)
- [Rust & Cargo](https://www.rust-lang.org/tools/install)

### Run Locally
```bash
git clone [https://github.com/mamad-qb/gym-management-app.git](https://github.com/mamad-qb/gym-management-app.git)
cd gym-management-app
npm install
npm run tauri dev