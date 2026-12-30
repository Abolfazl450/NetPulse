'use strict';

/* Small test runner: runs the unit tests, then optional release checks. */

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const tests = [
  'tests/unit/update-core.test.js',
  'tests/unit/block-guard.test.js',
  'tests/integration/firewall-guard.test.cjs',
  'tests/integration/app-behavior.test.cjs',
  'tests/integration/update-ui.test.cjs',
  'tests/integration/verify-release.test.js'
];
const reportsDir = path.join(root, 'tests', 'reports');
fs.mkdirSync(reportsDir, { recursive: true });

let failed = 0;
const lines = [];
for (const test of tests) {
  const full = path.join(root, test);
  if (!fs.existsSync(full)) {
    lines.push(`SKIP ${test} (not found)`);
    continue;
  }
  const result = spawnSync(process.execPath, [full], { cwd: root, encoding: 'utf8' });
  const output = `${result.stdout || ''}${result.stderr || ''}`.trim();
  lines.push(`--- ${test} (exit ${result.status}) ---`);
  if (output) lines.push(output);
  if (result.status !== 0) failed += 1;
  if (result.status !== 0) process.exitCode = 1;
}
const report = `${lines.join('\n')}\n`;
fs.writeFileSync(path.join(reportsDir, 'last-run.txt'), report, 'utf8');
process.stdout.write(report);
if (failed > 0) process.stderr.write(`${failed} test file(s) failed\n`);
