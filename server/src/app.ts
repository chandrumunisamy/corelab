import {
  createWaitlist,
  changeWaitlist,
  clearWaitlist,
  fillCancellation,
  waitingStatus,
} from './waitlist.ts';
import express from 'express';
import { resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { Store, seed, updateDemoPolicies, iso } from './db.ts';
import {
  GateError,
  computeAmount,
  requireCertification,
  requireAccess,
  checkAndCharge,
  orderQueue,
  syncQueuePositions,
  audit,
  notify,
  bookingRow,
} from './engine.ts';
import { initializeLedger, reverseActivityCharge, registerFinanceRoutes } from './ledger.ts';
import { registerAuth, type AuthMode } from './auth.ts';
import {
  migrateFacilities,
  seedMemberships,
  instrumentFacility,
  isMember,
  grantAtFacility,
} from './facilities.ts';
import {
  bookingWindow,
  calendar,
  dayBounds,
  hasDowntime,
  instant,
  facilityInstant,
} from './calendar.ts';
import type {
  Bootstrap,
  Booking,
  Sample,
  Charge,
  Grant,
  AccessRequest,
  Certification,
  User,
  Role,
} from '../../shared/types.ts';

function fail(res: express.Response, e: unknown) {
  if (e instanceof GateError) {
    const status = [
      'training_required',
      'access_denied',
      'grant_expired',
      'grant_not_yours',
      'insufficient_funds',
    ].includes(e.code)
      ? 403
      : ['invalid_submission', 'invalid_window'].includes(e.code)
        ? 422
        : e.code === 'grant_missing' || e.code === 'not_found'
          ? 404
          : e.code === 'forbidden'
            ? 403
            : 409;
    res.status(status).json({ error: e.message, code: e.code, path: e.path });
    return;
  }
  throw e;
}

export type BookingRefund = (store: Store, actorId: string, booking: Booking) => void;

export function createApp(
  options: { dbPath?: string; authMode?: AuthMode; sandboxRefund?: BookingRefund } = {},
) {
  const mode = options.authMode ?? 'oidc';
  if (options.sandboxRefund && (mode !== 'demo' || options.dbPath !== ':memory:')) {
    throw new Error('Refund experiments require an in-memory demo database.');
  }
  const refundBooking: BookingRefund =
    options.sandboxRefund ??
    ((store, actorId, booking) => {
      reverseActivityCharge(store, actorId, booking.id, 'Reservation cancelled');
    });
  const store = new Store(
    options.dbPath ?? resolve(mode === 'demo' ? 'data/registry.sqlite' : 'data/corelab.sqlite'),
  );
  migrateFacilities(store);
  store.db.exec(
    "CREATE TABLE IF NOT EXISTS workspace_mode (mode TEXT PRIMARY KEY CHECK(mode IN ('demo','oidc')))",
  );
  store.tx(() => {
    const existing = store.db.prepare('SELECT mode FROM workspace_mode').get()?.mode;
    const legacyDemo = !existing && store.get('users', 'u1')?.name === 'Dr. Elena Rostova';
    if ((existing && existing !== mode) || (mode === 'oidc' && legacyDemo)) {
      throw new Error('Use a separate database for each authentication mode.');
    }
    if (!existing) store.db.prepare('INSERT INTO workspace_mode VALUES (?)').run(mode);
  });
  if (mode === 'demo') {
    seed(store);
    store.tx(() => {
      if (!store.get('users', 'u7')) {
        store.put('users', {
          id: 'u7',
          name: 'Maya Chen',
          department: 'Life Sciences',
          role: 'custodian',
          initials: 'MC',
        });
      }
      store.db.exec(`UPDATE instruments SET facility_id = CASE WHEN department IN
        ('Cell Biology','Structural Biology','Immunology','Genomics','Neuroscience','Pharmacology') THEN 'life' ELSE 'materials' END
        WHERE facility_id IS NULL;
        UPDATE instruments SET custodian = 'Maya Chen' WHERE facility_id = 'life' AND custodian = 'Dr. Priya Nair';`);
      seedMemberships(store);
      updateDemoPolicies(store);
    });
  }
  initializeLedger(store);
  createWaitlist(store);

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '100kb' }));
  const resolveUser = registerAuth(app, store, mode);

  function instrumentScope(user: User, instrumentId: string, role?: Role) {
    const facility = instrumentFacility(store, instrumentId);
    return facility && isMember(store, user, facility.id, role) ? facility : undefined;
  }

  function requireInstrumentScope(user: User, instrumentId: string, role?: Role) {
    const facility = instrumentScope(user, instrumentId, role);
    if (!facility) throw new GateError('forbidden', 'You do not have permission at this facility.');
    return facility;
  }

  function requireGrantFacility(grant: Grant | undefined, facilityId: string): Grant {
    if (!grant || !grantAtFacility(store, grant.id, facilityId))
      throw new GateError('grant_missing', 'Select a grant assigned to this facility.');
    return grant;
  }

  function replay<T>(
    user: User,
    action: 'bookings' | 'samples',
    key: unknown,
    input: unknown,
    create: () => T & { id: string },
  ): T {
    if (key === undefined) return create();
    if (typeof key !== 'string' || !/^[0-9a-f-]{36}$/i.test(key))
      throw new GateError('invalid_submission', 'Request ID must be a UUID.');
    const hash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    const prior = store.db
      .prepare(
        'SELECT fingerprint, record_id FROM submissions WHERE user_id = ? AND action = ? AND request_id = ?',
      )
      .get(user.id, action, key);
    if (prior) {
      if (hash !== prior.fingerprint)
        throw new GateError(
          'invalid_state',
          'This request ID was already used for a different submission.',
        );
      const row = store.get(action, String(prior.record_id));
      if (!row) throw new Error('Submission receipt has no matching record.');
      return row as T;
    }
    const row = create();
    store.db
      .prepare('INSERT INTO submissions VALUES (?,?,?,?,?)')
      .run(user.id, action, key, hash, row.id);
    return row;
  }

  const financeCharge = (user: User, charge: Charge) =>
    Boolean(charge.instrumentId && instrumentScope(user, charge.instrumentId, 'finance'));
  const financeGrant = (user: User, grant: Grant, charge?: Charge) => {
    if (charge) {
      const facility = charge.instrumentId && instrumentScope(user, charge.instrumentId, 'finance');
      const owner = store.get('users', grant.userId);
      return Boolean(
        facility &&
        owner &&
        isMember(store, owner, facility.id) &&
        grantAtFacility(store, grant.id, facility.id),
      );
    }
    return Boolean(
      store.db
        .prepare(
          `SELECT 1 FROM memberships a JOIN grant_facilities g USING(facility_id)
      WHERE a.user_id = ? AND a.role = 'finance' AND g.grant_id = ?`,
        )
        .get(user.id, grant.id),
    );
  };

  app.get(['/health', '/api/health'], (_req, res) =>
    res.json({ status: 'ok', database: 'sqlite', demo: mode === 'demo' }),
  );

  app.get('/api/bootstrap', (req, res) => {
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: 'Sign in to CoreLab.' });
      return;
    }
    const own = <T extends { userId: string }>(rows: T[]) =>
      rows.filter((row) => row.userId === user.id);
    const instruments = store.all('instruments').flatMap((instrument) => {
      const facility = instrumentScope(user, instrument.id);
      return facility
        ? [
            {
              ...instrument,
              status: hasDowntime(
                store,
                instrument.id,
                iso(),
                new Date(Date.now() + 1).toISOString(),
              )
                ? ('maintenance' as const)
                : instrument.status,
              facility,
              ...dayBounds(facility),
              canManage: isMember(store, user, facility.id, 'custodian'),
            },
          ]
        : [];
    });
    const visible = new Set(instruments.map((instrument) => instrument.id));
    const managed = new Set(
      instruments.filter((instrument) => instrument.canManage).map((instrument) => instrument.id),
    );
    const colleagues = new Set(
      store.db
        .prepare(
          `SELECT DISTINCT b.user_id FROM memberships a JOIN memberships b USING(facility_id)
      WHERE a.user_id = ?`,
        )
        .all(user.id)
        .map((row) => String(row.user_id)),
    );
    const users = store.all('users');
    const allSamples = store.all('samples');
    const usersById = new Map(users.map((row) => [row.id, row]));
    const queuePositions = new Map<string, number>();
    const now = iso();
    for (const instrument of instruments) {
      if (instrument.mode !== 'queue') continue;
      orderQueue(allSamples, instrument, usersById, now).forEach((sample, index) =>
        queuePositions.set(sample.id, index + 1),
      );
    }
    const postings = new Map(
      store.db
        .prepare(
          `SELECT p.charge_id, p.activity_id, p.delta_cents, p.kind, source.charge_id AS reverses_charge_id
      FROM ledger_postings p LEFT JOIN ledger_postings source ON source.id = p.reverses_id WHERE p.charge_id IS NOT NULL`,
        )
        .all()
        .map((row) => [String(row.charge_id), row]),
    );
    const payload: Bootstrap = {
      user,
      users: users.filter((other) => colleagues.has(other.id)),
      instruments,
      grants: store
        .all('grants')
        .filter((grant) => grant.userId === user.id || financeGrant(user, grant))
        .map((grant) => ({
          ...grant,
          facilityIds: store.db
            .prepare('SELECT facility_id FROM grant_facilities WHERE grant_id = ?')
            .all(grant.id)
            .map((row) => String(row.facility_id))
            .filter((facilityId) => isMember(store, user, facilityId)),
        })),
      certifications: store
        .all('certifications')
        .filter(
          (row) =>
            managed.has(row.instrumentId) ||
            (row.userId === user.id && visible.has(row.instrumentId)),
        ),
      bookings: store
        .all('bookings')
        .filter(
          (row) =>
            managed.has(row.instrumentId) ||
            (row.userId === user.id && visible.has(row.instrumentId)),
        ),
      samples: allSamples
        .filter(
          (row) =>
            managed.has(row.instrumentId) ||
            (row.userId === user.id && visible.has(row.instrumentId)),
        )
        .map((row) => ({ ...row, position: queuePositions.get(row.id) ?? row.position })),
      charges: store
        .all('charges')
        .filter(
          (row) =>
            financeCharge(user, row) ||
            (row.userId === user.id && (!row.instrumentId || visible.has(row.instrumentId))),
        )
        .map((row) => {
          const posting = postings.get(row.id);
          return posting
            ? {
                ...row,
                activityId: posting.activity_id ? String(posting.activity_id) : undefined,
                balanceChange: Number(posting.delta_cents) / 100,
                postingKind: String(posting.kind),
                reversesChargeId: posting.reverses_charge_id
                  ? String(posting.reverses_charge_id)
                  : undefined,
              }
            : row;
        }),
      proposals: mode === 'demo' ? store.all('proposals') : [],
      accessRequests: store
        .all('accessRequests')
        .filter(
          (row) =>
            managed.has(row.instrumentId) ||
            (row.userId === user.id && visible.has(row.instrumentId)),
        ),
      notices: own(store.all('notices')),
      policies: store.all('policies'),
      trainingRequests: store.db
        .prepare('SELECT * FROM training_enrollments WHERE starts > ? ORDER BY starts')
        .all(iso())
        .filter(
          (row) =>
            managed.has(String(row.instrument_id)) ||
            (row.user_id === user.id && visible.has(String(row.instrument_id))),
        )
        .map((row) => ({
          userId: String(row.user_id),
          instrumentId: String(row.instrument_id),
          starts: String(row.starts),
        })),
      audit: store.all('audit').filter((row) => row.actor === user.id),
      demo: mode === 'demo',
    };
    res.json(payload);
  });

  app.get('/api/instruments/:id/availability', (req, res) => {
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: 'Sign in to CoreLab.' });
      return;
    }
    try {
      const instrument = store.get('instruments', req.params.id);
      if (!instrument || instrument.mode !== 'scheduled')
        throw new GateError('not_found', 'Scheduled instrument not found.');
      const facility = requireInstrumentScope(user, instrument.id);
      const day = calendar(
        store,
        instrument,
        facility,
        req.query.day,
        user,
        req.query.grantId,
        req.query.assisted === 'true',
      );
      const slots = day.slots.map((slot) => {
        if (slot.unavailable !== 'Reserved') return slot;
        return { ...slot, ...waitingStatus(store, instrument.id, slot.start, slot.end, user.id) };
      });
      res.json({ ...day, slots });
    } catch (e) {
      fail(res, e);
    }
  });

  app.post('/api/notices/:id/read', (req, res) => {
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: 'Invalid session user.' });
      return;
    }
    const n = store.get('notices', req.params.id);
    if (!n || n.userId !== user.id) {
      res.status(404).json({ error: 'Notice not found.' });
      return;
    }
    n.read = true;
    store.put('notices', n);
    res.json(n);
  });

  // ---- Scheduled booking: training-gated, funding-checked atomic reservation ----
  app.post('/api/bookings', (req, res) => {
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: 'Invalid session user.' });
      return;
    }
    const { instrumentId, grantId, start, hours, assisted } = req.body ?? {};
    try {
      const instrument = store.get('instruments', String(instrumentId ?? ''));
      if (!instrument) {
        res.status(404).json({ error: 'Instrument not found.' });
        return;
      }
      if (instrument.mode === 'queue') {
        throw new GateError(
          'wrong_model',
          `${instrument.name} accepts samples through its queue.`,
          ['Submit samples'],
        );
      }
      const facility = requireInstrumentScope(user, instrument.id);
      const normalizedStart = instant(start);
      if (assisted !== undefined && typeof assisted !== 'boolean')
        throw new GateError('invalid_submission', 'Choose self-service or assisted operation.');
      if (assisted)
        throw new GateError(
          'invalid_submission',
          'Contact the facility to arrange an assisted session.',
        );
      const result = store.tx(() =>
        replay<Booking>(
          user,
          'bookings',
          req.header('idempotency-key'),
          [instrument.id, grantId, normalizedStart, hours, assisted],
          () => {
            const current = store.get('instruments', instrument.id)!;
            const window = bookingWindow(current, facility, normalizedStart, hours);
            if (
              current.status === 'maintenance' ||
              hasDowntime(store, instrument.id, window.start, window.end)
            ) {
              throw new GateError('maintenance', 'This block overlaps instrument downtime.');
            }
            if (store.hasBookingOverlap(instrument.id, window.start, window.end))
              throw new GateError('overlap', 'That block is reserved. Choose another time.');
            requireAccess(store, user, instrument);
            requireCertification(store, user, instrument, window.end);
            const grant = requireGrantFacility(
              store.get('grants', String(grantId ?? '')),
              facility.id,
            );
            const amount = computeAmount(instrument, {
              assisted: Boolean(assisted),
              hours: window.hours,
            });
            const draft = bookingRow({
              instrumentId: instrument.id,
              userId: user.id,
              grantId: grant.id,
              start: window.start,
              end: window.end,
              status: 'booked',
              assisted: Boolean(assisted),
              amount,
            });
            checkAndCharge(
              store,
              user,
              instrument,
              grant,
              amount,
              draft.id,
              `${instrument.name} · ${window.hours}h ${assisted ? 'assisted' : 'self-service'}`,
              window.start,
            );
            const booking: Booking = store.put('bookings', draft);
            audit(
              store,
              user.id,
              'booked',
              `booking:${booking.id}`,
              `${instrument.name} ${start} ${window.hours}h $${amount} from ${grant.code}`,
            );
            return booking;
          },
        ),
      );
      res.json(result);
    } catch (e) {
      if (e instanceof GateError)
        audit(store, user.id, 'denied', `instrument:${instrumentId}`, `${e.code}: ${e.message}`);
      fail(res, e);
    }
  });

  app.post('/api/bookings/:id/waitlist', (req, res) => {
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: 'Sign in to join the waitlist.' });
      return;
    }
    try {
      const { action, grantId, amount } = req.body ?? {};
      const result = store.tx(() =>
        changeWaitlist(store, user, req.params.id, action, String(grantId), amount),
      );
      res.json(result);
    } catch (e) {
      fail(res, e);
    }
  });

  app.post('/api/bookings/:id/cancel', (req, res) => {
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: 'Invalid session user.' });
      return;
    }
    try {
      const booking = store.tx(() => {
        const b = store.get('bookings', req.params.id);
        if (!b) throw new GateError('not_found', 'Booking not found.');
        requireInstrumentScope(
          user,
          b.instrumentId,
          b.userId === user.id ? undefined : 'custodian',
        );
        if (b.status === 'cancelled') return b;
        if (b.status !== 'booked' || Date.parse(b.start) <= Date.now()) {
          throw new GateError('invalid_state', 'Only upcoming reservations can be cancelled.');
        }
        b.status = 'cancelled';
        store.put('bookings', b);
        refundBooking(store, user.id, b);
        fillCancellation(store, b);
        notify(
          store,
          b.userId,
          'Booking cancelled',
          `Reservation for ${b.start.slice(0, 16).replace('T', ' ')} UTC was cancelled and $${b.amount} refunded to the grant.`,
        );
        audit(store, user.id, 'cancelled', `booking:${b.id}`, `refund $${b.amount}`);
        return b;
      });
      res.json(booking);
    } catch (e) {
      fail(res, e);
    }
  });

  // ---- Serviced queue: sample submission with atomic charge and fairness ranking ----
  app.post('/api/samples', (req, res) => {
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: 'Invalid session user.' });
      return;
    }
    const { instrumentId, grantId, name, matrix, preparation, measurement } = req.body ?? {};
    const count = req.body?.count;
    try {
      const instrument = store.get('instruments', String(instrumentId ?? ''));
      if (!instrument) {
        res.status(404).json({ error: 'Instrument not found.' });
        return;
      }
      const facility = requireInstrumentScope(user, instrument.id);
      if (instrument.mode !== 'queue')
        throw new GateError(
          'wrong_model',
          `${instrument.name} uses scheduled calendar booking instead of a sample queue.`,
          ['Book time'],
        );
      if (
        [name, matrix, preparation, measurement].some(
          (value) => typeof value !== 'string' || !value.trim() || value.length > 1000,
        ) ||
        !Number.isInteger(count) ||
        count < 1 ||
        count > 96
      ) {
        throw new GateError(
          'invalid_submission',
          'Sample name, matrix, preparation, measurement, and a count between 1 and 96 are required.',
          ['Revise submission'],
        );
      }
      const result = store.tx(() =>
        replay<Sample>(
          user,
          'samples',
          req.header('idempotency-key'),
          [instrumentId, grantId, name, count, matrix, preparation, measurement],
          () => {
            if (
              store.get('instruments', instrument.id)?.status === 'maintenance' ||
              hasDowntime(store, instrument.id, iso(), new Date(Date.now() + 1).toISOString())
            ) {
              throw new GateError('maintenance', 'Sample intake is paused during downtime.');
            }
            requireAccess(store, user, instrument);
            const grant = requireGrantFacility(
              store.get('grants', String(grantId ?? '')),
              facility.id,
            );
            const amount = computeAmount(instrument, { count });
            const id = `smp-${randomUUID()}`;
            const created = iso();
            const draft: Sample = {
              id,
              instrumentId: instrument.id,
              userId: user.id,
              grantId: grant.id,
              name: String(name).trim(),
              count,
              matrix: String(matrix).trim(),
              preparation: String(preparation).trim(),
              measurement: String(measurement).trim(),
              status: 'waiting',
              priority: user.department === instrument.department ? 'department' : 'network',
              position: 1,
              amount,
              created,
            };
            checkAndCharge(
              store,
              user,
              instrument,
              grant,
              amount,
              id,
              `${instrument.name} · ${count} sample${count > 1 ? 's' : ''} incl. consumables`,
              created,
            );
            store.put('samples', draft);
            syncQueuePositions(store, instrument, created);
            const saved = store.get('samples', id)!;
            audit(
              store,
              user.id,
              'submitted',
              `sample:${saved.id}`,
              `${instrument.name} ${count} samples, $${amount} charged to ${grant.code}`,
            );
            return saved;
          },
        ),
      );
      res.json(result);
    } catch (e) {
      if (e instanceof GateError)
        audit(store, user.id, 'denied', `instrument:${instrumentId}`, `${e.code}: ${e.message}`);
      fail(res, e);
    }
  });

  app.post('/api/samples/:id/status', (req, res) => {
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: 'Invalid session user.' });
      return;
    }
    try {
      const sample = store.tx(() => {
        const s = store.get('samples', req.params.id);
        if (!s) throw new GateError('not_found', 'Sample not found.');
        requireInstrumentScope(user, s.instrumentId, 'custodian');
        const { status, resultUrl, reason } = req.body ?? {};
        const instrument = store.get('instruments', s.instrumentId)!;
        if (status === 'running') {
          const head = syncQueuePositions(store, instrument, iso())[0];
          if (
            head?.id !== s.id ||
            instrument.status === 'maintenance' ||
            hasDowntime(store, instrument.id, iso(), new Date(Date.now() + 1).toISOString())
          ) {
            throw new GateError(
              'invalid_state',
              'Finish the active run and start the first eligible submission.',
            );
          }
        }
        if (
          status === 'completed' &&
          resultUrl &&
          (typeof resultUrl !== 'string' ||
            !URL.canParse(resultUrl) ||
            new URL(resultUrl).protocol !== 'https:')
        ) {
          throw new GateError('invalid_submission', 'Use an HTTPS result link.');
        }
        if (status === 'returned' && (typeof reason !== 'string' || !reason.trim())) {
          throw new GateError('invalid_submission', 'Explain why the sample was returned.');
        }
        const allowed: Record<string, string[]> = {
          waiting: ['running', 'returned'],
          running: ['completed', 'returned'],
        };
        if (!allowed[s.status]?.includes(String(status)))
          throw new GateError(
            'invalid_transition',
            `A ${s.status} sample cannot move to ${status}.`,
          );
        if (status === 'returned' && s.status === 'waiting') {
          reverseActivityCharge(store, user.id, s.id, 'Returned before processing');
        }
        s.status = String(status) as Sample['status'];
        if (s.status === 'completed' && resultUrl) s.resultUrl = resultUrl;
        if (s.status === 'returned') s.reason = reason.trim();
        store.put('samples', s);
        syncQueuePositions(store, instrument, iso());
        if (s.status === 'completed') {
          notify(
            store,
            s.userId,
            'Results ready',
            `${instrument?.name ?? 'Instrument'} results for "${s.name}" are complete (reference ${s.id}).`,
          );
        }
        if (s.status === 'returned') {
          notify(
            store,
            s.userId,
            'Submission returned',
            `The facility returned "${s.name}": ${s.reason ?? 'incomplete preparation for the requested measurement'}.`,
          );
        }
        audit(
          store,
          user.id,
          `sample:${s.status}`,
          `sample:${s.id}`,
          s.status === 'returned' ? (s.reason ?? '') : `queue moved to ${s.status}`,
        );
        return s;
      });
      res.json(sample);
    } catch (e) {
      fail(res, e);
    }
  });

  // ---- Custodian maintenance & restore ----
  app.post('/api/instruments/:id/maintenance', (req, res) => {
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: 'Invalid session user.' });
      return;
    }
    try {
      const facility = requireInstrumentScope(user, req.params.id, 'custodian');
      const start =
        req.body?.localStart === undefined
          ? instant(req.body?.start)
          : facilityInstant(req.body.localStart, facility);
      const end =
        req.body?.localEnd === undefined
          ? instant(req.body?.end)
          : facilityInstant(req.body.localEnd, facility);
      const reason = req.body?.reason;
      if (start >= end || Date.parse(end) <= Date.now())
        throw new GateError('invalid_window', 'Choose a downtime window that ends in the future.');
      if (typeof reason !== 'string' || !reason.trim() || reason.length > 500)
        throw new GateError('invalid_submission', 'Enter a service note up to 500 characters.');
      const result = store.tx(() => {
        const instrument = store.get('instruments', req.params.id);
        if (!instrument) throw new GateError('not_found', 'Instrument not found.');
        requireInstrumentScope(user, instrument.id, 'custodian');
        if (hasDowntime(store, instrument.id, start, end))
          throw new GateError('overlap', 'A downtime window already covers part of this period.');
        const id = randomUUID();
        store.db
          .prepare('INSERT INTO downtime (id,instrument_id,start,end,reason) VALUES (?,?,?,?,?)')
          .run(id, instrument.id, start, end, reason.trim());
        const affected = store
          .all('bookings')
          .filter(
            (b) =>
              b.instrumentId === instrument.id &&
              b.status === 'booked' &&
              b.start < end &&
              b.end > start &&
              Date.parse(b.end) > Date.now(),
          );
        for (const b of affected) {
          b.status = 'cancelled';
          store.put('bookings', b);
          reverseActivityCharge(store, user.id, b.id, 'Instrument downtime');
          clearWaitlist(store, b.id);
          notify(
            store,
            b.userId,
            `${instrument.name} downtime`,
            `${reason} · reservation ${b.id} cancelled and refunded.`,
          );
        }
        audit(
          store,
          user.id,
          'maintenance',
          `instrument:${instrument.id}`,
          `${start} to ${end} · ${affected.length} bookings refunded`,
        );
        return { id, cancelled: affected.length };
      });
      res.json(result);
    } catch (e) {
      fail(res, e);
    }
  });

  app.get('/api/instruments/:id/downtime', (req, res) => {
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: 'Sign in to CoreLab.' });
      return;
    }
    try {
      requireInstrumentScope(user, req.params.id, 'custodian');
      res.json(
        store.db
          .prepare(
            'SELECT id, start, end, reason FROM downtime WHERE instrument_id = ? AND end > ? AND closed IS NULL ORDER BY start',
          )
          .all(req.params.id, iso()),
      );
    } catch (e) {
      fail(res, e);
    }
  });

  app.post('/api/instruments/:id/restore', (req, res) => {
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: 'Invalid session user.' });
      return;
    }
    try {
      const instrument = store.tx(() => {
        const i = store.get('instruments', req.params.id);
        if (!i) throw new GateError('not_found', 'Instrument not found.');
        requireInstrumentScope(user, i.id, 'custodian');
        const now = iso();
        const windowId = req.body?.windowId;
        if (typeof windowId === 'string') {
          const closed = store.db
            .prepare(
              'UPDATE downtime SET closed = ? WHERE id = ? AND instrument_id = ? AND closed IS NULL',
            )
            .run(now, windowId, i.id);
          if (!closed.changes) throw new GateError('not_found', 'Open downtime window not found.');
        } else {
          store.db
            .prepare(
              'UPDATE downtime SET closed = ? WHERE instrument_id = ? AND closed IS NULL AND start <= ? AND end > ?',
            )
            .run(now, i.id, now, now);
          if (i.status === 'maintenance') {
            i.status = 'available';
            store.put('instruments', i);
          }
        }
        audit(store, user.id, 'restored', `instrument:${i.id}`, 'Returned to service');
        return i;
      });
      res.json(instrument);
    } catch (e) {
      fail(res, e);
    }
  });

  // ---- Access requests ----
  app.post('/api/access-requests', (req, res) => {
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: 'Invalid session user.' });
      return;
    }
    try {
      const { instrumentId, reason } = req.body ?? {};
      const instrument = store.get('instruments', String(instrumentId ?? ''));
      if (!instrument) throw new GateError('not_found', 'Instrument not found.');
      requireInstrumentScope(user, instrument.id);
      if (typeof reason !== 'string' || !reason.trim() || reason.length > 1500)
        throw new GateError('invalid_submission', 'Enter a justification up to 1,500 characters.');
      const request = store.tx(() => {
        const prior = store
          .all('accessRequests')
          .find(
            (row) =>
              row.userId === user.id &&
              row.instrumentId === instrument.id &&
              row.status !== 'rejected',
          );
        if (prior) return prior;
        const saved = store.put('accessRequests', {
          id: `req-${randomUUID()}`,
          instrumentId: instrument.id,
          userId: user.id,
          reason: String(reason).trim(),
          status: 'pending',
          created: iso(),
        } as AccessRequest);
        audit(store, user.id, 'access_requested', `instrument:${instrument.id}`, saved.id);
        return saved;
      });
      res.json(request);
    } catch (e) {
      fail(res, e);
    }
  });

  app.post('/api/access-requests/:id/decision', (req, res) => {
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: 'Invalid session user.' });
      return;
    }
    try {
      const request = store.tx(() => {
        const r = store.get('accessRequests', req.params.id);
        if (!r) throw new GateError('not_found', 'Request not found.');
        requireInstrumentScope(user, r.instrumentId, 'custodian');
        if (r.status !== 'pending')
          throw new GateError('invalid_state', 'This request has already been decided.');
        const status = String(req.body?.status);
        if (!['approved', 'rejected'].includes(status))
          throw new GateError('invalid_decision', 'Decision must be approved or rejected.');
        r.status = status as AccessRequest['status'];
        const instrument = store.get('instruments', r.instrumentId);
        notify(
          store,
          r.userId,
          `Access ${r.status}`,
          `Custodian ${r.status} your access request for ${instrument?.name}.`,
        );
        audit(
          store,
          user.id,
          `access_${r.status}`,
          `request:${r.id}`,
          instrument?.name ?? r.instrumentId,
        );
        return store.put('accessRequests', r);
      });
      res.json(request);
    } catch (e) {
      fail(res, e);
    }
  });

  // ---- Training & certification ----
  app.post('/api/training', (req, res) => {
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: 'Invalid session user.' });
      return;
    }
    try {
      const instrument = store.get('instruments', String(req.body?.instrumentId ?? ''));
      if (!instrument) throw new GateError('not_found', 'Instrument not found.');
      requireInstrumentScope(user, instrument.id);
      if (instrument.mode !== 'scheduled' || Date.parse(instrument.nextTraining) <= Date.now()) {
        throw new GateError(
          'invalid_state',
          'There is no upcoming training session for this instrument.',
        );
      }
      const session = store.tx(() => {
        const inserted = store.db
          .prepare('INSERT OR IGNORE INTO training_enrollments VALUES (?, ?, ?)')
          .run(user.id, instrument.id, instrument.nextTraining);
        if (inserted.changes) {
          audit(
            store,
            user.id,
            'training_requested',
            `instrument:${instrument.id}`,
            instrument.nextTraining,
          );
          notify(
            store,
            user.id,
            'Training request received',
            `The facility can review your request for ${instrument.name}.`,
          );
        }
        return { title: 'Training request received' };
      });
      res.json(session);
    } catch (e) {
      fail(res, e);
    }
  });

  app.post('/api/certifications', (req, res) => {
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: 'Invalid session user.' });
      return;
    }
    try {
      const cert = store.tx(() => {
        const { userId, instrumentId, expires } = req.body ?? {};
        const target = store.get('users', String(userId ?? ''));
        const instrument = store.get('instruments', String(instrumentId ?? ''));
        if (!target || !instrument)
          throw new GateError('not_found', 'Researcher or instrument not found.');
        const facility = requireInstrumentScope(user, instrument.id, 'custodian');
        if (!isMember(store, target, facility.id) || instrument.mode !== 'scheduled')
          throw new GateError(
            'forbidden',
            'Certification requires a facility member and a scheduled instrument.',
          );
        const expiry = expires === undefined ? iso(365) : instant(expires);
        if (Date.parse(expiry) <= Date.now())
          throw new GateError('invalid_window', 'Certification must expire in the future.');
        const saved = store.put('certifications', {
          id: `cert-${randomUUID()}`,
          userId: target.id,
          instrumentId: instrument.id,
          level: 'independent',
          expires: expiry,
          assessor: user.name,
          issued: iso(),
        } as Certification);
        notify(
          store,
          saved.userId,
          'Certification recorded',
          `You are certified for independent operation on ${instrument.name}.`,
        );
        audit(
          store,
          user.id,
          'certified',
          `instrument:${saved.instrumentId}`,
          `user:${saved.userId}`,
        );
        return saved;
      });
      res.json(cert);
    } catch (e) {
      fail(res, e);
    }
  });

  registerFinanceRoutes(
    app,
    store,
    resolveUser,
    financeCharge,
    financeGrant,
    fail,
    (charge) =>
      charge.instrumentId ? instrumentFacility(store, charge.instrumentId)?.id : undefined,
    (user) =>
      store.db
        .prepare(
          "SELECT facility_id FROM memberships WHERE user_id = ? AND role = 'finance' ORDER BY facility_id",
        )
        .all(user.id)
        .map((row) => String(row.facility_id)),
  );

  // ---- Governance: committee proposals and decisions ----
  if (mode === 'demo')
    app.post('/api/proposals', (req, res) => {
      const user = resolveUser(req);
      if (!user) {
        res.status(401).json({ error: 'Invalid session user.' });
        return;
      }
      try {
        if (user.role !== 'committee') throw new GateError('forbidden', 'Committee only.');
        const { title, type, description, department, effectiveDate } = req.body ?? {};
        if (
          !String(title ?? '').trim() ||
          !String(description ?? '').trim() ||
          !['instrument', 'rate', 'utilization', 'policy'].includes(String(type))
        ) {
          throw new GateError(
            'invalid_submission',
            'Proposal requires title, description, and valid type.',
          );
        }
        const proposal = store.tx(() => {
          const saved = store.put('proposals', {
            id: `prop-${randomUUID()}`,
            title: String(title).trim(),
            type: String(type) as 'instrument' | 'rate' | 'utilization' | 'policy',
            department: String(department || user.department),
            description: String(description).trim(),
            status: 'pending',
            created: iso(),
            effectiveDate: effectiveDate ? String(effectiveDate) : undefined,
          });
          audit(store, user.id, 'proposed', `proposal:${saved.id}`, saved.title);
          return saved;
        });
        res.json(proposal);
      } catch (e) {
        fail(res, e);
      }
    });

  if (mode === 'demo')
    app.post('/api/proposals/:id/decision', (req, res) => {
      const user = resolveUser(req);
      if (!user) {
        res.status(401).json({ error: 'Invalid session user.' });
        return;
      }
      try {
        const proposal = store.tx(() => {
          if (user.role !== 'committee') throw new GateError('forbidden', 'Committee only.');
          const p = store.get('proposals', req.params.id);
          if (!p) throw new GateError('not_found', 'Proposal not found.');
          if (p.status !== 'pending')
            throw new GateError('invalid_state', 'This proposal has already been decided.');
          const status = String(req.body?.status);
          if (!['approved', 'rejected'].includes(status))
            throw new GateError('invalid_decision', 'Decision must be approved or rejected.');
          p.status = status as 'approved' | 'rejected';
          p.decision = String(req.body?.decision ?? 'Approved by equipment committee.');
          audit(store, user.id, `proposal_${p.status}`, `proposal:${p.id}`, p.decision ?? '');
          return store.put('proposals', p);
        });
        res.json(proposal);
      } catch (e) {
        fail(res, e);
      }
    });

  app.use('/api', (_req, res) => res.status(404).json({ error: 'Endpoint not found.' }));
  app.use(
    (error: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
      if (res.headersSent) {
        next(error);
        return;
      }
      const status = (error as { status?: number }).status;
      if (status && status < 500) {
        res.status(status).json({ error: 'Invalid request.' });
        return;
      }
      console.error(
        error instanceof Error ? error.name : 'CoreLab request failed',
        _req.method,
        _req.path,
      );
      res.status(500).json({ error: 'CoreLab could not complete the request.' });
    },
  );
  return { app, db: store.db, store };
}
