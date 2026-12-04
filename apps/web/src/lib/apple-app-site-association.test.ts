import { afterEach, describe, expect, it } from 'vitest';
import { GET } from '../app/.well-known/apple-app-site-association/route';
import { APP_LINK_PATHS, aasaConfig, appleAppSiteAssociation } from './apple-app-site-association';
import { proxy } from '../proxy';
import { NextRequest } from 'next/server';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const saved = { team: process.env.APPLE_TEAM_ID, bundles: process.env.IOS_BUNDLE_IDS };
afterEach(() => {
  process.env.APPLE_TEAM_ID = saved.team;
  process.env.IOS_BUNDLE_IDS = saved.bundles;
  if (saved.team === undefined) delete process.env.APPLE_TEAM_ID;
  if (saved.bundles === undefined) delete process.env.IOS_BUNDLE_IDS;
});

describe('apple-app-site-association', () => {
  it('is built from the team id and the app bundle ids: universal links and passkeys', () => {
    const file = appleAppSiteAssociation(
      aasaConfig({
        APPLE_TEAM_ID: 'ABCDE12345',
        IOS_BUNDLE_IDS: 'com.example.clinic.app, com.example.clinic.app.dev',
      })!,
    );
    expect(file.webcredentials).toEqual({
      apps: ['ABCDE12345.com.example.clinic.app', 'ABCDE12345.com.example.clinic.app.dev'],
    });
    expect(file.applinks.details).toHaveLength(1);
    expect(file.applinks.details[0]!.appIDs).toEqual([
      'ABCDE12345.com.example.clinic.app',
      'ABCDE12345.com.example.clinic.app.dev',
    ]);
    expect(file.applinks.details[0]!.components.map((c) => c['/'])).toEqual(
      APP_LINK_PATHS.map((p) => p.path),
    );
    expect(file.applinks.details[0]!.components.map((c) => c['/'])).toContain('/sessoes/*');
  });

  it('is not served while unconfigured, and refuses invalid values', () => {
    expect(aasaConfig({})).toBeNull();
    expect(() => aasaConfig({ APPLE_TEAM_ID: 'abc', IOS_BUNDLE_IDS: 'com.example.app' })).toThrow(
      /APPLE_TEAM_ID/,
    );
    expect(() => aasaConfig({ APPLE_TEAM_ID: 'ABCDE12345' })).toThrow(/IOS_BUNDLE_IDS/);
    expect(() => aasaConfig({ APPLE_TEAM_ID: 'ABCDE12345', IOS_BUNDLE_IDS: 'not a bundle' })).toThrow(
      /bundle id/,
    );
  });

  it('the route answers JSON from the environment, or 404', async () => {
    delete process.env.APPLE_TEAM_ID;
    delete process.env.IOS_BUNDLE_IDS;
    expect(GET().status).toBe(404);
    process.env.APPLE_TEAM_ID = 'ABCDE12345';
    process.env.IOS_BUNDLE_IDS = 'com.example.clinic.app';
    const res = GET();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/json');
    expect(await res.json()).toMatchObject({
      webcredentials: { apps: ['ABCDE12345.com.example.clinic.app'] },
    });
  });

  it('is reachable without a session (Apple fetches it without redirects)', () => {
    const res = proxy(new NextRequest('https://app.example.com/.well-known/apple-app-site-association'));
    expect(res.headers.get('location')).toBeNull();
    const signedOut = proxy(new NextRequest('https://app.example.com/sessoes/x'));
    expect(signedOut.headers.get('location')).toContain('/entrar');
  });

  it('lists exactly the paths the iPhone/iPad app opens (apps/ios DeepLinkParser.appPaths)', () => {
    const swift = readFileSync(
      fileURLToPath(
        new URL('../../../ios/Packages/Core/Sources/Core/Navigation/DeepLink.swift', import.meta.url),
      ),
      'utf8',
    );
    const list = /static let appPaths: \[String\] = \[([^\]]*)\]/.exec(swift)?.[1] ?? '';
    const appPaths = [...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect(appPaths.length).toBeGreaterThan(0);
    expect(APP_LINK_PATHS.map((p) => p.path)).toEqual(appPaths);
  });
});
