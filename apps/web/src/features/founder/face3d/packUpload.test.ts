import { describe, expect, it } from 'vitest';
import { packTargets, sha256Hex, uploadPack } from './packUpload';

describe('licensed pack upload', () => {
  it('sends checksummed parts in order, retries transient failures and completes', async () => {
    const calls: string[] = [];
    const puts: { n: number; size: number; sha: string }[] = [];
    let failOnce = true;
    const call = ((fn: (api: unknown) => Promise<unknown>) =>
      fn({
        POST: (path: string, init: { body: Record<string, unknown> }) => {
          calls.push(path);
          if (path === '/founder/face-packs/uploads') return Promise.resolve({ data: { pack: { id: 'p1' }, partSize: 4, partCount: 3 }, response: new Response() });
          return Promise.resolve({ data: { id: 'p1', status: 'uploaded', body: init.body }, response: new Response() });
        },
      }).then((r) => (r as { data: unknown }).data)) as never;
    const file = new Blob([new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])]) as Blob & { name: string };
    file.name = 'anatomy.zip';
    const progress: number[] = [];
    const out = await uploadPack({
      call,
      file,
      kind: 'anatomy',
      target: 'anatomy',
      onProgress: (f) => progress.push(f),
      sleep: () => Promise.resolve(),
      putPart: (_id, n, body, sha) => {
        if (n === 2 && failOnce) {
          failOnce = false;
          return Promise.reject(Object.assign(new Error('reset'), { status: 0 }));
        }
        puts.push({ n, size: body.byteLength, sha });
        return Promise.resolve();
      },
    });
    expect(out).toMatchObject({ id: 'p1' });
    expect(puts.map((p) => [p.n, p.size])).toEqual([[1, 4], [2, 4], [3, 2]]);
    expect(puts[0]!.sha).toBe(await sha256Hex(new Uint8Array([1, 2, 3, 4]).buffer));
    expect(progress).toEqual([1 / 3, 2 / 3, 1]);
    expect(calls).toEqual(['/founder/face-packs/uploads', '/founder/face-packs/{packId}/complete']);
  });

  it('gives up on a refused part', async () => {
    const call = ((fn: (api: unknown) => Promise<unknown>) =>
      fn({ POST: () => Promise.resolve({ data: { pack: { id: 'p' }, partSize: 8, partCount: 1 }, response: new Response() }) }).then((r) => (r as { data: unknown }).data)) as never;
    await expect(
      uploadPack({ call, file: new Blob([new Uint8Array(3)]), kind: 'anatomy', target: 'anatomy', putPart: () => Promise.reject(Object.assign(new Error('bad'), { status: 422 })), sleep: () => Promise.resolve() }),
    ).rejects.toThrow('bad');
  });

  it('lists the targets of each kind', () => {
    expect(packTargets('builtin_head')).toEqual(['model_female', 'model_male']);
    expect(packTargets('anatomy')).toEqual(['anatomy']);
  });
});
