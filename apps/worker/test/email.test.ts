import { describe, expect, it, vi } from 'vitest';
import type { WorkerEnv } from '../src/env';

const sendMail = vi.fn((_m: Record<string, unknown>) => Promise.resolve({ messageId: '<m@test>' }));
vi.mock('nodemailer', () => ({ default: { createTransport: () => ({ sendMail }) } }));

/** The SMTP transport: bulk mail carries the RFC 8058 one-click unsubscribe headers; other mail does not. */
describe('e-mail over SMTP', async () => {
  const { emailHandler } = await import('../src/handlers/email');
  const handler = emailHandler({ MAIL_TRANSPORT: 'smtp', SMTP_URL: 'smtp://localhost:2525', MAIL_FROM: 'no-reply@example.com' } as WorkerEnv);
  const run = (data: Record<string, unknown>) => handler({ data: { messageId: 'm1', to: 'ana@example.com', subject: 'Oi', text: 'Olá', ...data }, log: { info: vi.fn() } } as never);

  it('marketing mail gets List-Unsubscribe and List-Unsubscribe-Post', async () => {
    await run({ kind: 'marketing', listUnsubscribeUrl: 'https://app.example.com/v1/public/marketing/one-click/abc' });
    expect(sendMail.mock.calls.at(-1)![0].headers).toEqual({
      'X-Entity-Ref-ID': 'm1',
      'List-Unsubscribe': '<https://app.example.com/v1/public/marketing/one-click/abc>',
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    });
  });

  it('transactional mail has no unsubscribe headers', async () => {
    await run({ kind: 'invitation' });
    expect(sendMail.mock.calls.at(-1)![0].headers).toEqual({ 'X-Entity-Ref-ID': 'm1' });
  });
});
