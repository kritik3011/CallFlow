import { Router, Request, Response, NextFunction } from 'express';
import fs from 'fs';
import path from 'path';
import { CallState, FollowUpStatus, LeadStatus, RecordingStatus, UserRole } from '@prisma/client';
import { env } from '../config/env';
import { prisma } from '../db/prisma';
import { requireAuth, requireRole } from '../middleware/auth';
import {
  getManagedTeamUserIds,
  hasPermission,
  isEmployeeRole,
  PERMISSION_CATALOG,
  PERMISSION_KEYS,
  requirePermission,
} from '../services/rbac.service';

export const panelsRouter = Router();
panelsRouter.use(requireAuth);

function isConnectedCall(call: { state: CallState; durationSeconds: number | null }): boolean {
  return (
    call.state === CallState.ANSWERED ||
    (call.state === CallState.COMPLETED && (call.durationSeconds ?? 0) > 0)
  );
}

function startOfToday(): Date {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

function startOfMonth(): Date {
  const d = new Date();
  d.setDate(1);
  d.setHours(0, 0, 0, 0);
  return d;
}

function parsePeriodDays(raw: unknown): number {
  const period = typeof raw === 'string' ? raw.toLowerCase() : 'monthly';
  if (period === 'daily') return 7;
  if (period === 'weekly') return 30;
  if (period === 'monthly') return 90;
  const num = Number(raw);
  if (Number.isFinite(num) && num >= 1 && num <= 365) return Math.round(num);
  return 30;
}

function computeLeadRevenue(lead: { status: LeadStatus; dealValue: any; course?: { fee: any } | null }): number {
  if (lead.status !== LeadStatus.CONVERTED) return 0;
  if (lead.dealValue !== null && lead.dealValue !== undefined) {
    const val = Number(lead.dealValue);
    return Number.isFinite(val) ? val : 0;
  }
  if (lead.course?.fee !== null && lead.course?.fee !== undefined) {
    const fee = Number(lead.course.fee);
    return Number.isFinite(fee) ? fee : 0;
  }
  return 0;
}

function scanStorageDirectory(dirPath: string): { fileCount: number; diskBytes: number } {
  let fileCount = 0;
  let diskBytes = 0;
  if (!dirPath || !fs.existsSync(dirPath)) {
    return { fileCount, diskBytes };
  }
  const stack = [dirPath];
  while (stack.length > 0) {
    const current = stack.pop()!;
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else if (entry.isFile()) {
        try {
          const stat = fs.statSync(fullPath);
          fileCount += 1;
          diskBytes += stat.size;
        } catch {
          // Ignore transient file access error
        }
      }
    }
  }
  return { fileCount, diskBytes };
}

function resolveRecordingsDir(): string {
  if (env.RECORDINGS_DIR && env.RECORDINGS_DIR.trim()) {
    return path.resolve(env.RECORDINGS_DIR.trim());
  }
  return path.resolve(process.cwd(), 'storage', 'recordings');
}

