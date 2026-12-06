import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import ExcelJS from 'exceljs';
import { normalizeIndianPhone } from '../services/phone.service';
import { ensureDatabaseReady, stopEmbeddedDatabase } from '../db/embeddedPg';
import { prisma } from '../db/prisma';
import { ensureSeedData } from '../db/seed';
import { createApp } from '../index';

describe('Indian Mobile Number Validation', () => {
  it('accepts valid 10-digit, 0-prefixed, +91, and 91 formats', () => {
    expect(normalizeIndianPhone('9876543210')).toMatchObject({
      isValid: true,
      normalized: '+919876543210',
      tenDigit: '9876543210',
    });
    expect(normalizeIndianPhone('+91 98765-43210')).toMatchObject({
      isValid: true,
      normalized: '+919876543210',
    });
    expect(normalizeIndianPhone('08123456789')).toMatchObject({
      isValid: true,
      normalized: '+918123456789',
    });
    expect(normalizeIndianPhone('917012345678')).toMatchObject({
      isValid: true,
      normalized: '+917012345678',
    });
    expect(normalizeIndianPhone('6999999999.0')).toMatchObject({
      isValid: true,
      normalized: '+916999999999',
    });
  });

  it('rejects invalid prefixes and wrong lengths', () => {
    expect(normalizeIndianPhone('5876543210').isValid).toBe(false);
    expect(normalizeIndianPhone('12345').isValid).toBe(false);
    expect(normalizeIndianPhone('').isValid).toBe(false);
  });
});

