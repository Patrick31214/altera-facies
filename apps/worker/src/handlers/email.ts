import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BRAND_NAME } from '@af/config/brand';
import type { emailSend } from '@af/jobs';
import nodemailer, { type Transporter } from 'nodemailer';
import type { JobHandler } from '../framework';
import type { WorkerEnv } from '../env';

/**
 * Transactional e-mail. smtp in production; `log` (metadata only, never the body: links in
 * e-mails are secrets) in development; `file` writes JSON messages for end-to-end tests.
 */
export function emailHandler(env: WorkerEnv): JobHandler<typeof emailSend.schema> {
  let transport: Transporter | null = null;
  if (env.MAIL_TRANSPORT === 'smtp') transport = nodemailer.createTransport(env.SMTP_URL as string);
  return async ({ data, log }) => {
    switch (env.MAIL_TRANSPORT) {
      case 'smtp': {
        const info = await transport!.sendMail({
          from: { name: BRAND_NAME, address: env.MAIL_FROM },
          to: data.to,
          subject: data.subject,
          text: data.text,
          headers: {
            'X-Entity-Ref-ID': data.messageId,
            ...(data.listUnsubscribeUrl ? { 'List-Unsubscribe': `<${data.listUnsubscribeUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } : {}),
          },
        });
        return { messageId: info.messageId };
      }
      case 'file': {
        const dir = env.MAIL_OUTBOX_DIR as string;
        mkdirSync(dir, { recursive: true });
        const file = join(dir, `${Date.now()}-${data.messageId}.json`);
        writeFileSync(file, JSON.stringify({ to: data.to, subject: data.subject, text: data.text, kind: data.kind, listUnsubscribeUrl: data.listUnsubscribeUrl ?? null }, null, 2));
        return { file };
      }
      case 'log':
        log.info({ to: data.to, kind: data.kind, subject: data.subject }, 'e-mail (log transport: not sent)');
        return { logged: true };
    }
  };
}
