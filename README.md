# CallFlow CRM — Sales Calling & Lead Management Suite

CallFlow CRM is a production-oriented **Sales Calling & Lead Management Desktop/Web Application** built for Windows (**Electron + React + Node.js + PostgreSQL/Prisma**) paired with a **Kotlin Android Companion App** for one-click SIM calling, real-time call state tracking, Callyzer-style call analytics, and follow-up management.

---

## Key Features

### 1. Excel & CSV Lead Import Engine
- Drag-and-drop `.xlsx`, `.xls`, and `.csv` uploads (`ExcelJS` + `SheetJS`).
- Automatic column header detection & disambiguation (including duplicate headers) with interactive field mapping (`Name`, `Phone`, `Email`, `Course Interest`, `Lead Source`, `City`, `Notes`).
- **Indian mobile number normalization & validation** (`+91XXXXXXXXXX`).
- Duplicate phone detection with selectable **Skip**, **Update**, or **Retain** strategies.
- Live row-by-row preview (Valid / Duplicate / Invalid counts), downloadable `.xlsx` error reports, chunked transactional database commits (tested on 10,000+ rows), and full **Import History**.

### 2. Lead Management & Real-Time Command Dashboard
- Live KPI Dashboard: Total Leads, New Leads, Pending Calls, Calls Today, Interested Prospects, Follow-ups Due, Converted Leads, Unreachable Leads.
- Auto-updates in real time over WebSocket whenever a call starts, changes state, syncs, or completes disposition.
- Full Leads table with search, multi-filters (status, course, source, created date, follow-up due presets), column sorting, pagination, **Delete All Leads**, and a **Lead Detail Drawer** (status, custom pipeline stages, tags, assignee, notes, activity timeline, call logs, follow-ups).
- Safe **Reset Dashboard** controls (reset call metrics only while preserving leads, or full CRM reset).

### 3. Android Phone Calling Integration (Kotlin Companion App)
- Secure device pairing via **QR Code** or **6-character Pairing Code** over local Wi-Fi LAN (or USB via `adb reverse`).
- Authenticated WebSocket channel (`/ws/device` ↔ `/ws/client`) with live connection, battery, and network indicators.
- One-click **Call** button dispatches the lead's phone number directly to the Android native dialer (`Intent.ACTION_DIAL`) — no manual typing and no unauthorized auto-calling.
- Honest state separation: `INITIATED` → `DIALER_OPENED` → `RINGING` → `ANSWERED` → `COMPLETED` / `MISSED` / `FAILED`.
- Optional `READ_PHONE_STATE` (`TelephonyCallback` on Android 12+) and `READ_CALL_LOG` permissions (explained transparently in-app) to sync authentic call duration & answered status (`ANDROID_CALL_LOG` vs `TELEPHONY_CALLBACK` vs `MANUAL`).

### 4. Call Dispositions, Follow-ups & Callyzer-Style Analytics
- Post-call disposition form (`Interested`, `Not Interested`, `Follow-up Required`, `Callback Requested`, `No Answer`, `Busy`, `Switched Off`, `Wrong Number`, `Converted`, `Other`) that automatically updates Lead status & Pipeline Stage.
- Follow-up task manager (`Today's`, `Overdue`, `Upcoming`, `Completed`, rescheduling, and desktop due reminders).
- **Recharts Analytics & Salesperson Performance**: Total/Answered/Missed/Incoming/Outgoing calls, talk time, average call duration, daily/weekly/hourly charts, course & source breakdowns, conversion rates, and `.xlsx` / `.csv` report exports.

### 5. Team RBAC, Settings & Backup/Restore
- JWT access + database-backed refresh token sessions with `ADMIN`, `MANAGER`, and `SALESPERSON` roles (salespeople are scoped to their assigned leads unless granted `canViewAllLeads`).
- Customizable Sales Pipeline stages, dark mode, and Admin PostgreSQL **JSON Backup & Restore**.

---

## Architecture

```text
┌─────────────────────────────────────────────────────────────────────────┐
│ Windows Desktop App (Electron) / Browser (React + TypeScript + Tailwind)│
└───────────────────────────────────┬─────────────────────────────────────┘
                                    │ HTTP REST + WebSocket (Port 14850)
┌───────────────────────────────────▼─────────────────────────────────────┐
│ Backend Server (Node.js + Express + TypeScript + ws + Prisma ORM)       │
│ - Serves API + WebSockets + bundled frontend in production              │
│ - Connects to external PostgreSQL or auto-starts Embedded PostgreSQL 16 │
└───────────────────┬─────────────────────────────────┬───────────────────┘
                    │                                 │ LAN / USB WebSocket
┌───────────────────▼──────────────┐    ┌─────────────▼───────────────────┐
│ PostgreSQL (Port 15433 / 5432)   │    │ Android Companion App (Kotlin)  │
└──────────────────────────────────┘    │ d:\callHandeler\android         │
                                        └─────────────────────────────────┘
```

For full technical protocol details and Android permission documentation, see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

---

## Tech Stack

