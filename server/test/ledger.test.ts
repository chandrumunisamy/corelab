import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import test, { type TestContext } from 'node:test';
import { parse } from 'csv-parse/sync';
import type { Charge } from '../../shared/types.ts';
import { createApp } from '../src/app.ts';
import { iso, seed, Store } from '../src/db.ts';
import { grantAccounting, initializeLedger } from '../src/ledger.ts';

async function fixture(t: TestContext) {
  const { app, store, db } = createApp({ dbPath: ':memory:', authMode: 'demo' });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((done) => server.once('listening', done));
  t.after(async () => {
    await new Promise<void>((done, fail) => server.close((err) => err ? fail(err) : done()));
    db.close();
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;

  async function session(userId: string) {
    const auth = await fetch(base + '/session/switch', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ userId }),
    });
    assert.equal(auth.status, 200);
    const cookie = auth.headers.get('set-cookie')?.split(';')[0];
    assert(cookie);
    return async (path: string, body?: unknown) => {
      const response = await fetch(base + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { 'Content-Type': 'application/json', cookie },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return {
        status: response.status,
        payload: response.headers.get('Content-Type')?.includes('application/json') ? await response.json() : await response.text(),
      };
    };
  }

  return { store, db, session };
}

function assertAccounting(store: Store) {
  for (const grant of store.all('grants')) {
    const { opening, debits, credits } = grantAccounting(store, grant.id);
    assert.equal(Math.round((opening - debits + credits) * 100), Math.round(grant.balance * 100), grant.code);
  }
}

type LedgerFixture = Awaited<ReturnType<typeof fixture>>;
type LedgerSession = Awaited<ReturnType<LedgerFixture['session']>>;

async function reserve(researcher: LedgerSession) {
  const day = iso(5).slice(0, 10);
  const availability = await researcher(`/instruments/i1/availability?day=${day}&grantId=g1`);
  assert.equal(availability.status, 200, JSON.stringify(availability.payload));
  const start = availability.payload.slots.find((slot: { unavailable: string }) => !slot.unavailable)?.start;
  assert(start);
  const result = await researcher('/bookings', { instrumentId: 'i1', grantId: 'g1', start, hours: 4 });
  assert.equal(result.status, 200, JSON.stringify(result.payload));
  return result.payload as { id: string; amount: number; start: string; end: string };
}

const receiptHeader = 'batch_id,charge_id,result,reason\n';

/** Exercise the real batch/receipt routes, including any unrelated seeded charges. */
async function exportedRefund(t: TestContext) {
  const { db, store, session } = await fixture(t);
  const [researcher, finance] = await Promise.all([session('u1'), session('u3')]);
  const booking = await reserve(researcher);
  const debit = store.all('charges').find((c) => c.reference === booking.id)!;
  const create = async () => {
    const batch = await finance('/finance/batches', { facilityId: 'materials' });
    assert.equal(batch.status, 200, JSON.stringify(batch.payload));
    return batch.payload.id as string;
  };
  const decide = (batch: string, charge: string, result = 'accepted', reason = '') =>
    finance(`/finance/batches/${batch}/receipt`, { csv: receiptHeader + `${batch},${charge},${result},${reason}\n` });
  const initial = await create();
  const rows = parse((await finance(`/finance/batches/${initial}/export`)).payload, { columns: true }) as { charge_id: string }[];
  for (const row of rows) assert.equal((await decide(initial, row.charge_id)).status, 200);
  assert.equal((await researcher(`/bookings/${booking.id}/cancel`, {})).status, 200);
  const credit = String(db.prepare("SELECT charge_id FROM ledger_postings WHERE kind='cancellation' AND activity_id=?")
    .get(booking.id)!.charge_id);
  const batch = await create();
  const retry = (id: string) => `/finance/batches/${id}/retry-refund`;
  const correction = { chargeId: credit, note: 'Reopened the accounting period' };
  const history = async () => (await finance('/finance/batches')).payload.refundReviews;
  return { db, store, session, researcher, finance, debit, initial, credit, batch, decide, retry, correction, history };
}

