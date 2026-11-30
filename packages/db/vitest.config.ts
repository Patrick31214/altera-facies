import { vitestConfig } from '@af/config/vitest';

export default vitestConfig({ globalSetup: ['./test/global-setup.ts'] });
