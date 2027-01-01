\# 🏋️ Arman Gym Management System



A lightweight (<5MB), offline-first Windows desktop application built with \*\*Tauri (Rust + JavaScript)\*\* and \*\*SQLite\*\* to replace messy spreadsheets and paper logs in boutique gyms and personal training studios.



\## 🎯 The Problem

Small and medium-sized gyms often struggle with bloated, expensive cloud ERPs or fragmented Excel sheets for tracking student schedules, attendance, body composition, workout progress, and tuition payments.



\## 💡 The Solution

An ultra-fast, local-first desktop app with zero monthly server costs, automated conflict-free scheduling, and instant A4 printable PDF/HTML reports.



\### ✨ Key Features

\- \*\*Smart Scheduling \& Conflict Engine:\*\* Weekly calendar grid, automated session planning, Jalali (Persian) calendar support, holiday skipping, bulk rescheduling, and membership freeze management.

\- \*\*Role-Based Access Control (RBAC):\*\* Fine-grained permissions per coach/staff, including gender-based visibility and audit logs.

\- \*\*Workout \& Body Analytics:\*\* Multi-day workout plan builder, quick batch logging, 1RM estimation, and interactive SVG progress charts (Weight, SMM, PBF, Waist, Visceral Fat).

\- \*\*Modular Finance \& Tuition:\*\* Toggleable financial module for tuition tracking, installments, debtor lists, payment method breakdowns, and optional gym expenses.

\- \*\*One-Click A4 Reports:\*\* Print-ready HTML/PDF reports for individual body analytics, student schedules, management capacity overviews, and financial summaries.

\- \*\*Safe Local Storage:\*\* Integrated SQLite database with automated `VACUUM INTO` backups on startup/exit and safe Excel (`.xlsx`) import.



\## 🛠️ Tech Stack

\- \*\*Core / Backend:\*\* Rust, Tauri v2, SQLite (`rusqlite`)

\- \*\*Frontend:\*\* Vanilla JavaScript, HTML5, CSS3 (Zero heavy frameworks)

\- \*\*Installer:\*\* Windows NSIS (<5MB via WebView2 bootstrapper)



\## 🚀 Running Locally

```bash

npm install

npm run tauri dev

```



To build the production installer:

```bash

npm run tauri build

```



\---

\*Designed \& built by Mohammad Ghorbanzadeh Bahadori — Industrial Engineer \& Vibe Coder.\*

