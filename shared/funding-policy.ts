import type { Charge } from './types.ts';

export interface Candidate {
  id: string;
  sameResearcher: boolean;
  usableAtFacility: boolean;
  balanceCents: number;
  expiresAt: string;
}

export interface FundingEvidence {
  charge: { originalGrant: string; amountCents: number; status: Charge['status'] };
  reviewAt: string;
  candidates: Candidate[];
}

export type Proposal = { action: 'move'; grantId: string } | { action: 'abstain'; grantId: null };

export const policy = `Apply this policy to the input in the user message.
1. If charge.status is not rejected, return {"action":"abstain","grantId":null}.
2. Remove each candidate that matches charge.originalGrant, belongs to a different researcher, is unusable at the facility, lacks enough balanceCents to pay amountCents, or expires before reviewAt. All times are UTC.
3. If there is exactly one eligible candidate with the largest balanceCents, return {"action":"move","grantId":"<that candidate's id>"}.
4. If no candidate remains or two eligible candidates tie for the largest balance, return {"action":"abstain","grantId":null}.
Output one JSON object.`;

export function proposeByRules(input: FundingEvidence): Proposal {
  if (input.charge.status !== 'rejected') return { action: 'abstain', grantId: null };
  const eligible = input.candidates.filter((option) =>
    option.id !== input.charge.originalGrant && option.sameResearcher && option.usableAtFacility &&
    option.balanceCents >= input.charge.amountCents && Date.parse(option.expiresAt) >= Date.parse(input.reviewAt),
  ).sort((a, b) => b.balanceCents - a.balanceCents);
  if (!eligible[0] || eligible[0].balanceCents === eligible[1]?.balanceCents) return { action: 'abstain', grantId: null };
  return { action: 'move', grantId: eligible[0].id };
}
