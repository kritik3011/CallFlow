import { NextFunction, Response } from 'express';
import { PrismaClient, UserRole } from '@prisma/client';
import { prisma } from '../db/prisma';
import type { AuthRequest, AuthUser } from '../middleware/auth';

export const PERMISSION_KEYS = {
  DASHBOARD_CEO: 'DASHBOARD_CEO',
  DASHBOARD_ADMIN: 'DASHBOARD_ADMIN',
  DASHBOARD_MANAGER: 'DASHBOARD_MANAGER',
  DASHBOARD_EMPLOYEE: 'DASHBOARD_EMPLOYEE',
  EMPLOYEE_MANAGE: 'EMPLOYEE_MANAGE',
  TEAM_MANAGE: 'TEAM_MANAGE',
  LEAD_VIEW_ALL: 'LEAD_VIEW_ALL',
  LEAD_VIEW_TEAM: 'LEAD_VIEW_TEAM',
  LEAD_VIEW_OWN: 'LEAD_VIEW_OWN',
  LEAD_ASSIGN: 'LEAD_ASSIGN',
  LEAD_REASSIGN: 'LEAD_REASSIGN',
  CALL_HISTORY_VIEW: 'CALL_HISTORY_VIEW',
  RECORDING_PLAY: 'RECORDING_PLAY',
  RECORDING_DELETE: 'RECORDING_DELETE',
  REPORTS_VIEW: 'REPORTS_VIEW',
  BULK_EXPORT: 'BULK_EXPORT',
  SYSTEM_CONFIG: 'SYSTEM_CONFIG',
  AUDIT_LOGS_VIEW: 'AUDIT_LOGS_VIEW',
  SUPER_ADMIN: 'SUPER_ADMIN',
} as const;

export type PermissionKey = (typeof PERMISSION_KEYS)[keyof typeof PERMISSION_KEYS];

export interface PermissionDefinition {
  key: PermissionKey;
  name: string;
  description: string;
  category: string;
}

export const PERMISSION_CATALOG: PermissionDefinition[] = [
  { key: PERMISSION_KEYS.DASHBOARD_CEO, name: 'CEO Executive Dashboard', description: 'Access company-wide executive metrics and leaderboards', category: 'DASHBOARDS' },
  { key: PERMISSION_KEYS.DASHBOARD_ADMIN, name: 'Admin Operations Dashboard', description: 'Access CRM administration and user operations panel', category: 'DASHBOARDS' },
  { key: PERMISSION_KEYS.DASHBOARD_MANAGER, name: 'Manager Team Dashboard', description: 'Access assigned team performance and lead allocation dashboard', category: 'DASHBOARDS' },
  { key: PERMISSION_KEYS.DASHBOARD_EMPLOYEE, name: 'Employee Sales Dashboard', description: 'Access personal calling, leads, and daily target dashboard', category: 'DASHBOARDS' },
  { key: PERMISSION_KEYS.EMPLOYEE_MANAGE, name: 'Manage Employees & Accounts', description: 'Create, update, deactivate, or delete user accounts', category: 'USERS' },
  { key: PERMISSION_KEYS.TEAM_MANAGE, name: 'Manage Teams & Hierarchy', description: 'Create teams, assign managers, and manage team members', category: 'USERS' },
  { key: PERMISSION_KEYS.LEAD_VIEW_ALL, name: 'View All Company Leads', description: 'Read all leads across the organization', category: 'LEADS' },
  { key: PERMISSION_KEYS.LEAD_VIEW_TEAM, name: 'View Team Leads', description: 'Read leads assigned to managed team members', category: 'LEADS' },
  { key: PERMISSION_KEYS.LEAD_VIEW_OWN, name: 'View Own Leads', description: 'Read own assigned and created leads', category: 'LEADS' },
  { key: PERMISSION_KEYS.LEAD_ASSIGN, name: 'Assign Leads', description: 'Bulk-assign leads to salespeople or team members', category: 'LEADS' },
  { key: PERMISSION_KEYS.LEAD_REASSIGN, name: 'Reassign Leads', description: 'Transfer existing assigned leads between salespeople', category: 'LEADS' },
  { key: PERMISSION_KEYS.CALL_HISTORY_VIEW, name: 'View Call History', description: 'Access call logs within permitted scope', category: 'CALLING' },
  { key: PERMISSION_KEYS.RECORDING_PLAY, name: 'Play Call Recordings', description: 'Stream authorized call recordings', category: 'RECORDINGS' },
  { key: PERMISSION_KEYS.RECORDING_DELETE, name: 'Delete Call Recordings', description: 'Permanently delete call recordings (audited)', category: 'RECORDINGS' },
  { key: PERMISSION_KEYS.REPORTS_VIEW, name: 'View Analytics & Reports', description: 'Access performance analytics within permitted scope', category: 'ANALYTICS' },
  { key: PERMISSION_KEYS.BULK_EXPORT, name: 'Bulk Export Data', description: 'Export leads and analytics spreadsheets', category: 'ANALYTICS' },
  { key: PERMISSION_KEYS.SYSTEM_CONFIG, name: 'System Configuration', description: 'Modify CRM backups, retention policies, and global configuration', category: 'SYSTEM' },
  { key: PERMISSION_KEYS.AUDIT_LOGS_VIEW, name: 'View Audit Logs', description: 'Inspect security, login, and deletion audit trails', category: 'SYSTEM' },
  { key: PERMISSION_KEYS.SUPER_ADMIN, name: 'Super Admin Privileges', description: 'Manage backups, system restores, full CRM resets, and Super Admin elevation', category: 'SYSTEM' },
];

