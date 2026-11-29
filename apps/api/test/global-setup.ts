import { startRedis } from '@af/testing';
import type { TestProject } from 'vitest/node';
import dbSetup from '@af/db/test-setup';

export default async function setup(project: TestProject) {
  const stopDb = await dbSetup(project);
  const redis = await startRedis();
  project.provide('redisUrl', redis.url);
  return async () => {
    await redis.stop();
    await stopDb();
  };
}

declare module 'vitest' {
  export interface ProvidedContext {
    redisUrl: string;
  }
}
