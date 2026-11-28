import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync, backup } from 'node:sqlite';

const input = process.argv[2];
const output = process.argv[3];
if (!input || !output || !existsSync(input) || existsSync(output)) {
  throw new Error('Usage: npm run backup -- <existing database> <new backup file>');
}
const source = new DatabaseSync(resolve(input), { readOnly: true });
try { await backup(source, resolve(output)); }
finally { source.close(); }
const copy = new DatabaseSync(resolve(output), { readOnly: true });
try {
  if (copy.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok' || copy.prepare('PRAGMA foreign_key_check').all().length) {
    throw new Error('Backup failed SQLite integrity checks.');
  }
  console.log('Backup saved and checked: ' + resolve(output));
} finally { copy.close(); }
