import { describe, expect, it, vi } from 'vitest';
import { defaultCoreConfig } from '../config';

vi.mock('@simplewebauthn/server', () => ({
  generateAuthenticationOptions: vi.fn(),
  generateRegistrationOptions: vi.fn(),
  verifyRegistrationResponse: vi.fn(() => Promise.resolve({ verified: false })),
  verifyAuthenticationResponse: vi.fn(() => Promise.resolve({ verified: false, authenticationInfo: { newCounter: 0 } })),
}));

const { verifyPasskeyAuthentication, verifyPasskeyRegistration } = await import('./webauthn');
const config = defaultCoreConfig({ secretKey: Buffer.alloc(32) });

describe('WebAuthn adapters when the library reports "not verified"', () => {
  it('registration returns null', async () => {
    expect(await verifyPasskeyRegistration(config, {} as never, 'c')).toBeNull();
  });
  it('authentication returns null', async () => {
    expect(await verifyPasskeyAuthentication(config, {} as never, 'c', { credentialId: 'x', publicKey: Buffer.alloc(1), signCount: 0, transports: [] })).toBeNull();
  });
});

describe('registration without transports', async () => {
  const mod = await import('@simplewebauthn/server');
  it('defaults transports to an empty list', async () => {
    vi.mocked(mod.verifyRegistrationResponse).mockResolvedValueOnce({
      verified: true,
      registrationInfo: { aaguid: 'a', credential: { id: 'id', publicKey: new Uint8Array([1]), counter: 0 }, credentialDeviceType: 'singleDevice', credentialBackedUp: false },
    } as never);
    expect((await verifyPasskeyRegistration(config, {} as never, 'c'))?.transports).toEqual([]);
  });
});
