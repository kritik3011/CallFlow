import ExcelJS from 'exceljs';
import * as XLSX from 'xlsx';
import path from 'path';
import { DuplicateStrategy, ImportStatus, LeadStatus, Prisma } from '@prisma/client';
import { prisma } from '../db/prisma';
import { AppError } from '../middleware/errorHandler';
import { normalizeIndianPhone } from './phone.service';

export type AppLeadField = 'name' | 'phone' | 'email' | 'course' | 'source' | 'city' | 'notes';

export type ColumnMapping = Partial<Record<AppLeadField, string>>;

export interface ParsedSpreadsheet {
  headers: string[];
  rows: Record<string, string>[];
  suggestedMapping: ColumnMapping;
  fileType: string;
}

export interface PreviewRowResult {
  rowNumber: number;
  rawData: Record<string, string>;
  mapped: {
    name: string;
    rawPhone: string;
    normalizedPhone: string | null;
    displayPhone: string | null;
    email: string | null;
    course: string | null;
    source: string | null;
    city: string | null;
    notes: string | null;
  };
  status: 'VALID' | 'INVALID' | 'DUPLICATE_DB' | 'DUPLICATE_FILE';
  existingLeadId?: string;
  existingLeadName?: string;
  errors: string[];
}

export interface ImportPreviewSummary {
  totalRows: number;
  validRows: number;
  invalidRows: number;
  duplicateRows: number;
  rows: PreviewRowResult[];
  errors: Array<{ rowNumber: number; name: string; phone: string; reason: string; rawData: Record<string, string> }>;
}

const FIELD_HEADER_PATTERNS: Record<AppLeadField, string[]> = {
  name: ['name', 'customer name', 'first name', 'lead name', 'student name', 'full name', 'client name', 'contact name', 'candidate name'],
  phone: ['phone', 'phone number', 'mobile', 'mobile number', 'mobile no', 'phone no', 'contact', 'contact number', 'whatsapp', 'tel', 'cell'],
  email: ['email', 'e-mail', 'email address', 'mail', 'email id'],
  course: ['course', 'course interest', 'interested course', 'program', 'product', 'service', 'interest'],
  source: ['source', 'lead source', 'channel', 'campaign', 'medium', 'origin', 'referral'],
  city: ['city', 'location', 'town', 'district', 'area', 'state', 'address'],
  notes: ['notes', 'note', 'remarks', 'remark', 'comment', 'comments', 'detailed comment', 'description', 'details'],
};

function makeUniqueHeaders(rawHeaders: string[]): string[] {
  const counts = new Map<string, number>();
  return rawHeaders.map((h) => {
    const base = h.trim();
    const key = base.toLowerCase();
    const seen = counts.get(key) ?? 0;
    counts.set(key, seen + 1);
    return seen === 0 ? base : `${base} (${seen + 1})`;
  });
}

function normalizeHeader(h: string): string {
  return h.trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
}

export function detectColumnMapping(headers: string[]): ColumnMapping {
  const mapping: ColumnMapping = {};
  const usedHeaders = new Set<string>();

  for (const field of Object.keys(FIELD_HEADER_PATTERNS) as AppLeadField[]) {
    const patterns = FIELD_HEADER_PATTERNS[field];
    // Exact match first
    const exactMatch = headers.find((h) => !usedHeaders.has(h) && patterns.includes(normalizeHeader(h)));
    if (exactMatch) {
      mapping[field] = exactMatch;
      usedHeaders.add(exactMatch);
      continue;
    }
    // Partial contains match second
    const partialMatch = headers.find((h) => {
      if (usedHeaders.has(h)) return false;
      const norm = normalizeHeader(h);
      return patterns.some((p) => norm.includes(p) || p.includes(norm));
    });
    if (partialMatch) {
      mapping[field] = partialMatch;
      usedHeaders.add(partialMatch);
    }
  }

  return mapping;
}

