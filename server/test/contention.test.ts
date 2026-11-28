import test from 'node:test';
import assert from 'node:assert/strict';
import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { Temporal } from '@js-temporal/polyfill';

test('separate API processes cannot reserve the same block or charge both grants', async () => {
  const directory = mkdtempSync(resolve(tmpdir(), 'corelab-contention-'));
  const dbPath = resolve(directory, 'test.sqlite');
  const workers: ChildProcess[] = [];
  const startWorker = async () => {
    const worker = fork(fileURLToPath(new URL('./fixtures/worker.ts', import.meta.url)), [dbPath], { execArgv: ['--import', 'tsx'] });
    workers.push(worker);
    const port = await Promise.race([
      once(worker, 'message').then(([port]) => port),
      once(worker, 'exit').then(([code]) => { throw new Error('API worker exited early: ' + code); }),
    ]);
    return `http://127.0.0.1:${port}/api`;
  };

  try {
    const bases = [await startWorker(), await startWorker()];
    const users = ['u1', 'u5'];
    const cookies = await Promise.all(bases.map(async (base, index) => {
      const session = await fetch(base + '/session/switch', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId: users[index] }),
      });
      return session.headers.get('set-cookie')!.split(';')[0];
    }));
    const start = Temporal.Now.plainDateISO('America/New_York').add({ days: 3 })
      .toZonedDateTime({ timeZone: 'America/New_York', plainTime: '08:00' }).toInstant().toString({ smallestUnit: 'millisecond' });
    const responses = await Promise.all(bases.map((base, index) => fetch(base + '/bookings', {
      method: 'POST', headers: { 'content-type': 'application/json', cookie: cookies[index] },
      body: JSON.stringify({ instrumentId: 'i1', grantId: ['g1', 'g4'][index], start, hours: 4 }),
    })));
    assert.deepEqual(responses.map((response) => response.status).sort(), [200, 409]);
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const result = db.prepare('SELECT count(*) AS entries, sum(charges.amount) AS total FROM bookings JOIN charges ON charges.reference = bookings.id WHERE bookings.start = ? AND bookings.instrument_id = ?')
        .get(start, 'i1')!;
      assert.equal(result.entries, 1);
      assert.equal(result.total, 340);
      const balances = db.prepare("SELECT balance FROM grants WHERE id IN ('g1','g4') ORDER BY id").all().map((row) => row.balance);
      assert.deepEqual(balances, responses[0].ok ? [18080, 11500] : [18420, 11160]);
    } finally { db.close(); }
  } finally {
    await Promise.all(workers.map(async (worker) => {
      if (worker.exitCode !== null) return;
      const closed = once(worker, 'exit');
      if (worker.connected) worker.disconnect();
      await closed;
    }));
    rmSync(directory, { recursive: true, force: true });
  }
});
