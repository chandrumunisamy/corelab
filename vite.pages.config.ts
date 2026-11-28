import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  root: 'site',
  base: './',
  publicDir: false,
  plugins: [react()],
  build: { outDir: '../dist-pages', emptyOutDir: true },
});
