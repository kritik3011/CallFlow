import { Router, Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import ExcelJS from 'exceljs';
import { DuplicateStrategy } from '@prisma/client';
import { getAccessibleUserIdsForUser } from '../services/rbac.service';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { uploadSpreadsheet } from '../middleware/upload';
import { AppError } from '../middleware/errorHandler';
import { prisma } from '../db/prisma';
import {
  ColumnMapping,
  commitLeadImport,
  evaluateImportRows,
  generateErrorReportWorkbook,
  parseSpreadsheetBuffer,
} from '../services/excel.service';

export const importsRouter = Router();

interface CachedUpload {
  id: string;
  userId: string;
  fileName: string;
  fileSizeBytes: number;
  fileType: string;
  headers: string[];
  rows: Record<string, string>[];
  createdAt: number;
}

const uploadCache = new Map<string, CachedUpload>();

// Evict stale temporary uploads older than 1 hour
setInterval(() => {
  const cutoff = Date.now() - 60 * 60 * 1000;
  for (const [key, item] of uploadCache.entries()) {
    if (item.createdAt < cutoff) {
      uploadCache.delete(key);
    }
  }
}, 10 * 60 * 1000).unref();

const mappingSchema = z.object({
  name: z.string().min(1),
  phone: z.string().min(1),
  email: z.string().optional(),
  course: z.string().optional(),
  source: z.string().optional(),
  city: z.string().optional(),
  notes: z.string().optional(),
});

const previewSchema = z.object({
  uploadId: z.string().optional(),
  rows: z.array(z.record(z.string())).optional(),
  mapping: mappingSchema,
  assignToUserId: z.string().uuid().nullable().optional(),
});

const commitSchema = z.object({
  uploadId: z.string().optional(),
  fileName: z.string().optional(),
  fileSizeBytes: z.number().optional(),
  fileType: z.string().optional(),
  rows: z.array(z.record(z.string())).optional(),
  mapping: mappingSchema,
  duplicateStrategy: z.nativeEnum(DuplicateStrategy).default(DuplicateStrategy.SKIP),
  assignToUserId: z.string().uuid().nullable().optional(),
});

importsRouter.use(requireAuth);

importsRouter.get('/sample-template', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Leads Template');
    sheet.columns = [
      { header: 'Customer Name', key: 'name', width: 24 },
      { header: 'Phone Number', key: 'phone', width: 18 },
      { header: 'Email', key: 'email', width: 26 },
      { header: 'Course Interest', key: 'course', width: 24 },
      { header: 'Lead Source', key: 'source', width: 18 },
      { header: 'City', key: 'city', width: 16 },
      { header: 'Notes', key: 'notes', width: 32 },
    ];
    sheet.getRow(1).font = { bold: true };
    sheet.addRow({
      name: 'Aarav Sharma',
      phone: '9876543210',
      email: 'aarav.sharma@example.com',
      course: 'Full Stack Web Development',
      source: 'Website',
      city: 'Bengaluru',
      notes: 'Requested evening batch details',
    });
    sheet.addRow({
      name: 'Priya Nair',
      phone: '+91 98201 11223',
      email: 'priya.nair@example.com',
      course: 'Data Science & AI',
      source: 'Instagram Ads',
      city: 'Mumbai',
      notes: 'Looking for weekend cohort',
    });

    const buf = Buffer.from(await workbook.xlsx.writeBuffer());
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="callflow-leads-template.xlsx"');
    res.send(buf);
  } catch (err) {
    next(err);
  }
});

importsRouter.post(
  '/parse',
  uploadSpreadsheet.single('file'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!req.file) {
        throw new AppError('Please attach an .xlsx, .xls, or .csv file', 400, 'FILE_REQUIRED');
      }

      const parsed = await parseSpreadsheetBuffer(req.file.buffer, req.file.originalname);
      if (parsed.rows.length === 0) {
        throw new AppError('No data rows found in the uploaded spreadsheet', 400, 'NO_DATA_ROWS');
      }

      const uploadId = crypto.randomUUID();
      uploadCache.set(uploadId, {
        id: uploadId,
        userId: req.user!.id,
        fileName: req.file.originalname,
        fileSizeBytes: req.file.size,
        fileType: parsed.fileType,
        headers: parsed.headers,
        rows: parsed.rows,
        createdAt: Date.now(),
      });

      res.json({
        success: true,
        data: {
          uploadId,
          fileName: req.file.originalname,
          fileSizeBytes: req.file.size,
          fileType: parsed.fileType,
          headers: parsed.headers,
          suggestedMapping: parsed.suggestedMapping,
          totalRows: parsed.rows.length,
          sampleRows: parsed.rows.slice(0, 5),
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

importsRouter.post('/preview', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = previewSchema.parse(req.body);
    let rows = body.rows;

    if (body.uploadId) {
      const cached = uploadCache.get(body.uploadId);
      if (!cached || cached.userId !== req.user!.id) {
        throw new AppError('Upload session expired. Please re-upload the file.', 404, 'UPLOAD_NOT_FOUND');
      }
      rows = cached.rows;
    }

    if (!rows || rows.length === 0) {
      throw new AppError('No rows available to preview', 400, 'NO_DATA_ROWS');
    }

    const accessibleIds = await getAccessibleUserIdsForUser(req.user!);
    const canAssignOther =
      accessibleIds === null || (body.assignToUserId ? accessibleIds.includes(body.assignToUserId) : false);
    const targetOwnerId = canAssignOther ? body.assignToUserId || req.user!.id : req.user!.id;

    const summary = await evaluateImportRows(rows, body.mapping as ColumnMapping, targetOwnerId);
    res.json({
      success: true,
      data: {
        totalRows: summary.totalRows,
        validRows: summary.validRows,
        invalidRows: summary.invalidRows,
        duplicateRows: summary.duplicateRows,
        previewRows: summary.rows.slice(0, 200),
        errors: summary.errors.slice(0, 500).map(({ rawData: _raw, ...rest }) => rest),
      },
    });
  } catch (err) {
    next(err);
  }
});

importsRouter.post('/error-report', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = previewSchema.parse(req.body);
    let rows = body.rows;

    if (body.uploadId) {
      const cached = uploadCache.get(body.uploadId);
      if (!cached || cached.userId !== req.user!.id) {
        throw new AppError('Upload session expired. Please re-upload the file.', 404, 'UPLOAD_NOT_FOUND');
      }
      rows = cached.rows;
    }

    if (!rows) {
      throw new AppError('No rows provided for error report', 400, 'NO_DATA_ROWS');
    }

    const accessibleIdsForErr = await getAccessibleUserIdsForUser(req.user!);
    const canAssignOther =
      accessibleIdsForErr === null || (body.assignToUserId ? accessibleIdsForErr.includes(body.assignToUserId) : false);
    const targetOwnerId = canAssignOther ? body.assignToUserId || req.user!.id : req.user!.id;

    const summary = await evaluateImportRows(rows, body.mapping as ColumnMapping, targetOwnerId);
    const buffer = await generateErrorReportWorkbook(summary.errors);

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename="lead-import-errors.xlsx"');
    res.send(buffer);
  } catch (err) {
    next(err);
  }
});

