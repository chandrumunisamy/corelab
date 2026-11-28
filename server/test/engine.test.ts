import { Temporal } from '@js-temporal/polyfill';
import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.ts';
import type { Store } from '../src/db.ts';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

let store: Store;
let server: Server;
let base = '';

beforeEach(async () => {
  const created = createApp({ dbPath: ':memory:', authMode: 'demo' });
  store = created.store;
  server = created.app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  store.db.close();
});

const call = async (method: string, path: string, body?: unknown, user = 'u1') => {
  const login = await fetch(base + '/api/session/switch', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId: user }),
  });
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  const r = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: await r.text(), headers: r.headers };
};

const startIn = (hours: number) => Temporal.Now.plainDateISO('America/New_York').add({ days: Math.ceil(hours / 24) + 2 })
  .toZonedDateTime({ timeZone: 'America/New_York', plainTime: '08:00' }).toInstant().toString({ smallestUnit: 'millisecond' });

describe('session switching and cookie auth', () => {
  test('POST /api/session/switch issues an opaque HttpOnly session cookie that authenticates bootstrap and CSV export', async () => {
    const sw = await fetch(base + '/api/session/switch', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userId: 'u3' }),
    });
    assert.equal(sw.status, 200);
    const cookie = sw.headers.get('set-cookie')?.split(';')[0] ?? '';
    assert.match(cookie, /^corelab_session=[0-9a-f]{64}$/);
    assert.match(sw.headers.get('set-cookie')!, /HttpOnly/);

    const boot = await fetch(base + '/api/bootstrap', { headers: { cookie } });
    const finance = await boot.json();
    assert.equal(finance.user.role, 'finance');
    assert.ok(finance.charges.length >= 3);

    const batch = await fetch(base + '/api/finance/batches', {
      method: 'POST', headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ facilityId: 'materials' }),
    });
    assert.equal(batch.status, 200, await batch.clone().text());
    const { id } = await batch.json();
    const csvRes = await fetch(base + '/api/finance/batches/' + id + '/export', { headers: { cookie } });
    assert.equal(csvRes.status, 200);
    assert.match(await csvRes.text(), /batch_id.*charge_id.*grant_code/);

    const bad = await fetch(base + '/api/bootstrap');
    assert.equal(bad.status, 401);
  });
});

describe('booking engine & relational integrity', () => {
  test('books a certified researcher on a free scheduled instrument and charges the grant', async () => {
    const before = store.get('grants', 'g1')!.balance;
    const res = await call('POST', '/api/bookings', { instrumentId: 'i1', grantId: 'g1', start: startIn(72), hours: 4 });
    assert.equal(res.status, 200, res.body);
    const booking = JSON.parse(res.body);
    assert.equal(booking.status, 'booked');
    assert.equal(booking.amount, 85 * 4);
    assert.equal(store.get('grants', 'g1')!.balance, before - 340);
    assert.ok(store.all('charges').some((c) => c.reference === booking.id && c.amount === 340));
  });

  test('denies an uncertified researcher with a training path and audits the denial', async () => {
    // Grant approved access to i9 first so training check runs
    store.put('accessRequests', {
      id: 'req-test-i9',
      instrumentId: 'i9',
      userId: 'u1',
      reason: 'Cryo-EM check',
      status: 'approved',
      created: new Date().toISOString(),
    });
    const res = await call('POST', '/api/bookings', { instrumentId: 'i9', grantId: 'g1', start: startIn(72), hours: 4 });
    assert.equal(res.status, 403);
    const gate = JSON.parse(res.body);
    assert.equal(gate.code, 'training_required');
    assert.ok(Array.isArray(gate.path) && gate.path.length >= 1);
    assert.ok(store.all('audit').some((a) => a.action === 'denied' && a.entity.includes('i9')));
  });

  test('rejects off-grid start times on the 4-hour-block FIB-SEM', async () => {
    const offGrid = new Date(new Date(startIn(72)).getTime() + 3_600_000).toISOString();
    const res = await call('POST', '/api/bookings', { instrumentId: 'i1', grantId: 'g1', start: offGrid, hours: 4 });
    assert.equal(res.status, 409);
    assert.equal(JSON.parse(res.body).code, 'granularity');
  });

  test('two-researcher race on one block: exactly one wins, only the winner is charged', async () => {
    const start = startIn(96);
    const [a, b] = await Promise.all([
      call('POST', '/api/bookings', { instrumentId: 'i1', grantId: 'g1', start, hours: 4 }, 'u1'),
      call('POST', '/api/bookings', { instrumentId: 'i1', grantId: 'g4', start, hours: 4 }, 'u5'),
    ]);
    const statuses = [a.status, b.status].sort();
    assert.deepEqual(statuses, [200, 409], `one must win, one must lose: ${a.status}/${b.status}`);
    const contested = store
      .all('bookings')
      .filter((bk) => bk.instrumentId === 'i1' && bk.status === 'booked' && bk.start.slice(0, 13) === start.slice(0, 13));
    assert.equal(contested.length, 1);
    const winnerId = contested[0].id;
    const debited = store.all('charges').filter((c) => c.reference === winnerId).reduce((s, c) => s + c.amount, 0);
    assert.equal(debited, 340);
  });

  test('expired grant is refused at booking start, not at bill time', async () => {
    const res = await call('POST', '/api/bookings', { instrumentId: 'i1', grantId: 'g3', start: startIn(72), hours: 4 });
    assert.equal(res.status, 403);
    assert.equal(JSON.parse(res.body).code, 'grant_expired');
  });

  test('cancelling a booking refunds the grant and appends a ledger correction', async () => {
    const create = JSON.parse(
      (await call('POST', '/api/bookings', { instrumentId: 'i1', grantId: 'g1', start: startIn(120), hours: 4 })).body,
    );
    const before = store.get('grants', 'g1')!.balance;
    const res = await call('POST', `/api/bookings/${create.id}/cancel`, {});
    assert.equal(res.status, 200, res.body);
    assert.equal(store.get('grants', 'g1')!.balance, before + 340);
    assert.ok(store.all('charges').some((c) => c.amount === -340 && c.status === 'refunded'));
    assert.equal(store.get('bookings', create.id)!.status, 'cancelled');
  });

  test('maintenance window cancels overlapping bookings and refunds grants', async () => {
    const start = startIn(144);
    const create = JSON.parse((await call('POST', '/api/bookings', { instrumentId: 'i1', grantId: 'g1', start, hours: 4 })).body);
    const before = store.get('grants', 'g1')!.balance;
    const maint = await call(
      'POST',
      '/api/instruments/i1/maintenance',
      {
        start: new Date(new Date(start).getTime() - 3_600_000).toISOString(),
        end: new Date(new Date(start).getTime() + 8 * 3_600_000).toISOString(),
        reason: 'Ion column rebuild',
      },
      'u2',
    );
    assert.equal(maint.status, 200);
    assert.equal(store.get('bookings', create.id)!.status, 'cancelled');
    assert.equal(store.get('grants', 'g1')!.balance, before + 340);
    assert.equal(store.get('instruments', 'i1')!.status, 'available');
    const following = await call('POST', '/api/bookings', {
      instrumentId: 'i1', grantId: 'g1', start: startIn(180), hours: 4,
    });
    assert.equal(following.status, 200, following.body);
  });
});

