/**
 * `pnpm founder:bootstrap` — creates the Founder exactly once.
 * Reads FOUNDER_EMAIL, FOUNDER_NAME and FOUNDER_PASSWORD, or asks interactively (the password
 * is not echoed). The Founder sets up 2FA at the first sign-in. Running it again is refused.
 */
import { createInterface } from 'node:readline';
import { hostname } from 'node:os';
import { BRAND_NAME } from '@af/config/brand';
import { FounderBootstrapError, bootstrapFounder } from '@af/core';
import { cliRuntime } from './runtime-lite';

function ask(question: string, hidden = false): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) {
      const write = (rl as unknown as { _writeToOutput: (s: string) => void });
      write._writeToOutput = (s: string) => {
        if (s.includes(question)) process.stdout.write(s);
      };
    }
    rl.question(question, (answer) => {
      rl.close();
      if (hidden) process.stdout.write('\n');
      resolve(answer.trim());
    });
  });
}

const email = process.env.FOUNDER_EMAIL ?? (await ask('Founder e-mail: '));
const displayName = process.env.FOUNDER_NAME ?? (await ask('Founder name: '));
let password = process.env.FOUNDER_PASSWORD;
if (!password) {
  password = await ask('Password (12+ characters): ', true);
  const again = await ask('Repeat the password: ', true);
  if (again !== password) {
    console.error('The passwords do not match.');
    process.exit(1);
  }
}

const rt = await cliRuntime();
try {
  const { userId } = await bootstrapFounder(rt, { email, displayName, password, from: hostname() });
  console.log(`${BRAND_NAME}: the Founder was created (user ${userId}).`);
  console.log('Sign in at the web app: two-step verification is set up at the first sign-in.');
} catch (error) {
  if (error instanceof FounderBootstrapError) {
    const messages: Record<FounderBootstrapError['reason'], string> = {
      already_bootstrapped: 'The Founder already exists. It can only be created once and can never be replaced.',
      invalid_email: 'That e-mail address is not valid.',
      weak_password: 'Choose a stronger password: at least 12 characters, not containing your name or e-mail.',
      email_in_use: 'That e-mail already belongs to another account.',
    };
    console.error(messages[error.reason]);
    process.exitCode = 1;
  } else throw error;
} finally {
  await rt.database.close();
}