function cellToString(val: unknown): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    if ('richText' in obj && Array.isArray(obj.richText)) {
      return obj.richText.map((part) => String((part as { text?: unknown }).text ?? '')).join('').trim();
    }
    if ('text' in obj) {
      return String(obj.text ?? '').trim();
    }
    if ('result' in obj) {
      return String(obj.result ?? '').trim();
    }
    if (val instanceof Date) {
      return val.toISOString();
    }
  }
  return String(val).trim();
}

export async function parseSpreadsheetBuffer(buffer: Buffer, originalName: string): Promise<ParsedSpreadsheet> {
  const ext = path.extname(originalName).toLowerCase();

  if (ext === '.xlsx') {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
    const worksheet = workbook.worksheets[0];
    if (!worksheet) {
      throw new AppError('The uploaded Excel workbook contains no sheets', 400, 'EMPTY_WORKBOOK');
    }

    const headerRow = worksheet.getRow(1);
    const rawHeaders: string[] = [];
    const colIndexes: number[] = [];

    headerRow.eachCell({ includeEmpty: false }, (cell, colNumber) => {
      const text = cellToString(cell.value);
      if (text) {
        rawHeaders.push(text);
        colIndexes.push(colNumber);
      }
    });

    const headers = makeUniqueHeaders(rawHeaders);

    if (headers.length === 0) {
      throw new AppError('Could not detect any header columns in row 1', 400, 'NO_HEADERS');
    }

    const rows: Record<string, string>[] = [];
    worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      if (rowNumber === 1) return;
      const record: Record<string, string> = {};
      let hasValue = false;
      colIndexes.forEach((colIdx, i) => {
        const headerName = headers[i];
        const value = cellToString(row.getCell(colIdx).value);
        if (value) hasValue = true;
        record[headerName] = value;
      });
      if (hasValue) {
        rows.push(record);
      }
    });

    return {
      headers,
      rows,
      suggestedMapping: detectColumnMapping(headers),
      fileType: 'xlsx',
    };
  }

  // .xls or .csv via SheetJS
  const wb = XLSX.read(buffer, { type: 'buffer', raw: false });
  const firstSheetName = wb.SheetNames[0];
  if (!firstSheetName) {
    throw new AppError('The uploaded file contains no readable sheets', 400, 'EMPTY_WORKBOOK');
  }
  const sheet = wb.Sheets[firstSheetName];
  const rawMatrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '' });

  if (rawMatrix.length === 0) {
    throw new AppError('The uploaded file is empty', 400, 'EMPTY_FILE');
  }

  const rawHeaderCells = (rawMatrix[0] as unknown[]).map((c) => cellToString(c));
  const headerIndexes: number[] = [];
  const nonEmptyRawHeaders: string[] = [];
  rawHeaderCells.forEach((h, idx) => {
    if (h) {
      nonEmptyRawHeaders.push(h);
      headerIndexes.push(idx);
    }
  });

  if (nonEmptyRawHeaders.length === 0) {
    throw new AppError('Could not detect column headers in row 1', 400, 'NO_HEADERS');
  }

  const headerRow = makeUniqueHeaders(nonEmptyRawHeaders);
  const rows: Record<string, string>[] = [];

  for (let rIdx = 1; rIdx < rawMatrix.length; rIdx++) {
    const rawRow = rawMatrix[rIdx] as unknown[];
    if (!Array.isArray(rawRow)) continue;
    const record: Record<string, string> = {};
    let hasValue = false;
    headerIndexes.forEach((colIdx, i) => {
      const value = cellToString(rawRow[colIdx]);
      if (value) hasValue = true;
      record[headerRow[i]] = value;
    });
    if (hasValue) {
      rows.push(record);
    }
  }

  return {
    headers: headerRow,
    rows,
    suggestedMapping: detectColumnMapping(headerRow),
    fileType: ext.replace('.', ''),
  };
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function evaluateImportRows(
  rows: Record<string, string>[],
  mapping: ColumnMapping,
  ownerUserId?: string | null
): Promise<ImportPreviewSummary> {
  if (!mapping.name || !mapping.phone) {
    throw new AppError('Column mapping must include both Name and Phone Number fields', 400, 'MAPPING_INCOMPLETE');
  }

  const phoneCandidates = new Set<string>();
  const intermediate = rows.map((rawData, idx) => {
    const rowNumber = idx + 2; // 1-indexed header at row 1
    const name = (mapping.name ? rawData[mapping.name] : '')?.trim() ?? '';
    const rawPhone = (mapping.phone ? rawData[mapping.phone] : '')?.trim() ?? '';
    const emailRaw = (mapping.email ? rawData[mapping.email] : '')?.trim() ?? '';
    const course = (mapping.course ? rawData[mapping.course] : '')?.trim() || null;
    const source = (mapping.source ? rawData[mapping.source] : '')?.trim() || null;
    const city = (mapping.city ? rawData[mapping.city] : '')?.trim() || null;
    const notes = (mapping.notes ? rawData[mapping.notes] : '')?.trim() || null;

    const errors: string[] = [];
    if (!name) {
      errors.push('Customer name is missing');
    }

    const phoneRes = normalizeIndianPhone(rawPhone);
    if (!phoneRes.isValid || !phoneRes.normalized) {
      errors.push(phoneRes.error || 'Invalid Indian mobile number');
    } else {
      phoneCandidates.add(phoneRes.normalized);
    }

    let email: string | null = null;
    if (emailRaw) {
      if (!EMAIL_REGEX.test(emailRaw)) {
        errors.push(`Invalid email format: ${emailRaw}`);
      } else {
        email = emailRaw.toLowerCase();
      }
    }

    return {
      rowNumber,
      rawData,
      mapped: {
        name,
        rawPhone,
        normalizedPhone: phoneRes.normalized,
        displayPhone: phoneRes.display,
        email,
        course,
        source,
        city,
        notes,
      },
      errors,
    };
  });

  // Lookup existing leads by normalizedPhone scoped to the target owner's personal sheet
  const phoneList = Array.from(phoneCandidates);
  const existingLeads: Array<{ id: string; name: string; normalizedPhone: string }> = [];
  const QUERY_CHUNK = 2000;
  for (let i = 0; i < phoneList.length; i += QUERY_CHUNK) {
    const chunk = phoneList.slice(i, i + QUERY_CHUNK);
    const found = await prisma.lead.findMany({
      where: {
        normalizedPhone: { in: chunk },
        ...(ownerUserId ? { assignedToId: ownerUserId } : {}),
      },
      select: { id: true, name: true, normalizedPhone: true },
      orderBy: { createdAt: 'asc' },
    });
    existingLeads.push(...found);
  }

  const dbPhoneMap = new Map<string, { id: string; name: string }>();
  for (const lead of existingLeads) {
    if (!dbPhoneMap.has(lead.normalizedPhone)) {
      dbPhoneMap.set(lead.normalizedPhone, { id: lead.id, name: lead.name });
    }
  }

  const seenInFile = new Set<string>();
  const evaluatedRows: PreviewRowResult[] = [];
  const errorEntries: ImportPreviewSummary['errors'] = [];

  let validRows = 0;
  let invalidRows = 0;
  let duplicateRows = 0;

  for (const item of intermediate) {
    if (item.errors.length > 0 || !item.mapped.normalizedPhone) {
      invalidRows++;
      evaluatedRows.push({
        ...item,
        status: 'INVALID',
      });
      errorEntries.push({
        rowNumber: item.rowNumber,
        name: item.mapped.name,
        phone: item.mapped.rawPhone,
        reason: item.errors.join('; '),
        rawData: item.rawData,
      });
      continue;
    }

    const normPhone = item.mapped.normalizedPhone;
    const existingDb = dbPhoneMap.get(normPhone);

    if (existingDb) {
      duplicateRows++;
      evaluatedRows.push({
        ...item,
        status: 'DUPLICATE_DB',
        existingLeadId: existingDb.id,
        existingLeadName: existingDb.name,
      });
      errorEntries.push({
        rowNumber: item.rowNumber,
        name: item.mapped.name,
        phone: item.mapped.rawPhone,
        reason: `Duplicate of existing CRM lead "${existingDb.name}" (${normPhone})`,
        rawData: item.rawData,
      });
      continue;
    }

    if (seenInFile.has(normPhone)) {
      duplicateRows++;
      evaluatedRows.push({
        ...item,
        status: 'DUPLICATE_FILE',
      });
      errorEntries.push({
        rowNumber: item.rowNumber,
        name: item.mapped.name,
        phone: item.mapped.rawPhone,
        reason: `Duplicate phone number within uploaded file (${normPhone})`,
        rawData: item.rawData,
      });
      continue;
    }

    seenInFile.add(normPhone);
    validRows++;
    evaluatedRows.push({
      ...item,
      status: 'VALID',
    });
  }

  return {
    totalRows: evaluatedRows.length,
    validRows,
    invalidRows,
    duplicateRows,
    rows: evaluatedRows,
    errors: errorEntries,
  };
}

