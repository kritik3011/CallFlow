import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import http from 'http';
import path from 'path';
import fs from 'fs';
import { env } from './config/env';
import { ensureDatabaseReady, stopEmbeddedDatabase } from './db/embeddedPg';
import { prisma } from './db/prisma';
import { errorHandler } from './middleware/errorHandler';
import { authRouter } from './routes/auth.routes';
import { importsRouter } from './routes/imports.routes';
import { leadsRouter } from './routes/leads.routes';
import { devicesRouter } from './routes/devices.routes';
import { callsRouter } from './routes/calls.routes';
import { followUpsRouter } from './routes/followups.routes';
import { analyticsRouter } from './routes/analytics.routes';
import { teamRouter } from './routes/team.routes';
import { settingsRouter } from './routes/settings.routes';
import { recordingsRouter } from './routes/recordings.routes';
import { autoDialerRouter } from './routes/autodialer.routes';
import { teamsRouter } from './routes/teams.routes';
import { panelsRouter } from './routes/panels.routes';
import { ensureSeedData } from './db/seed';
import { attachWebSocketHub } from './services/wsHub';
import { purgeExpiredRecordings } from './services/recordingPolicy.service';

export function createApp(dbMode: 'external' | 'embedded' = 'external') {
  const app = express();
  app.set('trust proxy', 1);

  const allowedOrigins = env.CORS_ORIGIN.split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);

  app.use(
    helmet({
      crossOriginResourcePolicy: false,
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'", "'unsafe-inline'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:', 'blob:'],
          mediaSrc: ["'self'", 'https:', 'http://127.0.0.1:*', 'http://localhost:*', 'blob:', 'data:'],
          connectSrc: ["'self'", 'https:', 'ws:', 'wss:', 'http://127.0.0.1:*', 'http://localhost:*'],
        },
      },
    })
  );
  app.use(
    cors({
      origin:
        env.CORS_ORIGIN.trim() === '*'
          ? true
          : [
              ...allowedOrigins,
              'http://127.0.0.1:15173',
              'http://localhost:15173',
              'http://localhost:5173',
              'app://.',
            ],
      credentials: true,
      exposedHeaders: ['Content-Range', 'Accept-Ranges', 'Content-Length', 'Content-Disposition'],
    })
  );
  app.use(express.json({ limit: '50mb' }));
  app.use(express.urlencoded({ extended: true }));
  if (env.NODE_ENV !== 'test') {
    app.use(morgan('dev'));
  }

  app.get('/api/health', async (_req, res) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      res.json({
        success: true,
        status: 'ok',
        database: { connected: true, mode: dbMode },
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      res.status(503).json({
        success: false,
        status: 'degraded',
        database: { connected: false, error: err instanceof Error ? err.message : 'Unknown DB error' },
      });
    }
  });

  app.use('/api/auth', authRouter);
  app.use('/api/imports', importsRouter);
  app.use('/api/leads', leadsRouter);
  app.use('/api/devices', devicesRouter);
  app.use('/api/calls', callsRouter);
  app.use('/api/followups', followUpsRouter);
  app.use('/api/analytics', analyticsRouter);
  app.use('/api/team', teamRouter);
  app.use('/api/settings', settingsRouter);
  app.use('/api/recordings', recordingsRouter);
  app.use('/api/autodialer', autoDialerRouter);
  app.use('/api/teams', teamsRouter);
  app.use('/api/panels', panelsRouter);

  const frontendDist = path.resolve(__dirname, '../../frontend/dist');
  if (env.NODE_ENV === 'production' && fs.existsSync(path.join(frontendDist, 'index.html'))) {
    app.use(express.static(frontendDist));
    app.get(/^\/(?!api|ws).*/, (_req, res) => {
      res.sendFile(path.join(frontendDist, 'index.html'));
    });
  }

  app.use(errorHandler);
  return app;
}

async function bootstrap() {
  const { mode } = await ensureDatabaseReady();
  await prisma.$connect();
  await ensureSeedData(prisma);

  const app = createApp(mode);
  const server = http.createServer(app);
  server.requestTimeout = 300000;
  server.headersTimeout = 60000;
  attachWebSocketHub(server);

  const retentionTimer = setInterval(() => {
    purgeExpiredRecordings().catch((err) => {
      console.error('[CallFlow Retention] Cleanup failed:', err);
    });
  }, 6 * 60 * 60 * 1000);
  retentionTimer.unref();

  server.listen(env.PORT, '0.0.0.0', () => {
    console.log(`[CallFlow Backend] Running on http://localhost:${env.PORT} (PostgreSQL mode: ${mode})`);
  });

  const shutdown = async () => {
    console.log('[CallFlow Backend] Shutting down...');
    server.close();
    await prisma.$disconnect();
    await stopEmbeddedDatabase();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (require.main === module) {
  bootstrap().catch((err) => {
    console.error('[CallFlow Backend] Fatal startup error:', err);
    process.exit(1);
  });
}
