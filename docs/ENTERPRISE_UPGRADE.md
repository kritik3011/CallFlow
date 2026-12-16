# CallFlow CRM — Enterprise Four-Panel RBAC & Hierarchy Upgrade Guide

## 1. Organizational Hierarchy & Dashboards

CallFlow CRM enforces the hierarchy: **CEO → Admin → Manager → Employee** (while maintaining full backwards compatibility with legacy `SALESPERSON` accounts).

| Role | Post-Login Redirect | Visibility & Responsibilities |
| :--- | :--- | :--- |
| **CEO** | `/ceo/dashboard` | Company-wide executive KPIs, team comparisons, employee leaderboard, daily/weekly/monthly trends, revenue calculation (`Lead.dealValue` / `Course.fee` on `CONVERTED` leads), company analytics & recordings. Cannot modify system infrastructure or Super Admin config unless elevated. |
| **ADMIN** | `/admin/dashboard` | User & team management, role assignment, lead import & duplicate metrics, recording storage monitoring, audit logs & login history. **Standard Admins cannot perform Super Admin operations** (`isSuperAdmin === true` required for DB backup/restore, `FULL_CRM` wipe, retention policy mutation, creating/modifying CEO accounts, or elevating Super Admin flags). |
| **MANAGER** | `/manager/dashboard` | Scoped strictly to teams where `Team.managerId === user.id`, direct subordinates (`User.managerId === user.id`), and `ReportingRelationship` links (unless explicitly granted `canViewAllLeads` / `LEAD_VIEW_ALL`). Manages team allocations, team targets, member activity, missed/pending follow-ups, and team call recordings. |
| **EMPLOYEE** / **SALESPERSON** | `/employee/dashboard` | Strictly isolated to own assigned/created leads, personal call history, permitted call recordings, follow-ups, daily call & monthly conversion target tracking, and `SalespersonWorkspacePage` (`/workspace`). |

---

## 2. Database Migration & Rollback Instructions

### Forward Migration (Non-Destructive)
Migration file: `backend/prisma/migrations/20261217000000_enterprise_four_panel_rbac/migration.sql`

All changes are strictly additive:
- Extends `UserRole` enum with `'CEO'` and `'EMPLOYEE'` (retaining `'ADMIN'`, `'MANAGER'`, and `'SALESPERSON'`).
- Adds nullable/defaulted columns on `"User"` (`isSuperAdmin`, `managerId`, `dailyCallTarget`, `monthlyConversionTarget`, `lastLoginAt`) and `"Lead"` (`dealValue`).
- Creates new tables: `"Permission"`, `"RolePermission"`, `"UserPermission"`, `"Team"`, `"TeamMember"`, `"ReportingRelationship"`, and `"AuditLog"`.
- Zero existing rows or tables are modified or dropped.

To apply on PostgreSQL:
```bash
npx prisma migrate deploy --schema backend/prisma/schema.prisma
# Or for non-shadow development/Render sync:
npx prisma db push --schema backend/prisma/schema.prisma
```

### Safe Rollback Procedure
If you ever need to revert the new enterprise tables/columns while preserving all existing leads, call logs, and recordings:
```sql
DROP TABLE IF EXISTS "AuditLog" CASCADE;
DROP TABLE IF EXISTS "ReportingRelationship" CASCADE;
DROP TABLE IF EXISTS "TeamMember" CASCADE;
DROP TABLE IF EXISTS "Team" CASCADE;
DROP TABLE IF EXISTS "UserPermission" CASCADE;
DROP TABLE IF EXISTS "RolePermission" CASCADE;
DROP TABLE IF EXISTS "Permission" CASCADE;

ALTER TABLE "Lead" DROP COLUMN IF EXISTS "dealValue";
ALTER TABLE "User"
  DROP CONSTRAINT IF EXISTS "User_managerId_fkey",
  DROP COLUMN IF EXISTS "lastLoginAt",
  DROP COLUMN IF EXISTS "monthlyConversionTarget",
  DROP COLUMN IF EXISTS "dailyCallTarget",
  DROP COLUMN IF EXISTS "managerId",
  DROP COLUMN IF EXISTS "isSuperAdmin";
```
*(Note: PostgreSQL does not remove enum values without recreating the type; keeping `'CEO'`/`'EMPLOYEE'` unused in `"UserRole"` is completely harmless if rolling back application code, or convert any `'EMPLOYEE'` rows back to `'SALESPERSON'` beforehand via `UPDATE "User" SET role = 'SALESPERSON' WHERE role = 'EMPLOYEE';`.)*

---

## 3. New & Updated Backend APIs

### Authentication (`/api/auth`)
- `POST /api/auth/login`, `POST /api/auth/refresh`, `GET /api/auth/me`: Now return `isSuperAdmin`, `managerId`, `dailyCallTarget`, `monthlyConversionTarget`, `permissions[]`, and `dashboardRoute`.
- Login successes/failures and logouts automatically create `AuditLog` entries.

