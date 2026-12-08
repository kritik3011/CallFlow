import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'http';
import request from 'supertest';
import { WebSocket } from 'ws';
import { ensureDatabaseReady, stopEmbeddedDatabase } from '../db/embeddedPg';
import { prisma } from '../db/prisma';
import { ensureSeedData } from '../db/seed';
import { createApp } from '../index';
import { attachWebSocketHub } from '../services/wsHub';

function waitForMessage(ws: WebSocket, predicate: (msg: any) => boolean, timeoutMs = 5000): Promise<any> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('Timed out waiting for WebSocket message'));
    }, timeoutMs);

    const onMessage = (buf: Buffer) => {
      try {
        const parsed = JSON.parse(buf.toString());
        if (predicate(parsed)) {
          cleanup();
          resolve(parsed);
        }
      } catch {
        // ignore non-JSON
      }
    };

    const cleanup = () => {
      clearTimeout(timer);
      ws.off('message', onMessage);
    };

    ws.on('message', onMessage);
  });
}

describe('Calling Dispatch, Android Pairing & Disposition Flow', () => {
  let server: http.Server;
  let baseUrl = '';
  let wsBaseUrl = '';

  beforeAll(async () => {
    const { mode } = await ensureDatabaseReady();
    await prisma.$connect();
    await ensureSeedData(prisma);

    const app = createApp(mode);
    server = http.createServer(app);
    attachWebSocketHub(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;
    wsBaseUrl = `ws://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await prisma.$disconnect();
    await stopEmbeddedDatabase();
  });

  it('pairs an Android device, blocks call when disconnected, dispatches over WebSocket, syncs call log, and saves disposition', async () => {
    const loginRes = await request(baseUrl)
      .post('/api/auth/login')
      .send({ email: 'admin@callflow.local', password: 'Admin@123' });
    expect(loginRes.status).toBe(200);
    const { accessToken, refreshToken } = loginRes.body.data;

    // Create a test lead
    const createLeadRes = await request(baseUrl)
      .post('/api/leads')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        name: 'Calling Test Prospect',
        phone: '9833344455',
        email: 'calltest@example.com',
        courseName: 'Full Stack Web Development',
        sourceName: 'Website',
        city: 'Mumbai',
      });
    expect(createLeadRes.status).toBe(201);
    const leadId = createLeadRes.body.data.id as string;

    // 1. Dispatching an ANDROID call before connecting any phone must fail cleanly (409)
    const blockedRes = await request(baseUrl)
      .post('/api/calls/dispatch')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ leadId, mode: 'ANDROID' });
    expect(blockedRes.status).toBe(409);
    expect(blockedRes.body.error.code).toBe('PHONE_DISCONNECTED');

    // 2. Check APK download & generate pairing code -> pair simulated Android device
    const apkInfoRes = await request(baseUrl)
      .get('/api/devices/apk-info')
      .set('Authorization', `Bearer ${accessToken}`);
    expect(apkInfoRes.status).toBe(200);
    expect(apkInfoRes.body.data.apkAvailable).toBe(true);
    expect(apkInfoRes.body.data.apkQrDataUrl).toContain('data:image/png;base64,');

    const proxyApkInfoRes = await request(baseUrl)
      .get('/api/devices/apk-info')
      .set('Authorization', `Bearer ${accessToken}`)
      .set('X-Forwarded-Proto', 'https')
      .set('X-Forwarded-Host', 'callflow-test.onrender.com');
    expect(proxyApkInfoRes.status).toBe(200);
    expect(proxyApkInfoRes.body.data.apkDownloadUrl).toBe('https://callflow-test.onrender.com/api/devices/companion-apk');
    expect(proxyApkInfoRes.body.data.apkQrDataUrl).toContain('data:image/png;base64,');

    const apkDownloadRes = await request(baseUrl).get('/api/devices/companion-apk');
    expect(apkDownloadRes.status).toBe(200);
    expect(apkDownloadRes.headers['content-type']).toContain('application/vnd.android.package-archive');

    const codeRes = await request(baseUrl)
      .post('/api/devices/pairing-code')
      .set('Authorization', `Bearer ${accessToken}`);
    expect(codeRes.status).toBe(201);
    const { pairingCode, qrDataUrl, apkQrDataUrl } = codeRes.body.data;
    expect(pairingCode).toHaveLength(6);
    expect(qrDataUrl).toContain('data:image/png;base64,');
    expect(apkQrDataUrl).toContain('data:image/png;base64,');

    const pairRes = await request(baseUrl)
      .post('/api/devices/pair')
      .send({
        pairingCode,
        deviceName: 'Pixel 8 Pro Test',
        manufacturer: 'Google',
        androidVersion: 'Android 14',
      });
    expect(pairRes.status).toBe(201);
    const { deviceId, deviceToken } = pairRes.body.data;
    expect(deviceToken).toBeTruthy();

    // 3. Connect desktop client WS & Android device WS
    const clientWs = new WebSocket(`${wsBaseUrl}/ws/client?token=${encodeURIComponent(accessToken)}`);
    const clientReadyPromise = waitForMessage(clientWs, (m) => m.type === 'CLIENT_READY');
    await clientReadyPromise;

    const deviceWs = new WebSocket(`${wsBaseUrl}/ws/device`, {
      headers: { Authorization: `Bearer ${deviceToken}` },
    });
    const deviceReadyPromise = waitForMessage(deviceWs, (m) => m.type === 'DEVICE_CONNECTED');
    const statusPushPromise = waitForMessage(
      clientWs,
      (m) => m.type === 'DEVICE_STATUS' && m.payload?.status === 'CONNECTED'
    );
    await Promise.all([deviceReadyPromise, statusPushPromise]);

    // 4. Dispatch call from desktop -> Android receives CALL_DISPATCH & desktop receives CALL_STARTED
    const dispatchWaiter = waitForMessage(deviceWs, (m) => m.type === 'CALL_DISPATCH');
    const clientStartedWaiter = waitForMessage(clientWs, (m) => m.type === 'CALL_STARTED');
    const dispatchRes = await request(baseUrl)
      .post('/api/calls/dispatch')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ leadId, mode: 'ANDROID' });
    expect(dispatchRes.status).toBe(201);
    const callLogId = dispatchRes.body.data.callLog.id as string;

    const [dispatchFrame, startedFrame] = await Promise.all([dispatchWaiter, clientStartedWaiter]);
    expect(dispatchFrame.payload.callRequestId).toBe(callLogId);
    expect(dispatchFrame.payload.phoneNumber).toBe('+919833344455');
    expect(startedFrame.payload.callRequestId).toBe(callLogId);

    // 5. Android replies CALL_ACK (DIALER_OPENED) -> CALL_STATE_UPDATE (COMPLETED) -> CALL_LOG_SYNC
    const clientSyncWaiter = waitForMessage(clientWs, (m) => m.type === 'CALL_LOG_SYNCED');
    deviceWs.send(
      JSON.stringify({
        type: 'CALL_ACK',
        payload: { callRequestId: callLogId, status: 'DIALER_OPENED' },
      })
    );
    deviceWs.send(
      JSON.stringify({
        type: 'CALL_STATE_UPDATE',
        payload: { callRequestId: callLogId, state: 'COMPLETED', source: 'TELEPHONY_CALLBACK' },
      })
    );
    deviceWs.send(
      JSON.stringify({
        type: 'CALL_LOG_SYNC',
        payload: {
          callRequestId: callLogId,
          phoneNumber: '+919833344455',
          direction: 'OUTGOING',
          status: 'COMPLETED',
          durationSeconds: 42,
        },
      })
    );
    const syncedEvent = await clientSyncWaiter;
    expect(syncedEvent.payload.durationSeconds).toBe(42);
    expect(syncedEvent.payload.dataSource).toBe('ANDROID_CALL_LOG');

    // 6. Save Call Disposition with Follow-up -> Lead & CallLog update
    const followUpAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const dispRes = await request(baseUrl)
      .post(`/api/calls/${callLogId}/disposition`)
      .set('Authorization', `Bearer ${accessToken}`)
      .send({
        outcome: 'INTERESTED',
        notes: 'Interested in weekend batch, requested syllabus',
        followUpScheduledAt: followUpAt,
        followUpPriority: 'HIGH',
      });
    expect(dispRes.status).toBe(200);
    expect(dispRes.body.data.lead.status).toBe('INTERESTED');
    expect(dispRes.body.data.lead.callCount).toBe(1);
    expect(dispRes.body.data.followUp).toBeTruthy();

    // Verify Call History & Lead Detail endpoints reflect the authentic synced call
    const historyRes = await request(baseUrl)
      .get('/api/calls')
      .set('Authorization', `Bearer ${accessToken}`)
      .query({ leadId });
    expect(historyRes.status).toBe(200);
    expect(historyRes.body.data.items).toHaveLength(1);
    expect(historyRes.body.data.items[0].durationSeconds).toBe(42);
    expect(historyRes.body.data.items[0].dataSource).toBe('ANDROID_CALL_LOG');

    const leadDetailRes = await request(baseUrl)
      .get(`/api/leads/${leadId}`)
      .set('Authorization', `Bearer ${accessToken}`);
    expect(leadDetailRes.status).toBe(200);
    expect(leadDetailRes.body.data.callLogs).toHaveLength(1);
    expect(leadDetailRes.body.data.followUps).toHaveLength(1);

    // 7. First-click reliability: if device briefly drops into reconnect grace and reconnects, first dispatch waits & delivers cleanly
    deviceWs.close();
    await new Promise((r) => setTimeout(r, 80));

    let reconnectedWs: WebSocket | null = null;
    const reconnectedDispatchPromise = new Promise<any>((resolve) => {
      setTimeout(() => {
        const ws = new WebSocket(`${wsBaseUrl}/ws/device`, {
          headers: { Authorization: `Bearer ${deviceToken}` },
        });
        reconnectedWs = ws;
        void waitForMessage(ws, (m) => m.type === 'CALL_DISPATCH').then(resolve);
      }, 300);
    });

    const firstTryDispatchRes = await request(baseUrl)
      .post('/api/calls/dispatch')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ leadId, mode: 'ANDROID' });
    expect(firstTryDispatchRes.status).toBe(201);
    const reconnectedDispatchFrame = await reconnectedDispatchPromise;
    expect(reconnectedDispatchFrame.payload.callRequestId).toBe(firstTryDispatchRes.body.data.callLog.id);
    if (reconnectedWs) {
      (reconnectedWs as WebSocket).close();
    }

    // Cleanup WebSockets & test DB records
    clientWs.close();

    await request(baseUrl)
      .delete(`/api/devices/${deviceId}`)
      .set('Authorization', `Bearer ${accessToken}`);

    await prisma.callLog.deleteMany({ where: { leadId } });
    await prisma.device.delete({ where: { id: deviceId } });
    await prisma.lead.delete({ where: { id: leadId } });
    await request(baseUrl)
      .post('/api/auth/logout')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ refreshToken });
  }, 30000);
});
