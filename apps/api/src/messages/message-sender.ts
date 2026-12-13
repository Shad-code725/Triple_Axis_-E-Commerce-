import { Logger } from '@nestjs/common';

// Outgoing SMS and email (Architecture 3, notifications). The SMS gateway is not chosen yet (Project Plan,
// Sprint 1 decisions), so the only sender is the development one below. Messages name a template and its
// parameters; the wording, in English and Kinyarwanda, belongs to the real sender and is not written here.
export type MessageTemplate = 'otp_verify_phone' | 'otp_reset_password';

export interface OutgoingMessage {
  channel: 'sms' | 'email';
  to: string;
  template: MessageTemplate;
  params: Record<string, string>;
  locale: 'en' | 'rw' | 'fr';
}

export interface MessageSender {
  send(message: OutgoingMessage): Promise<void>;
}

export const MESSAGE_SENDER = Symbol('MESSAGE_SENDER');

// Sends nothing: it logs the message, code included, so a developer can sign up locally, and keeps the
// last messages for tests. It must never run where real people sign up.
export class DevMessageSender implements MessageSender {
  private readonly logger = new Logger('DevMessageSender');
  readonly sent: OutgoingMessage[] = [];

  send(message: OutgoingMessage): Promise<void> {
    this.sent.push(message);
    if (this.sent.length > 100) this.sent.shift();
    this.logger.log(`${message.channel} to ${message.to}: ${message.template} ${JSON.stringify(message.params)}`);
    return Promise.resolve();
  }
}

// MESSAGE_SENDER picks the sender. Only "dev" exists. In production it must be named explicitly (for a
// staging environment with no real users), so a forgotten setting cannot leak codes into logs.
export function messageSenderFromEnv(env: NodeJS.ProcessEnv = process.env): MessageSender {
  const name = env.MESSAGE_SENDER ?? (env.NODE_ENV === 'production' ? undefined : 'dev');
  if (name === 'dev') return new DevMessageSender();
  throw new Error(
    name === undefined
      ? 'MESSAGE_SENDER is not set. No SMS gateway is configured yet; set MESSAGE_SENDER=dev only where no real users sign up.'
      : `Unknown MESSAGE_SENDER "${name}". The only sender so far is "dev".`,
  );
}
