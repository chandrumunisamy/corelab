import express from 'express';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createApp } from './app.ts';
import { registerSandbox } from './sandbox.ts';
export { createApp } from './app.ts';

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const demo = process.argv.includes('--demo') || process.env.CORELAB_AUTH_MODE === 'demo';
  const app = express();
  app.disable('x-powered-by');
  if (demo) registerSandbox(app);
  const { app: workspace, db } = createApp({ dbPath: process.env.REGISTRY_DB_PATH, authMode: demo ? 'demo' : 'oidc' });
  app.use(workspace);
  if (process.argv.includes('--serve')) {
    const assets = resolve('dist');
    app.use(express.static(assets, { index: false }));
    app.get('/{*path}', (_req, res) => res.sendFile(resolve(assets, 'index.html')));
  }
  const port = Number(process.env.PORT || 3001);
  const host = demo ? '127.0.0.1' : process.env.CORELAB_HOST ?? '127.0.0.1';
  const server = app.listen(port, host, () => console.log(`CoreLab listening on http://${host}:${port}`));
  const stop = () => server.close(() => { db.close(); });
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}
