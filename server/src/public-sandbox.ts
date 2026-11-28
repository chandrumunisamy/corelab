import express from 'express';
import { registerSandbox } from './sandbox.ts';

const origin = new URL(process.env.CORELAB_PAGES_ORIGIN ?? 'https://chandrumunisamy.github.io').origin;
const app = express();
app.disable('x-powered-by');
app.get('/health', (_req, res) => res.json({ status: 'ok', service: 'corelab-refund-sandbox' }));

app.use('/api/sandbox/refund', (req, res, next) => {
  res.vary('Origin');
  const requestOrigin = req.get('origin');
  if (requestOrigin && requestOrigin !== origin) {
    res.status(403).json({ error: 'Open the CoreLab project page to run this sandbox.' });
    return;
  }
  if (requestOrigin === origin) {
    res.set('Access-Control-Allow-Origin', origin);
    res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.set('Access-Control-Allow-Headers', 'Content-Type');
  }
  if (req.method === 'OPTIONS') { res.sendStatus(204); return; }
  next();
});

registerSandbox(app, { allowCrossSiteFrom: origin });

export default app;
