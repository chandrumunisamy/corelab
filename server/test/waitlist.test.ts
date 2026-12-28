import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { Temporal } from '@js-temporal/polyfill';
import { createApp } from '../src/app.ts';

async function scenario(t: TestContext) {
  const { app, db, store } = createApp({ dbPath: ':memory:', authMode: 'demo' });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  t.after(() => {
    server.close();
    db.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = 'http://127.0.0.1:' + address.port + '/api';
  async function post(userId: string, path: string, body: object = {}) {
    const headers = { 'content-type': 'application/json' };
    const login = await fetch(base + '/session/switch', {
      method: 'POST',
      headers,
      body: JSON.stringify({ userId }),
    });
    const cookie = login.headers.get('set-cookie')!.split(';')[0];
    const response = await fetch(base + path, {
      method: 'POST',
      headers: { ...headers, cookie },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  }
  const zone = 'America/New_York';
  const start = Temporal.Now.plainDateISO(zone)
    .add({ days: 3 })
    .toZonedDateTime({ timeZone: zone, plainTime: '08:00' })
    .toInstant()
    .toString({ smallestUnit: 'millisecond' });
  const original = await post('u1', '/bookings', {
    instrumentId: 'i1',
    grantId: 'g1',
    hours: 4,
    start,
  });
  assert.equal(original.status, 200);
  const path = '/bookings/' + original.body.id;
  const join = (grantId = 'g4', amount = 340) =>
    post('u5', path + '/waitlist', { action: 'join', grantId, amount });
  const cancel = () => post('u1', path + '/cancel');
  const waiting = () => db.prepare('SELECT * FROM waitlist').all().length;
  const active = () =>
    store
      .all('bookings')
      .filter((b) => b.start === start && b.instrumentId === 'i1' && b.status === 'booked');
  return { join, cancel, waiting, active, store, path, post, db };
}

test('joining is free and repeated requests produce one replacement booking', async (t) => {
  const { join, cancel, waiting, active, store } = await scenario(t);
  const before = store.get('grants', 'g4')!.balance;
  assert.equal((await join()).status, 200);
  assert.equal((await join()).status, 200);
  assert.equal(waiting(), 1);
  assert.equal(store.get('grants', 'g4')!.balance, before);
  assert.equal((await cancel()).status, 200);
  assert.equal((await cancel()).status, 200);
  assert.deepEqual(
    active().map((b) => b.userId),
    ['u5'],
  );
  assert.equal(store.get('grants', 'g4')!.balance, before - 340);
  assert.equal(waiting(), 0);
});

test('invalid consent, wrong funding and leaving the queue', async (t) => {
  const { join, post, path, cancel, waiting, active } = await scenario(t);
  assert.equal((await join('g1')).status, 403);
  assert.equal((await join('g4', 1)).status, 422);
  assert.equal((await join()).status, 200);
  assert.equal((await post('u5', path + '/waitlist', { action: 'leave' })).status, 200);
  await cancel();
  assert.equal(waiting(), 0);
  assert.equal(active().length, 0);
});

test('a depleted grant is skipped when the slot opens', async (t) => {
  const { join, cancel, store, waiting, active } = await scenario(t);
  await join();
  store.put('grants', { ...store.get('grants', 'g4')!, balance: 0 });
  assert.equal((await cancel()).status, 200);
  assert.equal(active().length, 0);
  assert.equal(store.get('grants', 'g4')!.balance, 0);
  assert.equal(waiting(), 0);
});

test('an unexpected write error rolls back both the cancellation and promotion', async (t) => {
  const { join, cancel, store, active, db, waiting } = await scenario(t);
  await join();
  const before = store.get('grants', 'g4')!.balance;
  db.exec(
    "CREATE TRIGGER fail_booking BEFORE INSERT ON bookings BEGIN SELECT RAISE(ABORT,'test write failure'); END",
  );
  assert.equal((await cancel()).status, 500);
  assert.equal(waiting(), 1);
  assert.deepEqual(
    active().map((b) => b.userId),
    ['u1'],
  );
  assert.equal(store.get('grants', 'g4')!.balance, before);
});
