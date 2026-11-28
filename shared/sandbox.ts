export interface SandboxRequest {
  step: string;
  method: 'GET' | 'POST';
  path: string;
  status: number;
  elapsedMs: number;
  requestBody?: object;
  evidence?: object;
}

export interface SandboxCheck {
  name: string;
  passed: boolean;
  detail: string;
}

export interface SandboxBalance {
  stage: string;
  originalCents: number;
  replacementCents: number;
}

export interface SandboxVariant {
  id: 'legacy' | 'balance-only' | 'linked-ledger';
  bookingId: string;
  amountCents: number;
  balances: SandboxBalance[];
  checks: SandboxCheck[];
  requests: SandboxRequest[];
}

export interface SandboxReport {
  runId: string;
  startedAt: string;
  elapsedMs: number;
  originalGrant: string;
  replacementGrant: string;
  variants: SandboxVariant[];
  regressions: { checks: SandboxCheck[]; requests: SandboxRequest[] };
}