// ---------------------------------------------------------------------------
// 1. CEO Executive Panel
// ---------------------------------------------------------------------------
panelsRouter.get(
  '/ceo',
  requireRole(UserRole.CEO, UserRole.ADMIN),
  requirePermission(PERMISSION_KEYS.DASHBOARD_CEO, PERMISSION_KEYS.SUPER_ADMIN),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const days = parsePeriodDays(req.query.period ?? req.query.days);
      const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
      const todayStart = startOfToday();

      const [users, teams, leads, callLogs] = await Promise.all([
        prisma.user.findMany({
          select: {
            id: true,
            name: true,
            email: true,
            role: true,
            isActive: true,
            managerId: true,
            dailyCallTarget: true,
            monthlyConversionTarget: true,
            manager: { select: { id: true, name: true } },
          },
        }),
        prisma.team.findMany({
          where: { isActive: true },
          include: {
            manager: { select: { id: true, name: true, email: true } },
            members: { select: { userId: true } },
          },
          orderBy: { name: 'asc' },
        }),
        prisma.lead.findMany({
          select: {
            id: true,
            status: true,
            assignedToId: true,
            dealValue: true,
            createdAt: true,
            updatedAt: true,
            course: { select: { fee: true } },
          },
        }),
        prisma.callLog.findMany({
          where: { createdAt: { gte: since } },
          select: {
            id: true,
            userId: true,
            state: true,
            durationSeconds: true,
            startedAt: true,
            createdAt: true,
          },
        }),
      ]);

      const employees = users.filter((u) => isEmployeeRole(u.role));
      const activeEmployees = employees.filter((u) => u.isActive);
      const managers = users.filter((u) => u.role === UserRole.MANAGER);

      let interestedLeads = 0;
      let convertedLeads = 0;
      let revenueGenerated = 0;

      const userLeadCounts = new Map<string, { total: number; converted: number; interested: number; revenue: number }>();
      for (const lead of leads) {
        if (lead.status === LeadStatus.INTERESTED) interestedLeads += 1;
        if (lead.status === LeadStatus.CONVERTED) convertedLeads += 1;
        const rev = computeLeadRevenue(lead);
        revenueGenerated += rev;

        if (lead.assignedToId) {
          const stat = userLeadCounts.get(lead.assignedToId) ?? {
            total: 0,
            converted: 0,
            interested: 0,
            revenue: 0,
          };
          stat.total += 1;
          if (lead.status === LeadStatus.CONVERTED) stat.converted += 1;
          if (lead.status === LeadStatus.INTERESTED) stat.interested += 1;
          stat.revenue += rev;
          userLeadCounts.set(lead.assignedToId, stat);
        }
      }

      let callsToday = 0;
      let connectedCallsToday = 0;
      let totalCalls = callLogs.length;
      let connectedCalls = 0;
      let totalTalkTimeSeconds = 0;

      const userCallStats = new Map<
        string,
        { calls: number; connected: number; callsToday: number; talkTimeSeconds: number }
      >();
      const dailyMap = new Map<string, { label: string; calls: number; connected: number; talkTimeSeconds: number }>();

      for (const log of callLogs) {
        const ts = log.startedAt ?? log.createdAt;
        const isToday = ts >= todayStart;
        const isConnected = isConnectedCall(log);
        const dur = log.durationSeconds ?? 0;

        if (isToday) {
          callsToday += 1;
          if (isConnected) connectedCallsToday += 1;
        }
        if (isConnected) connectedCalls += 1;
        totalTalkTimeSeconds += dur;

        if (log.userId) {
          const s = userCallStats.get(log.userId) ?? {
            calls: 0,
            connected: 0,
            callsToday: 0,
            talkTimeSeconds: 0,
          };
          s.calls += 1;
          if (isConnected) s.connected += 1;
          if (isToday) s.callsToday += 1;
          s.talkTimeSeconds += dur;
          userCallStats.set(log.userId, s);
        }

        const dateKey = ts.toISOString().slice(0, 10);
        const dayEntry = dailyMap.get(dateKey) ?? { label: dateKey, calls: 0, connected: 0, talkTimeSeconds: 0 };
        dayEntry.calls += 1;
        if (isConnected) dayEntry.connected += 1;
        dayEntry.talkTimeSeconds += dur;
        dailyMap.set(dateKey, dayEntry);
      }

      const employeeLeaderboard = employees
        .map((emp) => {
          const lStat = userLeadCounts.get(emp.id) ?? { total: 0, converted: 0, interested: 0, revenue: 0 };
          const cStat = userCallStats.get(emp.id) ?? { calls: 0, connected: 0, callsToday: 0, talkTimeSeconds: 0 };
          const conversionRate = lStat.total > 0 ? Number(((lStat.converted / lStat.total) * 100).toFixed(1)) : 0;
          return {
            userId: emp.id,
            name: emp.name,
            email: emp.email,
            role: emp.role,
            isActive: emp.isActive,
            managerName: emp.manager?.name ?? 'Unassigned',
            totalLeads: lStat.total,
            interestedLeads: lStat.interested,
            convertedLeads: lStat.converted,
            conversionRate,
            revenueGenerated: Math.round(lStat.revenue * 100) / 100,
            callsToday: cStat.callsToday,
            totalCalls: cStat.calls,
            connectedCalls: cStat.connected,
            talkTimeSeconds: cStat.talkTimeSeconds,
            dailyCallTarget: emp.dailyCallTarget,
            monthlyConversionTarget: emp.monthlyConversionTarget,
          };
        })
        .sort((a, b) => b.convertedLeads - a.convertedLeads || b.connectedCalls - a.connectedCalls || b.totalCalls - a.totalCalls);

      const teamComparison = teams.map((team) => {
        const memberSet = new Set(team.members.map((m) => m.userId));
        let tLeads = 0;
        let tConverted = 0;
        let tRevenue = 0;
        let tCalls = 0;
        let tConnected = 0;
        let tTalk = 0;
        for (const uid of memberSet) {
          const ls = userLeadCounts.get(uid);
          if (ls) {
            tLeads += ls.total;
            tConverted += ls.converted;
            tRevenue += ls.revenue;
          }
          const cs = userCallStats.get(uid);
          if (cs) {
            tCalls += cs.calls;
            tConnected += cs.connected;
            tTalk += cs.talkTimeSeconds;
          }
        }
        return {
          teamId: team.id,
          teamName: team.name,
          managerName: team.manager?.name ?? 'Unassigned',
          memberCount: memberSet.size,
          totalLeads: tLeads,
          convertedLeads: tConverted,
          conversionRate: tLeads > 0 ? Number(((tConverted / tLeads) * 100).toFixed(1)) : 0,
          revenueGenerated: Math.round(tRevenue * 100) / 100,
          totalCalls: tCalls,
          connectedCalls: tConnected,
          talkTimeSeconds: tTalk,
          dailyCallTarget: team.dailyCallTarget,
        };
      });

      const dailySeries = Array.from(dailyMap.entries())
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([, v]) => v);

      const weeklyMap = new Map<string, { label: string; calls: number; connected: number; talkTimeSeconds: number }>();
      const monthlyMap = new Map<string, { label: string; calls: number; connected: number; talkTimeSeconds: number }>();
      for (const item of dailySeries) {
        const dt = new Date(item.label + 'T00:00:00Z');
        const weekStart = new Date(dt);
        weekStart.setUTCDate(dt.getUTCDate() - dt.getUTCDay());
        const wkKey = weekStart.toISOString().slice(0, 10);
        const w = weeklyMap.get(wkKey) ?? { label: wkKey, calls: 0, connected: 0, talkTimeSeconds: 0 };
        w.calls += item.calls;
        w.connected += item.connected;
        w.talkTimeSeconds += item.talkTimeSeconds;
        weeklyMap.set(wkKey, w);

        const moKey = item.label.slice(0, 7);
        const m = monthlyMap.get(moKey) ?? { label: moKey, calls: 0, connected: 0, talkTimeSeconds: 0 };
        m.calls += item.calls;
        m.connected += item.connected;
        m.talkTimeSeconds += item.talkTimeSeconds;
        monthlyMap.set(moKey, m);
      }

      const conversionRate =
        leads.length > 0 ? Number(((convertedLeads / leads.length) * 100).toFixed(1)) : 0;

      res.json({
        success: true,
        data: {
          periodDays: days,
          kpis: {
            totalEmployees: employees.length,
            activeEmployees: activeEmployees.length,
            totalManagers: managers.length,
            totalTeams: teams.length,
            totalLeads: leads.length,
            callsToday,
            connectedCallsToday,
            totalCalls,
            connectedCalls,
            totalTalkTimeSeconds,
            interestedLeads,
            convertedLeads,
            conversionRate,
            revenueGenerated: Math.round(revenueGenerated * 100) / 100,
          },
          teamComparison,
          employeeLeaderboard,
          trends: {
            daily: dailySeries.slice(-14),
            weekly: Array.from(weeklyMap.values()).slice(-12),
            monthly: Array.from(monthlyMap.values()).slice(-6),
          },
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

// ---------------------------------------------------------------------------
// 2. Admin Operations Panel
// ---------------------------------------------------------------------------
panelsRouter.get(
  '/admin',
  requireRole(UserRole.ADMIN),
  requirePermission(PERMISSION_KEYS.DASHBOARD_ADMIN, PERMISSION_KEYS.SUPER_ADMIN),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const [
        users,
        teamsCount,
        totalLeads,
        unassignedLeads,
        duplicatePhoneGroups,
        recentImports,
        recordingsAgg,
        recordingsByStatus,
        recentAuditLogs,
        recentLoginHistory,
        activeSessionsCount,
        appSettings,
      ] = await Promise.all([
        prisma.user.findMany({
          select: { id: true, role: true, isActive: true, isSuperAdmin: true },
        }),
        prisma.team.count({ where: { isActive: true } }),
        prisma.lead.count(),
        prisma.lead.count({ where: { assignedToId: null } }),
        prisma.lead.groupBy({
          by: ['normalizedPhone'],
          _count: { id: true },
          having: { id: { _count: { gt: 1 } } },
        }),
        prisma.importHistory.findMany({
          take: 8,
          orderBy: { createdAt: 'desc' },
          include: { importedBy: { select: { id: true, name: true, email: true } } },
        }),
        prisma.callRecording.aggregate({
          where: { deletedAt: null },
          _count: { id: true },
          _sum: { fileSize: true, duration: true },
        }),
        prisma.callRecording.groupBy({
          by: ['recordingStatus'],
          where: { deletedAt: null },
          _count: { id: true },
        }),
        prisma.auditLog.findMany({
          take: 25,
          orderBy: { createdAt: 'desc' },
          include: { actor: { select: { id: true, name: true, email: true, role: true } } },
        }),
        prisma.auditLog.findMany({
          where: { action: { in: ['LOGIN_SUCCESS', 'LOGIN_FAILED', 'LOGOUT'] } },
          take: 25,
          orderBy: { createdAt: 'desc' },
          include: { actor: { select: { id: true, name: true, email: true, role: true } } },
        }),
        prisma.userSession.count({
          where: { revokedAt: null, expiresAt: { gt: new Date() } },
        }),
        prisma.appSetting.findMany({
          select: { key: true, updatedAt: true },
        }),
      ]);

      const roleBreakdown = {
        CEO: 0,
        ADMIN: 0,
        MANAGER: 0,
        EMPLOYEE: 0,
        SALESPERSON: 0,
      };
      let activeUsers = 0;
      let superAdminCount = 0;
      for (const u of users) {
        roleBreakdown[u.role] = (roleBreakdown[u.role] || 0) + 1;
        if (u.isActive) activeUsers += 1;
        if (u.isSuperAdmin) superAdminCount += 1;
      }

      const recordingDir = resolveRecordingsDir();
      const diskStats = scanStorageDirectory(recordingDir);
      const statusCounts: Record<string, number> = {};
      for (const item of recordingsByStatus) {
        statusCounts[item.recordingStatus] = item._count.id;
      }

      res.json({
        success: true,
        data: {
          canManageSuperAdmin:
            req.user!.isSuperAdmin || hasPermission(req.user, PERMISSION_KEYS.SUPER_ADMIN),
          accounts: {
            totalUsers: users.length,
            activeUsers,
            superAdminCount,
            teamsCount,
            activeSessionsCount,
            roleBreakdown,
          },
          leads: {
            totalLeads,
            unassignedLeads,
            duplicateGroupsCount: duplicatePhoneGroups.length,
            recentImports,
          },
          storage: {
            recordingsCount: recordingsAgg._count.id ?? 0,
            totalRecordingBytes: Number(recordingsAgg._sum.fileSize ?? 0),
            totalRecordingDurationSec: recordingsAgg._sum.duration ?? 0,
            diskFilesCount: diskStats.fileCount,
            diskBytes: diskStats.diskBytes,
            recordingStatusCounts: statusCounts,
          },
          auditLogs: recentAuditLogs,
          loginHistory: recentLoginHistory,
          settingsKeys: appSettings,
          permissionCatalog: PERMISSION_CATALOG,
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

panelsRouter.get(
  '/admin/audit-logs',
  requirePermission(PERMISSION_KEYS.AUDIT_LOGS_VIEW, PERMISSION_KEYS.SUPER_ADMIN),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const limit = Math.min(200, Math.max(10, Number(req.query.limit) || 50));
      const action = typeof req.query.action === 'string' && req.query.action.trim() ? req.query.action.trim() : undefined;
      const resourceType =
        typeof req.query.resourceType === 'string' && req.query.resourceType.trim()
          ? req.query.resourceType.trim()
          : undefined;

      const logs = await prisma.auditLog.findMany({
        where: {
          ...(action ? { action } : {}),
          ...(resourceType ? { resourceType } : {}),
        },
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: { actor: { select: { id: true, name: true, email: true, role: true } } },
      });

      res.json({ success: true, data: logs });
    } catch (err) {
      next(err);
    }
  }
);

panelsRouter.get(
  '/admin/login-history',
  requirePermission(PERMISSION_KEYS.AUDIT_LOGS_VIEW, PERMISSION_KEYS.SUPER_ADMIN),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const limit = Math.min(200, Math.max(10, Number(req.query.limit) || 50));
      const logs = await prisma.auditLog.findMany({
        where: { action: { in: ['LOGIN_SUCCESS', 'LOGIN_FAILED', 'LOGOUT'] } },
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: { actor: { select: { id: true, name: true, email: true, role: true } } },
      });

      res.json({ success: true, data: logs });
    } catch (err) {
      next(err);
    }
  }
);

// ---------------------------------------------------------------------------
// 3. Manager Team Panel
// ---------------------------------------------------------------------------
panelsRouter.get(
  '/manager',
  requireRole(UserRole.MANAGER, UserRole.ADMIN, UserRole.CEO),
  requirePermission(PERMISSION_KEYS.DASHBOARD_MANAGER, PERMISSION_KEYS.DASHBOARD_ADMIN, PERMISSION_KEYS.DASHBOARD_CEO),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const user = req.user!;
      const todayStart = startOfToday();
      const monthStart = startOfMonth();
      const now = new Date();

      const hasCompanyScope =
        user.isSuperAdmin ||
        user.role === UserRole.ADMIN ||
        user.role === UserRole.CEO ||
        user.canViewAllLeads ||
        hasPermission(user, PERMISSION_KEYS.LEAD_VIEW_ALL);

      const managedUserIds = hasCompanyScope
        ? null
        : await getManagedTeamUserIds(user.id);

      const teams = await prisma.team.findMany({
        where: hasCompanyScope
          ? { isActive: true }
          : { isActive: true, managerId: user.id },
        include: {
          manager: { select: { id: true, name: true, email: true } },
          members: {
            include: {
              user: {
                select: {
                  id: true,
                  name: true,
                  email: true,
                  role: true,
                  isActive: true,
                  dailyCallTarget: true,
                  monthlyConversionTarget: true,
                },
              },
            },
          },
        },
        orderBy: { name: 'asc' },
      });

      const userFilter = managedUserIds
        ? { id: { in: managedUserIds }, isActive: true }
        : { isActive: true, role: { in: [UserRole.EMPLOYEE, UserRole.SALESPERSON, UserRole.MANAGER] } };

      const scopedUsers = await prisma.user.findMany({
        where: userFilter,
        select: {
          id: true,
          name: true,
          email: true,
          role: true,
          dailyCallTarget: true,
          monthlyConversionTarget: true,
        },
      });

      const scopedIds = scopedUsers.map((u) => u.id);

      const [leads, callLogsToday, callLogsMonth, followUps, recentRecordings] = await Promise.all([
        prisma.lead.findMany({
          where: managedUserIds
            ? { OR: [{ assignedToId: { in: scopedIds } }, { createdById: { in: scopedIds } }] }
            : {},
          select: {
            id: true,
            status: true,
            assignedToId: true,
            updatedAt: true,
            dealValue: true,
            course: { select: { fee: true } },
          },
        }),
        prisma.callLog.findMany({
          where: {
            ...(managedUserIds ? { userId: { in: scopedIds } } : {}),
            createdAt: { gte: todayStart },
          },
          select: { id: true, userId: true, state: true, durationSeconds: true },
        }),
        prisma.callLog.findMany({
          where: {
            ...(managedUserIds ? { userId: { in: scopedIds } } : {}),
            createdAt: { gte: monthStart },
          },
          select: { id: true, userId: true, state: true, durationSeconds: true },
        }),
        prisma.followUp.findMany({
          where: {
            status: { in: [FollowUpStatus.PENDING, FollowUpStatus.RESCHEDULED, FollowUpStatus.OVERDUE] },
            ...(managedUserIds ? { assignedToId: { in: scopedIds } } : {}),
          },
          take: 40,
          orderBy: { scheduledAt: 'asc' },
          include: {
            lead: { select: { id: true, name: true, normalizedPhone: true, status: true } },
            assignedTo: { select: { id: true, name: true } },
          },
        }),
        prisma.callRecording.findMany({
          where: {
            deletedAt: null,
            ...(managedUserIds
              ? {
                  OR: [
                    { salespersonId: { in: scopedIds } },
                    { lead: { assignedToId: { in: scopedIds } } },
                  ],
                }
              : {}),
          },
          take: 15,
          orderBy: { createdAt: 'desc' },
          select: {
            id: true,
            fileName: true,
            duration: true,
            recordingStatus: true,
            createdAt: true,
            lead: { select: { id: true, name: true, normalizedPhone: true } },
            salesperson: { select: { id: true, name: true } },
          },
        }),
      ]);

      const pendingFollowUps = followUps.filter((f) => f.scheduledAt >= now);
      const missedFollowUps = followUps.filter((f) => f.scheduledAt < now);

      const memberStats = scopedUsers.map((m) => {
        const memberLeads = leads.filter((l) => l.assignedToId === m.id);
        const converted = memberLeads.filter((l) => l.status === LeadStatus.CONVERTED).length;
        const todayCalls = callLogsToday.filter((c) => c.userId === m.id);
        const monthCalls = callLogsMonth.filter((c) => c.userId === m.id);
        const connectedToday = todayCalls.filter((c) => isConnectedCall(c)).length;
        const connectedMonth = monthCalls.filter((c) => isConnectedCall(c)).length;
        const talkTimeMonth = monthCalls.reduce((sum, c) => sum + (c.durationSeconds ?? 0), 0);
        const pendingFu = pendingFollowUps.filter((f) => f.assignedToId === m.id).length;
        const missedFu = missedFollowUps.filter((f) => f.assignedToId === m.id).length;
        const conversionRate = memberLeads.length > 0 ? Number(((converted / memberLeads.length) * 100).toFixed(1)) : 0;

        return {
          userId: m.id,
          name: m.name,
          email: m.email,
          role: m.role,
          assignedLeads: memberLeads.length,
          convertedLeads: converted,
          conversionRate,
          callsToday: todayCalls.length,
          connectedCallsToday: connectedToday,
          callsThisMonth: monthCalls.length,
          connectedCallsMonth: connectedMonth,
          talkTimeMonthSeconds: talkTimeMonth,
          dailyCallTarget: m.dailyCallTarget,
          monthlyConversionTarget: m.monthlyConversionTarget,
          dailyTargetPct: m.dailyCallTarget > 0 ? Math.min(100, Math.round((todayCalls.length / m.dailyCallTarget) * 100)) : 0,
          pendingFollowUps: pendingFu,
          missedFollowUps: missedFu,
        };
      });

      const leaderboard = [...memberStats].sort(
        (a, b) => b.convertedLeads - a.convertedLeads || b.connectedCallsMonth - a.connectedCallsMonth || b.callsToday - a.callsToday
      );

      const totalConverted = leads.filter((l) => l.status === LeadStatus.CONVERTED).length;
      const teamConnectedToday = callLogsToday.filter((c) => isConnectedCall(c)).length;
      const teamTalkToday = callLogsToday.reduce((sum, c) => sum + (c.durationSeconds ?? 0), 0);

      res.json({
        success: true,
        data: {
          hasCompanyScope,
          teams,
          summary: {
            teamMembersCount: scopedUsers.length,
            totalTeamLeads: leads.length,
            unassignedInScope: leads.filter((l) => !l.assignedToId).length,
            convertedLeads: totalConverted,
            conversionRate: leads.length > 0 ? Number(((totalConverted / leads.length) * 100).toFixed(1)) : 0,
            callsToday: callLogsToday.length,
            connectedCallsToday: teamConnectedToday,
            talkTimeTodaySeconds: teamTalkToday,
            pendingFollowUpsCount: pendingFollowUps.length,
            missedFollowUpsCount: missedFollowUps.length,
          },
          members: memberStats,
          leaderboard,
          pendingFollowUps: pendingFollowUps.slice(0, 15),
          missedFollowUps: missedFollowUps.slice(0, 15),
          recentRecordings,
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

// ---------------------------------------------------------------------------
// 4. Employee / Salesperson Personal Panel
// ---------------------------------------------------------------------------
panelsRouter.get(
  '/employee',
  requirePermission(PERMISSION_KEYS.DASHBOARD_EMPLOYEE, PERMISSION_KEYS.DASHBOARD_MANAGER, PERMISSION_KEYS.DASHBOARD_ADMIN, PERMISSION_KEYS.DASHBOARD_CEO),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const userId = req.user!.id;
      const todayStart = startOfToday();
      const monthStart = startOfMonth();
      const fourteenDaysAgo = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);
      const now = new Date();

      const [me, myLeads, myCallsRecent, myFollowUps, myRecordings] = await Promise.all([
        prisma.user.findUnique({
          where: { id: userId },
          select: {
            id: true,
            name: true,
            email: true,
            role: true,
            dailyCallTarget: true,
            monthlyConversionTarget: true,
            manager: { select: { id: true, name: true, email: true } },
            teamMemberships: {
              include: { team: { select: { id: true, name: true } } },
            },
          },
        }),
        prisma.lead.findMany({
          where: { OR: [{ assignedToId: userId }, { createdById: userId, assignedToId: null }] },
          select: {
            id: true,
            name: true,
            normalizedPhone: true,
            rawPhone: true,
            status: true,
            lastCallAt: true,
            nextFollowUpAt: true,
            updatedAt: true,
            course: { select: { id: true, name: true } },
            source: { select: { id: true, name: true } },
          },
          orderBy: { updatedAt: 'desc' },
        }),
        prisma.callLog.findMany({
          where: { userId, createdAt: { gte: fourteenDaysAgo } },
          orderBy: { createdAt: 'desc' },
          include: {
            lead: { select: { id: true, name: true, normalizedPhone: true, status: true } },
          },
        }),
        prisma.followUp.findMany({
          where: {
            assignedToId: userId,
            status: { in: [FollowUpStatus.PENDING, FollowUpStatus.RESCHEDULED, FollowUpStatus.OVERDUE] },
          },
          orderBy: { scheduledAt: 'asc' },
          take: 25,
          include: {
            lead: { select: { id: true, name: true, normalizedPhone: true, status: true } },
          },
        }),
        prisma.callRecording.findMany({
          where: {
            deletedAt: null,
            OR: [{ salespersonId: userId }, { lead: { assignedToId: userId } }],
          },
          take: 12,
          orderBy: { createdAt: 'desc' },
          select: {
            id: true,
            fileName: true,
            duration: true,
            recordingStatus: true,
            createdAt: true,
            lead: { select: { id: true, name: true, normalizedPhone: true } },
          },
        }),
      ]);

      const callsToday = myCallsRecent.filter((c) => (c.startedAt ?? c.createdAt) >= todayStart);
      const connectedToday = callsToday.filter((c) => isConnectedCall(c)).length;
      const connectedRecent = myCallsRecent.filter((c) => isConnectedCall(c)).length;
      const totalTalkTimeSeconds = myCallsRecent.reduce((sum, c) => sum + (c.durationSeconds ?? 0), 0);
      const talkTimeTodaySeconds = callsToday.reduce((sum, c) => sum + (c.durationSeconds ?? 0), 0);

      const newLeads = myLeads.filter((l) => l.status === LeadStatus.NEW).length;
      const interestedLeads = myLeads.filter((l) => l.status === LeadStatus.INTERESTED).length;
      const convertedLeads = myLeads.filter((l) => l.status === LeadStatus.CONVERTED).length;
      const conversionsThisMonth = myLeads.filter(
        (l) => l.status === LeadStatus.CONVERTED && l.updatedAt >= monthStart
      ).length;

      const dailyTarget = me?.dailyCallTarget ?? 50;
      const monthlyTarget = me?.monthlyConversionTarget ?? 10;

      const dailyTrendMap = new Map<string, { label: string; calls: number; connected: number }>();
      for (const call of myCallsRecent) {
        const key = (call.startedAt ?? call.createdAt).toISOString().slice(0, 10);
        const item = dailyTrendMap.get(key) ?? { label: key, calls: 0, connected: 0 };
        item.calls += 1;
        if (isConnectedCall(call)) item.connected += 1;
        dailyTrendMap.set(key, item);
      }

      const pendingFollowUps = myFollowUps.filter((f) => f.scheduledAt >= now);
      const overdueFollowUps = myFollowUps.filter((f) => f.scheduledAt < now);

      res.json({
        success: true,
        data: {
          profile: {
            id: me?.id ?? userId,
            name: me?.name ?? req.user!.name,
            email: me?.email ?? req.user!.email,
            role: me?.role ?? req.user!.role,
            manager: me?.manager ?? null,
            teams: (me?.teamMemberships ?? []).map((tm) => tm.team),
          },
          targets: {
            dailyCallTarget: dailyTarget,
            callsToday: callsToday.length,
            dailyTargetProgressPct: dailyTarget > 0 ? Math.min(100, Math.round((callsToday.length / dailyTarget) * 100)) : 0,
            monthlyConversionTarget: monthlyTarget,
            conversionsThisMonth,
            monthlyTargetProgressPct:
              monthlyTarget > 0 ? Math.min(100, Math.round((conversionsThisMonth / monthlyTarget) * 100)) : 0,
          },
          kpis: {
            myTotalLeads: myLeads.length,
            newLeads,
            interestedLeads,
            convertedLeads,
            conversionRate: myLeads.length > 0 ? Number(((convertedLeads / myLeads.length) * 100).toFixed(1)) : 0,
            callsToday: callsToday.length,
            connectedCallsToday: connectedToday,
            talkTimeTodaySeconds,
            callsLast14Days: myCallsRecent.length,
            connectedCallsLast14Days: connectedRecent,
            totalTalkTimeSeconds,
            avgCallDurationSeconds:
              connectedRecent > 0 ? Math.round(totalTalkTimeSeconds / connectedRecent) : 0,
            pendingFollowUps: pendingFollowUps.length,
            overdueFollowUps: overdueFollowUps.length,
          },
          recentLeads: myLeads.slice(0, 10),
          upcomingFollowUps: myFollowUps.slice(0, 10),
          recentCalls: myCallsRecent.slice(0, 12),
          recentRecordings: myRecordings,
          dailyPerformance: Array.from(dailyTrendMap.values()).sort((a, b) => a.label.localeCompare(b.label)),
        },
      });
    } catch (err) {
      next(err);
    }
  }
);
