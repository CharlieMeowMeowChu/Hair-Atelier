import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const check = fileURLToPath(new URL('./check_bundle.mjs', import.meta.url));
function expectBudget(files, accepted, label) {
  const directory = mkdtempSync(join(tmpdir(), 'hair-bundle-budget-'));
  try {
    for (const [name, bytes] of files) writeFileSync(join(directory, name), bytes);
    const result = spawnSync(process.execPath, [check, directory], { encoding: 'utf8' });
    if ((result.status === 0) !== accepted) throw new Error(`${label}: status ${result.status}; ${result.stdout} ${result.stderr}`);
  } finally { rmSync(directory, { recursive: true, force: true }); }
}
expectBudget([['one.js', randomBytes(30_000)], ['two.js', randomBytes(30_000)]], true, 'multiple bundles under both totals');
// Each chunk fits individually, but their combined download does not.
expectBudget([['one.js', randomBytes(80_000)], ['two.js', randomBytes(80_000)]], false, 'combined gzip exceeds budget');
expectBudget([['one.js', 'a'.repeat(310_000)], ['two.js', 'b'.repeat(310_000)]], false, 'combined raw exceeds budget');
expectBudget([['one.js', randomBytes(160_000)]], false, 'one gzip bundle exceeds budget');
expectBudget([['one.js', 'a'.repeat(620_000)]], false, 'one raw bundle exceeds budget');
expectBudget([], false, 'no scripts');
console.log('Bundle budget tests passed: total and individual raw/gzip limits');
