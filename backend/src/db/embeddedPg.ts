import net from 'net';
import path from 'path';
import fs from 'fs';
import { execFileSync } from 'child_process';
import { env } from '../config/env';
import { setPrismaDatabaseUrl } from './prisma';

interface EmbeddedPostgresInstance {
  initialise(): Promise<void>;
  start(): Promise<void>;
  stop(): Promise<void>;
  createDatabase(name: string): Promise<void>;
}

interface EmbeddedPostgresOptions {
  databaseDir: string;
  user: string;
  password: string;
  port: number;
  persistent: boolean;
  initdbFlags?: string[];
  onLog?: (msg: string) => void;
}

type EmbeddedPostgresConstructor = new (options?: Partial<EmbeddedPostgresOptions>) => EmbeddedPostgresInstance;

let pgInstance: EmbeddedPostgresInstance | null = null;

function canConnectTcp(host: string, port: number, timeoutMs = 800): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('timeout', () => {
      socket.destroy();
      resolve(false);
    });
    socket.once('error', () => {
      socket.destroy();
      resolve(false);
    });
    socket.connect(port, host);
  });
}

function canBindPort(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.listen(port, host, () => {
      srv.close(() => resolve(true));
    });
  });
}

function findFreePort(host = '127.0.0.1'): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, host, () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 15433;
      srv.close(() => resolve(port));
    });
  });
}

function parseDatabaseUrl(urlStr: string): { host: string; port: number; dbName: string; user: string; password: string } {
  const parsed = new URL(urlStr);
  return {
    host: parsed.hostname || 'localhost',
    port: Number(parsed.port || 5432),
    dbName: parsed.pathname.replace(/^\//, '') || 'callflow_crm',
    user: decodeURIComponent(parsed.username || 'postgres'),
    password: decodeURIComponent(parsed.password || 'postgres'),
  };
}

export async function ensureDatabaseReady(): Promise<{ mode: 'external' | 'embedded' }> {
  const dbInfo = parseDatabaseUrl(env.DATABASE_URL);
  const externalAlreadyListening = await canConnectTcp(dbInfo.host, dbInfo.port);

  if (externalAlreadyListening) {
    return { mode: 'external' };
  }

  if (!env.USE_EMBEDDED_PG) {
    throw new Error(
      `PostgreSQL is not reachable at ${dbInfo.host}:${dbInfo.port} and USE_EMBEDDED_PG is disabled.`
    );
  }

  const dataDir = path.isAbsolute(env.EMBEDDED_PG_DATA_DIR)
    ? env.EMBEDDED_PG_DATA_DIR
    : path.resolve(process.cwd(), env.EMBEDDED_PG_DATA_DIR);

  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mod = require('embedded-postgres') as { default?: EmbeddedPostgresConstructor };
  const EmbeddedPostgres = (mod.default ?? mod) as EmbeddedPostgresConstructor;

  let port = dbInfo.port || env.EMBEDDED_PG_PORT;
  // Wait briefly in case a previous process is finishing shutdown on this port
  for (let attempt = 0; attempt < 10; attempt++) {
    if (await canBindPort('127.0.0.1', port)) break;
    if (await canConnectTcp('127.0.0.1', port)) {
      return { mode: 'external' };
    }
    await new Promise<void>((r) => setTimeout(r, 350));
  }
  if (!(await canBindPort('127.0.0.1', port))) {
    port = await findFreePort('127.0.0.1');
    const updatedUrl = new URL(env.DATABASE_URL);
    updatedUrl.hostname = '127.0.0.1';
    updatedUrl.port = String(port);
    setPrismaDatabaseUrl(updatedUrl.toString());
  }

  const pg = new EmbeddedPostgres({
    databaseDir: dataDir,
    user: dbInfo.user,
    password: dbInfo.password,
    port,
    persistent: true,
    initdbFlags: ['--encoding=UTF8', '--locale=C'],
    onLog: (msg: string) => {
      if (
        env.NODE_ENV === 'development' &&
        msg.toLowerCase().includes('error') &&
        !msg.includes('already exists')
      ) {
        console.error('[EmbeddedPG]', msg);
      }
    },
  });

  const isInitialized = fs.existsSync(path.join(dataDir, 'PG_VERSION'));
  if (!isInitialized) {
    await pg.initialise();
  } else {
    const stalePid = path.join(dataDir, 'postmaster.pid');
    if (fs.existsSync(stalePid)) {
      fs.unlinkSync(stalePid);
    }
  }

  try {
    await pg.start();
  } catch (err) {
    throw err instanceof Error
      ? err
      : new Error(`Embedded PostgreSQL failed to start on port ${port}`);
  }
  pgInstance = pg;

  // Create target database if it does not exist yet
  try {
    await pg.createDatabase(dbInfo.dbName);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    if (!message.toLowerCase().includes('already exists')) {
      throw err;
    }
  }

  // Ensure schema is synced with Prisma
  const backendRoot = path.resolve(__dirname, '../..');
  const prismaCli = path.join(backendRoot, 'node_modules', 'prisma', 'build', 'index.js');
  execFileSync(process.execPath, [prismaCli, 'db', 'push', '--skip-generate'], {
    cwd: backendRoot,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      DATABASE_URL: process.env.DATABASE_URL || env.DATABASE_URL,
      CHECKPOINT_DISABLE: '1',
      PRISMA_HIDE_UPDATE_MESSAGE: '1',
    },
    stdio: 'pipe',
  });

  return { mode: 'embedded' };
}

export async function stopEmbeddedDatabase(): Promise<void> {
  if (pgInstance) {
    const instance = pgInstance;
    pgInstance = null;
    await Promise.race([
      instance.stop().catch(() => {}),
      new Promise<void>((resolve) => setTimeout(resolve, 12000)),
    ]);
  }
}
