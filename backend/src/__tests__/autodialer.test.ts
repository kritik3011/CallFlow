import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'http';
import request from 'supertest';
import { WebSocket } from 'ws';
import { ensureDatabaseReady, stopEmbeddedDatabase } from '../db/embeddedPg';
import { prisma } from '../db/prisma';
import { ensureSeedData } from '../db/seed';
import { createApp } from '../index';
import { attachWebSocketHub } from '../services/wsHub';
import { stopAllAutoDialerTimers } from '../services/autoDialer.service';

function waitForMessage(ws: WebSocket, predicate: (msg: any) => boolean, timeoutMs = 6000): Promise<any> {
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

describe('SIM-Based Progressive Auto Dialer Module', () => {
  let server: http.Server;
  let baseUrl = '';
  let wsBaseUrl = '';

  let adminToken = '';
  let sp1Id = '';
  let sp1Token = '';
  let sp2Token = '';
  const createdLeadIds: string[] = [];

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

    const adminLogin = await request(baseUrl)
      .post('/api/auth/login')
      .send({ email: 'admin@callflow.local', password: 'Admin@123' });
    expect(adminLogin.status).toBe(200);
    adminToken = adminLogin.body.data.accessToken;

    const sp1Create = await request(baseUrl)
      .post('/api/team/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'AutoDialer Salesperson One',
        email: `autodialer-sp1-${Date.now()}@callflow.local`,
        password: 'Sales@1234',
        role: 'SALESPERSON',
        canViewAllLeads: false,
      });
    expect(sp1Create.status).toBe(201);
    sp1Id = sp1Create.body.data.id;

    const sp1Login = await request(baseUrl)
      .post('/api/auth/login')
      .send({ email: sp1Create.body.data.email, password: 'Sales@1234' });
    expect(sp1Login.status).toBe(200);
    sp1Token = sp1Login.body.data.accessToken;

    const sp2Create = await request(baseUrl)
      .post('/api/team/users')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'AutoDialer Salesperson Two',
        email: `autodialer-sp2-${Date.now()}@callflow.local`,
        password: 'Sales@1234',
        role: 'SALESPERSON',
        canViewAllLeads: false,
      });
    expect(sp2Create.status).toBe(201);

    const sp2Login = await request(baseUrl)
      .post('/api/auth/login')
      .send({ email: sp2Create.body.data.email, password: 'Sales@1234' });
    expect(sp2Login.status).toBe(200);
    sp2Token = sp2Login.body.data.accessToken;

    // Seed 55 fresh leads for 50-lead batch test & sequential dialer tests
    const suffix = Date.now().toString().slice(-4);
    for (let i = 0; i < 55; i++) {
      const phone = `98${suffix}${String(1000 + i).slice(-4)}`;
      const lead = await prisma.lead.create({
        data: {
          name: `AutoDialer Lead ${i + 1}`,
          rawPhone: phone,
          normalizedPhone: `+91${phone}`,
          status: 'NEW',
        },
        select: { id: true },
      });
      createdLeadIds.push(lead.id);
    }
  });

  afterAll(async () => {
    stopAllAutoDialerTimers();
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await prisma.$disconnect();
    await stopEmbeddedDatabase();
  });

  it('assigns 50 leads from CRM to a salesperson, enforces RBAC isolation, and blocks duplicates', async () => {
    const createRes = await request(baseUrl)
      .post('/api/autodialer/campaigns')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: '50 Lead Batch Test',
        salespersonId: sp1Id,
        count: 50,
        gapSeconds: 30,
        allowDuplicateLeads: false,
        filters: { status: 'NEW', excludeInActiveCampaign: true },
      });

    expect(createRes.status).toBe(201);
    const campaign = createRes.body.data;
    expect(campaign.counts.total).toBe(50);
    expect(campaign.counts.pending).toBe(50);
    expect(campaign.salesperson.id).toBe(sp1Id);

    // Salesperson 2 cannot read or control Salesperson 1's campaign
    const forbiddenRead = await request(baseUrl)
      .get(`/api/autodialer/campaigns/${campaign.id}`)
      .set('Authorization', `Bearer ${sp2Token}`);
    expect(forbiddenRead.status).toBe(403);

    const sp2List = await request(baseUrl)
      .get('/api/autodialer/campaigns')
      .set('Authorization', `Bearer ${sp2Token}`);
    expect(sp2List.status).toBe(200);
    expect(sp2List.body.data.campaigns.some((c: any) => c.id === campaign.id)).toBe(false);

    // Adding the first lead again must be rejected because duplicate calling is disabled
    const firstLeadId = campaign.items[0].lead.id;
    const dupRes = await request(baseUrl)
      .post(`/api/autodialer/campaigns/${campaign.id}/add-leads`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ leadIds: [firstLeadId] });
    expect(dupRes.status).toBe(409);
    expect(dupRes.body.error.code).toBe('DUPLICATE_LEADS_ONLY');

    // Clean up campaign so createdLeadIds remain available if needed
    const delRes = await request(baseUrl)
      .delete(`/api/autodialer/campaigns/${campaign.id}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(delRes.status).toBe(200);
  });

  it('runs sequential SIM calling with active-call lock, cooldown countdown, pause/cancel/skip, and automatic progression', async () => {
    // 1. Pair Android device for sp1
    const pairCodeRes = await request(baseUrl)
      .post('/api/devices/pairing-code')
      .set('Authorization', `Bearer ${sp1Token}`);
    expect(pairCodeRes.status).toBe(201);
    const { pairingCode } = pairCodeRes.body.data;

    const completePairRes = await request(baseUrl)
      .post('/api/devices/pair')
      .send({
        pairingCode,
        deviceName: 'Pixel AutoDialer Test',
        manufacturer: 'Google',
        androidVersion: '14',
      });
    expect(completePairRes.status).toBe(201);
    const { deviceToken } = completePairRes.body.data;

    const deviceWs = new WebSocket(`${wsBaseUrl}/ws/device?token=${encodeURIComponent(deviceToken)}`);
    await waitForMessage(deviceWs, (m) => m.type === 'DEVICE_CONNECTED');

    const clientWs = new WebSocket(`${wsBaseUrl}/ws/client?token=${encodeURIComponent(sp1Token)}`);
    await waitForMessage(clientWs, (m) => m.type === 'CLIENT_READY');

    // Report SIM accounts and Telecom idle state via heartbeat
    deviceWs.send(
      JSON.stringify({
        type: 'HEARTBEAT',
        payload: {
          batteryLevel: 91,
          networkType: 'Wi-Fi',
          telecomInCall: false,
          simAccounts: [{ slot: 0, label: 'SIM 1', carrier: 'Jio' }],
        },
      })
    );
    await waitForMessage(deviceWs, (m) => m.type === 'HEARTBEAT_ACK');

    // 2. Create a 3-lead progressive campaign with a 3s gap
    const batchLeads = createdLeadIds.slice(0, 3);
    const createRes = await request(baseUrl)
      .post('/api/autodialer/campaigns')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Sequential SIM Flow Test',
        salespersonId: sp1Id,
        leadIds: batchLeads,
        gapSeconds: 3,
        simSlot: 0,
        allowDuplicateLeads: false,
      });
    expect(createRes.status).toBe(201);
    const campaignId = createRes.body.data.id as string;

    // 3. Start Auto Dialer -> Lead #1 dispatched to Android device with simSlot 0
    const dispatch1Promise = waitForMessage(deviceWs, (m) => m.type === 'CALL_DISPATCH');
    const callStarted1Promise = waitForMessage(clientWs, (m) => m.type === 'CALL_STARTED');
    const startRes = await request(baseUrl)
      .post(`/api/autodialer/campaigns/${campaignId}/start`)
      .set('Authorization', `Bearer ${sp1Token}`);
    expect(startRes.status).toBe(200);
    expect(startRes.body.data.status).toBe('RUNNING');
    expect(startRes.body.data.counts.dialing).toBe(1);

    const dispatch1 = await dispatch1Promise;
    expect(dispatch1.payload.simSlot).toBe(0);
    expect(dispatch1.payload.autoDialerCampaignId).toBe(campaignId);
    const call1Id = dispatch1.payload.callRequestId as string;

    const callStarted1 = await callStarted1Promise;
    expect(callStarted1.payload.autoDialerCampaignId).toBe(campaignId);
    expect(callStarted1.payload.gapSeconds).toBe(3);

    // 4. Safety invariant: Next Lead and Skip MUST fail with 409 CALL_IN_PROGRESS while Call #1 is active
    const blockedNext = await request(baseUrl)
      .post(`/api/autodialer/campaigns/${campaignId}/next`)
      .set('Authorization', `Bearer ${sp1Token}`);
    expect(blockedNext.status).toBe(409);
    expect(blockedNext.body.error.code).toBe('CALL_IN_PROGRESS');

    const blockedSkip = await request(baseUrl)
      .post(`/api/autodialer/campaigns/${campaignId}/skip`)
      .set('Authorization', `Bearer ${sp1Token}`);
    expect(blockedSkip.status).toBe(409);
    expect(blockedSkip.body.error.code).toBe('CALL_IN_PROGRESS');

    // 5. Simulate Call #1 answered & ended -> Cooldown starts automatically, then Lead #2 auto-dials after 3s
    deviceWs.send(
      JSON.stringify({
        type: 'CALL_STATE_UPDATE',
        payload: { callRequestId: call1Id, state: 'OFFHOOK_ACTIVE' },
      })
    );

    const cooldownPromise = waitForMessage(
      clientWs,
      (m) => m.type === 'AUTO_DIALER_STATE' && m.payload?.status === 'COOLDOWN'
    );
    const dispatch2Promise = waitForMessage(
      deviceWs,
      (m) => m.type === 'CALL_DISPATCH' && m.payload?.callRequestId !== call1Id,
      7000
    );

    deviceWs.send(
      JSON.stringify({
        type: 'CALL_STATE_UPDATE',
        payload: { callRequestId: call1Id, state: 'COMPLETED', durationSeconds: 22 },
      })
    );

    const cooldownMsg = await cooldownPromise;
    expect(cooldownMsg.payload.cooldownRemainingSec).toBe(3);
    expect(cooldownMsg.payload.counts.connected).toBe(1);

    // Wait for server-authoritative cooldown timer to automatically initiate Call #2
    const dispatch2 = await dispatch2Promise;
    const call2Id = dispatch2.payload.callRequestId as string;
    expect(call2Id).not.toBe(call1Id);

    // 6. Simulate Call #2 ended -> enters cooldown for #3 -> test Pause, Cancel Countdown, Stop, and Start again
    const cooldown2Promise = waitForMessage(
      clientWs,
      (m) => m.type === 'AUTO_DIALER_STATE' && m.payload?.status === 'COOLDOWN'
    );
    deviceWs.send(
      JSON.stringify({
        type: 'CALL_STATE_UPDATE',
        payload: { callRequestId: call2Id, state: 'COMPLETED', durationSeconds: 0 },
      })
    );
    await cooldown2Promise;

    const pauseRes = await request(baseUrl)
      .post(`/api/autodialer/campaigns/${campaignId}/pause`)
      .set('Authorization', `Bearer ${sp1Token}`);
    expect(pauseRes.status).toBe(200);
    expect(pauseRes.body.data.status).toBe('PAUSED');
    expect(pauseRes.body.data.cooldownRemainingSec).toBeGreaterThan(0);

    const cancelCooldownRes = await request(baseUrl)
      .post(`/api/autodialer/campaigns/${campaignId}/cancel-countdown`)
      .set('Authorization', `Bearer ${sp1Token}`);
    expect(cancelCooldownRes.status).toBe(200);
    expect(cancelCooldownRes.body.data.status).toBe('PAUSED');
    expect(cancelCooldownRes.body.data.cooldownRemainingSec).toBe(0);

    // Stop the campaign while Lead #3 is still pending, then restart it with Start Auto Dialer
    const stopRes = await request(baseUrl)
      .post(`/api/autodialer/campaigns/${campaignId}/stop`)
      .set('Authorization', `Bearer ${sp1Token}`);
    expect(stopRes.status).toBe(200);
    expect(stopRes.body.data.status).toBe('STOPPED');

    const dispatch3Promise = waitForMessage(
      deviceWs,
      (m) => m.type === 'CALL_DISPATCH' && m.payload?.callRequestId !== call1Id && m.payload?.callRequestId !== call2Id
    );
    const restartRes = await request(baseUrl)
      .post(`/api/autodialer/campaigns/${campaignId}/start`)
      .set('Authorization', `Bearer ${sp1Token}`);
    expect(restartRes.status).toBe(200);
    expect(restartRes.body.data.status).toBe('RUNNING');

    const dispatch3 = await dispatch3Promise;
    const call3Id = dispatch3.payload.callRequestId as string;

    const completedPromise = waitForMessage(
      clientWs,
      (m) => m.type === 'AUTO_DIALER_STATE' && m.payload?.status === 'COMPLETED'
    );
    deviceWs.send(
      JSON.stringify({
        type: 'CALL_STATE_UPDATE',
        payload: { callRequestId: call3Id, state: 'COMPLETED', durationSeconds: 10 },
      })
    );
    const completedMsg = await completedPromise;
    expect(completedMsg.payload.counts.connected).toBe(2);
    expect(completedMsg.payload.counts.completed).toBe(1);
    expect(completedMsg.payload.counts.remaining).toBe(0);

    deviceWs.close();
    clientWs.close();
  });
});
