import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { clearOfflineData, offlineDelete, offlineGet, offlineList, offlinePut, uuidv7 } from '../src/index';

describe('offline store (critical screens without a connection)', () => {
  it('keeps values per person, lists by prefix, deletes and clears everything', async () => {
    await offlinePut('user-a', 'emergency:protocols:c1', [{ id: 'p1' }]);
    await offlinePut('user-a', 'emergency:incident:i1', { id: 'i1', events: 2 });
    await offlinePut('user-a', 'emergency:incident:i2', { id: 'i2', events: 0 });
    await offlinePut('user-b', 'emergency:incident:i9', { id: 'i9' });
    const got = await offlineGet<{ id: string }[]>('user-a', 'emergency:protocols:c1');
    expect(got?.value).toEqual([{ id: 'p1' }]);
    expect(got?.savedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    // Another person on the same device reads nothing of it.
    expect(await offlineGet('user-b', 'emergency:protocols:c1')).toBeNull();
    expect((await offlineList<{ id: string }>('user-a', 'emergency:incident:')).map((r) => r.value.id).sort()).toEqual(['i1', 'i2']);
    await offlineDelete('user-a', 'emergency:incident:i2');
    expect((await offlineList('user-a', 'emergency:incident:')).length).toBe(1);
    await clearOfflineData();
    expect(await offlineList('user-a')).toEqual([]);
    expect(await offlineList('user-b')).toEqual([]);
  });

  it('makes RFC 9562 UUIDv7 ids on the device, ordered by time', () => {
    const a = uuidv7(1_700_000_000_000);
    const b = uuidv7(1_700_000_000_001);
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(a < b).toBe(true);
    expect(parseInt(a.replace(/-/g, '').slice(0, 12), 16)).toBe(1_700_000_000_000);
    expect(uuidv7()).not.toBe(uuidv7());
  });
});