- **Frontend**: React 18, TypeScript, Vite, Tailwind CSS, Recharts, Lucide Icons, Axios
- **Desktop**: Electron 35 + `electron-builder` (Windows NSIS installer)
- **Backend**: Node.js, Express.js, TypeScript, `ws` (WebSocket), Zod, ExcelJS, SheetJS (`xlsx`), Multer, `qrcode`
- **Database**: PostgreSQL + Prisma ORM (with automatic `embedded-postgres` fallback for zero-setup Windows runs)
- **Android**: Kotlin (`minSdk 26`, `targetSdk 35`), OkHttp WebSocket, CameraX + ML Kit QR Scanner, `EncryptedSharedPreferences`

---

## Project Structure

```text
callHandeler/
├── backend/       # Express API, WebSocket hub, Prisma schema, Excel engine & Vitest tests
├── frontend/      # React + TypeScript + Tailwind + Recharts CRM web UI
├── electron/      # Windows Electron main/preload shell & NSIS installer config
├── android/       # Kotlin Android Companion App (Android Studio / Gradle project)
├── docs/          # Architecture & protocol specifications
├── docker-compose.yml
└── package.json   # Root workspace dev, build, test & packaging scripts
```

---

## Getting Started (Windows)

### Prerequisites
- **Node.js 20+** and **npm**
- *(Optional)* External PostgreSQL (or Docker with `docker-compose.yml`). If no external PostgreSQL is running, the backend automatically starts a local embedded PostgreSQL 16 instance on `127.0.0.1:15433`.
- *(Optional, for Android APK builds)* **JDK 17** and **Android Studio / Android SDK 35**

### 1. Install Dependencies & Generate Prisma Client
```powershell
npm install
npm --prefix backend install
npm --prefix frontend install
npm --prefix electron install
npm run prisma:generate
```

### 2. Run in Development Mode
```powershell
# Runs Backend (14850) + Frontend Vite (15173) + Electron desktop window
npm run dev

# Or run Backend + Browser Web UI only (without Electron window)
npm run dev:web
```

- **Default Seeded Admin Login**: `admin@callflow.local` / `Admin@123` *(change in production via Team settings)*

### 3. Build & Run in Production Mode (Standalone Server / Office LAN)
```powershell
npm run build
npm run start:prod
```
Open `http://127.0.0.1:14850` (or your LAN IP `http://<pc-lan-ip>:14850`) in any browser on your local network.

### 4. Build Windows Installer (`.exe`)
```powershell
npm run package:win
```
Generates the NSIS installer inside `release/`.

### 5. Install Android Companion App on Any Phone
1. **Easiest (No USB / No Android Studio)**: In CallFlow CRM, click **Android Phone** (sidebar) → **2. Install App on Any Phone (.apk)**, scan the Download QR code with any Android phone's camera, and install `CallFlow-Companion.apk`.
2. **Or build from source (`android/`)**:
   ```powershell
   cd android
   gradle assembleDebug
   # Copy to android/dist/CallFlow-Companion.apk so the CRM QR download serves the latest build
   ```
   Allow TCP port `14850` on your Private Wi-Fi firewall (or run `adb reverse tcp:14850 tcp:14850` over USB), then scan the **1. Pair Phone** QR code inside the app.

---

## Production Deployment (Including Database)

### Option A — Dedicated PostgreSQL (Docker / Managed Postgres + Node Server)
1. **Start PostgreSQL** (using the included `docker-compose.yml` or an external PostgreSQL 16 server):
   ```powershell
   docker compose up -d
   ```
2. **Create `.env` in `d:\callHandeler`** (copied from `.env.example`):
   ```env
   PORT=14850
   NODE_ENV=production
   USE_EMBEDDED_PG=false
   DATABASE_URL="postgresql://postgres:postgres@127.0.0.1:5432/callflow_crm?schema=public"
   JWT_ACCESS_SECRET="replace-with-random-64-char-secret"
   JWT_REFRESH_SECRET="replace-with-another-random-64-char-secret"
   CORS_ORIGIN="http://YOUR_SERVER_IP_OR_DOMAIN:14850"
   ```
3. **Push Prisma schema, seed initial data & build**:
   ```powershell
   npm install
   npm --prefix backend install
   npm --prefix frontend install
   npm run prisma:generate
   npm run prisma:push
   npm run prisma:seed
   npm run build
   ```
4. **Start the production server**:
   ```powershell
   npm run start:prod
   ```
   *(For internet/multi-office access outside Wi-Fi, place Nginx/Caddy with HTTPS/WSS in front of port `14850` so `https://` and `wss://` work over the internet.)*

### Option B — Zero-Setup Windows Desktop / LAN Server (Embedded PostgreSQL)
- Run `npm run start:prod` (with `USE_EMBEDDED_PG=true` or no external DB running) or install the Windows NSIS installer from `release/`.
- Embedded PostgreSQL initializes automatically (`backend/.pgdata` in dev or `%APPDATA%\callflow-electron\pgdata` in packaged Electron) and pushes the Prisma schema on first launch.

---

## Running Tests

```powershell
# Runs isolated integration test suites (Auth, Excel Import, Calling/WebSocket, Analytics, Team RBAC, Reset)
npm run test:backend
```

Tests run against an isolated embedded PostgreSQL instance (`.pgdata-test` on port `15439`) so your live database is never affected.
