import { Temporal } from '@js-temporal/polyfill';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type {
  User, Instrument, Grant, Certification, Booking, Sample,
  Charge, Proposal, AccessRequest, Notice, Audit, Policy,
} from '../../shared/types.ts';

export interface Tables {
  users: User;
  instruments: Instrument;
  grants: Grant;
  certifications: Certification;
  bookings: Booking;
  samples: Sample;
  charges: Charge;
  proposals: Proposal;
  accessRequests: AccessRequest;
  notices: Notice;
  audit: Audit;
  policies: Policy;
}

export const tableNames = [
  'users', 'instruments', 'grants', 'certifications', 'bookings',
  'samples', 'charges', 'proposals', 'accessRequests', 'notices', 'audit', 'policies',
] as const;

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  department TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('researcher','custodian','finance','committee')),
  initials TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS instruments (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  model TEXT NOT NULL,
  department TEXT NOT NULL,
  custodian TEXT NOT NULL,
  category TEXT NOT NULL,
  description TEXT NOT NULL,
  capabilities TEXT NOT NULL,
  sample_types TEXT NOT NULL,
  resolution TEXT NOT NULL,
  mode TEXT NOT NULL CHECK(mode IN ('scheduled','queue')),
  access TEXT NOT NULL CHECK(access IN ('network','approved','collaboration')),
  status TEXT NOT NULL CHECK(status IN ('available','busy','maintenance')),
  hourly_rate INTEGER NOT NULL,
  assisted_rate INTEGER NOT NULL,
  sample_rate INTEGER NOT NULL,
  consumable_rate INTEGER NOT NULL,
  block_hours INTEGER NOT NULL,
  location TEXT NOT NULL,
  training_required TEXT NOT NULL,
  next_training TEXT NOT NULL,
  wait_days INTEGER NOT NULL,
  utilization INTEGER NOT NULL,
  service_cost INTEGER NOT NULL,
  image TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS grants (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  expires TEXT NOT NULL,
  balance INTEGER NOT NULL CHECK(balance >= 0),
  budget INTEGER NOT NULL CHECK(budget >= 0),
  user_id TEXT NOT NULL REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS certifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  instrument_id TEXT NOT NULL REFERENCES instruments(id),
  level TEXT NOT NULL,
  expires TEXT NOT NULL,
  assessor TEXT NOT NULL,
  issued TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS bookings (
  id TEXT PRIMARY KEY,
  instrument_id TEXT NOT NULL REFERENCES instruments(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  grant_id TEXT NOT NULL REFERENCES grants(id),
  start TEXT NOT NULL,
  end TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('booked','cancelled','completed')),
  assisted INTEGER NOT NULL,
  amount INTEGER NOT NULL,
  created TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS samples (
  id TEXT PRIMARY KEY,
  instrument_id TEXT NOT NULL REFERENCES instruments(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  grant_id TEXT NOT NULL REFERENCES grants(id),
  name TEXT NOT NULL,
  count INTEGER NOT NULL CHECK(count >= 1),
  matrix TEXT NOT NULL,
  preparation TEXT NOT NULL,
  measurement TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('waiting','running','completed','returned','withdrawn')),
  priority TEXT NOT NULL CHECK(priority IN ('department','network')),
  position INTEGER NOT NULL,
  amount INTEGER NOT NULL,
  created TEXT NOT NULL,
  result_url TEXT,
  reason TEXT
);

CREATE TABLE IF NOT EXISTS charges (
  id TEXT PRIMARY KEY,
  instrument_id TEXT REFERENCES instruments(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  grant_id TEXT NOT NULL REFERENCES grants(id),
  reference TEXT NOT NULL,
  description TEXT NOT NULL,
  amount INTEGER NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending','confirmed','rejected','refunded','recharged')),
  created TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS proposals (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  type TEXT NOT NULL CHECK(type IN ('instrument','rate','utilization','policy')),
  department TEXT NOT NULL,
  description TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending','approved','rejected')),
  created TEXT NOT NULL,
  effective_date TEXT,
  decision TEXT
);

CREATE TABLE IF NOT EXISTS access_requests (
  id TEXT PRIMARY KEY,
  instrument_id TEXT NOT NULL REFERENCES instruments(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  reason TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending','approved','rejected')),
  created TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notices (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  created TEXT NOT NULL,
  read INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS audit (
  id TEXT PRIMARY KEY,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  detail TEXT NOT NULL,
  created TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS policies (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  version TEXT NOT NULL,
  effective_date TEXT NOT NULL,
  body TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_bookings_inst ON bookings(instrument_id, status);
CREATE INDEX IF NOT EXISTS idx_samples_inst ON samples(instrument_id, status);
CREATE INDEX IF NOT EXISTS idx_charges_grant ON charges(grant_id, status);
CREATE INDEX IF NOT EXISTS idx_certs_user ON certifications(user_id, instrument_id);
`;

const sqlTable = (name: keyof Tables): string => (name === 'accessRequests' ? 'access_requests' : name);

function mapInstrument(r: any): Instrument {
  return {
    id: r.id,
    name: r.name,
    model: r.model,
    department: r.department,
    custodian: r.custodian,
    category: r.category,
    description: r.description,
    capabilities: JSON.parse(r.capabilities),
    sampleTypes: JSON.parse(r.sample_types),
    resolution: r.resolution,
    mode: r.mode,
    access: r.access,
    status: r.status,
    hourlyRate: r.hourly_rate,
    assistedRate: r.assisted_rate,
    sampleRate: r.sample_rate,
    consumableRate: r.consumable_rate,
    blockHours: r.block_hours,
    location: r.location,
    trainingRequired: r.training_required,
    nextTraining: r.next_training,
    waitDays: r.wait_days,
    utilization: r.utilization,
    serviceCost: r.service_cost,
    image: r.image,
  };
}

function fromRow<K extends keyof Tables>(table: K, r: any): Tables[K] {
  switch (table) {
    case 'users':
      return r as Tables[K];
    case 'instruments':
      return mapInstrument(r) as Tables[K];
    case 'grants':
      return { id: r.id, code: r.code, name: r.name, expires: r.expires, balance: r.balance, budget: r.budget, userId: r.user_id } as Tables[K];
    case 'certifications':
      return { id: r.id, userId: r.user_id, instrumentId: r.instrument_id, level: r.level, expires: r.expires, assessor: r.assessor, issued: r.issued } as Tables[K];
    case 'bookings':
      return { id: r.id, instrumentId: r.instrument_id, userId: r.user_id, grantId: r.grant_id, start: r.start, end: r.end, status: r.status, assisted: Boolean(r.assisted), amount: r.amount, created: r.created } as Tables[K];
    case 'samples':
      return {
        id: r.id, instrumentId: r.instrument_id, userId: r.user_id, grantId: r.grant_id,
        name: r.name, count: r.count, matrix: r.matrix, preparation: r.preparation,
        measurement: r.measurement, status: r.status, priority: r.priority, position: r.position,
        amount: r.amount, created: r.created,
        ...(r.result_url ? { resultUrl: r.result_url } : {}),
        ...(r.reason ? { reason: r.reason } : {}),
      } as Tables[K];
    case 'charges':
      return { id: r.id, instrumentId: r.instrument_id ?? null, userId: r.user_id, grantId: r.grant_id, reference: r.reference, description: r.description, amount: r.amount, status: r.status, created: r.created } as Tables[K];
    case 'proposals':
      return {
        id: r.id, title: r.title, type: r.type, department: r.department, description: r.description,
        status: r.status, created: r.created,
        ...(r.effective_date ? { effectiveDate: r.effective_date } : {}),
        ...(r.decision ? { decision: r.decision } : {}),
      } as Tables[K];
    case 'accessRequests':
      return { id: r.id, instrumentId: r.instrument_id, userId: r.user_id, reason: r.reason, status: r.status, created: r.created } as Tables[K];
    case 'notices':
      return { id: r.id, userId: r.user_id, title: r.title, message: r.message, created: r.created, read: Boolean(r.read) } as Tables[K];
    case 'audit':
      return r as Tables[K];
    case 'policies':
      return { id: r.id, title: r.title, version: r.version, effectiveDate: r.effective_date, body: r.body } as Tables[K];
  }
}

export class Store {
  db: DatabaseSync;

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA busy_timeout=10000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');
    this.db.exec(SCHEMA_SQL);
  }

  all<K extends keyof Tables>(table: K): Tables[K][] {
    const rows = this.db.prepare(`SELECT * FROM ${sqlTable(table)} ORDER BY rowid`).all();
    return rows.map((r) => fromRow(table, r));
  }

  get<K extends keyof Tables>(table: K, id: string): Tables[K] | undefined {
    const row = this.db.prepare(`SELECT * FROM ${sqlTable(table)} WHERE id = ?`).get(id);
    return row ? fromRow(table, row) : undefined;
  }

  put<K extends keyof Tables>(table: K, value: Tables[K]): Tables[K] {
    switch (table) {
      case 'users': {
        const u = value as User;
        this.db.prepare(`INSERT INTO users(id,name,department,role,initials) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,department=excluded.department,role=excluded.role,initials=excluded.initials`)
          .run(u.id, u.name, u.department, u.role, u.initials);
        break;
      }
      case 'instruments': {
        const i = value as Instrument;
        this.db.prepare(`INSERT INTO instruments(id,name,model,department,custodian,category,description,capabilities,sample_types,resolution,mode,access,status,hourly_rate,assisted_rate,sample_rate,consumable_rate,block_hours,location,training_required,next_training,wait_days,utilization,service_cost,image) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,model=excluded.model,department=excluded.department,custodian=excluded.custodian,category=excluded.category,description=excluded.description,capabilities=excluded.capabilities,sample_types=excluded.sample_types,resolution=excluded.resolution,mode=excluded.mode,access=excluded.access,status=excluded.status,hourly_rate=excluded.hourly_rate,assisted_rate=excluded.assisted_rate,sample_rate=excluded.sample_rate,consumable_rate=excluded.consumable_rate,block_hours=excluded.block_hours,location=excluded.location,training_required=excluded.training_required,next_training=excluded.next_training,wait_days=excluded.wait_days,utilization=excluded.utilization,service_cost=excluded.service_cost,image=excluded.image`)
          .run(i.id, i.name, i.model, i.department, i.custodian, i.category, i.description, JSON.stringify(i.capabilities), JSON.stringify(i.sampleTypes), i.resolution, i.mode, i.access, i.status, i.hourlyRate, i.assistedRate, i.sampleRate, i.consumableRate, i.blockHours, i.location, i.trainingRequired, i.nextTraining, i.waitDays, i.utilization, i.serviceCost, i.image);
        break;
      }
      case 'grants': {
        const g = value as Grant;
        this.db.prepare(`INSERT INTO grants(id,code,name,expires,balance,budget,user_id) VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET code=excluded.code,name=excluded.name,expires=excluded.expires,balance=excluded.balance,budget=excluded.budget,user_id=excluded.user_id`)
          .run(g.id, g.code, g.name, g.expires, g.balance, g.budget, g.userId);
        break;
      }
      case 'certifications': {
        const c = value as Certification;
        this.db.prepare(`INSERT INTO certifications(id,user_id,instrument_id,level,expires,assessor,issued) VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET user_id=excluded.user_id,instrument_id=excluded.instrument_id,level=excluded.level,expires=excluded.expires,assessor=excluded.assessor,issued=excluded.issued`)
          .run(c.id, c.userId, c.instrumentId, c.level, c.expires, c.assessor, c.issued);
        break;
      }
      case 'bookings': {
        const b = value as Booking;
        this.db.prepare(`INSERT INTO bookings(id,instrument_id,user_id,grant_id,start,end,status,assisted,amount,created) VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET instrument_id=excluded.instrument_id,user_id=excluded.user_id,grant_id=excluded.grant_id,start=excluded.start,end=excluded.end,status=excluded.status,assisted=excluded.assisted,amount=excluded.amount,created=excluded.created`)
          .run(b.id, b.instrumentId, b.userId, b.grantId, b.start, b.end, b.status, b.assisted ? 1 : 0, b.amount, b.created);
        break;
      }
      case 'samples': {
        const s = value as Sample;
        this.db.prepare(`INSERT INTO samples(id,instrument_id,user_id,grant_id,name,count,matrix,preparation,measurement,status,priority,position,amount,created,result_url,reason) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET instrument_id=excluded.instrument_id,user_id=excluded.user_id,grant_id=excluded.grant_id,name=excluded.name,count=excluded.count,matrix=excluded.matrix,preparation=excluded.preparation,measurement=excluded.measurement,status=excluded.status,priority=excluded.priority,position=excluded.position,amount=excluded.amount,created=excluded.created,result_url=excluded.result_url,reason=excluded.reason`)
          .run(s.id, s.instrumentId, s.userId, s.grantId, s.name, s.count, s.matrix, s.preparation, s.measurement, s.status, s.priority, s.position, s.amount, s.created, s.resultUrl ?? null, s.reason ?? null);
        break;
      }
      case 'charges': {
        const c = value as Charge;
        this.db.prepare(`INSERT INTO charges(id,instrument_id,user_id,grant_id,reference,description,amount,status,created) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET instrument_id=excluded.instrument_id,user_id=excluded.user_id,grant_id=excluded.grant_id,reference=excluded.reference,description=excluded.description,amount=excluded.amount,status=excluded.status,created=excluded.created`)
          .run(c.id, c.instrumentId ?? null, c.userId, c.grantId, c.reference, c.description, c.amount, c.status, c.created);
        break;
      }
      case 'proposals': {
        const p = value as Proposal;
        this.db.prepare(`INSERT INTO proposals(id,title,type,department,description,status,created,effective_date,decision) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,type=excluded.type,department=excluded.department,description=excluded.description,status=excluded.status,created=excluded.created,effective_date=excluded.effective_date,decision=excluded.decision`)
          .run(p.id, p.title, p.type, p.department, p.description, p.status, p.created, p.effectiveDate ?? null, p.decision ?? null);
        break;
      }
      case 'accessRequests': {
        const r = value as AccessRequest;
        this.db.prepare(`INSERT INTO access_requests(id,instrument_id,user_id,reason,status,created) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET instrument_id=excluded.instrument_id,user_id=excluded.user_id,reason=excluded.reason,status=excluded.status,created=excluded.created`)
          .run(r.id, r.instrumentId, r.userId, r.reason, r.status, r.created);
        break;
      }
      case 'notices': {
        const n = value as Notice;
        this.db.prepare(`INSERT INTO notices(id,user_id,title,message,created,read) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET user_id=excluded.user_id,title=excluded.title,message=excluded.message,created=excluded.created,read=excluded.read`)
          .run(n.id, n.userId, n.title, n.message, n.created, n.read ? 1 : 0);
        break;
      }
      case 'audit': {
        const a = value as Audit;
        this.db.prepare(`INSERT INTO audit(id,actor,action,entity,detail,created) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET actor=excluded.actor,action=excluded.action,entity=excluded.entity,detail=excluded.detail,created=excluded.created`)
          .run(a.id, a.actor, a.action, a.entity, a.detail, a.created);
        break;
      }
      case 'policies': {
        const p = value as Policy;
        this.db.prepare(`INSERT INTO policies(id,title,version,effective_date,body) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,version=excluded.version,effective_date=excluded.effective_date,body=excluded.body`)
          .run(p.id, p.title, p.version, p.effectiveDate, p.body);
        break;
      }
    }
    return value;
  }

  hasBookingOverlap(instrumentId: string, start: string, end: string, ignoreBookingId?: string): boolean {
    const row = this.db.prepare(
      `SELECT 1 FROM bookings WHERE instrument_id = ? AND status != 'cancelled' AND id != ? AND start < ? AND end > ? LIMIT 1`
    ).get(instrumentId, ignoreBookingId ?? '', end, start);
    return Boolean(row);
  }

  tx<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
}

export const iso = (days = 0) => new Date(Date.now() + days * 86_400_000).toISOString();

const seedStart = (days: number) => Temporal.Now.plainDateISO('America/New_York').add({ days })
  .toZonedDateTime({ timeZone: 'America/New_York', plainTime: '08:00' })
  .toInstant().toString({ smallestUnit: 'millisecond' });

const INSTRUMENTS: Omit<Instrument, 'nextTraining'>[] = [
  {
    id: 'i1', name: 'Helios 5 DualBeam FIB-SEM', model: 'Thermo Scientific Helios 5',
    department: 'Materials Science', custodian: 'Dr. Priya Nair', category: 'Microscopy',
    description: 'High-resolution field-emission scanning electron microscope with focused gallium ion beam for cross-section milling and TEM lamella prep.',
    capabilities: ['Sub-nm SEM imaging', 'FIB cross-sectioning', 'EDS elemental mapping', 'TEM lamella lift-out'],
    sampleTypes: ['Metals', 'Ceramics', 'Semiconductors', 'Polymers'], resolution: '0.7 nm',
    mode: 'scheduled', access: 'network', status: 'available',
    hourlyRate: 85, assistedRate: 135, sampleRate: 0, consumableRate: 0, blockHours: 4,
    location: 'Materials Wing · Room B104', trainingRequired: 'Cleanroom safety + SEM/FIB competency',
    waitDays: 2, utilization: 78, serviceCost: 42000, image: 'electron',
  },
  {
    id: 'i2', name: 'Orbitrap Exploris 480 LC-MS/MS', model: 'Thermo Scientific Exploris 480',
    department: 'Chemistry', custodian: 'Dr. Priya Nair', category: 'Spectrometry',
    description: 'Ultra-high-resolution Orbitrap mass spectrometer coupled with nano-LC for bottom-up proteomics, metabolomics, and intact mass analysis.',
    capabilities: ['Data-independent acquisition', 'Targeted PRM quantification', 'Untargeted metabolomics', 'Post-translational modification ID'],
    sampleTypes: ['Proteins', 'Metabolites', 'Biological extracts'], resolution: '480,000 FWHM',
    mode: 'queue', access: 'network', status: 'available',
    hourlyRate: 0, assistedRate: 0, sampleRate: 48, consumableRate: 12, blockHours: 1,
    location: 'Chemistry Annex · Room 212', trainingRequired: 'Staff-operated analytical queue',
    waitDays: 4, utilization: 84, serviceCost: 38500, image: 'mass',
  },
  {
    id: 'i3', name: 'STELLARIS 8 Confocal System', model: 'Leica STELLARIS 8 White Light',
    department: 'Cell Biology', custodian: 'Dr. Priya Nair', category: 'Microscopy',
    description: 'Tunable white-light laser confocal microscope with HyD detectors, environmental chamber, and TauSense fluorescence lifetime imaging.',
    capabilities: ['Multi-channel z-stack', 'Live-cell time-lapse', 'FLIM lifetime imaging', 'Spectral unmixing'],
    sampleTypes: ['Fixed slides', 'Live cells', 'Organoids'], resolution: '120 nm (LIGHTNING)',
    mode: 'scheduled', access: 'network', status: 'available',
    hourlyRate: 65, assistedRate: 100, sampleRate: 0, consumableRate: 0, blockHours: 1,
    location: 'BioImaging Center · Room 308', trainingRequired: 'Laser safety + Confocal checkout',
    waitDays: 2, utilization: 72, serviceCost: 26400, image: 'confocal',
  },
  {
    id: 'i4', name: 'AVANCE NEO 600 MHz NMR', model: 'Bruker AVANCE NEO 600 + CryoProbe',
    department: 'Chemistry', custodian: 'Dr. Priya Nair', category: 'Spectrometry',
    description: 'Liquid-state 600 MHz superconducting NMR spectrometer equipped with a TCI cryoprobe and 60-position SampleJet autosampler.',
    capabilities: ['1H / 13C / 15N 2D HSQC', 'Protein backbone assignment', 'Variable-temperature kinetics', 'Diffusion DOSY'],
    sampleTypes: ['Deuterated solutions', 'Small molecules', 'Labeled peptides'], resolution: '600 MHz',
    mode: 'scheduled', access: 'approved', status: 'available',
    hourlyRate: 110, assistedRate: 150, sampleRate: 0, consumableRate: 0, blockHours: 1,
    location: 'Magnetic Resonance Vault · B02', trainingRequired: 'Cryogen safety + TopSpin certification',
    waitDays: 3, utilization: 89, serviceCost: 54000, image: 'nmr',
  },
  {
    id: 'i5', name: 'D8 ADVANCE X-Ray Diffractometer', model: 'Bruker D8 ADVANCE DaVinci',
    department: 'Earth Sciences', custodian: 'Dr. Priya Nair', category: 'Diffraction',
    description: 'Bragg-Brentano powder and thin-film diffractometer with LynxEye XE-T position-sensitive detector and grazing-incidence optics.',
    capabilities: ['Powder phase ID', 'Rietveld refinement', 'Thin-film GI-XRD', 'High-temperature non-ambient stage'],
    sampleTypes: ['Powders', 'Thin films', 'Mineral cores'], resolution: '0.01° 2θ',
    mode: 'scheduled', access: 'collaboration', status: 'available',
    hourlyRate: 75, assistedRate: 110, sampleRate: 0, consumableRate: 0, blockHours: 2,
    location: 'Crystallography Lab · Room 118', trainingRequired: 'Radiation safety + Diffrac.Suite practical',
    waitDays: 4, utilization: 61, serviceCost: 22000, image: 'xray',
  },
  {
    id: 'i6', name: 'Vantage V16 Motion Capture Lab', model: 'Vicon Vantage V16 (16-camera) + AMTI',
    department: 'Biomechanics', custodian: 'Dr. Priya Nair', category: 'Movement Science',
    description: '16-camera optical infrared kinematics suite synchronized with dual embedded AMTI force plates and wireless surface EMG.',
    capabilities: ['250 Hz 3D kinematics', 'Ground reaction forces', '16-ch wireless EMG', 'Inverse dynamics capture'],
    sampleTypes: ['Human gait studies', 'Exoskeleton prototypes', 'Sports prosthetics'], resolution: '0.2 mm spatial',
    mode: 'scheduled', access: 'network', status: 'available',
    hourlyRate: 90, assistedRate: 125, sampleRate: 0, consumableRate: 0, blockHours: 2,
    location: 'Human Movement Wing · Room 105', trainingRequired: 'IRB protocol + Nexus calibration practical',
    waitDays: 5, utilization: 68, serviceCost: 24500, image: 'motion',
  },
  {
    id: 'i7', name: 'FACSymphony A5 Cell Analyzer', model: 'BD FACSymphony A5 (28-color)',
    department: 'Immunology', custodian: 'Dr. Priya Nair', category: 'Cell Analysis',
    description: 'High-parameter analytical flow cytometer configured with five lasers and 28 fluorescence channels for deep immune phenotyping.',
    capabilities: ['28-color immunophenotyping', 'High-throughput 96-well plate', 'Cell cycle kinetics', 'Phospho-flow signaling'],
    sampleTypes: ['PBMC suspensions', 'Whole blood', 'Dissociated tissue'], resolution: '28 simultaneous markers',
    mode: 'queue', access: 'network', status: 'available',
    hourlyRate: 0, assistedRate: 0, sampleRate: 36, consumableRate: 9, blockHours: 1,
    location: 'Flow Core · Room 402', trainingRequired: 'Staff-operated analytical queue',
    waitDays: 3, utilization: 81, serviceCost: 31000, image: 'flow',
  },
  {
    id: 'i8', name: 'Discovery SDT 650 Simultaneous Thermal', model: 'TA Instruments Discovery SDT 650',
    department: 'Chemical Engineering', custodian: 'Dr. Priya Nair', category: 'Thermal Analysis',
    description: 'Simultaneous differential scanning calorimeter and thermogravimetric analyzer spanning ambient to 1500 °C under inert or reactive gas.',
    capabilities: ['TGA mass loss to 1500 °C', 'DSC enthalpy transitions', 'Oxidation induction time', 'Modulated TGA kinetics'],
    sampleTypes: ['Polymers', 'Catalyst powders', 'Battery electrodes'], resolution: '0.1 µg balance',
    mode: 'queue', access: 'network', status: 'available',
    hourlyRate: 0, assistedRate: 0, sampleRate: 42, consumableRate: 8, blockHours: 1,
    location: 'Polymer Lab · Room 219', trainingRequired: 'Staff-operated analytical queue',
    waitDays: 2, utilization: 57, serviceCost: 16500, image: 'thermal',
  },
  {
    id: 'i9', name: 'Titan Krios G4 Cryo-TEM', model: 'Thermo Scientific Titan Krios G4',
    department: 'Structural Biology', custodian: 'Dr. Priya Nair', category: 'Microscopy',
    description: '300 kV automated cryo-transmission electron microscope with Falcon 4i direct electron detector and Selectris energy filter.',
    capabilities: ['Single-particle cryo-EM', 'Cryo-electron tomography', 'MicroED small-molecule diffraction'],
    sampleTypes: ['Vitrified cryo-grids', 'Purified macromolecular complexes'], resolution: '1.8 Å achievable',
    mode: 'scheduled', access: 'approved', status: 'available',
    hourlyRate: 160, assistedRate: 220, sampleRate: 0, consumableRate: 0, blockHours: 4,
    location: 'Cryo-EM Sub-Basement · Bay 1', trainingRequired: 'Cryo-grid transfer + EPU automation checkout',
    waitDays: 9, utilization: 93, serviceCost: 98000, image: 'electron',
  },
  {
    id: 'i10', name: 'NovaSeq X Plus Sequencer', model: 'Illumina NovaSeq X Plus',
    department: 'Genomics', custodian: 'Dr. Priya Nair', category: 'Sequencing',
    description: 'High-throughput paired-end sequencing platform supporting 1.5B, 10B, and 25B flow cells for whole-genome and single-cell transcriptomics.',
    capabilities: ['Whole-genome sequencing', '10x scRNA-seq libraries', 'Spatial transcriptomics', 'ATAC-seq profiling'],
    sampleTypes: ['QC-verified DNA libraries', 'cDNA pools'], resolution: 'Up to 16 Tb / run',
    mode: 'queue', access: 'network', status: 'available',
    hourlyRate: 0, assistedRate: 0, sampleRate: 95, consumableRate: 35, blockHours: 1,
    location: 'Genomics Core · Room 510', trainingRequired: 'Staff-operated analytical queue',
    waitDays: 6, utilization: 88, serviceCost: 72000, image: 'sequencing',
  },
  {
    id: 'i11', name: 'Kratos AXIS Supra+ XPS', model: 'Kratos Analytical AXIS Supra+',
    department: 'Materials Science', custodian: 'Dr. Priya Nair', category: 'Spectrometry',
    description: 'Automated X-ray photoelectron spectrometer with monochromatic Al KÎ± source, argon cluster ion sputtering, and UPS capability.',
    capabilities: ['Surface elemental oxidation state', 'Ar-cluster depth profiling', 'Angle-resolved XPS', 'Valence band UPS'],
    sampleTypes: ['Wafers', 'Catalyst foils', 'Coated alloys'], resolution: '0.45 eV Ag 3d5/2',
    mode: 'scheduled', access: 'approved', status: 'available',
    hourlyRate: 95, assistedRate: 140, sampleRate: 0, consumableRate: 0, blockHours: 2,
    location: 'Surface Science Wing · Room 114', trainingRequired: 'UHV load-lock + ESCApe practical',
    waitDays: 4, utilization: 66, serviceCost: 34000, image: 'xray',
  },
  {
    id: 'i12', name: 'Bruker Dimension Icon AFM', model: 'Bruker Dimension Icon ScanAsyst',
    department: 'Physics', custodian: 'Dr. Priya Nair', category: 'Microscopy',
    description: 'Large-sample atomic force microscope supporting PeakForce tapping, nanomechanical modulus mapping, and conductive AFM.',
    capabilities: ['Sub-nm surface topography', 'PeakForce QNM modulus', 'Kelvin probe surface potential', 'Fluid cell imaging'],
    sampleTypes: ['2D flakes', 'Thin polymer films', 'Biomembranes'], resolution: '0.1 nm vertical',
    mode: 'scheduled', access: 'network', status: 'available',
    hourlyRate: 55, assistedRate: 90, sampleRate: 0, consumableRate: 0, blockHours: 1,
    location: 'Nanoscale Lab · Room 206', trainingRequired: 'Tip alignment + ScanAsyst checkout',
    waitDays: 1, utilization: 54, serviceCost: 14200, image: 'confocal',
  },
  {
    id: 'i13', name: 'Waters Acquity UPLC-QTOF', model: 'Waters SYNAPT XS Ion Mobility',
    department: 'Pharmacology', custodian: 'Dr. Priya Nair', category: 'Chromatography',
    description: 'Travelling-wave ion mobility quadrupole time-of-flight mass spectrometer for drug metabolite ID and collision cross-section measurements.',
    capabilities: ['Ion mobility CCS separation', 'Small-molecule exact mass', 'Pharmacokinetic curves', 'Impurity profiling'],
    sampleTypes: ['Plasma extracts', 'Formulations', 'Synthetic intermediates'], resolution: '60,000 FWHM + IMS',
    mode: 'queue', access: 'network', status: 'available',
    hourlyRate: 0, assistedRate: 0, sampleRate: 52, consumableRate: 14, blockHours: 1,
    location: 'Bioanalytical Core · Room 315', trainingRequired: 'Staff-operated analytical queue',
    waitDays: 3, utilization: 74, serviceCost: 33000, image: 'mass',
  },
  {
    id: 'i14', name: 'Heidelberg MLA150 Maskless Aligner', model: 'Heidelberg Instruments MLA150',
    department: 'Electrical Engineering', custodian: 'Dr. Priya Nair', category: 'Nanofabrication',
    description: 'Direct-write laser photolithography system (375 nm & 405 nm) for rapid prototyping of microfluidic masters and photonic circuits.',
    capabilities: ['Maskless 0.6 µm features', 'Backside alignment', 'Grayscale 3D exposure', 'Multi-layer overlay'],
    sampleTypes: ['Resist-coated wafers', 'Glass substrates', 'SU-8 masters'], resolution: '0.6 µm minimum feature',
    mode: 'scheduled', access: 'approved', status: 'maintenance',
    hourlyRate: 80, assistedRate: 120, sampleRate: 0, consumableRate: 0, blockHours: 2,
    location: 'Cleanroom Bay 3 · ISO Class 5', trainingRequired: 'Cleanroom gowning + GDSII job prep',
    waitDays: 7, utilization: 79, serviceCost: 39000, image: 'xray',
  },
  {
    id: 'i15', name: 'Instron 5985 Universal Tester', model: 'Instron 5985 Dual-Column 250 kN',
    department: 'Mechanical Engineering', custodian: 'Dr. Priya Nair', category: 'Mechanical Testing',
    description: 'Electromechanical tensile, compression, and three-point bend frame equipped with video extensometer and environmental chamber.',
    capabilities: ['250 kN tensile/compression', 'DIC strain mapping', 'Cyclic fatigue ramps', 'Elevated temp (-70 to 350 °C)'],
    sampleTypes: ['Dogbone coupons', 'Composite beams', '3D-printed lattices'], resolution: '0.5% indicated load',
    mode: 'scheduled', access: 'network', status: 'available',
    hourlyRate: 50, assistedRate: 85, sampleRate: 0, consumableRate: 0, blockHours: 2,
    location: 'Mechanics Hall · Bay 102', trainingRequired: 'Machine guarding + Bluehill Universal practical',
    waitDays: 2, utilization: 62, serviceCost: 15800, image: 'thermal',
  },
  {
    id: 'i16', name: 'ZEISS Xradia 620 Versa Micro-CT', model: 'ZEISS Xradia 620 Versa',
    department: 'Earth Sciences', custodian: 'Dr. Priya Nair', category: 'Imaging',
    description: 'Sub-micron 3D X-ray microscopy scanner for non-destructive internal tomography of rock cores, fossils, and composite batteries.',
    capabilities: ['0.5 µm true spatial voxel', 'In-situ compression cell', 'Dual-energy phase contrast', '3D pore segmentation'],
    sampleTypes: ['Drill cores', 'Bone & fossils', 'Pouch cells'], resolution: '0.5 µm voxel',
    mode: 'scheduled', access: 'collaboration', status: 'available',
    hourlyRate: 105, assistedRate: 155, sampleRate: 0, consumableRate: 0, blockHours: 4,
    location: 'Tomography Suite · Room 121', trainingRequired: 'X-ray safety + Scout-and-Scan setup',
    waitDays: 6, utilization: 71, serviceCost: 44000, image: 'xray',
  },
  {
    id: 'i17', name: 'Agilent 7900 ICP-MS Trace Metals', model: 'Agilent 7900 Quadrupole ICP-MS',
    department: 'Environmental Science', custodian: 'Dr. Priya Nair', category: 'Spectrometry',
    description: 'Inductively coupled plasma mass spectrometer with helium collision cell for sub-ppb heavy metal and rare-earth elemental quantification.',
    capabilities: ['Parts-per-trillion trace metals', 'High-matrix sample intro', 'Isotope ratio screening', 'Laser ablation ready'],
    sampleTypes: ['Acid-digested water', 'Soil leachates', 'Plant tissue'], resolution: '< 1 ppt detection',
    mode: 'queue', access: 'network', status: 'available',
    hourlyRate: 0, assistedRate: 0, sampleRate: 34, consumableRate: 10, blockHours: 1,
    location: 'Geochemistry Lab · Room 204', trainingRequired: 'Staff-operated analytical queue',
    waitDays: 3, utilization: 69, serviceCost: 23500, image: 'mass',
  },
  {
    id: 'i18', name: 'Bruker 9.4T Preclinical MRI', model: 'Bruker BioSpec 94/20 USR',
    department: 'Neuroscience', custodian: 'Dr. Priya Nair', category: 'Imaging',
    description: 'Horizontal-bore 9.4 Tesla magnetic resonance imager with CryoCoil for structural, diffusion tensor, and functional brain imaging.',
    capabilities: ['Sub-50 µm structural T2', 'Diffusion tensor tractography', 'MRS metabolite spectroscopy', 'Dynamic contrast perfusion'],
    sampleTypes: ['Fixed brain tissue', 'Hydrogel phantoms', 'Approved animal cohorts'], resolution: '40 µm isotropic',
    mode: 'scheduled', access: 'approved', status: 'available',
    hourlyRate: 145, assistedRate: 210, sampleRate: 0, consumableRate: 0, blockHours: 2,
    location: 'Preclinical Imaging · B12', trainingRequired: 'High-field magnet safety + ParaVision check',
    waitDays: 5, utilization: 82, serviceCost: 68000, image: 'nmr',
  },
];

export function seed(store: Store) {
  store.tx(() => {
    if (store.all('users').length) return;

    const users: User[] = [
      { id: 'u1', name: 'Dr. Elena Rostova', department: 'Materials Science', role: 'researcher', initials: 'ER' },
      { id: 'u2', name: 'Dr. Priya Nair', department: 'Materials Science', role: 'custodian', initials: 'PN' },
      { id: 'u3', name: 'Jordan Lee', department: 'Research Finance', role: 'finance', initials: 'JL' },
      { id: 'u4', name: 'Prof. Sam Rivera', department: 'Research Office', role: 'committee', initials: 'SR' },
      { id: 'u5', name: 'Dr. Rita Okafor', department: 'Physics', role: 'researcher', initials: 'RO' },
      { id: 'u6', name: 'Dr. Chen Wei', department: 'Chemistry', role: 'researcher', initials: 'CW' },
    ];
    users.forEach((u) => store.put('users', u));

    INSTRUMENTS.forEach((item, idx) => {
      store.put('instruments', { ...item, nextTraining: iso(5 + (idx % 9)) });
    });

    const grants: Grant[] = [
      { id: 'g1', code: 'NSF-DMR-2408812', name: 'Heterostructure interface characterization', expires: iso(140), balance: 18420, budget: 25000, userId: 'u1' },
      { id: 'g2', code: 'DOE-BES-2510440', name: 'Solid-state electrolyte degradation', expires: iso(260), balance: 9600, budget: 14000, userId: 'u1' },
      { id: 'g3', code: 'SEED-2025-019', name: 'Pilot imaging allocation (expired)', expires: iso(-18), balance: 2400, budget: 5000, userId: 'u1' },
      { id: 'g4', code: 'NSF-PHY-2501190', name: '2D van der Waals optoelectronics', expires: iso(190), balance: 11500, budget: 15000, userId: 'u5' },
      { id: 'g5', code: 'NIH-GM-144820', name: 'Quantitative phosphoproteomics', expires: iso(210), balance: 14200, budget: 18000, userId: 'u6' },
    ];
    grants.forEach((g) => store.put('grants', g));

    const certs: Certification[] = [
      { id: 'cert1', userId: 'u1', instrumentId: 'i1', level: 'independent', expires: iso(110), issued: iso(-70), assessor: 'Dr. Priya Nair' },
      { id: 'cert2', userId: 'u1', instrumentId: 'i3', level: 'independent', expires: iso(95), issued: iso(-45), assessor: 'Dr. Priya Nair' },
      { id: 'cert3', userId: 'u1', instrumentId: 'i12', level: 'independent', expires: iso(150), issued: iso(-20), assessor: 'Dr. Priya Nair' },
      { id: 'cert-exp', userId: 'u1', instrumentId: 'i5', level: 'independent', expires: iso(-4), issued: iso(-369), assessor: 'Dr. Priya Nair' },
      { id: 'cert4', userId: 'u5', instrumentId: 'i1', level: 'independent', expires: iso(120), issued: iso(-50), assessor: 'Dr. Priya Nair' },
      { id: 'cert5', userId: 'u5', instrumentId: 'i12', level: 'independent', expires: iso(80), issued: iso(-90), assessor: 'Dr. Priya Nair' },
    ];
    certs.forEach((c) => store.put('certifications', c));

    // Pre-populate realistic live bookings (one tomorrow for u5 on Helios SEM so calendar blocks show contention)
    const b1Start = seedStart(1);
    const b1End = new Date(new Date(b1Start).getTime() + 4 * 3_600_000).toISOString();
    const b2Start = seedStart(2);
    const b2End = new Date(new Date(b2Start).getTime() + 1 * 3_600_000).toISOString();
    store.put('bookings', {
      id: 'bk-seed-01', instrumentId: 'i1', userId: 'u5', grantId: 'g4',
      start: b1Start, end: b1End, status: 'booked', assisted: false, amount: 340, created: iso(-2),
    });
    store.put('bookings', {
      id: 'bk-seed-02', instrumentId: 'i3', userId: 'u1', grantId: 'g1',
      start: b2Start, end: b2End, status: 'booked', assisted: true, amount: 100, created: iso(-1),
    });

    // Seed realistic sample queue items showing home-dept vs 8-day aged network FIFO fairness
    store.put('samples', {
      id: 'smp-seed-01', instrumentId: 'i2', userId: 'u5', grantId: 'g4',
      name: 'MoS2 monolayer digest', count: 2, matrix: 'Proteins',
      preparation: 'Urea lysis + trypsin', measurement: 'DIA proteomics',
      status: 'waiting', priority: 'network', position: 2, amount: 120, created: iso(-8),
    });
    store.put('samples', {
      id: 'smp-seed-02', instrumentId: 'i2', userId: 'u6', grantId: 'g5',
      name: 'Kinase inhibitor panel', count: 4, matrix: 'Metabolites',
      preparation: 'Acetonitrile extraction', measurement: 'Targeted PRM',
      status: 'running', priority: 'department', position: 1, amount: 240, created: iso(-1),
    });

    // Seed realistic charges including one confirmed, one pending, and one rejected needing re-charge
    store.put('charges', {
      id: 'chg-seed-01', instrumentId: 'i1', userId: 'u5', grantId: 'g4',
      reference: 'bk-seed-01', description: 'Helios 5 DualBeam FIB-SEM · 4h self-service',
      amount: 340, status: 'confirmed', created: iso(-2),
    });
    store.put('charges', {
      id: 'chg-seed-02', instrumentId: 'i3', userId: 'u1', grantId: 'g1',
      reference: 'bk-seed-02', description: 'STELLARIS 8 Confocal System · 1h assisted',
      amount: 100, status: 'pending', created: iso(-1),
    });
    store.put('charges', {
      id: 'chg-seed-03', instrumentId: 'i12', userId: 'u1', grantId: 'g3',
      reference: 'bk-hist-99', description: 'Bruker Dimension Icon AFM · 2h self-service',
      amount: 110, status: 'rejected', created: iso(-19),
    });

    store.put('charges', {
      id: 'chg-seed-04', instrumentId: 'i2', userId: 'u5', grantId: 'g4',
      reference: 'smp-seed-01', description: 'Orbitrap · 2 samples', amount: 120, status: 'pending', created: iso(-8),
    });
    store.put('charges', {
      id: 'chg-seed-05', instrumentId: 'i2', userId: 'u6', grantId: 'g5',
      reference: 'smp-seed-02', description: 'Orbitrap · 4 samples', amount: 240, status: 'pending', created: iso(-1),
    });

    store.put('accessRequests', {
      id: 'req-seed-01', instrumentId: 'i4', userId: 'u1',
      reason: '19F solid-electrolyte interphase shift measurements for DOE BES milestone.',
      status: 'pending', created: iso(-2),
    });

    store.put('notices', {
      id: 'notice1', userId: 'u1', title: 'Reconciliation required on SEED-2025-019',
      message: 'A $110 AFM charge on expired grant SEED-2025-019 was rejected by Research Finance and is awaiting grant reallocation.',
      created: iso(-1), read: false,
    });

    store.put('proposals', {
      id: 'proposal1', title: 'Extended evening shifts for certified cryo-EM users',
      type: 'policy', department: 'Structural Biology',
      description: 'Allow level-2 certified researchers to run automated 12-hour overnight EPU queues on Titan Krios at a 20% off-peak rate.',
      status: 'pending', created: iso(-5), effectiveDate: iso(30),
    });

    store.put('audit', {
      id: 'aud-seed-01', actor: 'u2', action: 'maintenance', entity: 'instrument:i14',
      detail: 'Heidelberg MLA150 laser source recalibration scheduled', created: iso(-3),
    });
    store.put('audit', {
      id: 'aud-seed-02', actor: 'u3', action: 'reconciled_rejected', entity: 'charge:chg-seed-03',
      detail: 'Fund code SEED-2025-019 expired prior to posting', created: iso(-1),
    });
  });
}


export function updateDemoPolicies(store: Store) {
  const definitions = [
    {
      id: 'policy1', title: 'Instrument access and sample order', version: '2.2',
      body: 'For a self-service booking, you need facility permission, operator training valid through the end of the session, and enough money in a grant that is active when the session starts. Facility staff operate sample instruments.\n\nFor samples, staff finish the current run first. The instrument department gets priority over newer outside requests. Outside requests join the priority group after seven days. Within that group, the oldest request comes first.',
    },
    {
      id: 'policy2', title: 'Grant charges and refunds', version: '1.4',
      body: 'CoreLab charges the selected research grant when a booking or sample request is submitted. Bookings cancelled before they start, bookings cancelled for downtime, and samples returned before processing receive a credit to the paying grant.\n\nFinance groups charges in a CSV and uploads a separate results file. Moving a rejected charge returns money to the first grant and charges the replacement. Both entries appear in transaction history.',
    },
  ];
  for (const policy of definitions) {
    const previous = store.get('policies', policy.id);
    if (previous?.version === policy.version) continue;
    store.put('policies', { ...policy, effectiveDate: iso() });
  }
}
