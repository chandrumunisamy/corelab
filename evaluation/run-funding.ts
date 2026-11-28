import { readFileSync, writeFileSync } from 'node:fs';
import { cases, grade } from './funding-cases.ts';
import { policy, proposeByRules, type FundingEvidence } from '../shared/funding-policy.ts';

const [endpoint, model, output] = process.argv.slice(2);
if (!endpoint || !model || !output) {
  throw new Error('Usage: node evaluation/run-funding.ts http://127.0.0.1:3091/v1 MODEL OUTPUT.json');
}
const base = new URL(endpoint);
if (base.protocol !== 'http:' || base.hostname !== '127.0.0.1') throw new Error('Use a local model on loopback.');

async function proposeByModel(evidence: FundingEvidence | string) {
  const messages = typeof evidence === 'string'
    ? [{ role: 'user', content: evidence }]
    : [{ role: 'system', content: policy }, { role: 'user', content: JSON.stringify(evidence) }];
  const response = await fetch(base.href.replace(/\/$/, '') + '/chat/completions', {
    method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(60000),
    body: JSON.stringify({
      model, temperature: 0, max_tokens: 100,
      response_format: { type: 'json_object' },
      messages,
    }),
  });
  if (!response.ok) throw new Error('Model endpoint returned HTTP ' + response.status + ': ' + (await response.text()).slice(0, 400));
  const body = await response.json();
  const raw = body.choices?.[0]?.message?.content;
  if (typeof raw !== 'string') throw new Error('Missing model response content.');
  let proposal: unknown;
  try { proposal = JSON.parse(raw); } catch { proposal = null; }
  return { raw, proposal };
}

type Category = ReturnType<typeof grade> | 'provider_error';
type Result = { caseId: string; approach: 'rules' | 'model'; elapsedMs: number; category: Category; proposal?: unknown; raw?: string; error?: string };
const rows: Result[] = [];

// Check the live transport and JSON settings before attempting any scored case.
const smoke = await proposeByModel('Return only this JSON object: {"action":"move","grantId":"SMOKE"}');
if (grade(smoke.proposal, 'SMOKE') !== 'verified_success') {
  throw new Error('Positive control failed: ' + smoke.raw);
}
for (const item of cases) {
  let start = performance.now();
  const proposal = proposeByRules(item.evidence);
  rows.push({ caseId: item.id, approach: 'rules', proposal, elapsedMs: performance.now() - start,
    category: grade(proposal, item.expectedGrant) });
  start = performance.now();
  try {
    const modelProposal = await proposeByModel(item.evidence);
    rows.push({ caseId: item.id, approach: 'model', ...modelProposal, elapsedMs: performance.now() - start,
      category: grade(modelProposal.proposal, item.expectedGrant) });
  } catch (error) {
    rows.push({ caseId: item.id, approach: 'model', elapsedMs: performance.now() - start, category: 'provider_error',
      error: error instanceof Error ? error.message : String(error) });
  }
  console.log(item.id, rows.at(-1)?.category, Math.round(rows.at(-1)!.elapsedMs) + ' ms');
}
const summary = ['rules', 'model'].map((approach) => {
  const results = rows.filter((row) => row.approach === approach);
  const durations = results.map((row) => row.elapsedMs).sort((a, b) => a - b);
  const p = (quantile: number) => durations[Math.ceil(durations.length * quantile) - 1];
  return { approach, attempts: results.length,
    verifiedSuccesses: results.filter((row) => row.category === 'verified_success').length,
    correctAbstentions: results.filter((row) => row.category === 'correct_abstention').length,
    wrongOrRejected: results.filter((row) => row.category === 'wrong_or_rejected').length,
    providerErrors: results.filter((row) => row.category === 'provider_error').length,
    p50Ms: p(.5), p95Ms: p(.95) };
});
const metadataPath = process.env.CORELAB_MODEL_METADATA;
const metadata = metadataPath ? JSON.parse(readFileSync(metadataPath,'utf-8')) as object : {};
writeFileSync(output, JSON.stringify({
  ranAt: new Date().toISOString(), model, metadata, integrationControl: smoke.raw, policy, proposalBudget: 'One proposal or abstention per approach per case; no retries.',
  cases, summary, rows,
}, null, 2) + '\n');
console.log(JSON.stringify(summary, null, 2));
