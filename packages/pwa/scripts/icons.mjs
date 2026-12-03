#!/usr/bin/env node
// Generates the PWA icons from the brand logo: node scripts/icons.mjs <logo.svg> <outDir>
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';

const [logoPath, outDir] = process.argv.slice(2);
if (!logoPath || !outDir) throw new Error('usage: icons.mjs <logo.svg> <outDir>');
mkdirSync(outDir, { recursive: true });
const svg = readFileSync(logoPath);
const PORCELAIN = { r: 0xf4, g: 0xf0, b: 0xeb, alpha: 1 };

async function onBackground(size, contentRatio, file) {
  const inner = Math.round(size * contentRatio);
  const logo = await sharp(svg, { density: 600 }).resize(inner, inner, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
  await sharp({ create: { width: size, height: size, channels: 4, background: PORCELAIN } }).composite([{ input: logo, gravity: 'center' }]).png({ compressionLevel: 9 }).toFile(join(outDir, file));
}

await onBackground(192, 0.72, 'icon-192.png');
await onBackground(512, 0.72, 'icon-512.png');
await onBackground(512, 0.56, 'maskable-512.png'); // inside the 80% safe zone
await onBackground(180, 0.7, 'apple-touch-icon.png');
// Monochrome badge (Android status bar): the logo's shape in white on transparent.
const alpha = await sharp(svg, { density: 600 }).resize(76, 76, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).extractChannel('alpha').toBuffer();
const white = await sharp({ create: { width: 76, height: 76, channels: 3, background: '#ffffff' } }).joinChannel(alpha).png().toBuffer();
await sharp({ create: { width: 96, height: 96, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite([{ input: white, gravity: 'center' }]).png().toFile(join(outDir, 'badge-96.png'));
console.log(`icons → ${outDir}`);