importsRouter.post('/commit', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = commitSchema.parse(req.body);

    let rows = body.rows;
    let fileName = body.fileName ?? 'manual-import.xlsx';
    let fileSizeBytes = body.fileSizeBytes ?? 0;
    let fileType = body.fileType ?? 'xlsx';

    if (body.uploadId) {
      const cached = uploadCache.get(body.uploadId);
      if (!cached || cached.userId !== req.user!.id) {
        throw new AppError('Upload session expired. Please re-upload the file.', 404, 'UPLOAD_NOT_FOUND');
      }
      rows = cached.rows;
      fileName = cached.fileName;
      fileSizeBytes = cached.fileSizeBytes;
      fileType = cached.fileType;
    }

    if (!rows || rows.length === 0) {
      throw new AppError('No rows to import', 400, 'NO_DATA_ROWS');
    }

    const accessibleIdsForCommit = await getAccessibleUserIdsForUser(req.user!);
    if (
      body.assignToUserId &&
      body.assignToUserId !== req.user!.id &&
      accessibleIdsForCommit !== null &&
      !accessibleIdsForCommit.includes(body.assignToUserId)
    ) {
      throw new AppError('You can only assign imported leads to your own sheet or team', 403, 'FORBIDDEN');
    }

    const history = await commitLeadImport({
      fileName,
      fileSizeBytes,
      fileType,
      mapping: body.mapping as ColumnMapping,
      duplicateStrategy: body.duplicateStrategy,
      assignToUserId: body.assignToUserId,
      importedById: req.user!.id,
      rows,
    });

    if (body.uploadId) {
      uploadCache.delete(body.uploadId);
    }

    res.status(201).json({ success: true, data: history });
  } catch (err) {
    next(err);
  }
});

importsRouter.get('/history', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const page = Math.max(1, Number(req.query.page || 1));
    const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize || 20)));
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';

    const accessibleIdsForHistory = await getAccessibleUserIdsForUser(req.user!);
    const where = {
      ...(accessibleIdsForHistory !== null ? { importedById: { in: accessibleIdsForHistory } } : {}),
      ...(search
        ? {
            originalFileName: {
              contains: search,
              mode: 'insensitive' as const,
            },
          }
        : {}),
    };

    const [items, total] = await Promise.all([
      prisma.importHistory.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          importedBy: { select: { id: true, name: true, email: true } },
        },
      }),
      prisma.importHistory.count({ where }),
    ]);

    res.json({
      success: true,
      data: {
        items,
        pagination: {
          page,
          pageSize,
          total,
          totalPages: Math.ceil(total / pageSize),
        },
      },
    });
  } catch (err) {
    next(err);
  }
});

importsRouter.get('/history/:id/error-report', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const record = await prisma.importHistory.findUnique({
      where: { id: String(req.params.id) },
    });

    if (!record) {
      throw new AppError('Import history record not found', 404, 'NOT_FOUND');
    }

    const accessibleIdsForErrReport = await getAccessibleUserIdsForUser(req.user!);
    if (
      accessibleIdsForErrReport !== null &&
      (!record.importedById || !accessibleIdsForErrReport.includes(record.importedById))
    ) {
      throw new AppError('Forbidden', 403, 'FORBIDDEN');
    }

    const errors = Array.isArray(record.errorsJson)
      ? (record.errorsJson as Array<{
          rowNumber: number;
          name?: string;
          phone?: string;
          reason: string;
          rawData?: Record<string, string>;
        }>)
      : [];

    const buffer = await generateErrorReportWorkbook(errors);
    const safeName = record.originalFileName.replace(/[^a-zA-Z0-9._-]/g, '_');

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="errors-${safeName}.xlsx"`);
    res.send(buffer);
  } catch (err) {
    next(err);
  }
});
