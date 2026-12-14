import { Router, Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import QRCode from 'qrcode';
import { DeviceStatus } from '@prisma/client';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { prisma } from '../db/prisma';
import { AppError } from '../middleware/errorHandler';
import { env } from '../config/env';
import {
  broadcastToUserClients,
  disconnectDeviceSocket,
  getDeviceLiveMetadata,
  hashDeviceToken,
  isDeviceLive,
} from '../services/wsHub';

export const devicesRouter = Router();

interface PairingSession {
  pairingCode: string;
  pairingToken: string;
  userId: string;
  userName: string;
  expiresAt: Date;
}

const pairingByCode = new Map<string, PairingSession>();
const pairingByToken = new Map<string, PairingSession>();

setInterval(() => {
  const now = Date.now();
  for (const [code, sess] of pairingByCode.entries()) {
    if (sess.expiresAt.getTime() < now) {
      pairingByCode.delete(code);
      pairingByToken.delete(sess.pairingToken);
    }
  }
}, 60_000).unref();

function getLocalLanIpv4Addresses(): string[] {
  const interfaces = os.networkInterfaces();
  const physicalIps: string[] = [];
  const virtualIps: string[] = [];
  const virtualPattern = /vEthernet|WSL|Hyper-V|VirtualBox|VMware|Docker|Loopback/i;

  for (const [name, netList] of Object.entries(interfaces)) {
    if (!netList) continue;
    const isVirtual = virtualPattern.test(name);
    for (const net of netList) {
      if (net.family === 'IPv4' && !net.internal && !net.address.startsWith('169.254.')) {
        if (isVirtual) virtualIps.push(net.address);
        else physicalIps.push(net.address);
      }
    }
  }
  const preferred = physicalIps.length > 0 ? physicalIps : virtualIps;
  return Array.from(new Set(preferred));
}

function resolveCompanionApkPath(): string | null {
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const candidates = [
    resourcesPath ? path.join(resourcesPath, 'android', 'CallFlow-Companion.apk') : '',
    path.resolve(__dirname, '../../../android/dist/CallFlow-Companion.apk'),
    path.resolve(__dirname, '../../../android/app/build/outputs/apk/debug/app-debug.apk'),
  ].filter(Boolean);

  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

// Public APK download endpoint so any phone on the same Wi-Fi can scan a QR code and install CallFlow Companion
devicesRouter.get('/companion-apk', (_req: Request, res: Response, next: NextFunction) => {
  try {
    const apkPath = resolveCompanionApkPath();
    if (apkPath) {
      const stat = fs.statSync(apkPath);
      res.setHeader('Content-Type', 'application/vnd.android.package-archive');
      res.setHeader('Content-Disposition', 'attachment; filename="CallFlow-Companion.apk"');
      res.setHeader('Content-Length', String(stat.size));
      res.setHeader('Cache-Control', 'no-store');
      fs.createReadStream(apkPath).pipe(res);
      return;
    }

    const externalApkUrl = env.COMPANION_APK_URL?.trim();
    if (externalApkUrl) {
      res.redirect(302, externalApkUrl);
      return;
    }

    throw new AppError(
      'Android companion APK is not hosted on this server yet. Set COMPANION_APK_URL or upload CallFlow-Companion.apk.',
      404,
      'APK_NOT_FOUND'
    );
  } catch (err) {
    next(err);
  }
});

function generateReadablePairingCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 6; i++) {
    out += chars[crypto.randomInt(0, chars.length)];
  }
  return out;
}

// Public pairing exchange called by the Android companion app using the temporary pairingCode or QR pairingToken
const pairDeviceSchema = z.object({
  pairingCode: z.string().optional(),
  pairingToken: z.string().optional(),
  deviceName: z.string().min(1).max(120),
  manufacturer: z.string().max(80).optional(),
  androidVersion: z.string().max(40).optional(),
  permissions: z.record(z.boolean()).optional(),
  recordingCapability: z.record(z.any()).optional(),
});

