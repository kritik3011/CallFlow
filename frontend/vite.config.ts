import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  base: './',
  server: {
    host: '127.0.0.1',
    port: 15173,
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:14850',
        changeOrigin: true,
        timeout: 180000,
        proxyTimeout: 180000,
      },
      '/ws': {
        target: 'ws://127.0.0.1:14850',
        ws: true,
      },
    },
  },
});