test('rejected refund can be reviewed and exported again without issuing a second credit', async (t) => {
  const { db, store, finance, credit, batch, decide, retry, correction, history } = await exportedRefund(t);
  const exportFile = async (id: string) => (await finance(`/finance/batches/${id}/export`)).payload as string;
  const original = await exportFile(batch);
  const balances = () => ({
    grant: store.get('grants', 'g1')!.balance, charges: store.all('charges'),
    postings: db.prepare('SELECT * FROM ledger_postings ORDER BY id').all(),
  });
  const before = balances();
  assert.equal((await decide(batch, credit, 'rejected', 'Period closed')).status, 200);
  const response = await finance(retry(batch), correction);
  assert.equal(response.status, 200, JSON.stringify(response.payload));
  const next = response.payload.id;
  assert.notEqual(next, batch);
  assert.equal(await exportFile(next), original.replace(batch, next));
  assert.equal((await history())[0].decision, null);
  assert.equal((await decide(batch, credit)).status, 409);
  assert.deepEqual((await decide(batch, credit, 'rejected', 'Period closed')).payload, { imported: 0, unchanged: 1 });
  assert.deepEqual((await decide(next, credit)).payload, { imported: 1, unchanged: 0 });
  assert.deepEqual((await decide(next, credit)).payload, { imported: 0, unchanged: 1 });
  assert.equal((await history())[0].decision, 'accepted');
  assert.equal((await finance(retry(next), correction)).status, 409);
  assert.equal((await finance(retry(batch), correction)).payload.id, next);
  assert.equal(await exportFile(batch), original);
  assert.deepEqual(balances(), before);
  assertAccounting(store);
});

test('retry requires finance access, a rejected cancellation and a correction note', async (t) => {
  const { session, store, db, researcher, finance, debit, initial, credit, batch, decide, retry, correction } = await exportedRefund(t);
  store.put('users', { id: 'life-only', name: 'Life reviewer', department: 'Life', role: 'finance', initials: 'LR' });
  db.prepare("INSERT INTO memberships VALUES (?, 'life', 'finance')").run('life-only');
  const other = await session('life-only');
  assert.equal((await finance(retry(batch), correction)).status, 409); // Pending
  assert.equal((await finance(retry(initial), { ...correction, chargeId: debit.id })).status, 409);
  assert.equal((await decide(batch, credit, 'rejected', 'Period closed')).status, 200);
  assert.equal((await researcher(retry(batch), correction)).status, 403);
  assert.equal((await other(retry(batch), correction)).status, 404);
  assert.deepEqual((await other('/finance/batches')).payload.refundReviews, []);
  assert.equal((await finance(retry(initial), correction)).status, 404);
  for (const note of [null, '   ', 'x'.repeat(161)]) {
    assert.equal((await finance(retry(batch), { ...correction, note })).status, 422);
  }
  assert.equal(db.prepare('SELECT count(*) n FROM finance_refund_retries').get()?.n, 0);
});