### Role Panels (`/api/panels`)
- `GET /api/panels/ceo?period=daily|weekly|monthly` — Company KPIs, revenue, team comparison, leaderboard, and time-series trends.
- `GET /api/panels/admin` — User & role breakdown, lead duplicates, recent imports, recording storage bytes & disk scan, recent audit logs, and login history.
- `GET /api/panels/admin/audit-logs` & `GET /api/panels/admin/login-history` — Paginated/filterable security & authentication audit logs.
- `GET /api/panels/manager` — Team-scoped summary, member daily/monthly target progress, leaderboard, missed vs pending follow-ups, and team recordings.
- `GET /api/panels/employee` — Personal KPIs, daily/monthly targets progress, upcoming follow-ups, recent leads, permitted recordings, and 14-day calling chart.

### Teams & Hierarchy (`/api/teams`)
- `GET /api/teams` — Role-scoped list of teams with manager and member roster.
- `POST /api/teams` — Create team with manager & initial members (syncs `User.managerId` and `ReportingRelationship`).
- `PATCH /api/teams/:id` — Update team details, targets, or manager (Manager scoped to own teams).
- `POST /api/teams/:id/members` & `DELETE /api/teams/:id/members/:userId` — Manage team membership.
- `DELETE /api/teams/:id` — Admin-only team deletion (preserves users & leads).

### RBAC Permissions (`/api/team`)
- `GET /api/team/users/:id/permissions` & `PATCH /api/team/users/:id/permissions` — Inspect and override granular user permissions (`SUPER_ADMIN` / `SYSTEM_CONFIG` locked to Super Admins).
- `GET /api/team/role-permissions` & `PUT /api/team/role-permissions` — View and customize role permission defaults (Super Admin only for edits).

---

## 4. Changed Files Summary

### Backend
- `backend/prisma/schema.prisma` — Added `CEO`/`EMPLOYEE` roles, `User` hierarchy/target/SuperAdmin fields, `Lead.dealValue`, RBAC/Team/Hierarchy/AuditLog models.
- `backend/prisma/migrations/20261217000000_enterprise_four_panel_rbac/migration.sql` — Additive PostgreSQL migration script.
- `backend/src/db/seed.ts` — Ensures primary `admin@callflow.local` has `isSuperAdmin: true` and seeds `Permission` + `RolePermission` catalog.
- `backend/src/services/rbac.service.ts` — Permission catalog, effective permission resolver, team/subordinate visibility resolver, `requirePermission`, `requireSuperAdmin`.
- `backend/src/services/audit.service.ts` — Audit log persistence helper.
- `backend/src/middleware/auth.ts` — Attaches resolved `permissions`, `isSuperAdmin`, `managerId`; backwards-compatible `EMPLOYEE`/`SALESPERSON` `requireRole`.
- `backend/src/services/auth.service.ts` & `backend/src/routes/auth.routes.ts` — Audit logging + role dashboard metadata.
- `backend/src/routes/teams.routes.ts` & `backend/src/routes/panels.routes.ts` — New `/api/teams` and `/api/panels` routers.
- `backend/src/routes/team.routes.ts`, `leads.routes.ts`, `calls.routes.ts`, `followups.routes.ts`, `imports.routes.ts`, `analytics.routes.ts`, `autodialer.routes.ts`, `settings.routes.ts`, `recordings.routes.ts`, `backend/src/services/recordings.service.ts`, `backend/src/index.ts` — Enforced team scoping, Super Admin gating, and audit logging.
- `backend/src/__tests__/enterprise_rbac.test.ts` — Integration test suite covering all four roles, Super Admin separation, team/lead isolation, and audit logs.

### Frontend
- `frontend/src/context/AuthContext.tsx` — Added `CEO`/`EMPLOYEE` types, `isSuperAdmin`, `permissions`, `getRoleDashboardPath`.
- `frontend/src/App.tsx` — Role-based auto-redirect (`/ceo/dashboard`, `/admin/dashboard`, `/manager/dashboard`, `/employee/dashboard`) and `RoleRoute` guards.
- `frontend/src/components/Layout.tsx` — Role-specific sidebar navigation, due follow-ups notification bell, theme toggle, profile menu.
- `frontend/src/pages/CeoDashboardPage.tsx`, `AdminDashboardPage.tsx`, `ManagerDashboardPage.tsx`, `EmployeeDashboardPage.tsx` — Four database-backed enterprise role panels.
- `frontend/src/pages/TeamPage.tsx` — Multi-role account creation, Super Admin toggle, manager assignment, Teams tab, and RBAC Permissions matrix modal.
- `frontend/src/pages/AnalyticsPage.tsx`, `CallRecordingsPage.tsx`, `SettingsPage.tsx`, `LeadsPage.tsx`, `frontend/src/components/LeadDetailDrawer.tsx` — Role-aware UI alignment with `CEO`, `EMPLOYEE`, and Super Admin checks.
