import { Router, Request, Response, NextFunction } from 'express';
import ExcelJS from 'exceljs';
import {
  CallDataSource,
  CallDirection,
  CallState,
  FollowUpStatus,
  LeadStatus,
  Prisma,
  UserRole,
} from '@prisma/client';
import { requireAuth } from '../middleware/auth';
import { prisma } from '../db/prisma';
import { csvEscape, generateLeadsUpdatesExport } from '../services/leadExport.service';
import { buildRecordingWhere, computeRecordingAnalytics } from '../services/recordings.service';
import { getAccessibleUserIdsForUser } from '../services/rbac.service';

export const analyticsRouter = Router();
analyticsRouter.use(requireAuth);

function parseDateRange(dateFromRaw?: unknown, dateToRaw?: unknown) {
  const dateFilter: Prisma.DateTimeFilter = {};
  if (typeof dateFromRaw === 'string' && dateFromRaw.trim()) {
    const d = new Date(dateFromRaw.trim());
    if (!Number.isNaN(d.getTime())) {
      d.setHours(0, 0, 0, 0);
      dateFilter.gte = d;
    }
  }
  if (typeof dateToRaw === 'string' && dateToRaw.trim()) {
    const d = new Date(dateToRaw.trim());
    if (!Number.isNaN(d.getTime())) {
      d.setHours(23, 59, 59, 999);
      dateFilter.lte = d;
    }
  }
  return dateFilter.gte || dateFilter.lte ? dateFilter : undefined;
}

