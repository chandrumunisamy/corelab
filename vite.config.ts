import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  cacheDir: process.env.CORELAB_API_PORT ? 'node_modules/.vite-e2e-' + process.env.CORELAB_API_PORT : undefined,
  server: { port: 5174, strictPort: true, proxy: { '/api': { target: 'http://127.0.0.1:' + (process.env.CORELAB_API_PORT ?? '3001'), changeOrigin: true } } },
});
