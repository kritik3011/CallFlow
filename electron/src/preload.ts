import { contextBridge, ipcRenderer } from 'electron';

const port = process.env.PORT || '14850';

contextBridge.exposeInMainWorld('electronAPI', {
  backendUrl: `http://127.0.0.1:${port}/api`,
  platform: process.platform,
  showNotification: (title: string, body: string) => {
    ipcRenderer.send('show-notification', { title, body });
  },
});
