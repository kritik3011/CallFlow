import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import ExcelJS from 'exceljs';
import { ensureDatabaseReady, stopEmbeddedDatabase } from '../db/embeddedPg';
import { prisma } from '../db/prisma';
import { ensureSeedData } from '../db/seed';
import { createApp } from '../index';

describe('Milestone 5: Follow-ups, Analytics, Team RBAC, Pipeline Settings & Backup', () => {
  let app: ReturnType<typeof createApp>;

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

  it('covers follow-ups lifecycle, analytics + exports, team RBAC, custom pipeline stages, and backup/restore', async () => {
    const adminLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: 'admin@callflow.local', password: 'Admin@123' });
    expect(adminLogin.status).toBe(200);
    const adminToken = adminLogin.body.data.accessToken as string;

    // 1. Create a lead & tag
    const leadRes = await request(app)
      .post('/api/leads')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Milestone 5 Lead',
        phone: '9844455566',
        email: 'm5@example.com',
        courseName: 'Cloud & DevOps',
        sourceName: 'Website',
        city: 'Bengaluru',
      });
    expect(leadRes.status).toBe(201);
    const leadId = leadRes.body.data.id as string;

    const tagRes = await request(app)
      .post('/api/leads/tags')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'M5 Priority Tag' });
    expect(tagRes.status).toBe(201);

    const patchLead = await request(app)
      .patch(`/api/leads/${leadId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'CONTACTED', notes: 'Updated M5 note', tagIds: [tagRes.body.data.id] });
    expect(patchLead.status).toBe(200);
    expect(patchLead.body.data.status).toBe('CONTACTED');

    // 2. Follow-ups lifecycle
    const soonIso = new Date(Date.now() + 5 * 60 * 1000).toISOString();
    const createFu = await request(app)
      .post('/api/followups')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ leadId, scheduledAt: soonIso, priority: 'HIGH', notes: 'Call back in 5m' });
    expect(createFu.status).toBe(201);
    const fuId = createFu.body.data.id as string;

    const dueRes = await request(app)
      .get('/api/followups/due-reminders')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(dueRes.status).toBe(200);
    expect(dueRes.body.data.some((d: any) => d.id === fuId)).toBe(true);

    const fuList = await request(app)
      .get('/api/followups')
      .set('Authorization', `Bearer ${adminToken}`)
      .query({ bucket: 'today' });
    expect(fuList.status).toBe(200);
    expect(fuList.body.data.counts.today).toBeGreaterThanOrEqual(1);

    const completeFu = await request(app)
      .patch(`/api/followups/${fuId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'COMPLETED' });
    expect(completeFu.status).toBe(200);
    expect(completeFu.body.data.status).toBe('COMPLETED');

    // 3. Log a manual call & check Analytics + CSV/XLSX exports
    const manualCall = await request(app)
      .post('/api/calls/dispatch')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ leadId, mode: 'MANUAL' });
    expect(manualCall.status).toBe(201);
    const callId = manualCall.body.data.callLog.id as string;

    const dispRes = await request(app)
      .post(`/api/calls/${callId}/disposition`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ outcome: 'CONVERTED', notes: 'Enrolled', durationSeconds: 95 });
    expect(dispRes.status).toBe(200);
    expect(dispRes.body.data.lead.status).toBe('CONVERTED');

    const analyticsRes = await request(app)
      .get('/api/analytics/overview')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(analyticsRes.status).toBe(200);
    expect(analyticsRes.body.data.summary.totalCalls).toBeGreaterThanOrEqual(1);
    expect(analyticsRes.body.data.summary.conversions).toBeGreaterThanOrEqual(1);

    const csvExport = await request(app)
      .get('/api/analytics/export?type=calls&format=csv')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(csvExport.status).toBe(200);
    expect(csvExport.headers['content-type']).toContain('text/csv');

    const xlsxExport = await request(app)
      .get('/api/analytics/export?type=leads&format=xlsx')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(xlsxExport.status).toBe(200);
    expect(xlsxExport.headers['content-type']).toContain('spreadsheetml');

    const leadsCsvExport = await request(app)
      .get('/api/leads/export?format=csv')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(leadsCsvExport.status).toBe(200);
    expect(leadsCsvExport.headers['content-type']).toContain('text/csv');
    expect(leadsCsvExport.text).toContain('Milestone 5 Lead');
    expect(leadsCsvExport.text).toContain('CONVERTED');
    expect(leadsCsvExport.text).toContain('Call back in 5m');
    expect(leadsCsvExport.text).toContain('Enrolled');

    const leadsXlsxExport = await request(app)
      .get('/api/leads/export?format=xlsx')
      .set('Authorization', `Bearer ${adminToken}`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(leadsXlsxExport.status).toBe(200);
    expect(leadsXlsxExport.headers['content-disposition']).toContain('callflow-leads-updates-');

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(leadsXlsxExport.body);
    expect(wb.worksheets.map((w) => w.name)).toEqual(['Leads Updates', 'Call Updates', 'Follow-Ups']);
    expect(wb.getWorksheet('Leads Updates')?.getRow(2).values).toEqual(
      expect.arrayContaining(['Milestone 5 Lead', 'CONVERTED', 'Enrolled', 'Call back in 5m'])
    );

    // 4. Team RBAC
    const testSalesEmail = `sales_${Date.now()}@callflow.local`;
    const createSales = await request(app)
      .post('/api/team/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Sales Exec',
        email: testSalesEmail,
        password: 'Sales@123',
        role: 'SALESPERSON',
        canViewAllLeads: false,
      });
    expect(createSales.status).toBe(201);
    const salesUserId = createSales.body.data.id as string;

    const salesLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: testSalesEmail, password: 'Sales@123' });
    expect(salesLogin.status).toBe(200);
    const salesToken = salesLogin.body.data.accessToken as string;

    // Salesperson cannot create users
    const forbiddenUserCreate = await request(app)
      .post('/api/team/users')
      .set('Authorization', `Bearer ${salesToken}`)
      .send({ name: 'Blocked', email: 'blocked@callflow.local', password: 'Password123' });
    expect(forbiddenUserCreate.status).toBe(403);

    // Salesperson cannot access unassigned lead
    const forbiddenLead = await request(app)
      .get(`/api/leads/${leadId}`)
      .set('Authorization', `Bearer ${salesToken}`);
    expect(forbiddenLead.status).toBe(403);

    // Admin assigns lead -> salesperson can now read it
    const assignRes = await request(app)
      .post('/api/team/assign-leads')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ leadIds: [leadId], assignedToId: salesUserId });
    expect(assignRes.status).toBe(200);

    const allowedLead = await request(app)
      .get(`/api/leads/${leadId}`)
      .set('Authorization', `Bearer ${salesToken}`);
    expect(allowedLead.status).toBe(200);

    // 5. Pipeline stages, app settings & backup/restore
    const stageRes = await request(app)
      .post('/api/settings/pipeline-stages')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Demo Booked', color: '#8b5cf6' });
    expect(stageRes.status).toBe(201);
    const customStageId = stageRes.body.data.id as string;

    const systemStage = await prisma.pipelineStage.findFirst({ where: { isSystem: true } });
    expect(systemStage).toBeTruthy();
    const delSystemRes = await request(app)
      .delete(`/api/settings/pipeline-stages/${systemStage!.id}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(delSystemRes.status).toBe(400);

    const delCustomRes = await request(app)
      .delete(`/api/settings/pipeline-stages/${customStageId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(delCustomRes.status).toBe(200);

    const savePrefsRes = await request(app)
      .put('/api/settings/app')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ companyName: 'CallFlow Test Org', followUpReminderMinutes: 10 });
    expect(savePrefsRes.status).toBe(200);
    expect(savePrefsRes.body.data.companyName).toBe('CallFlow Test Org');

    const backupRes = await request(app)
      .get('/api/settings/backup')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(backupRes.status).toBe(200);
    const backupJson = JSON.parse(backupRes.text);
    expect(backupJson.app).toBe('CallFlowCRM');

    const restoreRes = await request(app)
      .post('/api/settings/restore')
      .set('Authorization', `Bearer ${adminToken}`)
      .send(backupJson);
    expect(restoreRes.status).toBe(200);

    // 6. Dashboard Reset (Salesperson blocked, Admin resets CALL_STATS keeping leads)
    const forbiddenReset = await request(app)
      .post('/api/settings/reset-dashboard')
      .set('Authorization', `Bearer ${salesToken}`)
      .send({ mode: 'CALL_STATS' });
    expect(forbiddenReset.status).toBe(403);

    const resetStatsRes = await request(app)
      .post('/api/settings/reset-dashboard')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ mode: 'CALL_STATS' });
    expect(resetStatsRes.status).toBe(200);

    const summaryAfterReset = await request(app)
      .get('/api/leads/summary')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(summaryAfterReset.status).toBe(200);
    expect(summaryAfterReset.body.data.callsCompletedToday).toBe(0);
    expect(summaryAfterReset.body.data.totalLeads).toBeGreaterThanOrEqual(1);

    // 7. Delete All Leads (Admin only: Salesperson & Manager blocked; Admin can delete specific employee's leads or all leads)
    const forbiddenDelAll = await request(app)
      .delete('/api/leads/all')
      .set('Authorization', `Bearer ${salesToken}`);
    expect(forbiddenDelAll.status).toBe(403);

    // Assign lead to salesperson, create another unassigned lead, delete only salesperson's leads first
    await prisma.lead.update({
      where: { id: leadId },
      data: { assignedToId: salesUserId },
    });
    const extraLeadRes = await request(app)
      .post('/api/leads')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Keep Unassigned Lead',
        phone: '9811122233',
        courseName: 'Data Science',
        sourceName: 'Referral',
      });
    expect(extraLeadRes.status).toBe(201);

    const delEmpRes = await request(app)
      .delete(`/api/leads/all?assignedToId=${salesUserId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(delEmpRes.status).toBe(200);
    expect(delEmpRes.body.data.deletedCount).toBe(1);
    expect(delEmpRes.body.data.scope).toBe('EMPLOYEE');

    const remainingSummary = await request(app)
      .get('/api/leads/summary')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(remainingSummary.status).toBe(200);
    expect(remainingSummary.body.data.totalLeads).toBeGreaterThanOrEqual(1);

    const delAllRes = await request(app)
      .delete('/api/leads/all')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(delAllRes.status).toBe(200);
    expect(delAllRes.body.data.deletedCount).toBeGreaterThanOrEqual(1);

    const summaryAfterDelAll = await request(app)
      .get('/api/leads/summary')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(summaryAfterDelAll.status).toBe(200);
    expect(summaryAfterDelAll.body.data.totalLeads).toBe(0);

    // 8. Per-ID Analytics overview & performance export for Admin
    const perIdAnalyticsRes = await request(app)
      .get(`/api/analytics/overview?userId=${salesUserId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(perIdAnalyticsRes.status).toBe(200);
    expect(Array.isArray(perIdAnalyticsRes.body.data.allUsers)).toBe(true);
    expect(perIdAnalyticsRes.body.data.allUsers.some((u: any) => u.id === salesUserId)).toBe(true);
    expect(Array.isArray(perIdAnalyticsRes.body.data.recentCalls)).toBe(true);

    const perfExportRes = await request(app)
      .get('/api/analytics/export?type=performance&format=csv')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(perfExportRes.status).toBe(200);
    expect(perfExportRes.headers['content-type']).toContain('text/csv');

    // 9. Admin Delete Team Member (Salesperson blocked, Admin cannot self-delete, Admin deletes member)
    const forbiddenDelUser = await request(app)
      .delete(`/api/team/users/${salesUserId}`)
      .set('Authorization', `Bearer ${salesToken}`);
    expect(forbiddenDelUser.status).toBe(403);

    const selfDelUser = await request(app)
      .delete(`/api/team/users/${adminLogin.body.data.user.id}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(selfDelUser.status).toBe(400);
    expect(selfDelUser.body.error.code).toBe('CANNOT_SELF_DELETE');

    const delUserRes = await request(app)
      .delete(`/api/team/users/${salesUserId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(delUserRes.status).toBe(200);
    expect(delUserRes.body.data.deletedUserId).toBe(salesUserId);

    // 10. Per-login individual data sheet & isolated imports (e.g. Kritik vs Jatin vs Admin)
    const tsSep = Date.now();
    const kritikRes = await request(app)
      .post('/api/team/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Kritik',
        email: `kritik_${tsSep}@callflow.local`,
        password: 'Password123',
        role: 'MANAGER',
        canViewAllLeads: true, // test isolate-all resets Manager back to separated sheet
      });
    expect(kritikRes.status).toBe(201);
    const kritikId = kritikRes.body.data.id as string;

    const jatinRes = await request(app)
      .post('/api/team/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Jatin',
        email: `jatin_${tsSep}@callflow.local`,
        password: 'Password123',
        role: 'SALESPERSON',
        canViewAllLeads: true, // even if true is passed, SALESPERSON must always remain isolated
      });
    expect(jatinRes.status).toBe(201);
    expect(jatinRes.body.data.canViewAllLeads).toBe(false);
    const jatinId = jatinRes.body.data.id as string;

    const isolateRes = await request(app)
      .post('/api/team/isolate-all')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(isolateRes.status).toBe(200);
    expect(isolateRes.body.data.updatedCount).toBeGreaterThanOrEqual(1);

    const kritikLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: `kritik_${tsSep}@callflow.local`, password: 'Password123' });
    const jatinLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: `jatin_${tsSep}@callflow.local`, password: 'Password123' });
    const kritikToken = kritikLogin.body.data.accessToken as string;
    const jatinToken = jatinLogin.body.data.accessToken as string;

    // Admin adds a lead, Kritik imports a sheet with phone 9899887766, Jatin imports his own sheet with the SAME phone
    const adminOnlyLead = await request(app)
      .post('/api/leads')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Admin Exclusive Lead', phone: '9877665544' });
    expect(adminOnlyLead.status).toBe(201);

    const sharedPhoneRow = { Name: 'Shared Phone Prospect', Phone: '9899887766' };
    const kritikImport = await request(app)
      .post('/api/imports/commit')
      .set('Authorization', `Bearer ${kritikToken}`)
      .send({
        fileName: 'kritik-sheet.xlsx',
        mapping: { name: 'Name', phone: 'Phone' },
        duplicateStrategy: 'SKIP',
        rows: [sharedPhoneRow, { Name: 'Kritik Only Lead', Phone: '9811002200' }],
      });
    expect(kritikImport.status).toBe(201);
    expect(kritikImport.body.data.insertedRows).toBe(2);

    const jatinPreview = await request(app)
      .post('/api/imports/preview')
      .set('Authorization', `Bearer ${jatinToken}`)
      .send({
        mapping: { name: 'Name', phone: 'Phone' },
        rows: [sharedPhoneRow, { Name: 'Jatin Only Lead', Phone: '9822003300' }],
      });
    expect(jatinPreview.status).toBe(200);
    expect(jatinPreview.body.data.validRows).toBe(2);
    expect(jatinPreview.body.data.duplicateRows).toBe(0);

    const jatinImport = await request(app)
      .post('/api/imports/commit')
      .set('Authorization', `Bearer ${jatinToken}`)
      .send({
        fileName: 'jatin-sheet.xlsx',
        mapping: { name: 'Name', phone: 'Phone' },
        duplicateStrategy: 'SKIP',
        rows: [sharedPhoneRow, { Name: 'Jatin Only Lead', Phone: '9822003300' }],
      });
    expect(jatinImport.status).toBe(201);
    expect(jatinImport.body.data.insertedRows).toBe(2);

    const jatinLeads = await request(app)
      .get('/api/leads')
      .set('Authorization', `Bearer ${jatinToken}`);
    expect(jatinLeads.status).toBe(200);
    const jatinNames = jatinLeads.body.data.items.map((l: any) => l.name);
    expect(jatinNames).toContain('Jatin Only Lead');
    expect(jatinNames).not.toContain('Kritik Only Lead');
    expect(jatinNames).not.toContain('Admin Exclusive Lead');

    const jatinHistory = await request(app)
      .get('/api/imports/history')
      .set('Authorization', `Bearer ${jatinToken}`);
    expect(jatinHistory.status).toBe(200);
    expect(jatinHistory.body.data.items.every((h: any) => h.importedById === jatinId)).toBe(true);

    const jatinCatalogs = await request(app)
      .get('/api/leads/catalogs')
      .set('Authorization', `Bearer ${jatinToken}`);
    expect(jatinCatalogs.status).toBe(200);
    expect(jatinCatalogs.body.data.users).toHaveLength(1);
    expect(jatinCatalogs.body.data.users[0].id).toBe(jatinId);

    const jatinTeam = await request(app)
      .get('/api/team/users')
      .set('Authorization', `Bearer ${jatinToken}`);
    expect(jatinTeam.status).toBe(200);
    expect(jatinTeam.body.data).toHaveLength(1);
    expect(jatinTeam.body.data[0].id).toBe(jatinId);

    const adminMineSummary = await request(app)
      .get('/api/leads/summary?scope=mine')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminMineSummary.status).toBe(200);
    expect(adminMineSummary.body.data.totalLeads).toBe(1);

    // Cleanup test users and leads
    await request(app).delete('/api/leads/all').set('Authorization', `Bearer ${adminToken}`);
    await request(app).delete(`/api/team/users/${kritikId}`).set('Authorization', `Bearer ${adminToken}`);
    await request(app).delete(`/api/team/users/${jatinId}`).set('Authorization', `Bearer ${adminToken}`);

    // Cleanup remaining test data (salesUserId already deleted via API)
    await prisma.tag.delete({ where: { id: tagRes.body.data.id } });
  }, 45000);
});