export async function commitLeadImport(params: {
  fileName: string;
  fileSizeBytes: number;
  fileType: string;
  mapping: ColumnMapping;
  duplicateStrategy: DuplicateStrategy;
  assignToUserId?: string | null;
  importedById: string;
  rows: Record<string, string>[];
}) {
  const targetOwnerId = params.assignToUserId ?? params.importedById;
  const preview = await evaluateImportRows(params.rows, params.mapping, targetOwnerId);

  const BATCH_SIZE = 500;
  const compactErrors =
    preview.errors.length > 500
      ? preview.errors.map(({ rowNumber, name, phone, reason }) => ({ rowNumber, name, phone, reason }))
      : preview.errors;

  const result = await prisma.$transaction(
    async (tx) => {
      const defaultStage = await tx.pipelineStage.findFirst({
        where: { key: 'NEW_LEAD' },
        orderBy: { sortOrder: 'asc' },
      });

      // Collect and pre-create any missing Courses & LeadSources in bulk
      const wantedCourses = new Map<string, string>();
      const wantedSources = new Map<string, string>();
      for (const row of preview.rows) {
        if (row.status === 'INVALID') continue;
        if (row.mapped.course) {
          const cTrim = row.mapped.course.trim();
          if (cTrim && !wantedCourses.has(cTrim.toLowerCase())) {
            wantedCourses.set(cTrim.toLowerCase(), cTrim);
          }
        }
        if (row.mapped.source) {
          const sTrim = row.mapped.source.trim();
          if (sTrim && !wantedSources.has(sTrim.toLowerCase())) {
            wantedSources.set(sTrim.toLowerCase(), sTrim);
          }
        }
      }

      const courseCache = new Map<string, string>();
      const existingCourses = await tx.course.findMany({ select: { id: true, name: true } });
      for (const c of existingCourses) {
        courseCache.set(c.name.trim().toLowerCase(), c.id);
      }
      const missingCourses = Array.from(wantedCourses.entries())
        .filter(([key]) => !courseCache.has(key))
        .map(([, name]) => ({ name, isActive: true }));
      if (missingCourses.length > 0) {
        await tx.course.createMany({ data: missingCourses, skipDuplicates: true });
        const refreshedCourses = await tx.course.findMany({ select: { id: true, name: true } });
        for (const c of refreshedCourses) {
          courseCache.set(c.name.trim().toLowerCase(), c.id);
        }
      }

      const sourceCache = new Map<string, string>();
      const existingSources = await tx.leadSource.findMany({ select: { id: true, name: true } });
      for (const s of existingSources) {
        sourceCache.set(s.name.trim().toLowerCase(), s.id);
      }
      const missingSources = Array.from(wantedSources.entries())
        .filter(([key]) => !sourceCache.has(key))
        .map(([, name]) => ({ name, isActive: true }));
      if (missingSources.length > 0) {
        await tx.leadSource.createMany({ data: missingSources, skipDuplicates: true });
        const refreshedSources = await tx.leadSource.findMany({ select: { id: true, name: true } });
        for (const s of refreshedSources) {
          sourceCache.set(s.name.trim().toLowerCase(), s.id);
        }
      }

      const resolveCourseId = (name: string | null): string | null =>
        name ? (courseCache.get(name.trim().toLowerCase()) ?? null) : null;
      const resolveSourceId = (name: string | null): string | null =>
        name ? (sourceCache.get(name.trim().toLowerCase()) ?? null) : null;

      const importHistory = await tx.importHistory.create({
        data: {
          fileName: `${Date.now()}_${params.fileName}`,
          originalFileName: params.fileName,
          fileSizeBytes: params.fileSizeBytes,
          fileType: params.fileType,
          totalRows: preview.totalRows,
          validRows: preview.validRows,
          invalidRows: preview.invalidRows,
          duplicateRows: preview.duplicateRows,
          duplicateStrategy: params.duplicateStrategy,
          columnMappingJson: params.mapping as Prisma.InputJsonValue,
          errorsJson: compactErrors as Prisma.InputJsonValue,
          status: ImportStatus.COMPLETED,
          importedById: params.importedById,
        },
      });

      const validRowsToInsert: Prisma.LeadCreateManyInput[] = [];
      const duplicateRowsList: PreviewRowResult[] = [];
      let skippedRows = 0;

      for (const row of preview.rows) {
        if (row.status === 'INVALID') {
          skippedRows++;
          continue;
        }
        if (row.status === 'VALID') {
          validRowsToInsert.push({
            name: row.mapped.name,
            rawPhone: row.mapped.rawPhone,
            normalizedPhone: row.mapped.normalizedPhone!,
            email: row.mapped.email,
            city: row.mapped.city,
            notes: row.mapped.notes,
            status: LeadStatus.NEW,
            pipelineStageId: defaultStage?.id ?? null,
            courseId: resolveCourseId(row.mapped.course),
            sourceId: resolveSourceId(row.mapped.source),
            assignedToId: params.assignToUserId ?? params.importedById,
            createdById: params.importedById,
            importHistoryId: importHistory.id,
          });
        } else {
          duplicateRowsList.push(row);
        }
      }

      let insertedRows = 0;
      for (let i = 0; i < validRowsToInsert.length; i += BATCH_SIZE) {
        const chunk = validRowsToInsert.slice(i, i + BATCH_SIZE);
        const created = await tx.lead.createMany({ data: chunk });
        insertedRows += created.count;
      }

      let updatedRows = 0;
      let retainedRows = 0;

      if (duplicateRowsList.length > 0) {
        if (params.duplicateStrategy === DuplicateStrategy.SKIP) {
          skippedRows += duplicateRowsList.length;
        } else {
          // Resolve IDs of leads inserted in this batch if any intra-file duplicates need targetLeadId
          const insertedInThisRun = new Map<string, string>();
          if (duplicateRowsList.some((r) => !r.existingLeadId)) {
            const newlyInserted = await tx.lead.findMany({
              where: { importHistoryId: importHistory.id, isDuplicate: false },
              select: { id: true, normalizedPhone: true },
            });
            for (const l of newlyInserted) {
              insertedInThisRun.set(l.normalizedPhone, l.id);
            }
          }

          if (params.duplicateStrategy === DuplicateStrategy.UPDATE) {
            const retainFallback: Prisma.LeadCreateManyInput[] = [];
            for (const row of duplicateRowsList) {
              const normPhone = row.mapped.normalizedPhone!;
              const courseId = resolveCourseId(row.mapped.course);
              const sourceId = resolveSourceId(row.mapped.source);
              const targetLeadId = row.existingLeadId ?? insertedInThisRun.get(normPhone);

              if (targetLeadId) {
                await tx.lead.update({
                  where: { id: targetLeadId },
                  data: {
                    name: row.mapped.name || undefined,
                    email: row.mapped.email ?? undefined,
                    city: row.mapped.city ?? undefined,
                    notes: row.mapped.notes ?? undefined,
                    courseId: courseId ?? undefined,
                    sourceId: sourceId ?? undefined,
                    importHistoryId: importHistory.id,
                  },
                });
                updatedRows++;
              } else {
                retainFallback.push({
                  name: row.mapped.name,
                  rawPhone: row.mapped.rawPhone,
                  normalizedPhone: normPhone,
                  email: row.mapped.email,
                  city: row.mapped.city,
                  notes: row.mapped.notes,
                  status: LeadStatus.NEW,
                  isDuplicate: true,
                  duplicateOfId: null,
                  pipelineStageId: defaultStage?.id ?? null,
                  courseId,
                  sourceId,
                  assignedToId: params.assignToUserId ?? params.importedById,
                  createdById: params.importedById,
                  importHistoryId: importHistory.id,
                });
              }
            }
            for (let i = 0; i < retainFallback.length; i += BATCH_SIZE) {
              const chunk = retainFallback.slice(i, i + BATCH_SIZE);
              const created = await tx.lead.createMany({ data: chunk });
              retainedRows += created.count;
            }
          } else {
            // RETAIN: create all duplicate rows in batches explicitly marked as retained duplicates
            const retainRowsToInsert: Prisma.LeadCreateManyInput[] = duplicateRowsList.map((row) => {
              const normPhone = row.mapped.normalizedPhone!;
              const targetLeadId = row.existingLeadId ?? insertedInThisRun.get(normPhone);
              return {
                name: row.mapped.name,
                rawPhone: row.mapped.rawPhone,
                normalizedPhone: normPhone,
                email: row.mapped.email,
                city: row.mapped.city,
                notes: row.mapped.notes,
                status: LeadStatus.NEW,
                isDuplicate: true,
                duplicateOfId: targetLeadId ?? null,
                pipelineStageId: defaultStage?.id ?? null,
                courseId: resolveCourseId(row.mapped.course),
                sourceId: resolveSourceId(row.mapped.source),
                assignedToId: params.assignToUserId ?? params.importedById,
                createdById: params.importedById,
                importHistoryId: importHistory.id,
              };
            });
            for (let i = 0; i < retainRowsToInsert.length; i += BATCH_SIZE) {
              const chunk = retainRowsToInsert.slice(i, i + BATCH_SIZE);
              const created = await tx.lead.createMany({ data: chunk });
              retainedRows += created.count;
            }
          }
        }
      }

      const finalStatus =
        insertedRows === 0 && updatedRows === 0 && retainedRows === 0 && preview.invalidRows > 0
          ? ImportStatus.FAILED
          : preview.invalidRows > 0
            ? ImportStatus.PARTIAL
            : ImportStatus.COMPLETED;

      const updatedHistory = await tx.importHistory.update({
        where: { id: importHistory.id },
        data: {
          insertedRows,
          updatedRows,
          skippedRows,
          retainedRows,
          status: finalStatus,
        },
        include: {
          importedBy: { select: { id: true, name: true, email: true } },
        },
      });

      await tx.activityLog.create({
        data: {
          userId: params.importedById,
          actionType: 'LEAD_IMPORT',
          title: `Imported ${insertedRows + updatedRows + retainedRows} leads from ${params.fileName}`,
          description: `Inserted: ${insertedRows}, Updated: ${updatedRows}, Retained: ${retainedRows}, Skipped/Invalid: ${skippedRows}`,
          metadata: {
            importHistoryId: importHistory.id,
            totalRows: preview.totalRows,
            validRows: preview.validRows,
            invalidRows: preview.invalidRows,
            duplicateRows: preview.duplicateRows,
          },
        },
      });

      return updatedHistory;
    },
    { timeout: 120000, maxWait: 15000 }
  );

  return result;
}

export async function generateErrorReportWorkbook(
  errors: Array<{ rowNumber: number; name?: string; phone?: string; reason: string; rawData?: Record<string, string> }>
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Import Errors');

  sheet.columns = [
    { header: 'Row Number', key: 'rowNumber', width: 14 },
    { header: 'Name', key: 'name', width: 24 },
    { header: 'Phone', key: 'phone', width: 20 },
    { header: 'Issue / Reason', key: 'reason', width: 52 },
    { header: 'Raw Row Data', key: 'rawData', width: 60 },
  ];

  sheet.getRow(1).font = { bold: true };
  for (const err of errors) {
    sheet.addRow({
      rowNumber: err.rowNumber,
      name: err.name ?? '',
      phone: err.phone ?? '',
      reason: err.reason,
      rawData: err.rawData ? JSON.stringify(err.rawData) : '',
    });
  }

  const buf = await workbook.xlsx.writeBuffer();
  return Buffer.from(buf);
}
