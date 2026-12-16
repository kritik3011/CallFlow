import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'http';
import request from 'supertest';
import { ensureDatabaseReady, stopEmbeddedDatabase } from '../db/embeddedPg';
import { prisma } from '../db/prisma';
import { ensureSeedData } from '../db/seed';
import { createApp } from '../index';

describe('Enterprise Four-Panel RBAC, Hierarchy & Audit Logging', () => {
  let server: http.Server;
  let baseUrl = '';

  let superAdminToken = '';
  let standardAdminToken = '';
  let ceoToken = '';
  let managerAToken = '';
  let managerBToken = '';
  let employeeAToken = '';
  let employeeBToken = '';

  let managerAId = '';
  let managerBId = '';
  let employeeAId = '';
  let employeeBId = '';
  let teamAId = '';
  let teamBId = '';
  let leadAId = '';
  let leadBId = '';

  const createdUserIds: string[] = [];
  const createdTeamIds: string[] = [];
  const createdLeadIds: string[] = [];

  beforeAll(async () => {
    const { mode } = await ensureDatabaseReady();
    await prisma.$connect();
    await ensureSeedData(prisma);

    const app = createApp(mode);
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;

    const superLogin = await request(baseUrl)
      .post('/api/auth/login')
      .send({ email: 'admin@callflow.local', password: 'Admin@123' });
    expect(superLogin.status).toBe(200);
    expect(superLogin.body.data.user.isSuperAdmin).toBe(true);
    expect(superLogin.body.data.user.dashboardRoute).toBe('/admin/dashboard');
    superAdminToken = superLogin.body.data.accessToken;

    const seededCeoLogin = await request(baseUrl)
      .post('/api/auth/login')
      .send({ email: 'ceo@callflow.local', password: 'Ceo@1234' });
    expect(seededCeoLogin.status).toBe(200);
    expect(seededCeoLogin.body.data.user.role).toBe('CEO');
    expect(seededCeoLogin.body.data.user.dashboardRoute).toBe('/ceo/dashboard');

    const suffix = Date.now();

    // 1. Standard Admin (not Super Admin)
    const stdAdminRes = await request(baseUrl)
      .post('/api/team/users')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({
        name: 'Standard Admin',
        email: `std-admin-${suffix}@callflow.local`,
        password: 'Password@123',
        role: 'ADMIN',
        isSuperAdmin: false,
      });
    expect(stdAdminRes.status).toBe(201);
    createdUserIds.push(stdAdminRes.body.data.id);

    const stdLogin = await request(baseUrl)
      .post('/api/auth/login')
      .send({ email: stdAdminRes.body.data.email, password: 'Password@123' });
    expect(stdLogin.status).toBe(200);
    expect(stdLogin.body.data.user.isSuperAdmin).toBe(false);
    expect(stdLogin.body.data.user.dashboardRoute).toBe('/admin/dashboard');
    standardAdminToken = stdLogin.body.data.accessToken;

    // 2. CEO created by Super Admin
    const ceoRes = await request(baseUrl)
      .post('/api/team/users')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({
        name: 'Executive CEO',
        email: `ceo-${suffix}@callflow.local`,
        password: 'Password@123',
        role: 'CEO',
      });
    expect(ceoRes.status).toBe(201);
    createdUserIds.push(ceoRes.body.data.id);

    const ceoLogin = await request(baseUrl)
      .post('/api/auth/login')
      .send({ email: ceoRes.body.data.email, password: 'Password@123' });
    expect(ceoLogin.status).toBe(200);
    expect(ceoLogin.body.data.user.dashboardRoute).toBe('/ceo/dashboard');
    ceoToken = ceoLogin.body.data.accessToken;

    // 3. Manager A & Manager B
    const mgrARes = await request(baseUrl)
      .post('/api/team/users')
      .set('Authorization', `Bearer ${standardAdminToken}`)
      .send({
        name: 'Manager Alpha',
        email: `mgr-a-${suffix}@callflow.local`,
        password: 'Password@123',
        role: 'MANAGER',
        canViewAllLeads: false,
      });
    expect(mgrARes.status).toBe(201);
    managerAId = mgrARes.body.data.id;
    createdUserIds.push(managerAId);

    const mgrBRes = await request(baseUrl)
      .post('/api/team/users')
      .set('Authorization', `Bearer ${standardAdminToken}`)
      .send({
        name: 'Manager Beta',
        email: `mgr-b-${suffix}@callflow.local`,
        password: 'Password@123',
        role: 'MANAGER',
        canViewAllLeads: false,
      });
    expect(mgrBRes.status).toBe(201);
    managerBId = mgrBRes.body.data.id;
    createdUserIds.push(managerBId);

    managerAToken = (
      await request(baseUrl)
        .post('/api/auth/login')
        .send({ email: mgrARes.body.data.email, password: 'Password@123' })
    ).body.data.accessToken;
    managerBToken = (
      await request(baseUrl)
        .post('/api/auth/login')
        .send({ email: mgrBRes.body.data.email, password: 'Password@123' })
    ).body.data.accessToken;

    // 4. Employee A & Employee B assigned to respective managers
    const empARes = await request(baseUrl)
      .post('/api/team/users')
      .set('Authorization', `Bearer ${standardAdminToken}`)
      .send({
        name: 'Employee Alpha',
        email: `emp-a-${suffix}@callflow.local`,
        password: 'Password@123',
        role: 'EMPLOYEE',
        managerId: managerAId,
        dailyCallTarget: 60,
      });
    expect(empARes.status).toBe(201);
    employeeAId = empARes.body.data.id;
    createdUserIds.push(employeeAId);

    const empBRes = await request(baseUrl)
      .post('/api/team/users')
      .set('Authorization', `Bearer ${standardAdminToken}`)
      .send({
        name: 'Employee Beta',
        email: `emp-b-${suffix}@callflow.local`,
        password: 'Password@123',
        role: 'EMPLOYEE',
        managerId: managerBId,
      });
    expect(empBRes.status).toBe(201);
    employeeBId = empBRes.body.data.id;
    createdUserIds.push(employeeBId);

    const empALogin = await request(baseUrl)
      .post('/api/auth/login')
      .send({ email: empARes.body.data.email, password: 'Password@123' });
    expect(empALogin.status).toBe(200);
    expect(empALogin.body.data.user.dashboardRoute).toBe('/employee/dashboard');
    employeeAToken = empALogin.body.data.accessToken;

    employeeBToken = (
      await request(baseUrl)
        .post('/api/auth/login')
        .send({ email: empBRes.body.data.email, password: 'Password@123' })
    ).body.data.accessToken;

    // 5. Create Teams A & B
    const tA = await request(baseUrl)
      .post('/api/teams')
      .set('Authorization', `Bearer ${standardAdminToken}`)
      .send({
        name: `Alpha Squad ${suffix}`,
        managerId: managerAId,
        memberIds: [employeeAId],
      });
    expect(tA.status).toBe(201);
    teamAId = tA.body.data.id;
    createdTeamIds.push(teamAId);

    const tB = await request(baseUrl)
      .post('/api/teams')
      .set('Authorization', `Bearer ${standardAdminToken}`)
      .send({
        name: `Beta Squad ${suffix}`,
        managerId: managerBId,
        memberIds: [employeeBId],
      });
    expect(tB.status).toBe(201);
    teamBId = tB.body.data.id;
    createdTeamIds.push(teamBId);

    // 6. Create Lead A (for Employee A, marked CONVERTED with revenue) and Lead B (for Employee B)
    const leadA = await request(baseUrl)
      .post('/api/leads')
      .set('Authorization', `Bearer ${employeeAToken}`)
      .send({
        name: 'Alpha Prospect',
        phone: `98765${String(suffix).slice(-5)}`,
        courseName: 'Data Science & AI',
      });
    expect(leadA.status).toBe(201);
    leadAId = leadA.body.data.id;
    createdLeadIds.push(leadAId);

    await prisma.lead.update({
      where: { id: leadAId },
      data: { status: 'CONVERTED', dealValue: 45000 },
    });

    const leadB = await request(baseUrl)
      .post('/api/leads')
      .set('Authorization', `Bearer ${employeeBToken}`)
      .send({
        name: 'Beta Prospect',
        phone: `98123${String(suffix).slice(-5)}`,
      });
    expect(leadB.status).toBe(201);
    leadBId = leadB.body.data.id;
    createdLeadIds.push(leadBId);
  }, 30000);

  afterAll(async () => {
    try {
      if (createdLeadIds.length > 0) {
        await prisma.lead.deleteMany({ where: { id: { in: createdLeadIds } } });
      }
      if (createdTeamIds.length > 0) {
        await prisma.team.deleteMany({ where: { id: { in: createdTeamIds } } });
      }
      if (createdUserIds.length > 0) {
        await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
      }
      await prisma.$disconnect();
    } finally {
      if (server) {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
      await stopEmbeddedDatabase();
    }
  });

  it('enforces Super Admin separation from regular Admin accounts', async () => {
    // Standard Admin CANNOT create CEO, elevate Super Admin, download backup, or run FULL_CRM reset
    const ceoAttempt = await request(baseUrl)
      .post('/api/team/users')
      .set('Authorization', `Bearer ${standardAdminToken}`)
      .send({
        name: 'Unauthorized CEO',
        email: `bad-ceo-${Date.now()}@callflow.local`,
        password: 'Password@123',
        role: 'CEO',
      });
    expect(ceoAttempt.status).toBe(403);

    const backupDenied = await request(baseUrl)
      .get('/api/settings/backup')
      .set('Authorization', `Bearer ${standardAdminToken}`);
    expect(backupDenied.status).toBe(403);

    const policyDenied = await request(baseUrl)
      .put('/api/settings/recording-policy')
      .set('Authorization', `Bearer ${standardAdminToken}`)
      .send({ retentionDays: 60 });
    expect(policyDenied.status).toBe(403);

    const fullResetDenied = await request(baseUrl)
      .post('/api/settings/reset-dashboard')
      .set('Authorization', `Bearer ${standardAdminToken}`)
      .send({ mode: 'FULL_CRM' });
    expect(fullResetDenied.status).toBe(403);

    // Super Admin CAN access /api/settings/backup
    const backupOk = await request(baseUrl)
      .get('/api/settings/backup')
      .set('Authorization', `Bearer ${superAdminToken}`);
    expect(backupOk.status).toBe(200);
  });

  it('enforces Manager team isolation and Employee lead isolation on API & DB queries', async () => {
    // Employee A blocked from CEO, Admin, Manager panels and from Employee B lead
    expect(
      (await request(baseUrl).get('/api/panels/ceo').set('Authorization', `Bearer ${employeeAToken}`)).status
    ).toBe(403);
    expect(
      (await request(baseUrl).get('/api/panels/admin').set('Authorization', `Bearer ${employeeAToken}`)).status
    ).toBe(403);
    expect(
      (await request(baseUrl).get('/api/panels/manager').set('Authorization', `Bearer ${employeeAToken}`)).status
    ).toBe(403);
    expect(
      (await request(baseUrl).get(`/api/leads/${leadBId}`).set('Authorization', `Bearer ${employeeAToken}`)).status
    ).toBe(403);

    // Manager A accesses their own panel and sees Employee A, NOT Employee B's lead
    const mgrPanelRes = await request(baseUrl)
      .get('/api/panels/manager')
      .set('Authorization', `Bearer ${managerAToken}`);
    expect(mgrPanelRes.status).toBe(200);
    const memberIdsInMgrA = mgrPanelRes.body.data.members.map((m: any) => m.userId);
    expect(memberIdsInMgrA).toContain(employeeAId);
    expect(memberIdsInMgrA).not.toContain(employeeBId);

    // Manager A cannot read Lead B directly
    expect(
      (await request(baseUrl).get(`/api/leads/${leadBId}`).set('Authorization', `Bearer ${managerAToken}`)).status
    ).toBe(403);
    // Manager A CAN read Lead A directly
    expect(
      (await request(baseUrl).get(`/api/leads/${leadAId}`).set('Authorization', `Bearer ${managerAToken}`)).status
    ).toBe(200);
    // Manager B cannot read Lead A directly
    expect(
      (await request(baseUrl).get(`/api/leads/${leadAId}`).set('Authorization', `Bearer ${managerBToken}`)).status
    ).toBe(403);
  });

  it('serves real DB analytics for CEO and Employee panels plus AuditLog login history for Admin', async () => {
    const ceoPanel = await request(baseUrl)
      .get('/api/panels/ceo?period=monthly')
      .set('Authorization', `Bearer ${ceoToken}`);
    expect(ceoPanel.status).toBe(200);
    expect(ceoPanel.body.data.kpis.totalManagers).toBeGreaterThanOrEqual(2);
    expect(ceoPanel.body.data.kpis.totalTeams).toBeGreaterThanOrEqual(2);
    expect(ceoPanel.body.data.kpis.convertedLeads).toBeGreaterThanOrEqual(1);
    expect(ceoPanel.body.data.kpis.revenueGenerated).toBeGreaterThanOrEqual(45000);
    expect(ceoPanel.body.data.teamComparison.length).toBeGreaterThanOrEqual(2);

    const empPanel = await request(baseUrl)
      .get('/api/panels/employee')
      .set('Authorization', `Bearer ${employeeAToken}`);
    expect(empPanel.status).toBe(200);
    expect(empPanel.body.data.targets.dailyCallTarget).toBe(60);
    expect(empPanel.body.data.kpis.myTotalLeads).toBeGreaterThanOrEqual(1);
    expect(empPanel.body.data.kpis.convertedLeads).toBeGreaterThanOrEqual(1);

    const adminPanel = await request(baseUrl)
      .get('/api/panels/admin')
      .set('Authorization', `Bearer ${standardAdminToken}`);
    expect(adminPanel.status).toBe(200);
    expect(adminPanel.body.data.canManageSuperAdmin).toBe(false);
    expect(adminPanel.body.data.accounts.roleBreakdown.CEO).toBeGreaterThanOrEqual(1);

    const loginHist = await request(baseUrl)
      .get('/api/panels/admin/login-history')
      .set('Authorization', `Bearer ${standardAdminToken}`);
    expect(loginHist.status).toBe(200);
    expect(loginHist.body.data.some((row: any) => row.action === 'LOGIN_SUCCESS')).toBe(true);
  });
});