devicesRouter.post('/pair', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const body = pairDeviceSchema.parse(req.body);
    const codeKey = body.pairingCode?.trim().toUpperCase().replace(/[^A-Z0-9]/g, '') ?? '';
    const tokenKey = body.pairingToken?.trim() ?? '';

    const session = (tokenKey ? pairingByToken.get(tokenKey) : undefined) ?? (codeKey ? pairingByCode.get(codeKey) : undefined);

    if (!session || session.expiresAt.getTime() < Date.now()) {
      throw new AppError(
        'Invalid or expired pairing code. Please generate a fresh QR / pairing code on the desktop app.',
        400,
        'INVALID_PAIRING_CODE'
      );
    }

    // One-time use
    pairingByCode.delete(session.pairingCode);
    pairingByToken.delete(session.pairingToken);

    const rawDeviceToken = crypto.randomBytes(48).toString('hex');
    const deviceTokenHash = hashDeviceToken(rawDeviceToken);

    const device = await prisma.device.create({
      data: {
        userId: session.userId,
        deviceName: body.deviceName.trim(),
        manufacturer: body.manufacturer?.trim() || null,
        androidVersion: body.androidVersion?.trim() || null,
        deviceTokenHash,
        pairingCode: session.pairingCode,
        pairingExpiresAt: session.expiresAt,
        status: DeviceStatus.PAIRED,
        isActive: true,
        lastSeenAt: new Date(),
        permissionsJson: body.permissions ?? undefined,
        recordingCapabilityJson: body.recordingCapability ?? undefined,
      },
    });

    broadcastToUserClients(session.userId, {
      type: 'DEVICE_PAIRED',
      payload: {
        deviceId: device.id,
        deviceName: device.deviceName,
        manufacturer: device.manufacturer,
        androidVersion: device.androidVersion,
        status: device.status,
      },
    });

    res.status(201).json({
      success: true,
      data: {
        deviceId: device.id,
        deviceName: device.deviceName,
        deviceToken: rawDeviceToken,
        wsPath: '/ws/device',
        user: {
          id: session.userId,
          name: session.userName,
        },
      },
    });
  } catch (err) {
    next(err);
  }
});

// Protected routes for the Desktop CRM UI
devicesRouter.use(requireAuth);

devicesRouter.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const devices = await prisma.device.findMany({
      where: {
        userId: req.user!.id,
        isActive: true,
        status: { not: DeviceStatus.REVOKED },
      },
      orderBy: [{ lastSeenAt: 'desc' }, { createdAt: 'desc' }],
      select: {
        id: true,
        deviceName: true,
        manufacturer: true,
        androidVersion: true,
        status: true,
        lastSeenAt: true,
        batteryLevel: true,
        networkType: true,
        permissionsJson: true,
        recordingCapabilityJson: true,
        createdAt: true,
      },
    });

    const enriched = devices.map((d) => {
      const liveMeta = getDeviceLiveMetadata(d.id);
      return {
        ...d,
        isConnected: isDeviceLive(d.id),
        isInCall: liveMeta.isInCall,
        simAccounts: liveMeta.simAccounts,
        status: isDeviceLive(d.id) ? DeviceStatus.CONNECTED : DeviceStatus.DISCONNECTED,
      };
    });

    res.json({
      success: true,
      data: {
        devices: enriched,
        lanIps: getLocalLanIpv4Addresses(),
        port: env.PORT,
      },
    });
  } catch (err) {
    next(err);
  }
});

function resolvePublicBaseUrls(req?: Request): { serverUrls: string[]; wsUrls: string[] } {
  const publicUrl = (env.PUBLIC_SERVER_URL || env.RENDER_EXTERNAL_URL || '').trim().replace(/\/+$/, '');
  if (publicUrl) {
    const wsUrl = `${publicUrl.replace(/^http/i, 'ws')}/ws/device`;
    return {
      serverUrls: [publicUrl],
      wsUrls: [wsUrl],
    };
  }

  const forwardedHost = (req?.get('x-forwarded-host') || req?.get('host') || '').split(',')[0].trim();
  const isLoopbackHost = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(forwardedHost);
  if (forwardedHost && !isLoopbackHost) {
    const protoRaw = (req?.get('x-forwarded-proto') || req?.protocol || 'http').split(',')[0].trim().toLowerCase();
    const httpProto = protoRaw === 'https' ? 'https' : 'http';
    const wsProto = httpProto === 'https' ? 'wss' : 'ws';
    const origin = `${httpProto}://${forwardedHost}`;
    return {
      serverUrls: [origin],
      wsUrls: [`${wsProto}://${forwardedHost}/ws/device`],
    };
  }

  const lanIps = getLocalLanIpv4Addresses();
  const hostList = lanIps.length > 0 ? lanIps : ['127.0.0.1'];
  return {
    serverUrls: hostList.map((ip) => `http://${ip}:${env.PORT}`),
    wsUrls: hostList.map((ip) => `ws://${ip}:${env.PORT}/ws/device`),
  };
}

