import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'crypto';
import fs from 'fs';
import request from 'supertest';
import { ensureDatabaseReady, stopEmbeddedDatabase } from '../db/embeddedPg';
import { prisma } from '../db/prisma';
import { ensureSeedData } from '../db/seed';
import { createApp } from '../index';
import { resolveSafeStoragePath } from '../services/recordingStorage.service';

function binaryParser(res: any, callback: (err: Error | null, data: Buffer) => void) {
  const chunks: Buffer[] = [];
  res.on('data', (c: Buffer | Uint8Array) => chunks.push(Buffer.from(c)));
  res.on('end', () => callback(null, Buffer.concat(chunks)));
}

describe('Call Recording, Encrypted Storage, HTTP Range Streaming & RBAC', () => {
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

  it('handles recording lifecycle, encryption at rest, range seek, analytics, exports, retention, and strict ADMIN-only delete', async () => {
    // 1. Login Admin and create Salesperson & Manager users
    const adminLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: 'admin@callflow.local', password: 'Admin@123' });
    expect(adminLogin.status).toBe(200);
    const adminToken = adminLogin.body.data.accessToken as string;
    const adminUserId = adminLogin.body.data.user.id as string;

    const ts = Date.now();
    const salesEmail = `rec_sales_${ts}@callflow.local`;
    const managerEmail = `rec_mgr_${ts}@callflow.local`;

    const createSales = await request(app)
      .post('/api/team/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Recording Salesperson',
        email: salesEmail,
        password: 'Password123',
        role: 'SALESPERSON',
        canViewAllLeads: false,
      });
    expect(createSales.status).toBe(201);
    const salesUserId = createSales.body.data.id as string;

    const createMgr = await request(app)
      .post('/api/team/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Recording Manager',
        email: managerEmail,
        password: 'Password123',
        role: 'MANAGER',
        canViewAllLeads: true,
      });
    expect(createMgr.status).toBe(201);
    const mgrUserId = createMgr.body.data.id as string;

    const salesLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: salesEmail, password: 'Password123' });
    const salesToken = salesLogin.body.data.accessToken as string;

    const mgrLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: managerEmail, password: 'Password123' });
    const mgrToken = mgrLogin.body.data.accessToken as string;

    // 2. Create two leads: one assigned to salesperson, one unassigned
    const assignedLeadRes = await request(app)
      .post('/api/leads')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Assigned Recording Lead',
        phone: '9876500111',
        courseName: 'Full Stack Web',
        city: 'Pune',
      });
    expect(assignedLeadRes.status).toBe(201);
    const assignedLeadId = assignedLeadRes.body.data.id as string;

    await request(app)
      .post('/api/team/assign-leads')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ leadIds: [assignedLeadId], assignedToId: salesUserId });

    const otherLeadRes = await request(app)
      .post('/api/leads')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Unassigned Private Lead',
        phone: '9876500222',
        courseName: 'Data Science',
      });
    expect(otherLeadRes.status).toBe(201);
    const otherLeadId = otherLeadRes.body.data.id as string;

    // 3. Pair device for salesperson & create manual calls
    const codeRes = await request(app)
      .post('/api/devices/pairing-code')
      .set('Authorization', `Bearer ${salesToken}`);
    expect(codeRes.status).toBe(201);
    const pairRes = await request(app).post('/api/devices/pair').send({
      pairingCode: codeRes.body.data.pairingCode,
      deviceName: 'Pixel Recording Test',
      androidVersion: 'Android 14',
      recordingCapability: { mode: 'OEM_DIALER_SYNC', androidApi: 34 },
    });
    expect(pairRes.status).toBe(201);
    const deviceId = pairRes.body.data.deviceId as string;
    const deviceToken = pairRes.body.data.deviceToken as string;

    const assignedCallRes = await request(app)
      .post('/api/calls/dispatch')
      .set('Authorization', `Bearer ${salesToken}`)
      .send({ leadId: assignedLeadId, mode: 'MANUAL' });
    expect(assignedCallRes.status).toBe(201);
    const assignedCallId = assignedCallRes.body.data.callLog.id as string;

    await request(app)
      .post(`/api/calls/${assignedCallId}/disposition`)
      .set('Authorization', `Bearer ${salesToken}`)
      .send({ outcome: 'INTERESTED', notes: 'Wants recorded demo link', durationSeconds: 65 });

    const otherCallRes = await request(app)
      .post('/api/calls/dispatch')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ leadId: otherLeadId, mode: 'MANUAL' });
    expect(otherCallRes.status).toBe(201);
    const otherCallId = otherCallRes.body.data.callLog.id as string;

    // 4. Test status transitions (NOT_SUPPORTED allowed via status, COMPLETED rejected without file)
    const invalidCompleteStatus = await request(app)
      .post('/api/recordings/status')
      .set('Authorization', `Bearer ${deviceToken}`)
      .send({ callRequestId: otherCallId, status: 'COMPLETED' });
    expect(invalidCompleteStatus.status).toBe(400);

    const notSupportedRes = await request(app)
      .post('/api/recordings/status')
      .set('Authorization', `Bearer ${deviceToken}`)
      .send({
        callRequestId: otherCallId,
        status: 'NOT_SUPPORTED',
        capabilityNote: 'Android 14 OS restricts direct VOICE_CALL audio capture',
      });
    expect(notSupportedRes.status).toBe(200);
    expect(notSupportedRes.body.data.recordingStatus).toBe('NOT_SUPPORTED');

    const activeRecStatus = await request(app)
      .post('/api/recordings/status')
      .set('Authorization', `Bearer ${deviceToken}`)
      .send({
        callRequestId: assignedCallId,
        status: 'RECORDING',
        consentObtained: true,
        consentMethod: 'PRE_CALL_IN_APP_CONFIRMATION',
      });
    expect(activeRecStatus.status).toBe(200);
    expect(activeRecStatus.body.data.recordingStatus).toBe('RECORDING');

    // 5. Validation failures on upload (consent missing, SHA mismatch, unsupported file type)
    const sampleAudio = Buffer.from(
      Array.from({ length: 256 }, (_, i) => (i * 17 + 42) & 0xff)
    );
    const validSha = crypto.createHash('sha256').update(sampleAudio).digest('hex');

    const noConsentRes = await request(app)
      .post('/api/recordings/upload')
      .set('Authorization', `Bearer ${deviceToken}`)
      .field('callRequestId', assignedCallId)
      .field('duration', '65')
      .field('consentObtained', 'false')
      .attach('file', sampleAudio, { filename: 'call-test.m4a', contentType: 'audio/mp4' });
    expect(noConsentRes.status).toBe(400);
    expect(noConsentRes.body.error.code).toBe('CONSENT_REQUIRED');

    const badShaRes = await request(app)
      .post('/api/recordings/upload')
      .set('Authorization', `Bearer ${deviceToken}`)
      .field('callRequestId', assignedCallId)
      .field('duration', '65')
      .field('consentObtained', 'true')
      .field('sha256', '0'.repeat(64))
      .attach('file', sampleAudio, { filename: 'call-test.m4a', contentType: 'audio/mp4' });
    expect(badShaRes.status).toBe(400);
    expect(badShaRes.body.error.code).toBe('INTEGRITY_MISMATCH');

    const badExtRes = await request(app)
      .post('/api/recordings/upload')
      .set('Authorization', `Bearer ${deviceToken}`)
      .field('callRequestId', assignedCallId)
      .field('duration', '65')
      .field('consentObtained', 'true')
      .attach('file', sampleAudio, { filename: 'malware.exe', contentType: 'application/octet-stream' });
    expect(badExtRes.status).toBe(400);

    // 6. Successful upload + SHA-256 verification + encryption at rest + duplicate rejection
    const uploadRes = await request(app)
      .post('/api/recordings/upload')
      .set('Authorization', `Bearer ${deviceToken}`)
      .field('callRequestId', assignedCallId)
      .field('duration', '65')
      .field('consentObtained', 'true')
      .field('consentMethod', 'PRE_CALL_IN_APP_CONFIRMATION')
      .field('codec', 'AAC')
      .field('sampleRate', '16000')
      .field('sha256', validSha)
      .attach('file', sampleAudio, { filename: 'assigned-call.m4a', contentType: 'audio/mp4' });
    expect(uploadRes.status).toBe(201);
    const recordingId = uploadRes.body.data.id as string;
    expect(uploadRes.body.data.recordingStatus).toBe('COMPLETED');
    expect(uploadRes.body.data.sha256).toBe(validSha);
    expect(uploadRes.body.data.fileSize).toBe(sampleAudio.length);

    // Verify encrypted on disk (raw bytes do NOT match plaintext)
    const dbRec = await prisma.callRecording.findUnique({ where: { id: recordingId } });
    expect(dbRec?.storageKey).toBeTruthy();
    const encryptedDiskPath = resolveSafeStoragePath(dbRec!.storageKey!);
    expect(fs.existsSync(encryptedDiskPath)).toBe(true);
    const diskBytes = fs.readFileSync(encryptedDiskPath);
    expect(diskBytes.length).toBe(sampleAudio.length + 16);
    expect(diskBytes.subarray(16).equals(sampleAudio)).toBe(false);

    // Duplicate prevention
    const dupUploadRes = await request(app)
      .post('/api/recordings/upload')
      .set('Authorization', `Bearer ${deviceToken}`)
      .field('callRequestId', assignedCallId)
      .field('duration', '65')
      .field('consentObtained', 'true')
      .attach('file', sampleAudio, { filename: 'dup.m4a', contentType: 'audio/mp4' });
    expect(dupUploadRes.status).toBe(409);
    expect(dupUploadRes.body.error.code).toBe('DUPLICATE_RECORDING');

    // 7. Authenticated Streaming & HTTP Range Seek (both header & streamToken)
    const unauthPlay = await request(app).get(`/api/recordings/${recordingId}/play`);
    expect(unauthPlay.status).toBe(401);

    const salesDetail = await request(app)
      .get(`/api/recordings/${recordingId}`)
      .set('Authorization', `Bearer ${salesToken}`);
    expect(salesDetail.status).toBe(200);
    expect(salesDetail.body.data.streamToken).toBeTruthy();
    expect(salesDetail.body.data.storageKey).toBeUndefined();
    const streamToken = salesDetail.body.data.streamToken as string;

    const rangeFirst = await request(app)
      .get(`/api/recordings/${recordingId}/play?streamToken=${encodeURIComponent(streamToken)}`)
      .set('Range', 'bytes=0-15')
      .buffer(true)
      .parse(binaryParser);
    expect(rangeFirst.status).toBe(206);
    expect(rangeFirst.headers['accept-ranges']).toBe('bytes');
    expect(rangeFirst.headers['content-range']).toBe('bytes 0-15/256');
    expect(Buffer.compare(rangeFirst.body, sampleAudio.subarray(0, 16))).toBe(0);

    // Cross AES-CTR 16-byte block boundary seek (bytes 20..50)
    const rangeMid = await request(app)
      .get(`/api/recordings/${recordingId}/play`)
      .set('Authorization', `Bearer ${salesToken}`)
      .set('Range', 'bytes=20-50')
      .buffer(true)
      .parse(binaryParser);
    expect(rangeMid.status).toBe(206);
    expect(rangeMid.headers['content-range']).toBe('bytes 20-50/256');
    expect(Buffer.compare(rangeMid.body, sampleAudio.subarray(20, 51))).toBe(0);

    // Ephemeral disk loss recovery: even if disk file is deleted (e.g. Render redeploy), playback streams from Postgres encryptedBlob
    fs.unlinkSync(encryptedDiskPath);
    expect(fs.existsSync(encryptedDiskPath)).toBe(false);
    const rangeAfterDiskWipe = await request(app)
      .get(`/api/recordings/${recordingId}/play`)
      .set('Authorization', `Bearer ${salesToken}`)
      .set('Range', 'bytes=20-50')
      .buffer(true)
      .parse(binaryParser);
    expect(rangeAfterDiskWipe.status).toBe(206);
    expect(Buffer.compare(rangeAfterDiskWipe.body, sampleAudio.subarray(20, 51))).toBe(0);

    // 8. Lead recordings chronological endpoint
    const leadRecsRes = await request(app)
      .get(`/api/leads/${assignedLeadId}/recordings`)
      .set('Authorization', `Bearer ${salesToken}`);
    expect(leadRecsRes.status).toBe(200);
    expect(leadRecsRes.body.data).toHaveLength(1);
    expect(leadRecsRes.body.data[0].callLog.disposition.outcome).toBe('INTERESTED');

    // 9. Strict RBAC Enforcement
    // Salesperson blocked from unassigned lead's recording & download & deletion
    const forbiddenLeadRecs = await request(app)
      .get(`/api/leads/${otherLeadId}/recordings`)
      .set('Authorization', `Bearer ${salesToken}`);
    expect(forbiddenLeadRecs.status).toBe(403);

    const salesDownloadForbidden = await request(app)
      .get(`/api/recordings/${recordingId}/download`)
      .set('Authorization', `Bearer ${salesToken}`);
    expect(salesDownloadForbidden.status).toBe(403);

    const salesDeleteForbidden = await request(app)
      .delete(`/api/recordings/${recordingId}`)
      .set('Authorization', `Bearer ${salesToken}`)
      .send({ reason: 'Should be blocked' });
    expect(salesDeleteForbidden.status).toBe(403);

    // Manager can play and download (default policy allowManagerDownload=true), cannot delete or view deletion history
    const mgrDownloadOk = await request(app)
      .get(`/api/recordings/${recordingId}/download`)
      .set('Authorization', `Bearer ${mgrToken}`)
      .buffer(true)
      .parse(binaryParser);
    expect(mgrDownloadOk.status).toBe(200);
    expect(Buffer.compare(mgrDownloadOk.body, sampleAudio)).toBe(0);

    const mgrDeleteForbidden = await request(app)
      .delete(`/api/recordings/${recordingId}`)
      .set('Authorization', `Bearer ${mgrToken}`)
      .send({ reason: 'Managers cannot delete' });
    expect(mgrDeleteForbidden.status).toBe(403);

    const mgrDeletionHistForbidden = await request(app)
      .get('/api/recordings/deletion-history')
      .set('Authorization', `Bearer ${mgrToken}`);
    expect(mgrDeletionHistForbidden.status).toBe(403);

    // 10. Recording Analytics & Exports
    const recAnalytics = await request(app)
      .get('/api/recordings/analytics')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(recAnalytics.status).toBe(200);
    expect(recAnalytics.body.data.summary.totalRecordedCalls).toBeGreaterThanOrEqual(1);
    expect(recAnalytics.body.data.summary.notSupportedCount).toBeGreaterThanOrEqual(1);

    const recCsvExport = await request(app)
      .get('/api/recordings/export?format=csv')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(recCsvExport.status).toBe(200);
    expect(recCsvExport.text).toContain('Assigned Recording Lead');

    const recXlsxExport = await request(app)
      .get('/api/recordings/export?format=xlsx')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(recXlsxExport.status).toBe(200);
    expect(recXlsxExport.headers['content-type']).toContain('spreadsheetml');

    // 11. Policy & Automated Retention Purge + Admin-only Permanent Delete + Audit Log
    const updatePolicyRes = await request(app)
      .put('/api/settings/recording-policy')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ allowManagerDownload: false, retentionDays: 30 });
    expect(updatePolicyRes.status).toBe(200);
    expect(updatePolicyRes.body.data.allowManagerDownload).toBe(false);

    const mgrBlockedAfterPolicy = await request(app)
      .get(`/api/recordings/${recordingId}/download`)
      .set('Authorization', `Bearer ${mgrToken}`);
    expect(mgrBlockedAfterPolicy.status).toBe(403);

    // Restore policy default
    await request(app)
      .put('/api/settings/recording-policy')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ allowManagerDownload: true, retentionDays: 90 });

    const adminDeleteRes = await request(app)
      .delete(`/api/recordings/${recordingId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'GDPR / compliance deletion test' });
    expect(adminDeleteRes.status).toBe(200);
    expect(adminDeleteRes.body.data.deletedById).toBe(adminUserId);
    expect(fs.existsSync(encryptedDiskPath)).toBe(false);

    const deletedGet = await request(app)
      .get(`/api/recordings/${recordingId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(deletedGet.status).toBe(404);

    const delHistory = await request(app)
      .get('/api/recordings/deletion-history')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(delHistory.status).toBe(200);
    expect(
      delHistory.body.data.deletedRecordings.some(
        (d: any) => d.id === recordingId && d.deletionReason === 'GDPR / compliance deletion test'
      )
    ).toBe(true);

    // Retention sweep test on an expired status record
    await prisma.callRecording.update({
      where: { callLogId: otherCallId },
      data: { retentionExpiresAt: new Date(Date.now() - 60_000) },
    });
    const purgeRes = await request(app)
      .post('/api/settings/recording-retention/purge')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(purgeRes.status).toBe(200);
    expect(purgeRes.body.data.purgedCount).toBeGreaterThanOrEqual(1);

    // Cleanup test records
    await prisma.callRecording.deleteMany({ where: { callLogId: { in: [assignedCallId, otherCallId] } } });
    await prisma.callDisposition.deleteMany({ where: { callLogId: { in: [assignedCallId, otherCallId] } } });
    await prisma.callLog.deleteMany({ where: { id: { in: [assignedCallId, otherCallId] } } });
    await prisma.device.delete({ where: { id: deviceId } });
    await prisma.lead.deleteMany({ where: { id: { in: [assignedLeadId, otherLeadId] } } });
    await prisma.user.deleteMany({ where: { id: { in: [salesUserId, mgrUserId] } } });
  }, 45000);
});
