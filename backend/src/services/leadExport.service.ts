import ExcelJS from 'exceljs';
import { Prisma } from '@prisma/client';
import { prisma } from '../db/prisma';

export function csvEscape(v: unknown): string {
  const str = String(v ?? '');
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function formatDateTime(date: Date | null | undefined): string {
  if (!date) return '';
  return date.toISOString().replace('T', ' ').slice(0, 19);
}

function styleHeaderRow(sheet: ExcelJS.Worksheet, headers: string[], widths: number[]): void {
  sheet.addRow(headers);
  const headerRow = sheet.getRow(1);
  headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  headerRow.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF4338CA' },
  };
  headerRow.alignment = { vertical: 'middle' };
  headerRow.height = 22;

  sheet.views = [{ state: 'frozen', ySplit: 1 }];
  sheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: 1, column: headers.length },
  };

  widths.forEach((width, index) => {
    sheet.getColumn(index + 1).width = width;
  });
}

export interface LeadExportResult {
  buffer: Buffer;
  contentType: string;
  filename: string;
  leadCount: number;
}

const LEAD_EXPORT_HEADERS = [
  'Sr. No.',
  'Name',
  'Phone No.',
  'Original Phone',
  'Email',
  'City',
  'Course',
  'Source',
  'Status',
  'Pipeline Stage',
  'Tags',
  'Assigned To',
  'Assigned Email',
  'Call Count',
  'Last Call At',
  'Last Call Direction',
  'Last Call State',
  'Last Call Duration (s)',
  'Last Outcome',
  'Last Call / Disposition Notes',
  'Next Follow-Up At',
  'Follow-Up Status',
  'Follow-Up Priority',
  'Follow-Up Notes',
  'Lead Notes',
  'Last Updated At',
  'Created At',
];

const LEAD_EXPORT_WIDTHS = [
  8, 24, 16, 16, 26, 16, 20, 18, 15, 18, 22, 20, 26, 12, 20, 16, 16, 18, 20, 34, 20, 16, 14, 32, 34, 20, 20,
];

/**
 * Generates an Excel (.xlsx) workbook or CSV containing complete updated lead records
 * alongside Call Updates and Follow-Ups sheets so original data can be reconciled after calling.
 */