async function buildApkDownloadMetadata(primaryServerUrl: string) {
  const apkPath = resolveCompanionApkPath();
  const externalApkUrl = env.COMPANION_APK_URL?.trim();
  const apkAvailable = Boolean(apkPath || externalApkUrl);
  const apkDownloadUrl = externalApkUrl || `${primaryServerUrl}/api/devices/companion-apk`;
  const apkQrDataUrl = apkAvailable
    ? await QRCode.toDataURL(apkDownloadUrl, {
        width: 260,
        margin: 2,
        color: { dark: '#0f172a', light: '#ffffff' },
      })
    : null;

  return {
    apkAvailable,
    fileSizeBytes: apkPath ? fs.statSync(apkPath).size : 0,
    apkDownloadUrl,
    apkQrDataUrl,
  };
}

devicesRouter.post('/pairing-code', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const pairingCode = generateReadablePairingCode();
    const pairingToken = crypto.randomBytes(24).toString('hex');
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

    const session: PairingSession = {
      pairingCode,
      pairingToken,
      userId: req.user!.id,
      userName: req.user!.name,
      expiresAt,
    };
    pairingByCode.set(pairingCode, session);
    pairingByToken.set(pairingToken, session);

    const { serverUrls, wsUrls } = resolvePublicBaseUrls(req);

    const qrPayload = {
      app: 'CallFlowCRM',
      version: 1,
      serverUrl: serverUrls[0],
      serverUrls,
      wsUrl: wsUrls[0],
      wsUrls,
      pairingCode,
      pairingToken,
      desktopName: os.hostname(),
      userName: req.user!.name,
      expiresAt: expiresAt.toISOString(),
    };

    const qrDataUrl = await QRCode.toDataURL(JSON.stringify(qrPayload), {
      width: 280,
      margin: 2,
      color: { dark: '#0f172a', light: '#ffffff' },
    });

    const apkMeta = await buildApkDownloadMetadata(serverUrls[0]);

    res.status(201).json({
      success: true,
      data: {
        pairingCode,
        pairingToken,
        expiresAt: expiresAt.toISOString(),
        serverUrls,
        wsUrls,
        desktopName: os.hostname(),
        qrPayload,
        qrDataUrl,
        apkAvailable: apkMeta.apkAvailable,
        apkDownloadUrl: apkMeta.apkDownloadUrl,
        apkQrDataUrl: apkMeta.apkQrDataUrl,
      },
    });
  } catch (err) {
    next(err);
  }
});

devicesRouter.get('/apk-info', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { serverUrls } = resolvePublicBaseUrls(req);
    const apkMeta = await buildApkDownloadMetadata(serverUrls[0]);

    res.json({
      success: true,
      data: apkMeta,
    });
  } catch (err) {
    next(err);
  }
});

devicesRouter.delete('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const device = await prisma.device.findUnique({ where: { id: String(req.params.id) } });
    if (!device || device.userId !== req.user!.id) {
      throw new AppError('Device not found', 404, 'DEVICE_NOT_FOUND');
    }

    disconnectDeviceSocket(device.id);
    await prisma.device.update({
      where: { id: device.id },
      data: { status: DeviceStatus.REVOKED, isActive: false },
    });

    broadcastToUserClients(req.user!.id, {
      type: 'DEVICE_STATUS',
      payload: {
        deviceId: device.id,
        deviceName: device.deviceName,
        status: DeviceStatus.REVOKED,
      },
    });

    res.json({ success: true, message: 'Device unpaired successfully' });
  } catch (err) {
    next(err);
  }
});
