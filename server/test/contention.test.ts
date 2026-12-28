import test from 'node:test';
import assert from 'node:assert/strict';
import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { Temporal } from '@js-temporal/polyfill';

async function race(reverse: boolean, swapWorkers: boolean) {
  const directory = mkdtempSync(resolve(tmpdir(), 'corelab-contention-'));
  const dbPath = resolve(directory, 'test.sqlite');
  const workers: ChildProcess[] = [];
  const startWorker = async () => {
    const worker = fork(fileURLToPath(new URL('./fixtures/worker.ts', import.meta.url)), [dbPath], {
      execArgv: ['--import', 'tsx'],
    });
    workers.push(worker);
    const port = await Promise.race([
      once(worker, 'message').then(([port]) => port),
      once(worker, 'exit').then(([code]) => {
        throw new Error('API worker exited early: ' + code);
      }),
    ]);
    return `http://127.0.0.1:${port}/api`;
  };

  try {
    const bases = [await startWorker(), await startWorker()];
    // Rotate users between server processes independently of request order.
    if (swapWorkers) bases.reverse();
    const users = ['u1', 'u5'];
    const cookies = await Promise.all(
      bases.map(async (base, index) => {
        const session = await fetch(base + '/session/switch', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ userId: users[index] }),
        });
        return session.headers.get('set-cookie')!.split(';')[0];
      }),
    );
    const start = Temporal.Now.plainDateISO('America/New_York')
      .add({ days: 3 })
      .toZonedDateTime({ timeZone: 'America/New_York', plainTime: '08:00' })
      .toInstant()
      .toString({ smallestUnit: 'millisecond' });
    const order = reverse ? [1, 0] : [0, 1];
    const responses = await Promise.all(
      order.map((index) =>
        fetch(bases[index] + '/bookings', {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie: cookies[index] },
          body: JSON.stringify({
            instrumentId: 'i1',
            grantId: ['g1', 'g4'][index],
            start,
            hours: 4,
          }),
        }),
      ),
    );
    // Restore the original applicant order before checking which account was debited.
    if (reverse) responses.reverse();
    assert.deepEqual(responses.map((response) => response.status).sort(), [200, 409]);
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const bookings = db
        .prepare(
          'SELECT count(*) AS reservations FROM bookings WHERE start = ? AND instrument_id = ?',
        )
        .get(start, 'i1')!;
      assert.equal(bookings.reservations, 1);
      const result = db
        .prepare(
          'SELECT count(*) AS entries, sum(charges.amount) AS total FROM bookings JOIN charges ON charges.reference = bookings.id WHERE bookings.start = ? AND bookings.instrument_id = ?',
        )
        .get(start, 'i1')!;
      assert.equal(result.entries, 1);
      assert.equal(result.total, 340);
      const balances = db
        .prepare("SELECT balance FROM grants WHERE id IN ('g1','g4') ORDER BY id")
        .all()
        .map((row) => row.balance);
      assert.deepEqual(balances, responses[0].ok ? [18080, 11500] : [18420, 11160]);
      return {
        start,
        firstSent: reverse ? 'B' : 'A',
        swapWorkers,
        statuses: responses.map((r) => r.status),
        bookings: Number(bookings.reservations),
        charges: Number(result.entries),
        amount: Number(result.total),
      };
    } finally {
      db.close();
    }
  } finally {
    await Promise.all(
      workers.map(async (worker) => {
        if (worker.exitCode !== null) return;
        const closed = once(worker, 'exit');
        if (worker.connected) worker.disconnect();
        await closed;
      }),
    );
    rmSync(directory, { recursive: true, force: true });
  }
}

test('separate API processes cannot reserve the same block or charge both grants', async () => {
  // A recorded run is opt-in. Each attempt gets a fresh database and worker pair.
  const attempts = Number(process.env.CORELAB_RACE_TRIALS ?? 1);
  assert.ok(Number.isInteger(attempts) && attempts > 0 && attempts <= 100);
  const trials = [];
  for (let i = 0; i < attempts; i++) trials.push(await race(i % 2 === 1, i % 4 >= 2));
  if (process.env.CORELAB_RECORD_RACES === '1') {
    writeFileSync(
      new URL('../../site/booking-run.json', import.meta.url),
      JSON.stringify(trials, null, 2) + '\n',
    );
  }
});
