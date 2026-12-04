import { generateKeyPairSync } from 'node:crypto';
import { apnsConfig, apnsEndpoint, type PushResult, type PushSender } from '@af/core';
import { startApnsDouble, type ApnsDouble } from '@af/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApnsSender, RoutingPushSender, apnsSenderFromEnv, attachApns } from '../src/apns';

const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const P8 = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
const PUB = publicKey.export({ format: 'pem', type: 'spki' }).toString();
const KEY_ID = 'ABC123DEFG';
const TEAM_ID = 'TEAM123456';
const TOPIC = 'com.example.clinic.app';
const TOKEN = 'a'.repeat(64);
const GONE = 'b'.repeat(64);
const payload = JSON.stringify({
  id: 'n1',
  title: 'Escaneamento pronto',
  body: 'O rosto 3D de Helena está pronto.',
  link: '/pacientes/p1/rosto-3d',
  category: 'face3d.ready',
  tag: 'face3d',
  badge: 3,
  urgent: false,
});
const opts = { ttlSeconds: 3600, urgency: 'high' as const, topic: 'face3d' };

let double: ApnsDouble;
beforeAll(async () => {
  double = await startApnsDouble({
    publicKeyPem: PUB,
    keyId: KEY_ID,
    teamId: TEAM_ID,
    topics: [TOPIC],
    unregistered: [GONE],
  });
});
afterAll(() => double.stop());

const target = (token: string, topic = TOPIC) => ({
  endpoint: apnsEndpoint('sandbox', topic, token),
  keys: { p256dh: '', auth: '' },
});

describe('APNs (token-based authentication, HTTP/2)', () => {
  it('delivers an alert with the screen link, badge, thread and collapse id', async () => {
    const sender = new ApnsSender({ keyP8: P8, keyId: KEY_ID, teamId: TEAM_ID, endpoint: double.url });
    expect(await sender.send(target(TOKEN), payload, opts)).toEqual({ ok: true });
    const d = double.deliveries.at(-1)!;
    expect(d).toMatchObject({
      token: TOKEN,
      topic: TOPIC,
      pushType: 'alert',
      priority: '10',
      collapseId: 'face3d',
    });
    expect(d.payload).toEqual({
      aps: {
        alert: { title: 'Escaneamento pronto', body: 'O rosto 3D de Helena está pronto.' },
        badge: 3,
        sound: 'default',
        'thread-id': 'face3d',
        category: 'face3d.ready',
        'interruption-level': 'active',
        'mutable-content': 1,
      },
      id: 'n1',
      link: '/pacientes/p1/rosto-3d',
      category: 'face3d.ready',
    });
    // Urgent: time-sensitive; low urgency: priority 5.
    await sender.send(target(TOKEN), JSON.stringify({ ...JSON.parse(payload), urgent: true }), {
      ttlSeconds: 60,
      urgency: 'low',
    });
    expect(double.deliveries.at(-1)).toMatchObject({
      priority: '5',
      collapseId: null,
      payload: { aps: { 'interruption-level': 'time-sensitive' } },
    });
    sender.close();
  });

  it('reuses the provider token for 50 minutes, then signs a new one', () => {
    let now = new Date('2026-12-04T12:00:00Z');
    const sender = new ApnsSender({ keyP8: P8, keyId: KEY_ID, teamId: TEAM_ID, now: () => now });
    const first = sender.providerToken();
    now = new Date(now.getTime() + 49 * 60_000);
    expect(sender.providerToken()).toBe(first);
    now = new Date(now.getTime() + 2 * 60_000);
    expect(sender.providerToken()).not.toBe(first);
  });

  it('reports uninstalled apps and wrong topics as gone, a wrong key as a failure to retry', async () => {
    const sender = new ApnsSender({ keyP8: P8, keyId: KEY_ID, teamId: TEAM_ID, endpoint: double.url });
    expect(await sender.send(target(GONE), payload, opts)).toEqual({
      ok: false,
      gone: true,
      error: 'APNs 410 Unregistered',
    });
    expect(await sender.send(target(TOKEN, 'com.other.app'), payload, opts)).toEqual({
      ok: false,
      gone: true,
      error: 'APNs 400 TopicDisallowed',
    });
    expect(
      await sender.send(
        { endpoint: 'https://push.example/x', keys: { p256dh: '', auth: '' } },
        payload,
        opts,
      ),
    ).toMatchObject({ ok: false, gone: true });
    const other = generateKeyPairSync('ec', { namedCurve: 'P-256' })
      .privateKey.export({ format: 'pem', type: 'pkcs8' })
      .toString();
    const wrong = new ApnsSender({ keyP8: other, keyId: KEY_ID, teamId: TEAM_ID, endpoint: double.url });
    expect(await wrong.send(target(TOKEN), payload, opts)).toEqual({
      ok: false,
      gone: false,
      error: 'APNs 403 InvalidProviderToken',
    });
    const down = new ApnsSender({
      keyP8: P8,
      keyId: KEY_ID,
      teamId: TEAM_ID,
      endpoint: 'http://127.0.0.1:1',
      timeoutMs: 2000,
    });
    expect(await down.send(target(TOKEN), payload, opts)).toMatchObject({ ok: false, gone: false });
    sender.close();
    wrong.close();
    down.close();
  });

  it('refuses keys and ids that are not Apple’s', () => {
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 })
      .privateKey.export({ format: 'pem', type: 'pkcs8' })
      .toString();
    expect(() => new ApnsSender({ keyP8: rsa, keyId: KEY_ID, teamId: TEAM_ID })).toThrow(/ES256/);
    expect(() => new ApnsSender({ keyP8: P8, keyId: 'short', teamId: TEAM_ID })).toThrow(/APNS_KEY_ID/);
    expect(() => new ApnsSender({ keyP8: P8, keyId: KEY_ID, teamId: 'x' })).toThrow(/APNS_TEAM_ID/);
  });
});

