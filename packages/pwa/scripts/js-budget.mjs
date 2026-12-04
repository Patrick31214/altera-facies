#!/usr/bin/env node
// First-load JavaScript budget per route (law 20, design.md "Mobile PWA"): every App Router
// page must load at most BUDGET_KB of gzipped JavaScript. Usage: node js-budget.mjs <appDir> [kb]
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { runInNewContext } from 'node:vm';
import { gzipSync } from 'node:zlib';

const appDir = process.argv[2] ?? '.';
const budgetKb = Number(process.argv[3] ?? 170);
const next = join(appDir, '.next');
const build = JSON.parse(readFileSync(join(next, 'build-manifest.json'), 'utf8'));
const root = build.rootMainFiles ?? [];
const sizes = new Map();
const gz = (file) => {
  if (!sizes.has(file)) sizes.set(file, gzipSync(readFileSync(join(next, file.replace(/^\/_next\//, ''))), { level: 9 }).length);
  return sizes.get(file);
};
function* manifests(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* manifests(p);
    else if (name === 'page_client-reference-manifest.js') yield p;
  }
}
const rows = [];
for (const file of manifests(join(next, 'server', 'app'))) {
  const sandbox = { globalThis: {} };
  runInNewContext(readFileSync(file, 'utf8'), sandbox);
  for (const [route, manifest] of Object.entries(sandbox.globalThis.__RSC_MANIFEST)) {
    const files = new Set(root);
    for (const list of Object.values(manifest.entryJSFiles ?? {})) for (const f of list) files.add(f);
    const total = [...files].reduce((n, f) => n + gz(f), 0);
    rows.push({ route, kb: total / 1024, file: relative(next, file) });
  }
}
rows.sort((a, b) => b.kb - a.kb);
let failed = 0;
for (const r of rows) {
  const over = r.kb > budgetKb;
  if (over) failed++;
  console.log(`${over ? 'OVER' : 'ok  '} ${r.kb.toFixed(1).padStart(7)} KB  ${r.route}`);
}
console.log(`\n${rows.length} routes, budget ${budgetKb} KB gzipped first-load JS per route.`);
if (failed) {
  console.error(`${failed} route(s) over budget.`);
  process.exit(1);
}