test('repeated rejection creates a single chain and duplicate actions cannot fork it', async (t) => {
  const { db, store, finance, credit, batch, decide, retry, correction, history } = await exportedRefund(t);
  await decide(batch, credit, 'rejected', 'Closed');
  initializeLedger(store); // Reopening the project must retain unresolved exceptions.
  assert.equal((await history())[0].reason, 'Closed');
  const attempts = await Promise.all(Array.from({ length: 6 }, () => finance(retry(batch), correction)));
  const next = attempts[0].payload.id;
  assert(next && attempts.every((r) => r.status === 200 && r.payload.id === next));
  assert.equal((await finance(retry(batch), { ...correction, note: 'Conflicting edit' })).status, 409);
  assert.equal((await decide(next, credit, 'rejected', 'Missing approval')).status, 200);
  assert.equal((await history())[0].reason, 'Missing approval');
  const newId = (await finance(retry(next), { ...correction, note: 'Approval attached externally' })).payload.id;
  assert(newId && newId !== next);
  assert.equal((await finance('/finance/batches', { facilityId: 'materials' })).payload.id, newId);
  assert.equal((await decide(newId, credit)).status, 200);
  assert.equal((await finance('/finance/batches', { facilityId: 'materials' })).status, 409);
  assert.deepEqual(db.prepare(`
    SELECT batch_id, previous_batch_id, decision FROM finance_review_items
    WHERE charge_id = ? ORDER BY CASE decision WHEN 'accepted' THEN 2 ELSE previous_batch_id IS NOT NULL END
  `).all(credit).map((r) => [r.batch_id, r.previous_batch_id, r.decision]), [
    [batch, null, 'rejected'], [next, batch, 'rejected'], [newId, next, 'accepted'],
  ]);
  assert.equal(store.all('audit').filter((a) => a.action === 'refund_resubmitted').length, 2);
  assert.throws(() => db.prepare("UPDATE finance_refund_retries SET decision = 'accepted' WHERE batch_id = ?").run(next), /immutable/);
  assert.throws(() => db.prepare('DELETE FROM finance_refund_retries WHERE batch_id = ?').run(next), /immutable/);
});

test('retry and receipt validation roll back cleanly, including the audit trail', async (t) => {
  const { db, finance, credit, batch, decide, retry, correction, history } = await exportedRefund(t);
  await decide(batch, credit, 'rejected', 'Missing approval');
  const count = () => db.prepare(`SELECT (SELECT count(*) FROM finance_batches) AS batches,
    (SELECT count(*) FROM finance_refund_retries) AS retries, (SELECT count(*) FROM audit) AS events`).get();
  const before = count();
  db.exec(`CREATE TRIGGER simulate_write_failure BEFORE INSERT ON audit
    WHEN NEW.action = 'refund_resubmitted' BEGIN SELECT RAISE(ABORT, 'Simulated audit failure'); END`);
  assert.equal((await finance(retry(batch), correction)).status, 500);
  assert.deepEqual(count(), before);
  db.exec('DROP TRIGGER simulate_write_failure');
  const next = (await finance(retry(batch), correction)).payload.id;
  const created = count();
  const csv = receiptHeader + `${next},${credit},accepted,\n${next},unknown,accepted,\n`;
  assert.equal((await finance(`/finance/batches/${next}/receipt`, { csv })).status, 422);
  assert.equal((await history())[0].decision, null);
  assert.deepEqual(count(), created);
  assert.equal((await decide(next, credit)).status, 200);
});

