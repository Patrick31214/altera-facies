// Bundles a Node.js app (api, worker) into dist/ with esbuild.
// Workspace packages (@af/*) are compiled in; third-party dependencies stay external.
// The bundle imports them from the app's own directory, so the app must declare every
// third-party dependency of the workspace packages it bundles, at the same version: then
// `node dist/main.js` resolves them in the workspace (isolated node_modules) exactly as in the
// production image (`pnpm deploy --prod`). The build fails when a declaration is missing.
import { build } from 'esbuild';
import { readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';

export async function buildNodeApp({ cwd = process.cwd(), entryPoints, outdir = 'dist' }) {
  const app = JSON.parse(readFileSync(resolve(cwd, 'package.json'), 'utf8'));
  const declared = { ...app.dependencies, ...app.optionalDependencies };
  const external = new Set();
  const problems = [];
  const seen = new Set();
  const visit = (dir) => {
    if (seen.has(dir)) return;
    seen.add(dir);
    const pkg = JSON.parse(readFileSync(resolve(dir, 'package.json'), 'utf8'));
    for (const [name, range] of Object.entries({ ...pkg.dependencies, ...pkg.optionalDependencies })) {
      if (name.startsWith('@af/')) {
        visit(realpathSync(resolve(dir, 'node_modules', name)));
        continue;
      }
      external.add(name);
      if (declared[name] === undefined) problems.push(`"${name}": "${range}" (used by ${pkg.name}) is not declared`);
      else if (declared[name] !== range) problems.push(`"${name}" is "${declared[name]}" here but "${range}" in ${pkg.name}`);
    }
  };
  visit(cwd);
  if (problems.length > 0) {
    throw new Error(
      `${app.name} must declare, in its package.json "dependencies", every dependency of the workspace packages it bundles, at the same version:\n  ${problems.join('\n  ')}`,
    );
  }
  await build({
    absWorkingDir: cwd,
    entryPoints,
    outdir,
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    sourcemap: true,
    splitting: false,
    entryNames: '[name]',
    external: [...external, 'pg-native'],
    banner: {
      js: "import { createRequire as __afCreateRequire } from 'node:module'; const require = __afCreateRequire(import.meta.url);",
    },
    logLevel: 'info',
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const entries = process.argv.slice(2);
  await buildNodeApp({ entryPoints: entries.length ? entries : ['src/main.ts'] });
}