export async function generateLeadsUpdatesExport(
  where: Prisma.LeadWhereInput,
  format: 'xlsx' | 'csv' = 'xlsx',
  orderBy: Prisma.LeadOrderByWithRelationInput = { updatedAt: 'desc' }
): Promise<LeadExportResult> {
  const leads = await prisma.lead.findMany({
    where,
    orderBy,
    take: 50000,
    include: {
      course: { select: { name: true } },
      source: { select: { name: true } },
      pipelineStage: { select: { name: true } },
      assignedTo: { select: { name: true, email: true } },
      tags: { include: { tag: { select: { name: true } } } },
      callLogs: {
        orderBy: { startedAt: 'desc' },
        take: 1,
        include: {
          disposition: { select: { outcome: true, notes: true } },
        },
      },
      followUps: {
        orderBy: [{ scheduledAt: 'desc' }, { createdAt: 'desc' }],
        take: 1,
        select: {
          scheduledAt: true,
          status: true,
          priority: true,
          notes: true,
        },
      },
    },
  });

  const leadRows: Array<Array<string | number>> = leads.map((lead, index) => {
    const latestCall = lead.callLogs[0];
    const latestFollowUp = lead.followUps[0];
    const tagNames = lead.tags.map((t) => t.tag.name).join(', ');
    const lastOutcome = lead.lastCallOutcome ?? latestCall?.disposition?.outcome ?? latestCall?.outcome ?? '';
    const lastCallNotes = latestCall?.disposition?.notes ?? latestCall?.notes ?? '';
    const nextFollowUp = lead.nextFollowUpAt ?? latestFollowUp?.scheduledAt ?? null;

    return [
      index + 1,
      lead.name,
      lead.normalizedPhone,
      lead.rawPhone,
      lead.email ?? '',
      lead.city ?? '',
      lead.course?.name ?? '',
      lead.source?.name ?? '',
      lead.status,
      lead.pipelineStage?.name ?? '',
      tagNames,
      lead.assignedTo?.name ?? '',
      lead.assignedTo?.email ?? '',
      lead.callCount,
      formatDateTime(lead.lastCallAt ?? latestCall?.startedAt),
      latestCall?.direction ?? '',
      latestCall?.state ?? '',
      latestCall?.durationSeconds ?? 0,
      lastOutcome,
      lastCallNotes,
      formatDateTime(nextFollowUp),
      latestFollowUp?.status ?? '',
      latestFollowUp?.priority ?? '',
      latestFollowUp?.notes ?? '',
      lead.notes ?? '',
      formatDateTime(lead.updatedAt),
      formatDateTime(lead.createdAt),
    ];
  });

  const dateStamp = new Date().toISOString().slice(0, 10);

  if (format === 'csv') {
    const csv = [
      LEAD_EXPORT_HEADERS.map(csvEscape).join(','),
      ...leadRows.map((row) => row.map(csvEscape).join(',')),
    ].join('\n');

    return {
      buffer: Buffer.from(csv, 'utf8'),
      contentType: 'text/csv; charset=utf-8',
      filename: `callflow-leads-updates-${dateStamp}.csv`,
      leadCount: leads.length,
    };
  }

  const [callLogs, followUps] = await Promise.all([
    prisma.callLog.findMany({
      where: { lead: where },
      orderBy: { startedAt: 'desc' },
      take: 50000,
      include: {
        lead: { select: { name: true, normalizedPhone: true } },
        user: { select: { name: true, email: true } },
        disposition: {
          select: {
            outcome: true,
            notes: true,
            previousLeadStatus: true,
            newLeadStatus: true,
          },
        },
      },
    }),
    prisma.followUp.findMany({
      where: { lead: where },
      orderBy: { scheduledAt: 'desc' },
      take: 50000,
      include: {
        lead: { select: { name: true, normalizedPhone: true, status: true } },
        assignedTo: { select: { name: true, email: true } },
      },
    }),
  ]);

  const wb = new ExcelJS.Workbook();
  wb.creator = 'CallFlow CRM';
  wb.created = new Date();

  const leadsSheet = wb.addWorksheet('Leads Updates');
  styleHeaderRow(leadsSheet, LEAD_EXPORT_HEADERS, LEAD_EXPORT_WIDTHS);
  for (const row of leadRows) {
    leadsSheet.addRow(row);
  }

  const callsHeaders = [
    'Call Date',
    'Lead Name',
    'Phone No.',
    'Direction',
    'State',
    'Duration (s)',
    'Outcome',
    'Disposition Notes',
    'Previous Status',
    'New Status',
    'Data Source',
    'Called By',
    'Called By Email',
    'Call Notes',
  ];
  const callsSheet = wb.addWorksheet('Call Updates');
  styleHeaderRow(callsSheet, callsHeaders, [20, 24, 16, 14, 14, 14, 20, 32, 16, 16, 18, 20, 26, 32]);
  for (const c of callLogs) {
    callsSheet.addRow([
      formatDateTime(c.startedAt),
      c.lead?.name ?? 'Unlinked',
      c.lead?.normalizedPhone ?? c.normalizedPhone,
      c.direction,
      c.state,
      c.durationSeconds,
      c.disposition?.outcome ?? c.outcome ?? '',
      c.disposition?.notes ?? '',
      c.disposition?.previousLeadStatus ?? '',
      c.disposition?.newLeadStatus ?? '',
      c.dataSource,
      c.user?.name ?? '',
      c.user?.email ?? '',
      c.notes ?? '',
    ]);
  }

  const followUpsHeaders = [
    'Lead Name',
    'Phone No.',
    'Current Lead Status',
    'Follow-Up Scheduled At',
    'Follow-Up Status',
    'Priority',
    'Assigned To',
    'Assigned Email',
    'Completed At',
    'Follow-Up Notes',
    'Created At',
  ];
  const followUpsSheet = wb.addWorksheet('Follow-Ups');
  styleHeaderRow(followUpsSheet, followUpsHeaders, [24, 16, 18, 22, 16, 14, 20, 26, 20, 34, 20]);
  for (const fu of followUps) {
    followUpsSheet.addRow([
      fu.lead?.name ?? '',
      fu.lead?.normalizedPhone ?? '',
      fu.lead?.status ?? '',
      formatDateTime(fu.scheduledAt),
      fu.status,
      fu.priority,
      fu.assignedTo?.name ?? '',
      fu.assignedTo?.email ?? '',
      formatDateTime(fu.completedAt),
      fu.notes ?? '',
      formatDateTime(fu.createdAt),
    ]);
  }

  const buffer = Buffer.from(await wb.xlsx.writeBuffer());
  return {
    buffer,
    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    filename: `callflow-leads-updates-${dateStamp}.xlsx`,
    leadCount: leads.length,
  };
}