function getIsoWeekKey(date: Date): string {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

function isAnsweredCall(call: { state: CallState; durationSeconds: number }): boolean {
  return call.state === CallState.ANSWERED || (call.state === CallState.COMPLETED && call.durationSeconds > 0);
}

analyticsRouter.get('/overview', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const accessibleIds = await getAccessibleUserIdsForUser(req.user!);
    const requestedUserId =
      typeof req.query.userId === 'string' && req.query.userId.trim()
        ? req.query.userId.trim()
        : undefined;

    const scopedUserIds: string[] | undefined =
      accessibleIds === null
        ? requestedUserId
          ? [requestedUserId]
          : undefined
        : requestedUserId && accessibleIds.includes(requestedUserId)
          ? [requestedUserId]
          : accessibleIds;

    const filterUserId = scopedUserIds && scopedUserIds.length === 1 ? scopedUserIds[0] : undefined;
    const dateRange = parseDateRange(req.query.dateFrom, req.query.dateTo);

    const callWhere: Prisma.CallLogWhereInput = {
      ...(scopedUserIds ? { userId: { in: scopedUserIds } } : {}),
      ...(dateRange ? { startedAt: dateRange } : {}),
    };

    const leadWhere: Prisma.LeadWhereInput = {
      ...(scopedUserIds ? { assignedToId: { in: scopedUserIds } } : {}),
      ...(dateRange ? { createdAt: dateRange } : {}),
    };

    const followUpWhere: Prisma.FollowUpWhereInput = {
      ...(scopedUserIds ? { assignedToId: { in: scopedUserIds } } : {}),
      status: FollowUpStatus.COMPLETED,
      ...(dateRange ? { completedAt: dateRange } : {}),
    };

    const recordingAnalyticsWhere = await buildRecordingWhere(
      req.user!,
      req.query as Record<string, unknown>
    );

    const [calls, leads, completedFollowUps, allUsers, recentCalls, recordingStats] = await Promise.all([
      prisma.callLog.findMany({
        where: callWhere,
        select: {
          id: true,
          userId: true,
          leadId: true,
          direction: true,
          state: true,
          dataSource: true,
          startedAt: true,
          durationSeconds: true,
          lead: {
            select: {
              id: true,
              course: { select: { name: true } },
              source: { select: { name: true } },
            },
          },
          user: { select: { id: true, name: true, email: true, role: true } },
        },
        orderBy: { startedAt: 'asc' },
      }),
      prisma.lead.findMany({
        where: leadWhere,
        select: {
          id: true,
          status: true,
          callCount: true,
          assignedToId: true,
          course: { select: { name: true } },
          source: { select: { name: true } },
        },
      }),
      prisma.followUp.findMany({
        where: followUpWhere,
        select: { id: true, assignedToId: true },
      }),
      prisma.user.findMany({
        where: accessibleIds === null ? undefined : { id: { in: accessibleIds } },
        select: { id: true, name: true, email: true, role: true, isActive: true },
        orderBy: [{ role: 'asc' }, { name: 'asc' }],
      }),
      prisma.callLog.findMany({
        where: callWhere,
        orderBy: { startedAt: 'desc' },
        take: 100,
        select: {
          id: true,
          phoneNumber: true,
          normalizedPhone: true,
          direction: true,
          state: true,
          dataSource: true,
          startedAt: true,
          durationSeconds: true,
          outcome: true,
          notes: true,
          lead: { select: { id: true, name: true } },
          user: { select: { id: true, name: true, email: true, role: true } },
        },
      }),
      computeRecordingAnalytics(recordingAnalyticsWhere),
    ]);

    const totalCalls = calls.length;
    let answeredCalls = 0;
    let missedCalls = 0;
    let incomingCalls = 0;
    let outgoingCalls = 0;
    let totalTalkTimeSeconds = 0;

    const dataSourceMap: Record<CallDataSource, { count: number; talkTimeSeconds: number }> = {
      ANDROID_CALL_LOG: { count: 0, talkTimeSeconds: 0 },
      TELEPHONY_CALLBACK: { count: 0, talkTimeSeconds: 0 },
      MANUAL: { count: 0, talkTimeSeconds: 0 },
    };

    const dailyMap = new Map<string, { date: string; total: number; answered: number; missed: number; talkTimeSeconds: number }>();
    const weeklyMap = new Map<string, { week: string; total: number; answered: number; talkTimeSeconds: number }>();
    const hourlyBuckets = Array.from({ length: 24 }, (_, h) => ({
      hour: `${String(h).padStart(2, '0')}:00`,
      calls: 0,
      answered: 0,
    }));

    const courseStatsMap = new Map<string, { courseName: string; totalCalls: number; answeredCalls: number; leadsCount: number; conversions: number }>();
    const sourceStatsMap = new Map<string, { sourceName: string; totalCalls: number; answeredCalls: number; leadsCount: number; conversions: number }>();
    const users = filterUserId ? allUsers.filter((u) => u.id === filterUserId) : allUsers;

    const userStatsMap = new Map<
      string,
      {
        userId: string;
        name: string;
        email: string;
        role: string;
        isActive: boolean;
        totalCalls: number;
        answeredCalls: number;
        missedCalls: number;
        incomingCalls: number;
        outgoingCalls: number;
        totalTalkTimeSeconds: number;
        contactedLeadIds: Set<string>;
        interestedLeads: number;
        followUpsCompleted: number;
        conversions: number;
      }
    >();

    for (const u of users) {
      userStatsMap.set(u.id, {
        userId: u.id,
        name: u.name,
        email: u.email,
        role: u.role,
        isActive: u.isActive,
        totalCalls: 0,
        answeredCalls: 0,
        missedCalls: 0,
        incomingCalls: 0,
        outgoingCalls: 0,
        totalTalkTimeSeconds: 0,
        contactedLeadIds: new Set<string>(),
        interestedLeads: 0,
        followUpsCompleted: 0,
        conversions: 0,
      });
    }

    for (const c of calls) {
      const answered = isAnsweredCall(c);
      if (answered) answeredCalls++;
      if (c.state === CallState.MISSED || c.state === CallState.REJECTED) missedCalls++;
      if (c.direction === CallDirection.INCOMING) incomingCalls++;
      else outgoingCalls++;
      totalTalkTimeSeconds += c.durationSeconds;

      dataSourceMap[c.dataSource].count++;
      dataSourceMap[c.dataSource].talkTimeSeconds += c.durationSeconds;

      const dayKey = c.startedAt.toISOString().slice(0, 10);
      const dayEntry = dailyMap.get(dayKey) ?? { date: dayKey, total: 0, answered: 0, missed: 0, talkTimeSeconds: 0 };
      dayEntry.total++;
      if (answered) dayEntry.answered++;
      if (c.state === CallState.MISSED || c.state === CallState.REJECTED) dayEntry.missed++;
      dayEntry.talkTimeSeconds += c.durationSeconds;
      dailyMap.set(dayKey, dayEntry);

      const weekKey = getIsoWeekKey(c.startedAt);
      const weekEntry = weeklyMap.get(weekKey) ?? { week: weekKey, total: 0, answered: 0, talkTimeSeconds: 0 };
      weekEntry.total++;
      if (answered) weekEntry.answered++;
      weekEntry.talkTimeSeconds += c.durationSeconds;
      weeklyMap.set(weekKey, weekEntry);

      const hr = c.startedAt.getHours();
      hourlyBuckets[hr].calls++;
      if (answered) hourlyBuckets[hr].answered++;

      const courseName = c.lead?.course?.name ?? 'Unspecified';
      const cEntry = courseStatsMap.get(courseName) ?? {
        courseName,
        totalCalls: 0,
        answeredCalls: 0,
        leadsCount: 0,
        conversions: 0,
      };
      cEntry.totalCalls++;
      if (answered) cEntry.answeredCalls++;
      courseStatsMap.set(courseName, cEntry);

      const sourceName = c.lead?.source?.name ?? 'Unspecified';
      const sEntry = sourceStatsMap.get(sourceName) ?? {
        sourceName,
        totalCalls: 0,
        answeredCalls: 0,
        leadsCount: 0,
        conversions: 0,
      };
      sEntry.totalCalls++;
      if (answered) sEntry.answeredCalls++;
      sourceStatsMap.set(sourceName, sEntry);

      if (c.userId) {
        const uStat = userStatsMap.get(c.userId);
        if (uStat) {
          uStat.totalCalls++;
          if (answered) uStat.answeredCalls++;
          if (c.state === CallState.MISSED || c.state === CallState.REJECTED) uStat.missedCalls++;
          if (c.direction === CallDirection.INCOMING) uStat.incomingCalls++;
          else uStat.outgoingCalls++;
          uStat.totalTalkTimeSeconds += c.durationSeconds;
          if (c.leadId) uStat.contactedLeadIds.add(c.leadId);
        }
      }
    }

    let leadsContacted = 0;
    let interestedLeads = 0;
    let conversions = 0;

    for (const l of leads) {
      if (l.callCount > 0) leadsContacted++;
      if (l.status === LeadStatus.INTERESTED) interestedLeads++;
      if (l.status === LeadStatus.CONVERTED) conversions++;

      const courseName = l.course?.name ?? 'Unspecified';
      const cEntry = courseStatsMap.get(courseName) ?? {
        courseName,
        totalCalls: 0,
        answeredCalls: 0,
        leadsCount: 0,
        conversions: 0,
      };
      cEntry.leadsCount++;
      if (l.status === LeadStatus.CONVERTED) cEntry.conversions++;
      courseStatsMap.set(courseName, cEntry);

      const sourceName = l.source?.name ?? 'Unspecified';
      const sEntry = sourceStatsMap.get(sourceName) ?? {
        sourceName,
        totalCalls: 0,
        answeredCalls: 0,
        leadsCount: 0,
        conversions: 0,
      };
      sEntry.leadsCount++;
      if (l.status === LeadStatus.CONVERTED) sEntry.conversions++;
      sourceStatsMap.set(sourceName, sEntry);

      if (l.assignedToId) {
        const uStat = userStatsMap.get(l.assignedToId);
        if (uStat) {
          if (l.callCount > 0) uStat.contactedLeadIds.add(l.id);
          if (l.status === LeadStatus.INTERESTED) uStat.interestedLeads++;
          if (l.status === LeadStatus.CONVERTED) uStat.conversions++;
        }
      }
    }

    for (const fu of completedFollowUps) {
      if (fu.assignedToId) {
        const uStat = userStatsMap.get(fu.assignedToId);
        if (uStat) uStat.followUpsCompleted++;
      }
    }

    const avgCallDurationSeconds = totalCalls > 0 ? Math.round(totalTalkTimeSeconds / totalCalls) : 0;
    const answerRatePercent = totalCalls > 0 ? Number(((answeredCalls / totalCalls) * 100).toFixed(1)) : 0;
    const conversionRatePercent =
      leads.length > 0 ? Number(((conversions / leads.length) * 100).toFixed(1)) : 0;

    const bySalesperson = Array.from(userStatsMap.values()).map((u) => {
      const contacted = u.contactedLeadIds.size;
      return {
        userId: u.userId,
        name: u.name,
        email: u.email,
        role: u.role,
        isActive: u.isActive,
        totalCalls: u.totalCalls,
        answeredCalls: u.answeredCalls,
        missedCalls: u.missedCalls,
        incomingCalls: u.incomingCalls,
        outgoingCalls: u.outgoingCalls,
        answerRatePercent: u.totalCalls > 0 ? Number(((u.answeredCalls / u.totalCalls) * 100).toFixed(1)) : 0,
        totalTalkTimeSeconds: u.totalTalkTimeSeconds,
        avgCallDurationSeconds: u.totalCalls > 0 ? Math.round(u.totalTalkTimeSeconds / u.totalCalls) : 0,
        leadsContacted: contacted,
        interestedLeads: u.interestedLeads,
        followUpsCompleted: u.followUpsCompleted,
        conversions: u.conversions,
        conversionRatePercent: contacted > 0 ? Number(((u.conversions / contacted) * 100).toFixed(1)) : 0,
      };
    });

    res.json({
      success: true,
      data: {
        summary: {
          totalCalls,
          answeredCalls,
          missedCalls,
          incomingCalls,
          outgoingCalls,
          totalTalkTimeSeconds,
          avgCallDurationSeconds,
          answerRatePercent,
          leadsContacted,
          interestedLeads,
          followUpsCompleted: completedFollowUps.length,
          conversions,
          conversionRatePercent,
        },
        dataSourceBreakdown: dataSourceMap,
        dailyActivity: Array.from(dailyMap.values()),
        weeklyActivity: Array.from(weeklyMap.values()),
        hourlyActivity: hourlyBuckets,
        allUsers,
        bySalesperson,
        recentCalls,
        byCourse: Array.from(courseStatsMap.values()).sort((a, b) => b.totalCalls - a.totalCalls),
        bySource: Array.from(sourceStatsMap.values()).sort((a, b) => b.totalCalls - a.totalCalls),
        recordingStats,
      },
    });
  } catch (err) {
    next(err);
  }
});

