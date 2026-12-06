# CallFlow CRM — System Architecture & Technical Specification

## 1. High-Level Architecture

CallFlow CRM is structured as a modular multi-tier application designed to run locally on Windows (via Electron) with a companion Android application (Kotlin) connected over the local Wi-Fi network (or secure tunnel when remote):

```
┌─────────────────────────────────────────────────────────────────────────┐
│ Windows Desktop Application (Electron)                                  │
│                                                                         │
│  ┌────────────────────────────────────┐   ┌──────────────────────────┐  │
│  │ Electron Main Process              │   │ Renderer Process         │  │
│  │ - Window & Tray Management         │◄──┤ React + TypeScript       │  │
│  │ - Desktop Notifications (FollowUp) │   │ Tailwind CSS + Recharts  │  │
│  │ - Local Backend Process Lifecycle  │   │ SheetJS Preview / UI     │  │
│  └───────────────┬────────────────────┘   └─────────────┬────────────┘  │
└──────────────────┼──────────────────────────────────────┼───────────────┘
                   │ HTTP REST + WebSocket (localhost:4850)│
┌──────────────────▼──────────────────────────────────────▼───────────────┐
│ Backend Server (Node.js + Express + TypeScript + ws)                    │
│                                                                         │
│  - Auth & RBAC (JWT Access + Refresh Sessions, bcryptjs)                │
│  - Excel/CSV Import Engine (ExcelJS / SheetJS, Indian Phone Normalizer) │
│  - Lead, Follow-up, Call Log, Analytics & Backup APIs                   │
│  - Device Pairing & Authenticated WebSocket Hub                         │
└──────────────────┬──────────────────────────────────────┬───────────────┘
                   │ Prisma ORM                           │ Authenticated WSS/WS
┌──────────────────▼───────────────┐     ┌────────────────▼───────────────┐
│ PostgreSQL Database              │     │ Android Companion App (Kotlin) │
│ - Local Embedded PostgreSQL or   │     │ - QR / Pairing Code Auth       │
│   External PostgreSQL (Docker /  │     │ - Foreground Service + WS      │
│   Remote Server via DATABASE_URL)│     │ - Native Dialer (ACTION_DIAL)  │
└──────────────────────────────────┘     │ - CallLog Sync (User Permitted)│
                                         └────────────────────────────────┘
```

### Technology Alignment & Justifications
- **Frontend**: React 18 + TypeScript + Vite + Tailwind CSS + Recharts.
- **Desktop**: Electron (loads Vite dev server in development, bundled React build + Node backend in production).
- **Backend**: Node.js + Express.js + TypeScript + `ws` (WebSocket).
- **Database & ORM**: PostgreSQL + Prisma ORM.
  - *Environment Adaptation*: When an external PostgreSQL server (`DATABASE_URL`) is not running on the Windows machine, the backend includes an automatic local PostgreSQL runtime (`embedded-postgres`) that initializes and runs a genuine PostgreSQL 16 engine in `%APPDATA%/CallFlowCRM/pgdata` (or `.pgdata` in dev) so zero manual DB setup is required, while remaining 100% compatible with any external PostgreSQL server or Docker PostgreSQL instance.
- **Excel Processing**: `exceljs` + `xlsx` (SheetJS) for `.xlsx`, `.xls`, and `.csv` support (SheetJS handles legacy `.xls` and broad spreadsheet encodings reliably; ExcelJS handles streaming/structured `.xlsx` reading and styled error/export report generation).
- **Authentication**: JWT access tokens + database-backed refresh/session tokens (`UserSession` / `RefreshToken` or hashed token store) with `bcryptjs` password hashing and RBAC (`ADMIN`, `MANAGER`, `SALESPERSON`).

---

## 2. Desktop-to-Android Communication Protocol

The Windows desktop app and Android companion app communicate over **LAN WebSocket (`ws://<desktop-lan-ip>:4850/ws/device`)** (with optional TLS `wss://` or cloud relay/VPN like Tailscale if outside the same Wi-Fi LAN).

### Pairing Flow
1. Desktop generates a short-lived pairing session (`pairingCode`: 6-digit / 8-char alphanumeric + cryptographic `pairingSecret`) and encodes `{ serverUrls, pairingToken, desktopName }` into a QR code and manual entry code.
2. Android scans the QR code (or user enters IP + pairing code).
3. Android calls `POST /api/devices/pair` with device metadata (`deviceName`, `androidVersion`, `manufacturer`, `pairingToken`).
4. Backend issues a long-lived **Device Auth Token** (stored encrypted in Android `EncryptedSharedPreferences`) and stores a hashed device token in the `Device` table.
5. Android opens an authenticated WebSocket connection (`Authorization: Bearer <deviceToken>`) and maintains a heartbeat (`ping`/`pong` every 15s).
6. Desktop UI subscribes via `/ws/client` and displays real-time phone status (`CONNECTED`, `DISCONNECTED`, `ON_CALL`, last heartbeat, battery/network info if shared).

### Real-Time Message Events
- `CALL_DISPATCH` (Desktop → Android): `{ callRequestId, leadId, leadName, phoneNumber, courseInterest }`
- `CALL_ACK` (Android → Desktop): `{ callRequestId, status: "RECEIVED_BY_PHONE" | "DIALER_OPENED" | "REJECTED" }`
- `CALL_STATE_UPDATE` (Android → Desktop): `{ callRequestId, state: "INITIATED" | "RINGING" | "OFFHOOK_ACTIVE" | "ENDED" | "FAILED", timestamp, source: "TELEPHONY_CALLBACK" | "DIAL_INTENT" }`
- `CALL_LOG_SYNC` (Android → Desktop): `{ callRequestId?, phoneNumber, direction, status, startedAt, endedAt, durationSeconds, simSlot?, source: "ANDROID_CALL_LOG" }`