test('batch receipts are atomic and idempotent, and cancellation reverses the current grant', async (t) => {
  const { store, db, session } = await fixture(t);
  store.put('users', { id: 'life-finance', name: 'Life reviewer', department: 'Life Sciences', role: 'finance', initials: 'LR' });
  db.prepare("INSERT INTO memberships VALUES (?, 'life', 'finance')").run('life-finance');
  const [researcher, finance, lifeReviewer] = await Promise.all([session('u1'), session('u3'), session('life-finance')]);
  const originalBefore = store.get('grants', 'g1')!.balance;
  const replacementBefore = store.get('grants', 'g2')!.balance;
  const booking = await reserve(researcher);
  const charge = store.all('charges').find((c) => c.reference === booking.id)!;
  assert.equal(store.get('grants', 'g1')!.balance, originalBefore - booking.amount);

  const batch = await finance('/finance/batches', { facilityId: 'materials' });
  assert.equal(batch.status, 200, JSON.stringify(batch.payload));
  const id = batch.payload.id;
  assert.equal((await finance('/finance/batches', { facilityId: 'materials' })).payload.id, id);
  const exportPath = `/finance/batches/${id}/export`;
  const receiptPath = `/finance/batches/${id}/receipt`;
  const exported = await finance(exportPath);
  const rows = parse(exported.payload) as string[][];
  assert.deepEqual(rows[0], ['batch_id', 'charge_id', 'grant_code', 'reference', 'amount_cents']);
  assert(rows.some((row) => row[0] === id && row[1] === charge.id && row[4] === String(booking.amount * 100)));
  assert.equal((await researcher(exportPath)).status, 403);
  assert.equal((await lifeReviewer(exportPath)).status, 404);
  assert.equal((await lifeReviewer('/finance/batches', { facilityId: 'materials' })).status, 409);
  assert(!((await lifeReviewer('/finance/batches')).payload.batches as { id: string }[]).some((batch) => batch.id === id));

  const reject = receiptHeader + `${id},${charge.id},rejected,Fund code closed\n`;
  const bad = await finance(receiptPath, { csv: reject + `${id},unknown,accepted,\n` });
  assert.equal(bad.status, 422);
  assert.equal(store.get('charges', charge.id)?.status, 'pending');
  assert.deepEqual((await finance(receiptPath, { csv: reject })).payload, { imported: 1, unchanged: 0 });
  assert.deepEqual((await finance(receiptPath, { csv: reject })).payload, { imported: 0, unchanged: 1 });
  assert.equal((await finance(receiptPath, { csv: receiptHeader + `${id},${charge.id},accepted,\n` })).status, 409);
  assert.equal((await finance(exportPath)).payload, exported.payload);

  const rechargePath = `/charges/${charge.id}/recharge`;
  assert.equal((await finance(rechargePath, { grantId: 'g1' })).status, 422);
  assert.equal((await finance(rechargePath, { grantId: 'g4' })).status, 404);
  const moved = await finance(rechargePath, { grantId: 'g2' });
  assert.equal(moved.status, 200, JSON.stringify(moved.payload));
  assert.equal((await finance(rechargePath, { grantId: 'g2' })).payload.id, moved.payload.id);
  assert.equal(store.get('grants', 'g1')?.balance, originalBefore);
  assert.equal(store.get('grants', 'g2')?.balance, replacementBefore - booking.amount);

  const cancelPath = `/bookings/${booking.id}/cancel`;
  assert.equal((await researcher(cancelPath, {})).status, 200);
  assert.equal((await researcher(cancelPath, {})).status, 200);
  assert.equal(store.get('grants', 'g1')?.balance, originalBefore);
  assert.equal(store.get('grants', 'g2')?.balance, replacementBefore);
  assertAccounting(store);

  const postings = db.prepare(`SELECT id, kind, reverses_id, replaces_id, delta_cents
    FROM ledger_postings WHERE activity_id = ? ORDER BY kind`).all(booking.id);
  assert.deepEqual(postings.map((row) => row.kind), ['cancellation', 'debit', 'transfer_credit', 'transfer_debit']);
  assert.equal(postings[0].reverses_id, moved.payload.id);
  assert.equal(postings[2].reverses_id, charge.id);
  assert.equal(postings[3].replaces_id, charge.id);
  assert.equal(postings.reduce((sum, row) => sum + Number(row.delta_cents), 0), 0);
  assert.throws(() => db.prepare('UPDATE ledger_postings SET delta_cents = 1 WHERE id = ?').run(charge.id), /immutable/);
  assert.throws(() => db.prepare('UPDATE charges SET amount = 1 WHERE id = ?').run(charge.id), /immutable/);
});