describe('Milestone 1 API: Auth, PostgreSQL & Excel Import', () => {
  let app: ReturnType<typeof createApp>;
  let accessToken = '';
  let refreshToken = '';

  beforeAll(async () => {
    const { mode } = await ensureDatabaseReady();
    await prisma.$connect();
    await ensureSeedData(prisma);
    app = createApp(mode);
  });

  afterAll(async () => {
    await prisma.$disconnect();
    await stopEmbeddedDatabase();
  });

  it('logs in with seeded admin, refreshes token, and accesses /api/auth/me', async () => {
    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ email: 'admin@callflow.local', password: 'Admin@123' });

    expect(loginRes.status).toBe(200);
    expect(loginRes.body.success).toBe(true);
    accessToken = loginRes.body.data.accessToken;
    refreshToken = loginRes.body.data.refreshToken;
    expect(accessToken).toBeTruthy();

    const meRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${accessToken}`);
    expect(meRes.status).toBe(200);
    expect(meRes.body.data.email).toBe('admin@callflow.local');

    const refreshRes = await request(app)
      .post('/api/auth/refresh')
      .send({ refreshToken });
    expect(refreshRes.status).toBe(200);
    accessToken = refreshRes.body.data.accessToken;
    refreshToken = refreshRes.body.data.refreshToken;
  });

  it('parses .xlsx, previews valid/invalid/duplicate counts, downloads error report, commits & records history', async () => {
    const wb = new ExcelJS.Workbook();
    const sheet = wb.addWorksheet('Leads');
    sheet.addRow(['Customer Name', 'Mobile No', 'Email', 'Course Interest', 'Lead Source', 'City', 'Notes']);
    sheet.addRow(['Test Lead One', '9811122233', 'one@example.com', 'Data Science & AI', 'Website', 'Delhi', 'Hot lead']);
    sheet.addRow(['Test Lead Dupe', '+91 98111 22233', 'dupe@example.com', 'Data Science & AI', 'Website', 'Delhi', 'In-file dupe']);
    sheet.addRow(['Invalid Phone Lead', '12345', 'bad@example.com', 'Cloud & DevOps', 'Referral', 'Pune', 'Bad phone']);

    const buffer = Buffer.from(await wb.xlsx.writeBuffer());

    const parseRes = await request(app)
      .post('/api/imports/parse')
      .set('Authorization', `Bearer ${accessToken}`)
      .attach('file', buffer, 'test-leads.xlsx');

    expect(parseRes.status).toBe(200);
    const { uploadId, suggestedMapping } = parseRes.body.data;
    expect(suggestedMapping.name).toBe('Customer Name');
    expect(suggestedMapping.phone).toBe('Mobile No');

    const previewRes = await request(app)
      .post('/api/imports/preview')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ uploadId, mapping: suggestedMapping });

    expect(previewRes.status).toBe(200);
    expect(previewRes.body.data.totalRows).toBe(3);
    expect(previewRes.body.data.validRows).toBe(1);
    expect(previewRes.body.data.duplicateRows).toBe(1);
    expect(previewRes.body.data.invalidRows).toBe(1);

    const errReportRes = await request(app)
      .post('/api/imports/error-report')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ uploadId, mapping: suggestedMapping });
    expect(errReportRes.status).toBe(200);
    expect(errReportRes.headers['content-type']).toContain('spreadsheetml');

    const commitRes = await request(app)
      .post('/api/imports/commit')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        uploadId,
        mapping: suggestedMapping,
        duplicateStrategy: 'SKIP',
      });

    expect(commitRes.status).toBe(201);
    expect(commitRes.body.data.insertedRows).toBe(1);
    expect(commitRes.body.data.skippedRows).toBe(2);

    const historyRes = await request(app)
      .get('/api/imports/history')
      .set('Authorization', `Bearer ${accessToken}`);
    expect(historyRes.status).toBe(200);
    expect(historyRes.body.data.items.length).toBeGreaterThan(0);

    // Clean up test lead so repeated runs stay clean
    await prisma.lead.deleteMany({ where: { normalizedPhone: '+919811122233' } });
  });

  it('supports CSV import, UPDATE & RETAIN duplicate strategies, and revokes session on logout', async () => {
    const csvContent = [
      'Name,Phone,Email,Course,Source,City,Notes',
      'CSV Lead Alpha,9822233344,alpha@example.com,UI/UX Design,Google Ads,Mumbai,First import',
    ].join('\n');

    const parse1 = await request(app)
      .post('/api/imports/parse')
      .set('Authorization', `Bearer ${accessToken}`)
      .attach('file', Buffer.from(csvContent, 'utf-8'), 'leads.csv');
    expect(parse1.status).toBe(200);
    expect(parse1.body.data.fileType).toBe('csv');

    const commit1 = await request(app)
      .post('/api/imports/commit')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        uploadId: parse1.body.data.uploadId,
        mapping: parse1.body.data.suggestedMapping,
        duplicateStrategy: 'SKIP',
      });
    expect(commit1.status).toBe(201);
    expect(commit1.body.data.insertedRows).toBe(1);

    // Re-upload same phone with updated city using UPDATE strategy
    const csvUpdate = [
      'Name,Phone,City',
      'CSV Lead Alpha,9822233344,Pune',
    ].join('\n');
    const parse2 = await request(app)
      .post('/api/imports/parse')
      .set('Authorization', `Bearer ${accessToken}`)
      .attach('file', Buffer.from(csvUpdate, 'utf-8'), 'leads-update.csv');
    const commit2 = await request(app)
      .post('/api/imports/commit')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        uploadId: parse2.body.data.uploadId,
        mapping: parse2.body.data.suggestedMapping,
        duplicateStrategy: 'UPDATE',
      });
    expect(commit2.status).toBe(201);
    expect(commit2.body.data.updatedRows).toBe(1);

    // Re-upload same phone using RETAIN strategy
    const parse3 = await request(app)
      .post('/api/imports/parse')
      .set('Authorization', `Bearer ${accessToken}`)
      .attach('file', Buffer.from(csvUpdate, 'utf-8'), 'leads-retain.csv');
    const commit3 = await request(app)
      .post('/api/imports/commit')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        uploadId: parse3.body.data.uploadId,
        mapping: parse3.body.data.suggestedMapping,
        duplicateStrategy: 'RETAIN',
      });
    expect(commit3.status).toBe(201);
    expect(commit3.body.data.retainedRows).toBe(1);

    // Verify summary endpoint returns live counts
    const summaryRes = await request(app)
      .get('/api/leads/summary')
      .set('Authorization', `Bearer ${accessToken}`);
    expect(summaryRes.status).toBe(200);
    expect(summaryRes.body.data.totalLeads).toBeGreaterThanOrEqual(2);

    // Logout & confirm refresh token is revoked
    const logoutRes = await request(app)
      .post('/api/auth/logout')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ refreshToken });
    expect(logoutRes.status).toBe(200);

    const refreshAfterLogout = await request(app)
      .post('/api/auth/refresh')
      .send({ refreshToken });
    expect(refreshAfterLogout.status).toBe(401);

    await prisma.lead.deleteMany({ where: { normalizedPhone: '+919822233344' } });
  });

  it('handles large 2000-row CSV/XLSX with duplicate headers, multiline notes, invalid phones, and trailing empty column', async () => {
    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ email: 'admin@callflow.local', password: 'Admin@123' });
    expect(loginRes.status).toBe(200);
    const { accessToken, refreshToken } = loginRes.body.data;

    const lines = [
      'First Name,Mobile Number,Email,Assigned To,status,Status,Detailed comment,Column1,Column2,Column3,',
      'Edge Case Multi,9322019059/9702507106 Daughetr,bad-email,Kritik,Open,Callback,"DNP\n attempt2",,,,',
      'Empty Phone Lead,,student@example.com,Kritik,New,New,"Atharva College of Engineering\nBE CSE",,,,',
      'Twelve Digit Lead,918080606047,valid91@example.com,Kritik,New,Warm,"Valid 91 prefix",,,,',
      'Intra Dupe Lead,918080606047,dupe91@example.com,Kritik,New,Warm,"Same phone in file",,,,',
    ];

    for (let i = 0; i < 1996; i++) {
      const tenDigit = `9${String(100000000 + i).padStart(9, '0')}`;
      lines.push(
        `Bulk Lead ${i},${tenDigit},bulk${i}@example.com,Kritik,Open,FollowUp,"Line 1\nLine 2",,,,`
      );
    }

    const bigCsv = lines.join('\n');

    const parseRes = await request(app)
      .post('/api/imports/parse')
      .set('Authorization', `Bearer ${accessToken}`)
      .attach('file', Buffer.from(bigCsv, 'utf-8'), 'bulk-calling-sheet.csv');

    expect(parseRes.status).toBe(200);
    expect(parseRes.body.data.totalRows).toBe(2000);
    expect(parseRes.body.data.headers).toContain('First Name');
    expect(parseRes.body.data.headers).toContain('Status (2)');
    expect(parseRes.body.data.suggestedMapping.name).toBe('First Name');
    expect(parseRes.body.data.suggestedMapping.phone).toBe('Mobile Number');
    expect(parseRes.body.data.suggestedMapping.notes).toBe('Detailed comment');

    const previewRes = await request(app)
      .post('/api/imports/preview')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        uploadId: parseRes.body.data.uploadId,
        mapping: parseRes.body.data.suggestedMapping,
      });

    expect(previewRes.status).toBe(200);
    expect(previewRes.body.data.totalRows).toBe(2000);
    expect(previewRes.body.data.validRows).toBe(1997);
    expect(previewRes.body.data.invalidRows).toBe(2);
    expect(previewRes.body.data.duplicateRows).toBe(1);

    const errReportRes = await request(app)
      .post('/api/imports/error-report')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        uploadId: parseRes.body.data.uploadId,
        mapping: parseRes.body.data.suggestedMapping,
      });
    expect(errReportRes.status).toBe(200);
    expect(errReportRes.headers['content-type']).toContain('spreadsheetml');

    const commitRes = await request(app)
      .post('/api/imports/commit')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        uploadId: parseRes.body.data.uploadId,
        mapping: parseRes.body.data.suggestedMapping,
        duplicateStrategy: 'SKIP',
      });

    expect(commitRes.status).toBe(201);
    expect(commitRes.body.data.insertedRows).toBe(1997);
    expect(commitRes.body.data.skippedRows).toBe(3);

    const importHistoryId = commitRes.body.data.id as string;
    await prisma.lead.deleteMany({ where: { importHistoryId } });
    await prisma.importHistory.delete({ where: { id: importHistoryId } });

    await request(app)
      .post('/api/auth/logout')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ refreshToken });
  }, 60000);
});
