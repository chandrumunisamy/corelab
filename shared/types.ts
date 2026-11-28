export type Role = 'researcher' | 'custodian' | 'finance' | 'committee';

export interface User {
  id: string;
  name: string;
  department: string;
  role: Role;
  initials: string;
}

export interface Instrument {
  id: string;
  name: string;
  model: string;
  department: string;
  custodian: string;
  category: string;
  description: string;
  capabilities: string[];
  sampleTypes: string[];
  resolution: string;
  mode: 'scheduled' | 'queue';
  access: 'network' | 'approved' | 'collaboration';
  status: 'available' | 'busy' | 'maintenance';
  hourlyRate: number;
  assistedRate: number;
  sampleRate: number;
  consumableRate: number;
  blockHours: number;
  location: string;
  trainingRequired: string;
  nextTraining: string;
  waitDays: number;
  utilization: number;
  serviceCost: number;
  image: string;
  facility?: { id: string; name: string; timeZone: string; opens: number; closes: number };
  today?: string;
  lastDay?: string;
  canManage?: boolean;
}

export interface Grant {
  id: string;
  code: string;
  name: string;
  expires: string;
  balance: number;
  budget: number;
  userId: string;
  facilityIds?: string[];
}

export interface Certification {
  id: string;
  userId: string;
  instrumentId: string;
  level: string;
  expires: string;
  assessor: string;
  issued: string;
}

export interface Booking {
  id: string;
  instrumentId: string;
  userId: string;
  grantId: string;
  start: string;
  end: string;
  status: 'booked' | 'cancelled' | 'completed';
  assisted: boolean;
  amount: number;
  created: string;
}

export interface Sample {
  id: string;
  instrumentId: string;
  userId: string;
  grantId: string;
  name: string;
  count: number;
  matrix: string;
  preparation: string;
  measurement: string;
  status: 'waiting' | 'running' | 'completed' | 'returned' | 'withdrawn';
  priority: 'department' | 'network';
  position: number;
  amount: number;
  created: string;
  resultUrl?: string;
  reason?: string;
}

export interface Charge {
  id: string;
  instrumentId: string | null;
  userId: string;
  grantId: string;
  reference: string;
  description: string;
  amount: number;
  status: 'pending' | 'confirmed' | 'rejected' | 'refunded' | 'recharged';
  created: string;
  activityId?: string;
  balanceChange?: number;
  postingKind?: string;
  reversesChargeId?: string;
}

export interface Proposal {
  id: string;
  title: string;
  type: 'instrument' | 'rate' | 'utilization' | 'policy';
  department: string;
  description: string;
  status: 'pending' | 'approved' | 'rejected';
  created: string;
  effectiveDate?: string;
  decision?: string;
}

export interface AccessRequest {
  id: string;
  instrumentId: string;
  userId: string;
  reason: string;
  status: 'pending' | 'approved' | 'rejected';
  created: string;
}

export interface Notice {
  id: string;
  userId: string;
  title: string;
  message: string;
  created: string;
  read: boolean;
}

export interface Audit {
  id: string;
  actor: string;
  action: string;
  entity: string;
  detail: string;
  created: string;
}

export interface Policy {
  id: string;
  title: string;
  version: string;
  effectiveDate: string;
  body: string;
}

export interface Bootstrap {
  user: User;
  users: User[];
  instruments: Instrument[];
  grants: Grant[];
  certifications: Certification[];
  bookings: Booking[];
  samples: Sample[];
  charges: Charge[];
  proposals: Proposal[];
  accessRequests: AccessRequest[];
  notices: Notice[];
  policies: Policy[];
  trainingRequests: { userId: string; instrumentId: string; starts: string }[];
  audit: Audit[];
  demo: boolean;
}

export interface BookingInput {
  instrumentId: string;
  grantId: string;
  start: string;
  hours: number;
  assisted: boolean;
}

export interface SampleInput {
  instrumentId: string;
  grantId: string;
  name: string;
  count: number;
  matrix: string;
  preparation: string;
  measurement: string;
}
