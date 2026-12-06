import { app, BrowserWindow, ipcMain, Notification, shell } from 'electron';
import path from 'path';
import { ChildProcess, fork } from 'child_process';
import http from 'http';

let mainWindow: BrowserWindow | null = null;
let backendProcess: ChildProcess | null = null;

const isDev = !app.isPackaged;
const BACKEND_PORT = process.env.PORT || '14850';
const BACKEND_URL = `http://127.0.0.1:${BACKEND_PORT}`;

function waitForBackend(timeoutMs = 30000): Promise<void> {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      const req = http.get(`${BACKEND_URL}/api/health`, (res) => {
        res.resume();
        if (res.statusCode && res.statusCode < 500) {
          resolve();
        } else {
          retry();
        }
      });
      req.on('error', retry);
      req.setTimeout(1000, () => {
        req.destroy();
        retry();
      });
    };

    const retry = () => {
      if (Date.now() - start > timeoutMs) {
        reject(new Error('Backend server did not respond within timeout'));
        return;
      }
      setTimeout(check, 500);
    };

    check();
  });
}

function startBackendInProd(): void {
  const backendEntry = path.join(process.resourcesPath, 'backend', 'dist', 'index.js');
  const pgDataDir = path.join(app.getPath('userData'), 'pgdata');

  backendProcess = fork(backendEntry, [], {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      NODE_ENV: 'production',
      PORT: BACKEND_PORT,
      EMBEDDED_PG_DATA_DIR: pgDataDir,
    },
    stdio: 'inherit',
  });
}

async function createWindow() {
  if (!isDev) {
    startBackendInProd();
    await waitForBackend();
  }

  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1024,
    minHeight: 700,
    title: 'CallFlow CRM — Sales Calling & Lead Management',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  if (isDev) {
    await mainWindow.loadURL('http://127.0.0.1:15173');
  } else {
    const indexHtml = path.join(process.resourcesPath, 'frontend', 'dist', 'index.html');
    await mainWindow.loadFile(indexHtml);
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

ipcMain.on('show-notification', (_event, payload: { title: string; body: string }) => {
  if (Notification.isSupported()) {
    new Notification({ title: payload.title, body: payload.body }).show();
  }
});

app.whenReady().then(() => {
  createWindow().catch((err) => {
    console.error('[Electron] Failed to start window:', err);
    app.quit();
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow().catch(console.error);
    }
  });
});

app.on('window-all-closed', () => {
  if (backendProcess) {
    backendProcess.kill();
    backendProcess = null;
  }
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