analyticsRouter.get('/export', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const type =
      req.query.type === 'leads'
        ? 'leads'
        : req.query.type === 'performance'
          ? 'performance'
          : 'calls';
    const format = req.query.format === 'csv' ? 'csv' : 'xlsx';
    const accessibleIds = await getAccessibleUserIdsForUser(req.user!);
    const requestedUserId =
      typeof req.query.userId === 'string' && req.query.userId.trim()
        ? req.query.userId.trim()
        : undefined;
    const scopedUserIds: string[] | undefined =
      accessibleIds === null
        ? requestedUserId
          ? [requestedUserId]
          : undefined
        : requestedUserId && accessibleIds.includes(requestedUserId)
          ? [requestedUserId]
          : accessibleIds;
    const dateRange = parseDateRange(req.query.dateFrom, req.query.dateTo);

    if (type === 'leads') {
      const leadWhere: Prisma.LeadWhereInput = {
        ...(scopedUserIds ? { assignedToId: { in: scopedUserIds } } : {}),
        ...(dateRange ? { createdAt: dateRange } : {}),
      };
      const result = await generateLeadsUpdatesExport(leadWhere, format);
      res.setHeader('Content-Type', result.contentType);
      res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
      res.send(result.buffer);
      return;
    }

    let headers: string[] = [];
    let rows: Array<Array<string | number>> = [];

    if (type === 'calls') {
      const calls = await prisma.callLog.findMany({
        where: {
          ...(scopedUserIds ? { userId: { in: scopedUserIds } } : {}),
          ...(dateRange ? { startedAt: dateRange } : {}),
        },
        orderBy: { startedAt: 'desc' },
        take: 10000,
        include: {
          lead: { select: { name: true } },
          user: { select: { name: true, email: true } },
          recording: { select: { recordingStatus: true, duration: true, deletedAt: true } },
        },
      });
      headers = [
        'Date',
        'Lead Name',
        'Phone',
        'Direction',
        'State',
        'Duration (s)',
        'Outcome',
        'Data Source',
        'Recording Status',
        'Recording Duration (s)',
        'Salesperson',
        'Salesperson Email',
        'Notes',
      ];
      rows = calls.map((c) => [
        c.startedAt.toISOString(),
        c.lead?.name ?? 'Unlinked',
        c.normalizedPhone,
        c.direction,
        c.state,
        c.durationSeconds,
        c.outcome ?? '',
        c.dataSource,
        c.recording && !c.recording.deletedAt ? c.recording.recordingStatus : 'NONE',
        c.recording && !c.recording.deletedAt ? c.recording.duration : 0,
        c.user?.name ?? '',
        c.user?.email ?? '',
        c.notes ?? '',
      ]);
    } else if (type === 'performance') {
      const users = await prisma.user.findMany({
        where: scopedUserIds ? { id: { in: scopedUserIds } } : undefined,
        select: { id: true, name: true, email: true, role: true },
        orderBy: { name: 'asc' },
      });
      const [calls, leads] = await Promise.all([
        prisma.callLog.findMany({
          where: {
            ...(scopedUserIds ? { userId: { in: scopedUserIds } } : {}),
            ...(dateRange ? { startedAt: dateRange } : {}),
          },
          select: { userId: true, state: true, durationSeconds: true, leadId: true },
        }),
        prisma.lead.findMany({
          where: {
            ...(scopedUserIds ? { assignedToId: { in: scopedUserIds } } : {}),
            ...(dateRange ? { createdAt: dateRange } : {}),
          },
          select: { assignedToId: true, status: true, callCount: true },
        }),
      ]);
      headers = ['User ID', 'Name', 'Email', 'Role', 'Total Calls', 'Answered Calls', 'Total Talk Time (s)', 'Avg Duration (s)', 'Assigned Leads', 'Conversions'];
      rows = users.map((u) => {
        const uCalls = calls.filter((c) => c.userId === u.id);
        const answered = uCalls.filter((c) => isAnsweredCall(c)).length;
        const talkSec = uCalls.reduce((acc, c) => acc + c.durationSeconds, 0);
        const uLeads = leads.filter((l) => l.assignedToId === u.id);
        const conv = uLeads.filter((l) => l.status === LeadStatus.CONVERTED).length;
        return [
          u.id,
          u.name,
          u.email,
          u.role,
          uCalls.length,
          answered,
          talkSec,
          uCalls.length > 0 ? Math.round(talkSec / uCalls.length) : 0,
          uLeads.length,
          conv,
        ];
      });
    }

    if (format === 'csv') {
      const csv = [headers.map(csvEscape).join(','), ...rows.map((r) => r.map(csvEscape).join(','))].join('\n');
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="callflow-${type}-report.csv"`);
      res.send(csv);
      return;
    }

    const wb = new ExcelJS.Workbook();
    const sheet = wb.addWorksheet(type === 'calls' ? 'Call History' : 'Salesperson Performance');
    sheet.addRow(headers);
    sheet.getRow(1).font = { bold: true };
    for (const r of rows) {
      sheet.addRow(r);
    }

    const recAnalytics = await computeRecordingAnalytics(
      await buildRecordingWhere(req.user!, req.query as Record<string, unknown>)
    );
    const recSheet = wb.addWorksheet('Recording Analytics');
    recSheet.addRow(['Salesperson', 'Email', 'Total Attempts', 'Recorded Calls', 'Failed', 'Success Rate (%)', 'Recording Duration (s)']);
    recSheet.getRow(1).font = { bold: true };
    for (const s of recAnalytics.bySalesperson) {
      recSheet.addRow([s.name, s.email, s.total, s.completed, s.failed, s.successRatePercent, s.durationSeconds]);
    }

    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="callflow-${type}-report.xlsx"`);
    res.send(buf);
  } catch (err) {
    next(err);
  }
});