export const DEFAULT_ROLE_PERMISSIONS: Record<UserRole, PermissionKey[]> = {
  CEO: [
    PERMISSION_KEYS.DASHBOARD_CEO,
    PERMISSION_KEYS.LEAD_VIEW_ALL,
    PERMISSION_KEYS.LEAD_VIEW_OWN,
    PERMISSION_KEYS.CALL_HISTORY_VIEW,
    PERMISSION_KEYS.RECORDING_PLAY,
    PERMISSION_KEYS.REPORTS_VIEW,
    PERMISSION_KEYS.BULK_EXPORT,
    PERMISSION_KEYS.AUDIT_LOGS_VIEW,
  ],
  ADMIN: [
    PERMISSION_KEYS.DASHBOARD_ADMIN,
    PERMISSION_KEYS.EMPLOYEE_MANAGE,
    PERMISSION_KEYS.TEAM_MANAGE,
    PERMISSION_KEYS.LEAD_VIEW_ALL,
    PERMISSION_KEYS.LEAD_VIEW_OWN,
    PERMISSION_KEYS.LEAD_ASSIGN,
    PERMISSION_KEYS.LEAD_REASSIGN,
    PERMISSION_KEYS.CALL_HISTORY_VIEW,
    PERMISSION_KEYS.RECORDING_PLAY,
    PERMISSION_KEYS.RECORDING_DELETE,
    PERMISSION_KEYS.REPORTS_VIEW,
    PERMISSION_KEYS.BULK_EXPORT,
    PERMISSION_KEYS.AUDIT_LOGS_VIEW,
  ],
  MANAGER: [
    PERMISSION_KEYS.DASHBOARD_MANAGER,
    PERMISSION_KEYS.TEAM_MANAGE,
    PERMISSION_KEYS.LEAD_VIEW_TEAM,
    PERMISSION_KEYS.LEAD_VIEW_OWN,
    PERMISSION_KEYS.LEAD_ASSIGN,
    PERMISSION_KEYS.LEAD_REASSIGN,
    PERMISSION_KEYS.CALL_HISTORY_VIEW,
    PERMISSION_KEYS.RECORDING_PLAY,
    PERMISSION_KEYS.REPORTS_VIEW,
    PERMISSION_KEYS.BULK_EXPORT,
  ],
  EMPLOYEE: [
    PERMISSION_KEYS.DASHBOARD_EMPLOYEE,
    PERMISSION_KEYS.LEAD_VIEW_OWN,
    PERMISSION_KEYS.CALL_HISTORY_VIEW,
    PERMISSION_KEYS.RECORDING_PLAY,
    PERMISSION_KEYS.REPORTS_VIEW,
  ],
  SALESPERSON: [
    PERMISSION_KEYS.DASHBOARD_EMPLOYEE,
    PERMISSION_KEYS.LEAD_VIEW_OWN,
    PERMISSION_KEYS.CALL_HISTORY_VIEW,
    PERMISSION_KEYS.RECORDING_PLAY,
    PERMISSION_KEYS.REPORTS_VIEW,
  ],
};

export function isEmployeeRole(role: UserRole): boolean {
  return role === UserRole.EMPLOYEE || role === UserRole.SALESPERSON;
}

export function isBroadLeadRole(role: UserRole): boolean {
  return role === UserRole.CEO || role === UserRole.ADMIN;
}

export function getDashboardRouteForRole(role: UserRole): string {
  switch (role) {
    case UserRole.CEO:
      return '/ceo/dashboard';
    case UserRole.ADMIN:
      return '/admin/dashboard';
    case UserRole.MANAGER:
      return '/manager/dashboard';
    case UserRole.EMPLOYEE:
    case UserRole.SALESPERSON:
    default:
      return '/employee/dashboard';
  }
}

export async function ensureRbacSeedData(db: PrismaClient): Promise<void> {
  for (const perm of PERMISSION_CATALOG) {
    await db.permission.upsert({
      where: { key: perm.key },
      update: { name: perm.name, description: perm.description, category: perm.category },
      create: {
        key: perm.key,
        name: perm.name,
        description: perm.description,
        category: perm.category,
      },
    });
  }

  for (const [roleKey, keys] of Object.entries(DEFAULT_ROLE_PERMISSIONS)) {
    const role = roleKey as UserRole;
    for (const permissionKey of keys) {
      await db.rolePermission.upsert({
        where: { role_permissionKey: { role, permissionKey } },
        update: {},
        create: { role, permissionKey, allowed: true },
      });
    }
  }
}

