import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.ts';

export async function fixture(t: any) {
  const { app, db, store } = createApp({ dbPath: ':memory:', authMode: 'demo' });
  const server = app.listen(0);
  await new Promise<void>((r) => server.once('listening', r));
  t.after(() => {
    server.close();
    db.close();
  });
  const base = `http://127.0.0.1:${(server.address() as any).port}`;

  const cookies = new Map<string, string>();
  async function session(userId: string) {
    const cached = cookies.get(userId);
    if (cached) return cached;
    const res = await fetch(base + '/api/session/switch', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId }),
    });
    const cookie = res.headers.get('set-cookie')!.split(';')[0];
    cookies.set(userId, cookie);
    return cookie;
  }

  async function api(path: string, body?: unknown, user = 'u1') {
    const response = await fetch(base + '/api' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json', cookie: await session(user) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return {
      status: response.status,
      body: response.headers.get('content-type')?.includes('json') ? await response.json() : await response.text(),
    };
  }
  return { api, db, store, base, session };
}

test('bootstrap publishes the scoped instrument directory', async (t) => {
  const { api } = await fixture(t);
  const { status, body } = await api('/bootstrap');
  assert.equal(status, 200);
  assert.equal(body.instruments.length, 18);
  assert.equal(new Set(body.instruments.map((i: any) => i.name)).size, 18);
  assert.ok(new Set(body.instruments.map((i: any) => i.department)).size >= 10);
  assert.equal(body.user.id, 'u1');
  assert.equal(body.users.length, 7);
  assert(body.grants.every((g: any) => g.userId === 'u1'));
  assert(body.certifications.some((c: any) => c.instrumentId === 'i1' && c.userId === 'u1'));
  assert.equal((await api('/health')).body.status, 'ok');
});


test('anonymous requests have no identity and logout revokes the server session', async (t) => {
  const { base, session, db } = await fixture(t);
  assert.equal((await fetch(base + '/api/bootstrap')).status, 401);
  const cookie = await session('u1');
  assert.equal((await fetch(base + '/api/bootstrap', { headers: { cookie } })).status, 200);
  const logout = await fetch(base + '/api/session/logout', { method: 'POST', headers: { cookie } });
  assert.equal(logout.status, 200);
  assert.equal((await fetch(base + '/api/bootstrap', { headers: { cookie } })).status, 401);
  assert.equal(db.prepare('SELECT count(*) AS n FROM sessions').get()?.n, 0);
});

test('a custodian sees and manages only their assigned facility', async (t) => {
  const { api } = await fixture(t);
  const { body } = await api('/bootstrap', undefined, 'u2');
  assert.equal(body.user.id, 'u2');
  assert(body.instruments.every((item: { facility: { id: string } }) => item.facility.id === 'materials'));
  assert(body.bookings.every((booking: { instrumentId: string }) => booking.instrumentId !== 'i3'));
  assert.equal((await api('/certifications', { userId: 'u1', instrumentId: 'i3' }, 'u2')).status, 403);
  assert.equal((await api('/certifications', { userId: 'u1', instrumentId: 'i3' }, 'u7')).status, 200);
  const researcher = (await api('/bootstrap')).body;
  assert(researcher.bookings.every((booking: { userId: string }) => booking.userId === 'u1'));
});

test('session expiry and accepted write origins are checked server-side', async (t) => {
  const { base, session, db } = await fixture(t);
  const cookie = await session('u1');
  db.exec('UPDATE sessions SET expires_at = 0');
  assert.equal((await fetch(base + '/api/bootstrap', { headers: { cookie } })).status, 401);
  const denied = await fetch(base + '/api/session/switch', {
    method: 'POST', headers: { origin: 'https://outside.invalid', 'content-type': 'application/json' }, body: JSON.stringify({ userId: 'u1' }),
  });
  assert.equal(denied.status, 403);
});


test('sample submission retries keep one sample and one debit', async (t) => {
  const { base, session, store } = await fixture(t);
  const cookie = await session('u1');
  const args = { instrumentId: 'i2', grantId: 'g1', name: 'Reference material', matrix: 'Solution', preparation: 'Dilution', measurement: 'Quantification', count: 2 };
  const headers = { cookie, 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() };
  const before = store.get('grants', 'g1')!.balance;
  async function submit(input: typeof args) {
    return fetch(base + '/api/samples', { method: 'POST', headers, body: JSON.stringify(input) });
  }
  const [first, duplicate] = await Promise.all([submit(args), submit(args)]);
  assert.equal(first.status, 200);
  assert.equal(duplicate.status, 200);
  assert.equal((await first.json()).id, (await duplicate.json()).id);
  assert.equal((await submit({ ...args, count: 3 })).status, 409);
  assert.equal(store.get('grants', 'g1')!.balance, before - 120);
});
