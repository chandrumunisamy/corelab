import { randomUUID } from 'node:crypto';
import type { Express, Request, Response } from 'express';
import { parse } from 'csv-parse/sync';
import type { Charge, Grant, User } from '../../shared/types.ts';
import type { Store } from './db.ts';
import { audit, GateError, notify } from './engine.ts';

type PostingKind = 'opening' | 'debit' | 'transfer_debit' | 'transfer_credit' | 'cancellation' | 'legacy_credit';
type Posting = {
  id: string;
  grant_id: string;
  charge_id: string | null;
  activity_id: string | null;
  kind: PostingKind;
  delta_cents: number;
  reverses_id: string | null;
  replaces_id: string | null;
  created: string;
};

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS ledger_migrations (version INTEGER PRIMARY KEY);
  CREATE TABLE IF NOT EXISTS ledger_postings (
    id TEXT PRIMARY KEY,
    grant_id TEXT NOT NULL REFERENCES grants(id),
    charge_id TEXT UNIQUE REFERENCES charges(id),
    activity_id TEXT,
    kind TEXT NOT NULL CHECK(kind IN (
      'opening', 'debit', 'transfer_debit', 'transfer_credit', 'cancellation', 'legacy_credit'
    )),
    delta_cents INTEGER NOT NULL,
    reverses_id TEXT UNIQUE REFERENCES ledger_postings(id),
    replaces_id TEXT UNIQUE REFERENCES ledger_postings(id),
    created TEXT NOT NULL,
    CHECK (
      (kind = 'opening' AND charge_id IS NULL AND activity_id IS NULL
        AND reverses_id IS NULL AND replaces_id IS NULL)
      OR
      (kind = 'debit' AND charge_id IS NOT NULL AND activity_id IS NOT NULL
        AND delta_cents <= 0 AND reverses_id IS NULL AND replaces_id IS NULL)
      OR
      (kind = 'transfer_debit' AND charge_id IS NOT NULL AND activity_id IS NOT NULL
        AND delta_cents <= 0 AND reverses_id IS NULL AND replaces_id IS NOT NULL)
      OR
      (kind IN ('transfer_credit', 'cancellation') AND charge_id IS NOT NULL AND activity_id IS NOT NULL
        AND delta_cents >= 0 AND reverses_id IS NOT NULL AND replaces_id IS NULL)
      OR
      (kind = 'legacy_credit' AND charge_id IS NOT NULL AND delta_cents >= 0
        AND reverses_id IS NULL AND replaces_id IS NULL)
    )
  ) STRICT;
  CREATE UNIQUE INDEX IF NOT EXISTS ledger_opening ON ledger_postings(grant_id) WHERE kind = 'opening';
  CREATE INDEX IF NOT EXISTS ledger_by_grant ON ledger_postings(grant_id);
  CREATE INDEX IF NOT EXISTS ledger_by_activity ON ledger_postings(activity_id, kind);
  CREATE TRIGGER IF NOT EXISTS ledger_charge_snapshot BEFORE UPDATE ON charges
    WHEN EXISTS (SELECT 1 FROM ledger_postings WHERE charge_id = OLD.id) AND (
      OLD.id IS NOT NEW.id OR OLD.instrument_id IS NOT NEW.instrument_id OR OLD.user_id IS NOT NEW.user_id
      OR OLD.grant_id IS NOT NEW.grant_id OR OLD.reference IS NOT NEW.reference
      OR OLD.description IS NOT NEW.description OR OLD.amount IS NOT NEW.amount OR OLD.created IS NOT NEW.created
    )
    BEGIN SELECT RAISE(ABORT, 'Posted charge fields are immutable'); END;
  CREATE TRIGGER IF NOT EXISTS ledger_new_grant AFTER INSERT ON grants
    WHEN EXISTS (SELECT 1 FROM ledger_migrations WHERE version = 1)
    BEGIN
      INSERT INTO ledger_postings (id, grant_id, kind, delta_cents, created)
      VALUES (lower(hex(randomblob(16))), NEW.id, 'opening',
        CAST(round(NEW.balance * 100) AS INTEGER), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
    END;
  CREATE TRIGGER IF NOT EXISTS ledger_no_updates BEFORE UPDATE ON ledger_postings
    BEGIN SELECT RAISE(ABORT, 'Ledger postings are immutable'); END;
  CREATE TRIGGER IF NOT EXISTS ledger_no_deletes BEFORE DELETE ON ledger_postings
    BEGIN SELECT RAISE(ABORT, 'Ledger postings are immutable'); END;
  CREATE TABLE IF NOT EXISTS finance_batches (
    id TEXT PRIMARY KEY,
    created_by TEXT NOT NULL REFERENCES users(id),
    facility_id TEXT NOT NULL,
    created TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS finance_batch_items (
    batch_id TEXT NOT NULL REFERENCES finance_batches(id),
    charge_id TEXT NOT NULL UNIQUE REFERENCES charges(id),
    grant_code TEXT NOT NULL,
    reference TEXT NOT NULL,
    amount_cents INTEGER NOT NULL,
    decision TEXT CHECK(decision IN ('accepted', 'rejected')),
    reason TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (batch_id, charge_id)
  ) STRICT;
  CREATE TRIGGER IF NOT EXISTS finance_batch_frozen BEFORE UPDATE ON finance_batch_items
    WHEN OLD.batch_id IS NOT NEW.batch_id OR OLD.charge_id IS NOT NEW.charge_id
      OR OLD.grant_code IS NOT NEW.grant_code OR OLD.reference IS NOT NEW.reference
      OR OLD.amount_cents IS NOT NEW.amount_cents OR OLD.decision IS NOT NULL
    BEGIN SELECT RAISE(ABORT, 'Batch snapshot and past decisions are immutable'); END;

  -- One original export per charge. Retries reuse that snapshot, never another ledger posting.
  CREATE TABLE IF NOT EXISTS finance_refund_retries (
    batch_id TEXT PRIMARY KEY REFERENCES finance_batches(id),
    previous_batch_id TEXT NOT NULL REFERENCES finance_batches(id),
    charge_id TEXT NOT NULL REFERENCES finance_batch_items(charge_id),
    note TEXT NOT NULL CHECK(length(trim(note)) BETWEEN 1 AND 160),
    decision TEXT CHECK(decision IN ('accepted', 'rejected')),
    reason TEXT NOT NULL DEFAULT '',
    UNIQUE(previous_batch_id, charge_id)
  ) STRICT;
  CREATE VIEW IF NOT EXISTS finance_review_items AS
    SELECT batch_id, charge_id, grant_code, reference, amount_cents, decision, reason,
           NULL AS previous_batch_id, NULL AS note
      FROM finance_batch_items
    UNION ALL
    SELECT r.batch_id, i.charge_id, i.grant_code, i.reference, i.amount_cents,
           r.decision, r.reason, r.previous_batch_id, r.note
      FROM finance_refund_retries r JOIN finance_batch_items i ON i.charge_id = r.charge_id;
  CREATE TRIGGER IF NOT EXISTS finance_retry_rejected_only BEFORE INSERT ON finance_refund_retries
    WHEN NOT EXISTS (
      SELECT 1 FROM finance_review_items i JOIN ledger_postings p ON p.charge_id = i.charge_id
      WHERE i.batch_id = NEW.previous_batch_id AND i.charge_id = NEW.charge_id
        AND i.decision = 'rejected' AND p.kind = 'cancellation'
    )
    BEGIN SELECT RAISE(ABORT, 'Retry requires a rejected refund'); END;
  CREATE TRIGGER IF NOT EXISTS finance_retry_frozen BEFORE UPDATE ON finance_refund_retries
    WHEN OLD.batch_id IS NOT NEW.batch_id OR OLD.charge_id IS NOT NEW.charge_id
      OR OLD.previous_batch_id IS NOT NEW.previous_batch_id OR OLD.note IS NOT NEW.note
      OR OLD.decision IS NOT NULL OR NEW.decision IS NULL
    BEGIN SELECT RAISE(ABORT, 'Retry history is immutable'); END;
  CREATE TRIGGER IF NOT EXISTS finance_retry_no_delete BEFORE DELETE ON finance_refund_retries
    BEGIN SELECT RAISE(ABORT, 'Retry history is immutable'); END;
`;

const now = () => new Date().toISOString();

function asCents(amount: number): number {
  const cents = Math.round(amount * 100);
  if (!Number.isSafeInteger(cents) || Math.abs(amount - cents / 100) > 1e-9) {
    throw new Error('Ledger amounts must be representable as integer cents.');
  }
  return cents;
}

function posting(store: Store, entry: Posting) {
  store.db.prepare(`
    INSERT INTO ledger_postings (
      id, grant_id, charge_id, activity_id, kind, delta_cents, reverses_id, replaces_id, created
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(entry.id, entry.grant_id, entry.charge_id, entry.activity_id, entry.kind,
    entry.delta_cents, entry.reverses_id, entry.replaces_id, entry.created);
}

function postCharge(
  store: Store, charge: Charge, kind: PostingKind, activityId: string | null,
  links: { reverses?: string; replaces?: string } = {},
) {
  posting(store, {
    id: charge.id, grant_id: charge.grantId, charge_id: charge.id, activity_id: activityId,
    kind, delta_cents: -asCents(charge.amount), reverses_id: links.reverses ?? null,
    replaces_id: links.replaces ?? null, created: charge.created,
  });
}

function byCharge(store: Store, chargeId: string) {
  return store.db.prepare('SELECT * FROM ledger_postings WHERE charge_id = ?').get(chargeId) as Posting | undefined;
}

function setChargeStatus(store: Store, chargeId: string, status: Charge['status']) {
  store.db.prepare('UPDATE charges SET status = ? WHERE id = ?').run(status, chargeId);
}

/** Preserve existing balances as historical fact and make the unattributed portion explicit. */
export function initializeLedger(store: Store) {
  store.tx(() => {
    store.db.exec(SCHEMA);
    if (!store.db.prepare('PRAGMA table_info(finance_batches)').all().some((column) => column.name === 'facility_id')) {
      store.db.exec("ALTER TABLE finance_batches ADD COLUMN facility_id TEXT NOT NULL DEFAULT 'legacy'");
    }
    store.db.exec('CREATE INDEX IF NOT EXISTS finance_batch_facility ON finance_batches(facility_id, created)');
    if (store.db.prepare('SELECT 1 FROM ledger_migrations WHERE version = 1').get()) return;

    const charges = store.all('charges');
    const isCredit = (charge: Charge) => charge.amount < 0 || (charge.amount === 0 && charge.status === 'refunded');
    const debits = charges.filter((charge) => !isCredit(charge)).sort((a, b) => a.reference.length - b.reference.length);
    const referenceCounts = new Map<string, number>();
    for (const debit of debits) referenceCounts.set(debit.reference, (referenceCounts.get(debit.reference) ?? 0) + 1);
    const posted = new Map<string, Charge>();
    for (const charge of debits) {
      const entryIsUnique = referenceCounts.get(charge.reference) === 1;
      const prior = entryIsUnique && charge.reference.endsWith('-R') ? posted.get(charge.reference.slice(0, -2)) : undefined;
      if (prior?.status === 'recharged' && prior.amount === charge.amount
        && prior.userId === charge.userId && prior.instrumentId === charge.instrumentId) {
        const source = byCharge(store, prior.id)!;
        const credit: Charge = {
          ...prior, id: randomUUID(), reference: `CORR-${randomUUID()}`,
          description: `Transfer credit for ${prior.reference} (imported)`,
          amount: -prior.amount, status: 'refunded', created: charge.created,
        };
        store.put('charges', credit);
        postCharge(store, credit, 'transfer_credit', source.activity_id, { reverses: source.id });
        postCharge(store, charge, 'transfer_debit', source.activity_id, { replaces: source.id });
      } else {
        postCharge(store, charge, 'debit', charge.reference);
      }
      if (entryIsUnique) posted.set(charge.reference, charge);
    }

    for (const charge of charges.filter(isCredit)) {
      const reference = charge.description.match(/(?:cancelled booking|downtime) (\S+)$/)?.[1];
      const original = debits.filter((entry) => entry.reference === reference && entry.grantId === charge.grantId
        && entry.userId === charge.userId && entry.instrumentId === charge.instrumentId && entry.amount === -charge.amount);
      const target = original.length === 1 ? byCharge(store, original[0].id) : undefined;
      const alreadyReversed = target && store.db.prepare('SELECT 1 FROM ledger_postings WHERE reverses_id = ?').get(target.id);
      if (target && !alreadyReversed) {
        postCharge(store, charge, 'cancellation', target.activity_id, { reverses: target.id });
      } else {
        postCharge(store, charge, 'legacy_credit', reference ?? null);
      }
    }

    for (const grant of store.all('grants')) {
      const { total } = store.db.prepare('SELECT COALESCE(SUM(delta_cents), 0) AS total FROM ledger_postings WHERE grant_id = ?')
        .get(grant.id) as { total: number };
      posting(store, {
        id: randomUUID(), grant_id: grant.id, charge_id: null, activity_id: null, kind: 'opening',
        delta_cents: asCents(grant.balance) - total, reverses_id: null, replaces_id: null, created: now(),
      });
    }
    store.db.prepare('INSERT INTO ledger_migrations (version) VALUES (1)').run();
  });
}

/** Called within the same transaction that debits the grant and creates the activity. */
export function recordDebit(store: Store, charge: Charge) {
  postCharge(store, charge, 'debit', charge.reference);
}

export function grantAccounting(store: Store, grantId: string) {
  const row = store.db.prepare(`
    SELECT COALESCE(SUM(CASE WHEN kind = 'opening' THEN delta_cents ELSE 0 END), 0) AS opening,
           COALESCE(SUM(CASE WHEN kind != 'opening' AND delta_cents < 0 THEN -delta_cents ELSE 0 END), 0) AS debits,
           COALESCE(SUM(CASE WHEN kind != 'opening' AND delta_cents > 0 THEN delta_cents ELSE 0 END), 0) AS credits
      FROM ledger_postings WHERE grant_id = ?
  `).get(grantId) as { opening: number; debits: number; credits: number };
  return { grantId, opening: row.opening / 100, debits: row.debits / 100, credits: row.credits / 100 };
}

function updateBalance(store: Store, grant: Grant, deltaCents: number) {
  const balance = asCents(grant.balance) + deltaCents;
  if (balance < 0) throw new GateError('insufficient_funds', 'The replacement grant cannot cover this charge.');
  if (!Number.isSafeInteger(balance)) throw new Error('The new balance exceeds the supported range.');
  store.db.prepare('UPDATE grants SET balance = ? WHERE id = ?').run(balance / 100, grant.id);
}

function reversePosting(store: Store, source: Posting, kind: 'transfer_credit' | 'cancellation', description: string) {
  const original = store.get('charges', source.charge_id!)!;
  const grant = store.get('grants', source.grant_id)!;
  const credit: Charge = {
    ...original, id: randomUUID(), reference: `CORR-${randomUUID()}`, description,
    amount: source.delta_cents / 100, status: 'refunded', created: now(),
  };
  updateBalance(store, grant, -source.delta_cents);
  store.put('charges', credit);
  postCharge(store, credit, kind, source.activity_id, { reverses: source.id });
  return credit;
}

/** Find the currently funded debit, even after several reallocations. Caller owns the transaction. */
export function reverseActivityCharge(store: Store, actorId: string, activityId: string, description: string) {
  const active = store.db.prepare(`
    SELECT p.* FROM ledger_postings p
    WHERE p.activity_id = ? AND p.kind IN ('debit', 'transfer_debit')
      AND NOT EXISTS (SELECT 1 FROM ledger_postings r WHERE r.reverses_id = p.id)
  `).all(activityId) as Posting[];
  if (active.length !== 1) {
    throw new GateError('invalid_state', 'This activity does not have exactly one active posting. Review its ledger before refunding.');
  }
  const credit = reversePosting(store, active[0], 'cancellation', `${description} · ${activityId}`);
  audit(store, actorId, 'credited', `charge:${credit.id}`, `Refunded ${Math.abs(credit.amount)} USD to grant ${credit.grantId}.`);
  return { amount: Math.abs(credit.amount), grantId: credit.grantId };
}

function recharge(store: Store, actor: User, original: Charge, grant: Grant) {
  const source = byCharge(store, original.id);
  if (!source || !['debit', 'transfer_debit'].includes(source.kind)) {
    throw new GateError('invalid_state', 'Only a charge with an active debit can be reallocated.');
  }
  if (grant.id === original.grantId) throw new GateError('invalid_submission', 'Choose a different grant.');
  const previous = store.db.prepare(`
    SELECT p.charge_id FROM ledger_postings p WHERE p.replaces_id = ?
  `).get(source.id) as { charge_id: string } | undefined;
  if (previous) {
    const moved = store.get('charges', previous.charge_id)!;
    if (moved.grantId === grant.id) return moved;
    throw new GateError('invalid_state', 'This charge was already reallocated.');
  }
  if (original.status !== 'rejected' || store.db.prepare('SELECT 1 FROM ledger_postings WHERE reverses_id = ?').get(source.id)) {
    throw new GateError('invalid_state', 'Only an unreversed rejected charge can be reallocated.');
  }
  const booking = source.activity_id ? store.get('bookings', source.activity_id) : undefined;
  if (booking?.status === 'cancelled') {
    throw new GateError('invalid_state', 'A cancelled reservation cannot be reallocated.');
  }
  const requiredThrough = Math.max(Date.now(), booking ? Date.parse(booking.end) : 0);
  if (!(Date.parse(grant.expires) >= requiredThrough)) {
    throw new GateError('grant_expired', 'The replacement grant must cover the activity and be active now.');
  }

  const moved: Charge = {
    ...original, id: randomUUID(), grantId: grant.id, reference: `${original.reference}-R`,
    description: `Reallocated ${original.reference} to ${grant.code}`, status: 'pending', created: now(),
  };
  updateBalance(store, grant, source.delta_cents);
  reversePosting(store, source, 'transfer_credit', `Transfer credit for ${original.reference}`);
  store.put('charges', moved);
  postCharge(store, moved, 'transfer_debit', source.activity_id, { replaces: source.id });
  setChargeStatus(store, original.id, 'recharged');
  audit(store, actor.id, 'recharged', `charge:${original.id}`, `Moved to grant ${grant.code}.`);
  notify(store, original.userId, 'Charge reallocated', `${original.reference} moved to ${grant.code}.`);
  return moved;
}

type Decision = 'accepted' | 'rejected';
type Batch = { id: string; created: string; facility_id: string };
type BatchItem = {
  charge_id: string;
  grant_code: string;
  reference: string;
  amount_cents: number;
  decision: Decision | null;
  reason: string;
  previous_batch_id: string | null;
  note: string | null;
};

const RECEIPT_FIELDS = ['batch_id', 'charge_id', 'result', 'reason'];

function pathId(req: Request): string {
  const id = req.params.id;
  if (typeof id !== 'string') throw new GateError('not_found', 'Record not found.');
  return id;
}

function items(store: Store, batchId: string) {
  return store.db.prepare(`
    SELECT charge_id, grant_code, reference, amount_cents, decision, reason, previous_batch_id, note
      FROM finance_review_items WHERE batch_id = ? ORDER BY reference, charge_id
  `).all(batchId) as BatchItem[];
}

function csvCell(value: string | number) {
  if (typeof value === 'number') return String(value);
  // Spreadsheet parsers can evaluate quoted cells. Prefix formula-like text with a literal apostrophe.
  const safe = /^[\s]*[=+\-@]|^[\t\r\n]/u.test(value) ? "'" + value : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

function csvAttachment(res: Response, filename: string, rows: (string | number)[][]) {
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.type('text/csv').send(rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n');
}

function eligibleCharges(store: Store) {
  return store.db.prepare(`
    SELECT c.id, c.instrument_id AS instrumentId, c.grant_id AS grantId, c.user_id AS userId,
      c.reference, c.description, c.amount, c.status, c.created
    FROM charges c
    JOIN ledger_postings p ON p.charge_id = c.id
    LEFT JOIN ledger_postings source ON source.id = p.reverses_id
    LEFT JOIN charges source_charge ON source_charge.id = source.charge_id
    LEFT JOIN finance_batch_items submitted ON submitted.charge_id = c.id
    WHERE submitted.charge_id IS NULL AND (
      (p.kind IN ('debit', 'transfer_debit') AND c.status = 'pending'
        AND NOT EXISTS (SELECT 1 FROM ledger_postings reversal WHERE reversal.reverses_id = p.id)
        AND NOT EXISTS (SELECT 1 FROM bookings b WHERE b.id = p.activity_id AND b.status = 'cancelled'))
      OR (p.kind = 'cancellation' AND source_charge.status = 'confirmed')
    )
    ORDER BY c.created, c.id
  `).all() as unknown as Charge[];
}

function readReceipt(csv: unknown, batchId: string) {
  if (typeof csv !== 'string' || !csv.trim() || csv.length > 100_000) {
    throw new GateError('invalid_submission', 'Choose a receipt CSV of up to 100 KB.');
  }
  let rows: string[][];
  try {
    rows = parse(csv, { bom: true, trim: true, skip_empty_lines: true, max_record_size: 4096 });
  } catch {
    throw new GateError('invalid_submission', 'The receipt could not be read as CSV.');
  }
  if (rows[0]?.length !== RECEIPT_FIELDS.length || RECEIPT_FIELDS.some((field, index) => rows[0][index] !== field)
    || rows.length < 2 || rows.length > 251) {
    throw new GateError('invalid_submission', 'Use the receipt template for this batch and submit 1 to 250 rows.');
  }
  const seen = new Set<string>();
  return rows.slice(1).map(([receiptId, chargeId, result, reason]) => {
    if (receiptId !== batchId || !chargeId || seen.has(chargeId) || !['accepted', 'rejected'].includes(result)
      || reason.length > 160 || (result === 'rejected' && !reason.trim())) {
      throw new GateError('invalid_submission', 'Each row must identify this batch and a unique charge. Give each rejection a reason.');
    }
    seen.add(chargeId);
    return { chargeId, decision: result as Decision, reason };
  });
}

function reconcile(store: Store, actor: User, charge: Charge, decision: Decision, reason: string) {
  if (charge.status !== 'pending') {
    throw new GateError('invalid_state', 'This charge already has a reconciliation decision.');
  }
  setChargeStatus(store, charge.id, decision === 'accepted' ? 'confirmed' : 'rejected');
  audit(store, actor.id, decision === 'accepted' ? 'reconciled_confirmed' : 'reconciled_rejected', `charge:${charge.id}`, reason);
}

export function registerFinanceRoutes(
  app: Express,
  store: Store,
  resolveUser: (req: Request) => User | undefined,
  canReadCharge: (actor: User, charge: Charge) => boolean,
  canUseGrant: (actor: User, grant: Grant, charge?: Charge) => boolean,
  fail: (res: Response, error: unknown) => void,
  chargeScope: (charge: Charge) => string | undefined,
  financeFacilities: (user: User) => string[],
) {
  const finance = (handle: (req: Request, res: Response, actor: User) => void) => (req: Request, res: Response) => {
    try {
      const actor = resolveUser(req);
      if (!actor) { res.status(401).json({ error: 'Sign in to continue.' }); return; }
      if (actor.role !== 'finance') throw new GateError('forbidden', 'Finance office only.');
      handle(req, res, actor);
    } catch (error) {
      fail(res, error);
    }
  };

  function scopeFor(actor: User) {
    // Membership depends on the instrument and grant. Keep the decision local to this request.
    const visibility = new Map<string | null, Map<string, string | undefined>>();
    return (charge: Charge) => {
      let byGrant = visibility.get(charge.instrumentId);
      if (!byGrant) {
        byGrant = new Map();
        visibility.set(charge.instrumentId, byGrant);
      }
      if (!byGrant.has(charge.grantId)) {
        const grant = store.get('grants', charge.grantId)!;
        const facilityId = canReadCharge(actor, charge) && canUseGrant(actor, grant, charge) ? chargeScope(charge) : undefined;
        byGrant.set(charge.grantId, facilityId);
      }
      return byGrant.get(charge.grantId);
    };
  }

  function eligible(scope: ReturnType<typeof scopeFor>) {
    return eligibleCharges(store).flatMap((charge) => {
      const facilityId = scope(charge);
      return facilityId ? [{ charge, facilityId }] : [];
    });
  }

  function chargeFor(actor: User, id: string) {
    const charge = store.get('charges', id);
    if (!charge || !scopeFor(actor)(charge)) throw new GateError('not_found', 'Charge not found.');
    return charge;
  }

  function batchRows(actor: User, batchId: string) {
    const batch = store.db.prepare('SELECT id FROM finance_batches WHERE id = ?').get(batchId);
    if (!batch) throw new GateError('not_found', 'Batch not found.');
    const rows = items(store, batchId);
    const scope = scopeFor(actor);
    if (!rows.every((row) => scope(store.get('charges', row.charge_id)!))) {
      throw new GateError('not_found', 'Batch not found.');
    }
    return rows;
  }

  app.get('/api/grants/accounting', (req, res) => {
    const actor = resolveUser(req);
    if (!actor) { res.status(401).json({ error: 'Sign in to continue.' }); return; }
    const grants = store.all('grants').filter((grant) => actor.role === 'finance'
      ? canUseGrant(actor, grant)
      : grant.userId === actor.id);
    res.json(grants.map((grant) => grantAccounting(store, grant.id)));
  });

  app.get('/api/finance/batches', finance((_req, res, actor) => {
    const scope = scopeFor(actor);
    // Read the bounded history for each facility plus all pending batches. A retry may
    // still await a receipt after 20 unrelated batches have closed.
    const batches = store.db.prepare(`
      WITH history AS (
        SELECT id, facility_id, created,
          row_number() OVER (PARTITION BY facility_id ORDER BY created DESC, id DESC) AS position
        FROM finance_batches
      )
      SELECT id, facility_id, created FROM history
      WHERE position <= 20 OR id IN (SELECT batch_id FROM finance_review_items WHERE decision IS NULL)
      ORDER BY created DESC, id DESC
    `).all() as Batch[];
    const result = [];
    for (const batch of batches) {
      const rows = items(store, batch.id);
      if (!rows.length || !rows.every((row) => scope(store.get('charges', row.charge_id)!))) continue;
      result.push({ id: batch.id, created: batch.created, facilityId: batch.facility_id, items: rows });
    }
    // Select the end of each retry chain. Timestamps can tie and old rejections still need action.
    const refundReviews = store.db.prepare(`
      SELECT i.batch_id, i.charge_id, i.decision, i.reason, i.note
      FROM finance_review_items i JOIN ledger_postings p ON p.charge_id = i.charge_id
      WHERE p.kind = 'cancellation' AND NOT EXISTS (
        SELECT 1 FROM finance_refund_retries r
        WHERE r.previous_batch_id = i.batch_id AND r.charge_id = i.charge_id
      ) ORDER BY p.created DESC, i.charge_id
    `).all().filter((row) => scope(store.get('charges', String(row.charge_id))!));
    const cancellationRows = store.db.prepare(`
      SELECT source.charge_id
      FROM ledger_postings p JOIN ledger_postings source ON source.id = p.reverses_id
      WHERE p.kind = 'cancellation'
    `).all() as { charge_id: string }[];
    const cancelled = cancellationRows.map((row) => row.charge_id).filter((id) => scope(store.get('charges', id)!));
    const facilities = new Map(financeFacilities(actor).map((facilityId) => [facilityId, 0]));
    for (const { facilityId } of eligible(scope)) {
      facilities.set(facilityId, (facilities.get(facilityId) ?? 0) + 1);
    }
    res.json({ facilities: [...facilities].map(([id, eligibleCount]) => ({ id, eligibleCount })), batches: result, cancelled, refundReviews });
  }));

  app.post('/api/finance/batches', finance((req, res, actor) => {
    const id = store.tx(() => {
      const requested = req.body?.facilityId;
      if (requested !== undefined && typeof requested !== 'string') {
        throw new GateError('invalid_submission', 'Choose a facility.');
      }
      const scope = scopeFor(actor);
      const open = (store.db.prepare(`
        SELECT b.id, b.facility_id
        FROM finance_batches b
        WHERE (? IS NULL OR b.facility_id = ?)
          AND EXISTS (SELECT 1 FROM finance_review_items i WHERE i.batch_id = b.id AND i.decision IS NULL)
        ORDER BY b.created DESC, b.id DESC
      `).all(requested ?? null, requested ?? null) as { id: string }[])
        .find((batch) => items(store, batch.id).every((row) => scope(store.get('charges', row.charge_id)!)));
      if (open) return open.id;

      const candidates = eligible(scope);
      const facilityId = requested ?? candidates[0]?.facilityId;
      const selection = candidates.filter((item) => item.facilityId === facilityId).slice(0, 250);
      if (!facilityId || !selection.length) throw new GateError('invalid_state', 'There are no new postings to export for this facility.');
      const batchId = randomUUID();
      store.db.prepare('INSERT INTO finance_batches (id, created_by, facility_id, created) VALUES (?, ?, ?, ?)')
        .run(batchId, actor.id, facilityId, now());
      const addItem = store.db.prepare(`
        INSERT INTO finance_batch_items (batch_id, charge_id, grant_code, reference, amount_cents)
        VALUES (?, ?, ?, ?, ?)
      `);
      for (const { charge: c } of selection) {
        addItem.run(batchId, c.id, store.get('grants', c.grantId)!.code, c.reference, asCents(c.amount));
      }
      audit(store, actor.id, 'finance_batch_created', `batch:${batchId}`, `${selection.length} postings.`);
      return batchId;
    });
    res.json({ id });
  }));

  app.post('/api/finance/batches/:id/retry-refund', finance((req, res, actor) => {
    const parent = pathId(req);
    const chargeId = req.body?.chargeId;
    const note = typeof req.body?.note === 'string' ? req.body.note.trim() : '';
    if (typeof chargeId !== 'string' || !note || note.length > 160) {
      throw new GateError('invalid_submission', 'Select a refund and describe the correction in 1 to 160 characters.');
    }
    const id = store.tx(() => {
      const charge = chargeFor(actor, chargeId);
      const prior = batchRows(actor, parent).find((item) => item.charge_id === chargeId);
      if (!prior) throw new GateError('not_found', 'Refund not found in this batch.');
      if (prior.decision !== 'rejected' || byCharge(store, chargeId)?.kind !== 'cancellation') {
        throw new GateError('invalid_state', 'Only a rejected refund can be resubmitted.');
      }
      // The prior decision is the idempotency key. Even a replay after acceptance returns the same export.
      const existing = store.db.prepare(`
        SELECT batch_id, note FROM finance_refund_retries WHERE previous_batch_id = ? AND charge_id = ?
      `).get(parent, chargeId);
      if (existing) {
        if (existing.note !== note) throw new GateError('invalid_state', 'This rejection already has a correction. Refresh to review it.');
        return existing.batch_id;
      }
      const batchId = randomUUID();
      store.db.prepare('INSERT INTO finance_batches (id, created_by, facility_id, created) VALUES (?, ?, ?, ?)')
        .run(batchId, actor.id, chargeScope(charge)!, now());
      store.db.prepare(`
        INSERT INTO finance_refund_retries (batch_id, previous_batch_id, charge_id, note) VALUES (?, ?, ?, ?)
      `).run(batchId, parent, chargeId, note);
      audit(store, actor.id, 'refund_resubmitted', `batch:${batchId}`, `Refund ${chargeId} from batch ${parent}. ${note}`);
      return batchId;
    });
    res.json({ id });
  }));

  app.get('/api/finance/batches/:id/export', finance((req, res, actor) => {
    const batchId = pathId(req);
    const rows = batchRows(actor, batchId);
    csvAttachment(res, 'corelab-recharge-export.csv', [
      ['batch_id', 'charge_id', 'grant_code', 'reference', 'amount_cents'],
      ...rows.map((row) => [batchId, row.charge_id, row.grant_code, row.reference, row.amount_cents]),
    ]);
  }));

  app.get('/api/finance/batches/:id/receipt-template', finance((req, res, actor) => {
    const rows = batchRows(actor, pathId(req)).filter((row) => !row.decision);
    csvAttachment(res, 'corelab-receipt-template.csv', [
      RECEIPT_FIELDS,
      ...rows.map((row) => [pathId(req), row.charge_id, '', '']),
    ]);
  }));

  app.post('/api/finance/batches/:id/receipt', finance((req, res, actor) => {
    const batchId = pathId(req);
    const receipt = readReceipt(req.body?.csv, batchId);
    const imported = store.tx(() => {
      const rows = new Map(batchRows(actor, batchId).map((row) => [row.charge_id, row]));
      let applied = 0;
      for (const entry of receipt) {
        const row = rows.get(entry.chargeId);
        if (!row) throw new GateError('invalid_submission', 'A receipt row identifies a charge outside this batch.');
        if (row.decision) {
          if (row.decision !== entry.decision || row.reason !== entry.reason) {
            throw new GateError('invalid_state', 'A prior import already recorded a different decision.');
          }
          continue;
        }
        const charge = chargeFor(actor, entry.chargeId);
        if (byCharge(store, charge.id)!.kind !== 'cancellation') reconcile(store, actor, charge, entry.decision, entry.reason);
        const update = row.previous_batch_id
          ? 'UPDATE finance_refund_retries SET decision = ?, reason = ? WHERE batch_id = ? AND charge_id = ?'
          : 'UPDATE finance_batch_items SET decision = ?, reason = ? WHERE batch_id = ? AND charge_id = ?';
        store.db.prepare(update).run(entry.decision, entry.reason, batchId, entry.chargeId);
        applied++;
      }
      if (applied) audit(store, actor.id, 'finance_receipt_imported', `batch:${batchId}`, `${applied} new decisions.`);
      return applied;
    });
    res.json({ imported, unchanged: receipt.length - imported });
  }));

  app.post('/api/charges/:id/reconcile', finance((req, res, actor) => {
    const status = req.body?.status;
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
    if ((status !== 'confirmed' && status !== 'rejected') || reason.length > 160 || (status === 'rejected' && !reason)) {
      throw new GateError('invalid_submission', 'Choose confirmed or rejected. Give each rejection a reason.');
    }
    const result = store.tx(() => {
      const charge = chargeFor(actor, pathId(req));
      const posted = byCharge(store, charge.id)!;
      if (!['debit', 'transfer_debit'].includes(posted.kind) || store.db.prepare('SELECT 1 FROM finance_batch_items WHERE charge_id = ?').get(charge.id)
        || store.db.prepare('SELECT 1 FROM ledger_postings WHERE reverses_id = ?').get(posted.id)) {
        throw new GateError('invalid_state', 'Use the batch receipt for exported postings. Cancelled postings are closed.');
      }
      if (charge.status !== status) reconcile(store, actor, charge, status === 'confirmed' ? 'accepted' : 'rejected', reason);
      return store.get('charges', charge.id)!;
    });
    res.json(result);
  }));

  app.post('/api/charges/:id/recharge', finance((req, res, actor) => {
    const result = store.tx(() => {
      const original = chargeFor(actor, pathId(req));
      const grantId = req.body?.grantId;
      const grant = typeof grantId === 'string' ? store.get('grants', grantId) : undefined;
      if (!grant || grant.userId !== original.userId || !canUseGrant(actor, grant, original)) {
        throw new GateError('grant_missing', 'The replacement grant must belong to the researcher and be available to this facility.');
      }
      return recharge(store, actor, original, grant);
    });
    res.json(result);
  }));
}