/**
 * Resolves effective permissions for a user by merging role defaults,
 * DB RolePermission overrides, explicit UserPermission grants/revocations,
 * and Super Admin privileges.
 */
export async function resolveUserPermissions(
  userId: string,
  role: UserRole,
  isSuperAdmin: boolean,
  canViewAllLeads: boolean,
): Promise<PermissionKey[]> {
  const effective = new Set<PermissionKey>(DEFAULT_ROLE_PERMISSIONS[role] ?? []);

  try {
    const [roleRows, userRows] = await Promise.all([
      prisma.rolePermission.findMany({ where: { role } }),
      prisma.userPermission.findMany({ where: { userId } }),
    ]);

    for (const row of roleRows) {
      const key = row.permissionKey as PermissionKey;
      if (row.allowed) effective.add(key);
      else effective.delete(key);
    }

    for (const row of userRows) {
      const key = row.permissionKey as PermissionKey;
      if (row.allowed) effective.add(key);
      else effective.delete(key);
    }
  } catch {
    // Fallback gracefully to static defaults if RBAC tables are not yet populated
  }

  if (canViewAllLeads && (role === UserRole.MANAGER || role === UserRole.ADMIN || role === UserRole.CEO)) {
    effective.add(PERMISSION_KEYS.LEAD_VIEW_ALL);
  }

  if (isSuperAdmin) {
    effective.add(PERMISSION_KEYS.SUPER_ADMIN);
    effective.add(PERMISSION_KEYS.SYSTEM_CONFIG);
  } else if (role !== UserRole.ADMIN) {
    // Never leak super-admin flag accidentally to non-admins unless explicitly granted via UserPermission
  }

  return Array.from(effective);
}

export function hasPermission(user: Pick<AuthUser, 'permissions' | 'isSuperAdmin'> | undefined, key: PermissionKey): boolean {
  if (!user) return false;
  if (user.isSuperAdmin) return true;
  return Array.isArray(user.permissions) && user.permissions.includes(key);
}

/**
 * Returns all subordinate user IDs managed by a manager across:
 * 1) `User.managerId = managerId`
 * 2) `Team` where `Team.managerId = managerId` -> `TeamMember`s
 * 3) `ReportingRelationship` where `supervisorId = managerId`
 * Always includes `managerId` itself.
 */
export async function getManagedTeamUserIds(managerId: string): Promise<string[]> {
  const [directUsers, managedTeams, reportingRows] = await Promise.all([
    prisma.user.findMany({
      where: { managerId },
      select: { id: true },
    }),
    prisma.team.findMany({
      where: { managerId, isActive: true },
      select: {
        members: { select: { userId: true } },
      },
    }),
    prisma.reportingRelationship.findMany({
      where: { supervisorId: managerId },
      select: { subordinateId: true },
    }),
  ]);

  const ids = new Set<string>([managerId]);
  for (const row of directUsers) ids.add(row.id);
  for (const team of managedTeams) {
    for (const member of team.members) ids.add(member.userId);
  }
  for (const rel of reportingRows) ids.add(rel.subordinateId);

  return Array.from(ids);
}

/**
 * Returns user IDs visible to the acting user:
 * - `null` means unrestricted company-wide visibility (CEO / ADMIN / LEAD_VIEW_ALL).
 * - For MANAGER without `LEAD_VIEW_ALL`, returns `[managerId, ...subordinates]`.
 * - For EMPLOYEE / SALESPERSON without `LEAD_VIEW_ALL`, returns `[user.id]`.
 */
export async function getAccessibleUserIdsForUser(user: AuthUser): Promise<string[] | null> {
  if (
    user.isSuperAdmin ||
    user.role === UserRole.CEO ||
    user.role === UserRole.ADMIN ||
    user.canViewAllLeads ||
    hasPermission(user, PERMISSION_KEYS.LEAD_VIEW_ALL)
  ) {
    return null;
  }

  if (user.role === UserRole.MANAGER) {
    return getManagedTeamUserIds(user.id);
  }

  return [user.id];
}

export function requirePermission(...requiredKeys: PermissionKey[]) {
  return (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    const granted = requiredKeys.some((key) => hasPermission(req.user, key));
    if (!granted) {
      return res.status(403).json({
        error: 'Insufficient permissions for this action',
        requiredPermissions: requiredKeys,
      });
    }
    return next();
  };
}

export function requireSuperAdmin(req: AuthRequest, res: Response, next: NextFunction) {
  if (!req.user) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  if (!req.user.isSuperAdmin && !hasPermission(req.user, PERMISSION_KEYS.SUPER_ADMIN)) {
    return res.status(403).json({ error: 'Super Admin permission required for this operation' });
  }
  return next();
}
