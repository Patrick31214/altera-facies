import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * Build 6A · zero skipped end-to-end tests. Fails (exit 1) when
 * - any spec source under the given e2e folders calls test.skip / test.fixme / test.only / test.fail or
 *   describe.skip / describe.only / describe.fixme (a skip must never be possible, not merely not happen), or
 * - any Playwright JSON report given with --report has a test whose outcome was "skipped" (or that did not run).
 *
 * Usage: tsx packages/testing/src/e2e-no-skips.ts apps/web/e2e apps/portal/e2e apps/site/e2e \
 *          --report .tmp/e2e-web.json --report .tmp/e2e-portal.json
 */
const FORBIDDEN = /\b(?:test|it|describe)(?:\.describe)?\.(?:skip|fixme|only|fail)\s*\(/;

interface JsonTest {
  status?: string;
  expectedStatus?: string;
  annotations?: { type: string; description?: string }[];
  results?: { status?: string }[];
}
interface JsonSpec {
  title: string;
  file?: string;
  line?: number;
  tests?: JsonTest[];
}
interface JsonSuite {
  title?: string;
  specs?: JsonSpec[];
  suites?: JsonSuite[];
}

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name !== 'node_modules' && name !== 'fixtures') out.push(...sourceFiles(full));
    } else if (/\.(?:ts|tsx|js|mjs)$/.test(name)) out.push(full);
  }
  return out;
}

function reportProblems(path: string): string[] {
  const report = JSON.parse(readFileSync(path, 'utf8')) as {
    suites?: JsonSuite[];
    stats?: { skipped?: number };
  };
  const problems: string[] = [];
  const walk = (suite: JsonSuite) => {
    for (const spec of suite.specs ?? []) {
      for (const t of spec.tests ?? []) {
        const skipped =
          t.status === 'skipped' ||
          t.expectedStatus === 'skipped' ||
          (t.results ?? []).length === 0 ||
          (t.results ?? []).every((r) => r.status === 'skipped') ||
          (t.annotations ?? []).some((a) => a.type === 'skip' || a.type === 'fixme' || a.type === 'fail');
        if (skipped)
          problems.push(`${path}: skipped — ${spec.file ?? '?'}:${spec.line ?? '?'} ${spec.title}`);
      }
    }
    for (const s of suite.suites ?? []) walk(s);
  };
  for (const s of report.suites ?? []) walk(s);
  if ((report.stats?.skipped ?? 0) > 0 && problems.length === 0)
    problems.push(`${path}: the report counts ${report.stats!.skipped} skipped test(s)`);
  return problems;
}

const args = process.argv.slice(2);
const dirs: string[] = [];
const reports: string[] = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--report') reports.push(args[++i]!);
  else dirs.push(args[i]!);
}
if (dirs.length === 0 && reports.length === 0) {
  console.error('usage: e2e-no-skips.ts <e2e dir>… [--report <playwright json>]…');
  process.exit(2);
}

const problems: string[] = [];
for (const dir of dirs) {
  for (const file of sourceFiles(dir)) {
    readFileSync(file, 'utf8')
      .split('\n')
      .forEach((line, i) => {
        if (FORBIDDEN.test(line)) problems.push(`${relative(process.cwd(), file)}:${i + 1}: ${line.trim()}`);
      });
  }
}
for (const report of reports) problems.push(...reportProblems(report));

if (problems.length) {
  console.error(
    `Zero skipped end-to-end tests is the rule; found ${problems.length}:\n${problems.map((p) => `  ${p}`).join('\n')}`,
  );
  process.exit(1);
}
process.stdout.write(
  `No skipped, fixme, only or expected-to-fail end-to-end tests (${dirs.length} folder(s), ${reports.length} report(s)).\n`,
);