test('downtime refunds the funded grant, and exports a credit only for an accepted original debit', async (t) => {
  const { store, db, session } = await fixture(t);
  const [researcher, finance, custodian] = await Promise.all([session('u1'), session('u3'), session('u2')]);
  const originalBefore = store.get('grants', 'g1')!.balance;
  const replacementBefore = store.get('grants', 'g2')!.balance;
  const booking = await reserve(researcher);
  const charge = store.all('charges').find((c) => c.reference === booking.id)!;
  assert.equal((await finance(`/charges/${charge.id}/reconcile`, { status: 'rejected', reason: 'Closed' })).status, 200);
  const moved = await finance(`/charges/${charge.id}/recharge`, { grantId: 'g2' });
  assert.equal(moved.status, 200);

  const created = await finance('/finance/batches', { facilityId: 'materials' });
  const id = created.payload.id;
  const exported = parse((await finance(`/finance/batches/${id}/export`)).payload) as string[][];
  assert(exported.some((row) => row[1] === moved.payload.id));
  const downtime = await custodian('/instruments/i1/maintenance', { start: booking.start, end: booking.end, reason: 'Calibration' });
  assert.equal(downtime.status, 200, JSON.stringify(downtime.payload));
  assert.equal(store.get('grants', 'g1')?.balance, originalBefore);
  assert.equal(store.get('grants', 'g2')?.balance, replacementBefore);
  assertAccounting(store);

  const credit = db.prepare("SELECT charge_id FROM ledger_postings WHERE kind = 'cancellation' AND activity_id = ?").get(booking.id);
  assert(credit);
  const stateBefore = await finance('/finance/batches');
  assert.equal(stateBefore.payload.facilities.find((facility: { id: string }) => facility.id === 'materials')?.eligibleCount, 0);
  const receipt = exported.slice(1).map((row) => `${id},${row[1]},accepted,\n`).join('');
  assert.equal((await finance(`/finance/batches/${id}/receipt`, { csv: receiptHeader + receipt })).status, 200);

  const next = await finance('/finance/batches', { facilityId: 'materials' });
  assert.equal(next.status, 200);
  const nextRows = parse((await finance(`/finance/batches/${next.payload.id}/export`)).payload) as string[][];
  assert(nextRows.some((row) => row[1] === credit.charge_id && row[4] === String(-booking.amount * 100)));
  assert(!nextRows.some((row) => row[1] === moved.payload.id));
  const creditReceipt = receiptHeader + `${next.payload.id},${credit.charge_id},accepted,
`;
  const result = await finance(`/finance/batches/${next.payload.id}/receipt`, { csv: creditReceipt });
  assert.equal(result.status, 200);
  assert.deepEqual(result.payload, { imported: 1, unchanged: 0 });
  assert.equal(store.get('charges', String(credit.charge_id))?.status, 'refunded');
});

test('legacy import preserves balances, links known recharges, and can run again safely', () => {
  const store = new Store(':memory:');
  try {
    seed(store);
    const original = store.get('charges', 'chg-seed-02')!;
    const moved: Charge = {
      ...original, id: 'legacy-recharge', grantId: 'g2', reference: `${original.reference}-R`,
      status: 'pending', created: iso(),
    };
    const oldGrant = store.get('grants', 'g1')!;
    const newGrant = store.get('grants', 'g2')!;
    oldGrant.balance += original.amount;
    newGrant.balance -= original.amount;
    store.put('grants', oldGrant);
    store.put('grants', newGrant);
    store.put('charges', { ...original, status: 'recharged' });
    store.put('charges', moved);

    initializeLedger(store);
    const count = store.db.prepare('SELECT count(*) AS count FROM ledger_postings').get()?.count;
    initializeLedger(store);
    assert.equal(store.db.prepare('SELECT count(*) AS count FROM ledger_postings').get()?.count, count);
    assertAccounting(store);
    assert.equal(store.db.prepare('SELECT replaces_id FROM ledger_postings WHERE charge_id = ?').get(moved.id)?.replaces_id, original.id);
    const credit = store.db.prepare('SELECT delta_cents FROM ledger_postings WHERE reverses_id = ?').get(original.id);
    assert.equal(credit?.delta_cents, original.amount * 100);
    assert.equal(store.get('grants', oldGrant.id)?.balance, oldGrant.balance);
    assert.equal(store.get('grants', newGrant.id)?.balance, newGrant.balance);
  } finally {
    store.db.close();
  }
});