describe('routing and configuration', () => {
  const webPush: PushSender & { sent: string[] } = {
    sent: [],
    send(t) {
      this.sent.push(t.endpoint);
      return Promise.resolve<PushResult>({ ok: true });
    },
  };

  it('sends apns:// devices through APNs and the rest through Web Push', async () => {
    const r = new RoutingPushSender(webPush, null);
    expect(await r.send(target(TOKEN), payload, opts)).toEqual({
      ok: false,
      gone: false,
      error: 'apns_not_configured',
    });
    expect(
      await r.send(
        { endpoint: 'https://fcm.googleapis.com/x', keys: { p256dh: 'k', auth: 'a' } },
        payload,
        opts,
      ),
    ).toEqual({ ok: true });
    expect(webPush.sent).toEqual(['https://fcm.googleapis.com/x']);
  });

  it('is off, and says what is missing, until the key, ids and bundle ids are set', () => {
    const platform = { push: webPush as PushSender };
    const off = attachApns(platform, {}, 'development');
    expect(off).toMatchObject({
      enabled: false,
      missing: ['APNS_KEY_P8', 'APNS_KEY_ID', 'APNS_TEAM_ID', 'APNS_TOPICS'],
      sender: null,
    });
    expect(apnsConfig().enabled).toBe(false);
    expect(platform.push).toBeInstanceOf(RoutingPushSender);
    const env = {
      APNS_KEY_P8_BASE64: Buffer.from(P8).toString('base64'),
      APNS_KEY_ID: KEY_ID,
      APNS_TEAM_ID: TEAM_ID,
      APNS_TOPICS: `${TOPIC}, ${TOPIC}.ipad`,
    };
    const on = attachApns({ push: webPush }, env, 'production');
    expect(on).toMatchObject({ enabled: true, missing: [], topics: [TOPIC, `${TOPIC}.ipad`] });
    expect(on.sender).toBeInstanceOf(ApnsSender);
    expect(apnsConfig().enabled).toBe(true);
    expect(
      apnsSenderFromEnv(
        { ...env, APNS_KEY_P8: P8.replace(/\n/g, '\\n'), APNS_KEY_P8_BASE64: undefined },
        'test',
      ).sender,
    ).toBeInstanceOf(ApnsSender);
    expect(() => apnsSenderFromEnv({ ...env, APNS_ENDPOINT: double.url }, 'production')).toThrow(
      /production/,
    );
    expect(() => apnsSenderFromEnv({ ...env, APNS_TOPICS: 'not a bundle' }, 'test')).toThrow(/bundle id/);
    attachApns({ push: webPush }, {}, 'test');
  });
});
