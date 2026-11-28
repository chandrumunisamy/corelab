import { writeFileSync } from 'node:fs';
import { runSandbox } from '../server/src/sandbox.ts';

const path = process.argv[2] ?? 'site/recorded-run.json';
const result = await runSandbox();
if (!result.variants.at(-1)?.checks.every((check) => check.passed) ||
    !result.regressions.checks.every((check) => check.passed)) {
  throw new Error('The linked refund or regression checks failed. The recording was not replaced.');
}
writeFileSync(path, JSON.stringify(result, null, 2) + '\n');
console.log('Recorded local run ' + result.runId + ' to ' + path);
