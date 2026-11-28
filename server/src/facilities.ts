import type { Store } from './db.ts';
import type { Role, User } from '../../shared/types.ts';

export function migrateFacilities(store: Store) {
  store.tx(() => {
    const version = Number(store.db.prepare('PRAGMA user_version').get()?.user_version);
    if (version >= 1) return;
    store.db.exec(`
      CREATE TABLE facilities (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, time_zone TEXT NOT NULL,
        opens INTEGER NOT NULL CHECK(opens BETWEEN 0 AND 23),
        closes INTEGER NOT NULL CHECK(closes BETWEEN 1 AND 24 AND closes > opens)
      );
      INSERT INTO facilities VALUES
        ('materials','Materials and Physical Sciences','America/New_York',8,20),
        ('life','Life Sciences','America/New_York',8,20);
      ALTER TABLE instruments ADD COLUMN facility_id TEXT REFERENCES facilities(id);
      UPDATE instruments SET facility_id = 'materials';
      UPDATE instruments SET facility_id = 'life' WHERE department IN
        ('Cell Biology','Structural Biology','Immunology','Genomics','Neuroscience','Pharmacology');
      CREATE TABLE memberships (
        user_id TEXT NOT NULL REFERENCES users(id), facility_id TEXT NOT NULL REFERENCES facilities(id),
        role TEXT NOT NULL CHECK(role IN ('researcher','custodian','finance','committee')),
        PRIMARY KEY (user_id, facility_id)
      );
      CREATE TABLE grant_facilities (
        grant_id TEXT NOT NULL REFERENCES grants(id), facility_id TEXT NOT NULL REFERENCES facilities(id),
        PRIMARY KEY (grant_id,facility_id)
      );
      CREATE TABLE identities (
        issuer TEXT NOT NULL, subject TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES users(id),
        PRIMARY KEY(issuer,subject)
      );
      CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires_at INTEGER NOT NULL);
      CREATE TABLE oidc_requests (token_hash TEXT PRIMARY KEY, state TEXT NOT NULL, nonce TEXT NOT NULL, verifier TEXT NOT NULL, expires_at INTEGER NOT NULL);
      CREATE TABLE submissions (
        user_id TEXT NOT NULL REFERENCES users(id), action TEXT NOT NULL,
        request_id TEXT NOT NULL, fingerprint TEXT NOT NULL, record_id TEXT NOT NULL,
        PRIMARY KEY (user_id, action, request_id)
      );
      CREATE TABLE downtime (
        id TEXT PRIMARY KEY, instrument_id TEXT NOT NULL REFERENCES instruments(id),
        start TEXT NOT NULL, end TEXT NOT NULL CHECK(start < end),
        reason TEXT NOT NULL, closed TEXT
      );
      CREATE INDEX downtime_range ON downtime(instrument_id,start,end) WHERE closed IS NULL;
      CREATE TABLE training_enrollments (
        user_id TEXT NOT NULL REFERENCES users(id), instrument_id TEXT NOT NULL REFERENCES instruments(id),
        starts TEXT NOT NULL, PRIMARY KEY(user_id,instrument_id,starts)
      );
      CREATE INDEX booking_time ON bookings(instrument_id,start,end) WHERE status != 'cancelled';
      UPDATE bookings SET start = strftime('%Y-%m-%dT%H:%M:%fZ', start), end = strftime('%Y-%m-%dT%H:%M:%fZ', end)
        WHERE strftime('%Y-%m-%dT%H:%M:%fZ', start) IS NOT NULL AND strftime('%Y-%m-%dT%H:%M:%fZ', end) IS NOT NULL;
      CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT, 'Audit records are append only'); END;
      CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT, 'Audit records are append only'); END;
      PRAGMA user_version=1;
    `);
  });
}

export function seedMemberships(store: Store) {
  store.db.exec(`INSERT OR IGNORE INTO memberships
    SELECT users.id, facilities.id, users.role FROM users CROSS JOIN facilities
    WHERE users.id IN ('u1','u2','u3','u4','u5','u6','u7')
      AND (users.id != 'u2' OR facilities.id = 'materials')
      AND (users.id != 'u7' OR facilities.id = 'life');
    INSERT OR IGNORE INTO grant_facilities
      SELECT grants.id, facilities.id FROM grants CROSS JOIN facilities
      WHERE (grants.id IN ('g1','g2','g3','g4') OR (grants.id = 'g5' AND facilities.id = 'materials'));`);
}

export function isMember(store: Store, user: User, facilityId: string, role?: Role) {
  const membership = store.db.prepare('SELECT role FROM memberships WHERE user_id = ? AND facility_id = ?')
    .get(user.id, facilityId);
  return Boolean(membership && (!role || membership.role === role));
}

export function getFacility(store: Store, id: string) {
  const row = store.db.prepare('SELECT * FROM facilities WHERE id = ?').get(id);
  if (!row) throw new Error('Instrument has no facility.');
  return { id, name: String(row.name), timeZone: String(row.time_zone), opens: Number(row.opens), closes: Number(row.closes) };
}


export function instrumentFacility(store: Store, instrumentId: string) {
  const row = store.db.prepare('SELECT facility_id FROM instruments WHERE id = ?').get(instrumentId);
  return row?.facility_id ? getFacility(store, String(row.facility_id)) : undefined;
}

export function grantAtFacility(store: Store, grantId: string, facilityId: string) {
  return Boolean(store.db.prepare('SELECT 1 FROM grant_facilities WHERE grant_id = ? AND facility_id = ?').get(grantId, facilityId));
}
