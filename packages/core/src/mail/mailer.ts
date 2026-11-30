export interface MailMessage {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  /** Purpose tag for logs/metrics (never the content). */
  readonly kind: 'invitation' | 'password_reset' | 'security_notice' | 'notification' | /* Build 4 */ 'waitlist';
}

/** Outbound e-mail. apps/api enqueues on the worker's `email` queue; tests capture in memory. */
export interface Mailer {
  send(message: MailMessage): Promise<void>;
}

export class MemoryMailer implements Mailer {
  readonly sent: MailMessage[] = [];
  send(message: MailMessage): Promise<void> {
    this.sent.push(message);
    return Promise.resolve();
  }
  last(kind?: MailMessage['kind']): MailMessage | undefined {
    const list = kind ? this.sent.filter((m) => m.kind === kind) : this.sent;
    return list[list.length - 1];
  }
}