---

## 3. Android Calling & Call-History Technical Capabilities (Android 12+)

| Capability | Android API / Mechanism | Technically Supported? | Notes & Limitations |
|---|---|---|---|
| **Open Dialer Pre-filled (Recommended)** | `Intent(Intent.ACTION_DIAL, Uri.parse("tel:..."))` | **Yes (No dangerous permission required)** | Reliably opens the native Android dialer with the number filled in; user taps Call to confirm and choose SIM. Works on all Android 12–15 devices without Google Play policy restrictions. |
| **Direct Call Placement (`ACTION_CALL`)** | `Intent(Intent.ACTION_CALL)` + `CALL_PHONE` permission | **Conditional** | Can only be triggered after explicit user click on Desktop + explicit runtime permission on Android. Background launching from a service on Android 10+ requires `SYSTEM_ALERT_WINDOW` or a high-priority foreground notification tap due to background activity launch restrictions. Therefore `ACTION_DIAL` via foreground notification / active app screen is the primary reliable path, with optional `ACTION_CALL` mode when app is in foreground and user grants `CALL_PHONE`. |
| **Call State Detection** | `TelephonyManager.registerTelephonyCallback` (`READ_PHONE_STATE`) | **Yes (Partial)** | Detects `IDLE`, `RINGING`, `OFFHOOK` states on Android 12+. **Limitation**: `OFFHOOK` starts when dialing begins on outgoing calls—it does **not** reliably distinguish between "ringing remote party" and "remote party answered" on standard non-system apps. |
| **Actual Call Duration & Answered Status** | `CallLog.Calls` ContentProvider (`READ_CALL_LOG`) | **Yes (With explicit user permission)** | After the call returns to `IDLE`, querying `CallLog.Calls` yields the system-recorded call type (`OUTGOING`, `INCOMING`, `MISSED`, `REJECTED`), exact start timestamp, and duration (`duration > 0` for connected outgoing calls). **Limitation**: Google Play restricts `READ_CALL_LOG` for Play Store distribution unless the app qualifies as a default phone handler; for sideloaded / enterprise internal APK distribution, users can grant `READ_CALL_LOG` directly in app permissions. If denied, the app falls back to manual duration/status entry and labels it `MANUAL`. |
| **Call Recording** | `MediaRecorder` / Accessibility | **Restricted / Disabled by default** | Blocked by Android 10+ for third-party apps without system privileges and subject to consent laws. Not enabled by default. |

---

## 4. Required APIs, Permissions & External/Paid Services

### Android Runtime Permissions (Explained to User Before Requesting)
1. `POST_NOTIFICATIONS` (Android 13+): Keep foreground WebSocket service active and display incoming call-dispatch tap notifications.
2. `CAMERA`: Scan desktop pairing QR code (optional; manual IP + pairing code works without camera).
3. `READ_PHONE_STATE` (Optional): Detect call state transitions (`IDLE` / `RINGING` / `OFFHOOK`) via `TelephonyCallback`.
4. `READ_CALL_LOG` (Optional, explicit consent): Read actual duration and answered/missed status of recent calls to sync accurate Callyzer-style analytics.
5. `CALL_PHONE` (Optional): Only if user opts into direct foreground dialer skip; default `ACTION_DIAL` needs zero call permissions.

### External / Paid Services (Optional — Core App Works 100% Free on LAN)
- **LAN Usage**: Zero paid services required. Desktop and Android communicate directly over local Wi-Fi.
- **Remote / Outside-LAN Calling**: Requires either a free VPN mesh (e.g., Tailscale / ZeroTier) OR a cloud-hosted WebSocket relay (VPS / Fly.io / Railway) with TLS.
- **Play Store Distribution**: If distributing via public Google Play instead of internal enterprise APK, `READ_CALL_LOG` requires Play Store declaration approval or using a cloud telephony API (e.g., Exotel, Twilio, Knowlarity, Tata Tele) for server-side call logs.

---

## 5. Development Plan & Milestones

- **Milestone 1**: Project scaffolding, Electron desktop shell, PostgreSQL + Prisma relational database schema, JWT authentication & session management, dark mode UI shell, and complete Excel/CSV lead import module + import history.
- **Milestone 2**: Lead Management Dashboard (KPI cards, searchable/filterable/sortable/paginated lead table, lead detail & activity timeline, tags, assignment, inline Call trigger & calling queue interface).
- **Milestone 3**: Android Companion App (Kotlin, Android 12+), QR/code device pairing, authenticated WebSocket hub, phone connection status, and native dialer pre-fill dispatch.
- **Milestone 4**: Call History Synchronization (distinguishing `ANDROID_CALL_LOG` vs `MANUAL` data), Call Disposition modal, automatic lead status & pipeline stage transitions.
- **Milestone 5**: Follow-up Management (calendar/tasks, overdue/today/upcoming, desktop due notifications), Callyzer-style Call Analytics & Salesperson Performance Dashboard (Recharts + CSV/Excel export), Team RBAC, Settings, and PostgreSQL Backup & Restore.
- **Milestone 6**: End-to-end testing, bug fixing, production build verification, and Windows NSIS installer packaging via `electron-builder`.
