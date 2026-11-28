import { defineConfig } from '@playwright/test';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync } from 'node:fs';

const db = resolve(mkdtempSync(resolve(tmpdir(), 'corelab-e2e-')), 'test.sqlite');

const webPort = process.env.CORELAB_E2E_WEB_PORT ?? '5174';
const apiPort = process.env.CORELAB_E2E_API_PORT ?? '3001';
const origin = 'http://localhost:' + webPort;

export default defineConfig({
  testDir: 'e2e',
  timeout: 30_000,
  use: {
    baseURL: origin,
    channel: process.env.PLAYWRIGHT_CHANNEL,
    trace: 'retain-on-failure',
  },
  webServer: [
    { command: 'npm run dev:server', url: 'http://127.0.0.1:' + apiPort + '/api/health', env: { REGISTRY_DB_PATH: db, PORT: apiPort, CORELAB_ORIGIN: origin }, timeout: 60_000 },
    { command: 'npm run dev:web -- --bypass-lock --port ' + webPort, url: origin, env: { CORELAB_API_PORT: apiPort }, timeout: 60_000 },
  ],
});
