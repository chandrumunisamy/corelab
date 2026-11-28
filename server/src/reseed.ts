import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createApp } from './app.ts';

const path = resolve(process.argv[2] ?? 'data/fresh-demo.sqlite');
if (existsSync(path)) throw new Error('Choose a new SQLite path. Reseeding preserves existing databases.');
const { db, store } = createApp({ dbPath: path, authMode: 'demo' });
console.log(`Created ${path} with ${store.all('instruments').length} instruments.`);
db.close();
