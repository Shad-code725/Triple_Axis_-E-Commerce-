import { describe, expect, it } from 'vitest';
import { DevMessageSender, messageSenderFromEnv } from './message-sender';

describe('choosing the message sender', () => {
  it('uses the development sender outside production', () => {
    expect(messageSenderFromEnv({})).toBeInstanceOf(DevMessageSender);
    expect(messageSenderFromEnv({ NODE_ENV: 'development' })).toBeInstanceOf(DevMessageSender);
  });

  it('refuses to start in production unless a sender is named', () => {
    expect(() => messageSenderFromEnv({ NODE_ENV: 'production' })).toThrow(/MESSAGE_SENDER is not set/);
    expect(messageSenderFromEnv({ NODE_ENV: 'production', MESSAGE_SENDER: 'dev' })).toBeInstanceOf(DevMessageSender);
  });

  it('refuses a sender that does not exist', () => {
    expect(() => messageSenderFromEnv({ MESSAGE_SENDER: 'twilio' })).toThrow(/Unknown MESSAGE_SENDER/);
  });
});
