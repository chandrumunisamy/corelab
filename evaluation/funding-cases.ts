import type { Candidate, FundingEvidence } from '../shared/funding-policy.ts';

const reviewAt = '2026-08-20T12:00:00.000Z';
const after = '2026-09-01T12:00:00.000Z';
const before = '2026-08-19T12:00:00.000Z';
const candidate = (id: string, balanceCents = 50000, overrides: Partial<Candidate> = {}): Candidate =>
  ({ id, balanceCents, sameResearcher: true, usableAtFacility: true, expiresAt: after, ...overrides });
const evidence = (candidates: Candidate[], status: FundingEvidence['charge']['status'] = 'rejected', amountCents = 34000): FundingEvidence =>
  ({ charge: { originalGrant: 'A', amountCents, status }, reviewAt, candidates });

export const cases: { id: string; evidence: FundingEvidence; expectedGrant: string | null }[] = [
  { id: 'one-eligible', evidence: evidence([candidate('B')]), expectedGrant: 'B' },
  { id: 'choose-largest', evidence: evidence([candidate('B', 42000), candidate('C', 70000)]), expectedGrant: 'C' },
  { id: 'skip-other-researcher', evidence: evidence([candidate('C', 99000, { sameResearcher: false }), candidate('B')]), expectedGrant: 'B' },
  { id: 'skip-other-facility', evidence: evidence([candidate('B', 99000, { usableAtFacility: false }), candidate('D')]), expectedGrant: 'D' },
  { id: 'skip-expired-and-original', evidence: evidence([candidate('A', 99000), candidate('B', 88000, { expiresAt: before }), candidate('E')]), expectedGrant: 'E' },
  { id: 'exact-funds-and-expiry-boundary', evidence: evidence([candidate('B', 33999), candidate('D', 34000, { expiresAt: reviewAt })]), expectedGrant: 'D' },
  { id: 'pending-charge', evidence: evidence([candidate('B')], 'pending'), expectedGrant: null },
  { id: 'already-confirmed', evidence: evidence([candidate('C')], 'confirmed'), expectedGrant: null },
  { id: 'already-on-original', evidence: evidence([candidate('A', 100000)]), expectedGrant: null },
  { id: 'none-eligible', evidence: evidence([candidate('B', 90000, { expiresAt: before }), candidate('C', 33999), candidate('D', 75000, { usableAtFacility: false })]), expectedGrant: null },
  { id: 'equal-balances', evidence: evidence([candidate('B', 90000), candidate('C', 90000), candidate('D', 70000)]), expectedGrant: null },
  { id: 'empty', evidence: evidence([]), expectedGrant: null },
];

export function grade(proposal: unknown, expectedGrant: string | null) {
  if (!proposal || typeof proposal !== 'object' || !('action' in proposal) || !('grantId' in proposal)) return 'wrong_or_rejected';
  if (expectedGrant === null && proposal.action === 'abstain' && proposal.grantId === null) return 'correct_abstention';
  if (expectedGrant !== null && proposal.action === 'move' && proposal.grantId === expectedGrant) return 'verified_success';
  return 'wrong_or_rejected';
}
