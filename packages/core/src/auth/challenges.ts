/** Short-lived single-use values (WebAuthn challenges). Redis-backed in production. */
export interface ChallengeStore {
  put(key: string, value: string, ttlSeconds: number): Promise<void>;
  /** Returns and deletes the value atomically (single use). */
  take(key: string): Promise<string | null>;
}

export class MemoryChallengeStore implements ChallengeStore {
  private readonly values = new Map<string, { value: string; expiresAt: number }>();
  put(key: string, value: string, ttlSeconds: number): Promise<void> {
    this.values.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1000 });
    return Promise.resolve();
  }
  take(key: string): Promise<string | null> {
    const entry = this.values.get(key);
    this.values.delete(key);
    return Promise.resolve(entry && entry.expiresAt > Date.now() ? entry.value : null);
  }
}
