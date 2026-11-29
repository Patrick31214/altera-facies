// Bundles a Node.js app (api, worker) into dist/ with esbuild.
// Workspace packages (@af/*) are compiled in; third-party dependencies stay external
// and are installed in the production image with `pnpm deploy --prod`.
import { build } from 'esbuild';
import { readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';

export async function buildNodeApp({ cwd = process.cwd(), entryPoints, outdir = 'dist' }) {
  // Every third-party dependency of the app and of the workspace packages it uses stays
  // external; the production image installs them with `pnpm deploy --prod`.
  const external = new Set();
  const seen = new Set();
  const visit = (dir) => {
    if (seen.has(dir)) return;
    seen.add(dir);
    const pkg = JSON.parse(readFileSync(resolve(dir, 'package.json'), 'utf8'));
    for (const name of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies })) {
      if (name.startsWith('@af/')) visit(realpathSync(resolve(dir, 'node_modules', name)));
      else external.add(name);
    }
  };
  visit(cwd);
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