describe('sample queue fairness', () => {
  test('submits a complete sample form with atomic per-sample charge', async () => {
    const before = store.get('grants', 'g1')!.balance;
    const res = await call('POST', '/api/samples', {
      instrumentId: 'i2',
      grantId: 'g1',
      name: 'Peptide A',
      count: 4,
      matrix: 'Proteins',
      preparation: 'Trypsin digest',
      measurement: 'LC-MS/MS',
    });
    assert.equal(res.status, 200, res.body);
    const sample = JSON.parse(res.body);
    assert.equal(sample.status, 'waiting');
    assert.equal(sample.amount, (48 + 12) * 4);
    assert.equal(store.get('grants', 'g1')!.balance, before - 240);
  });

  test('returns an incomplete submission with validation error', async () => {
    const res = await call('POST', '/api/samples', {
      instrumentId: 'i2',
      grantId: 'g1',
      name: '',
      count: 2,
      matrix: '',
      preparation: '',
      measurement: '',
    });
    assert.equal(res.status, 422);
    assert.equal(JSON.parse(res.body).code, 'invalid_submission');
  });

  test('home-department priority beats fresh cross-department submission, while 8-day aged network stays ahead', async () => {
    // i2 belongs to Chemistry (u6). Submit fresh Chemistry sample and fresh Materials Science sample (u1).
    const resChem = await call(
      'POST',
      '/api/samples',
      {
        instrumentId: 'i2',
        grantId: 'g5',
        name: 'Chemistry fresh',
        count: 1,
        matrix: 'Solutions',
        preparation: 'n/a',
        measurement: 'LC-MS/MS',
      },
      'u6',
    );
    const resNet = await call(
      'POST',
      '/api/samples',
      {
        instrumentId: 'i2',
        grantId: 'g1',
        name: 'Materials fresh',
        count: 1,
        matrix: 'Solutions',
        preparation: 'n/a',
        measurement: 'LC-MS/MS',
      },
      'u1',
    );
    assert.equal(resChem.status, 200);
    assert.equal(resNet.status, 200);
    const chemPos = store.get('samples', JSON.parse(resChem.body).id)!.position;
    const netPos = store.get('samples', JSON.parse(resNet.body).id)!.position;
    const agedSeedPos = store.get('samples', 'smp-seed-01')!.position;
    assert.ok(agedSeedPos < chemPos, `8-day aged network (${agedSeedPos}) stays ahead of fresh home (${chemPos})`);
    assert.ok(chemPos < netPos, `fresh home-dept (${chemPos}) ranks ahead of fresh network (${netPos})`);
  });
});

test('canonical timestamps reject alternate offsets for the same block and allow adjacent blocks', async () => {
  const start = startIn(120);
  const args = { instrumentId: 'i1', grantId: 'g1', hours: 4 };
  const first = await call('POST', '/api/bookings', { ...args, start });
  assert.equal(first.status, 200, first.body);
  const offset = Temporal.Instant.from(start).toZonedDateTimeISO('America/New_York').toString({ timeZoneName: 'never' });
  const collision = await call('POST', '/api/bookings', { ...args, start: offset });
  assert.equal(collision.status, 409);
  const adjacent = await call('POST', '/api/bookings', { ...args, start: Temporal.Instant.from(start).add({ hours: 4 }).toString() });
  assert.equal(adjacent.status, 200, adjacent.body);
});

test('availability and reservation both reject a certification that expires during the block', async () => {
  const start = startIn(110);
  const certification = store.get('certifications', 'cert1')!;
  certification.expires = Temporal.Instant.from(start).add({ hours: 1 }).toString();
  store.put('certifications', certification);
  const day = Temporal.Instant.from(start).toZonedDateTimeISO('America/New_York').toPlainDate().toString();
  const availability = await call('GET', '/api/instruments/i1/availability?grantId=g1&day=' + day);
  assert.equal(availability.status, 200, availability.body);
  assert.equal(JSON.parse(availability.body).slots.find((slot: { start: string }) => slot.start === start).unavailable, 'Certification required');
  const booking = await call('POST', '/api/bookings', { instrumentId: 'i1', grantId: 'g1', start, hours: 4 });
  assert.equal(booking.status, 403);
});
