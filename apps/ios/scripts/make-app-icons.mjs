#!/usr/bin/env node
// Renders the app icon in every size of the iOS "All Sizes" set, each in its three appearances
// (any, dark, tinted), from the vector logo in App/Resources/Assets.xcassets/Logo.imageset, and
// writes AppIcon.appiconset (PNGs and Contents.json). Run it after the logo changes:
//   node apps/ios/scripts/make-app-icons.mjs
// Needs Playwright's Chromium (vector rendering at each pixel size, no resampling).
import { readFileSync, writeFileSync, readdirSync, rmSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const here = dirname(fileURLToPath(import.meta.url));
const assets = join(here, '..', 'App', 'Resources', 'Assets.xcassets');
const out = join(assets, 'AppIcon.appiconset');
const logoLight = readFileSync(join(assets, 'Logo.imageset', 'logo.svg'), 'utf8');
const logoDark = readFileSync(join(assets, 'Logo.imageset', 'logo-dark.svg'), 'utf8');

// Nacre "pearl" paper behind the mark; the mark fills 62% of the icon, centred (Apple's grid).
const PAPER = '#F4F0EB';
const MARK = 0.6207;

// The iOS "All Sizes" set (points × scale); 1024 is the App Store icon.
const SIZES = [
  [20, 2], [20, 3], [29, 2], [29, 3], [38, 2], [38, 3], [40, 2], [40, 3],
  [60, 2], [60, 3], [64, 2], [64, 3], [68, 2], [76, 2], [83.5, 2], [1024, 1],
];

const APPEARANCES = [
  // Light: the mark on paper (opaque, as the App Store requires).
  { name: 'any', svg: logoLight, background: PAPER, filter: 'none', appearance: null },
  // Dark: the light-stroke mark on a transparent background; the system draws the dark backdrop.
  { name: 'dark', svg: logoDark, background: 'transparent', filter: 'none', appearance: 'dark' },
  // Tinted: a grayscale mark on transparent; the system tints it.
  { name: 'tinted', svg: logoDark, background: 'transparent', filter: 'grayscale(1)', appearance: 'tinted' },
];

function page(svg, px, background, filter) {
  const mark = Math.round(px * MARK * 1000) / 1000;
  const sized = svg.replace(/width="48" height="48"/, `width="${mark}" height="${mark}"`);
  return `<!doctype html><html><head><style>
    html,body{margin:0;padding:0;width:${px}px;height:${px}px;overflow:hidden;background:${background}}
    .c{width:${px}px;height:${px}px;display:flex;align-items:center;justify-content:center;filter:${filter}}
    svg{display:block}
  </style></head><body><div class="c">${sized}</div></body></html>`;
}

const fileName = (points, scale, appearance) => {
  const p = String(points).replace('.', '_');
  return `AppIcon-${p}@${scale}x${appearance === 'any' ? '' : '-' + appearance}.png`;
};

mkdirSync(out, { recursive: true });
for (const f of readdirSync(out)) if (f.endsWith('.png')) rmSync(join(out, f));

const browser = await chromium.launch();
const context = await browser.newContext({ deviceScaleFactor: 1 });
const images = [];
for (const [points, scale] of SIZES) {
  const px = Math.round(points * scale);
  for (const a of APPEARANCES) {
    const tab = await context.newPage();
    await tab.setViewportSize({ width: px, height: px });
    await tab.setContent(page(a.svg, px, a.background, a.filter));
    const file = fileName(points, scale, a.name);
    await tab.screenshot({ path: join(out, file), omitBackground: a.background === 'transparent', clip: { x: 0, y: 0, width: px, height: px } });
    await tab.close();
    const entry = { filename: file, idiom: 'universal', platform: 'ios', size: `${points}x${points}` };
    if (points !== 1024) entry.scale = `${scale}x`;
    if (a.appearance) entry.appearances = [{ appearance: 'luminosity', value: a.appearance }];
    images.push(entry);
  }
}
await browser.close();

const contents = { images, info: { author: 'xcode', version: 1 } };
writeFileSync(join(out, 'Contents.json'), JSON.stringify(contents, null, 2) + '\n');
console.log(`wrote ${images.length} icons to ${out}`);
