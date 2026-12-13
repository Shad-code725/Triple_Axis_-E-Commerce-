import { Global, Module } from '@nestjs/common';
import { MESSAGE_SENDER, messageSenderFromEnv } from './message-sender';

@Global()
@Module({
  providers: [{ provide: MESSAGE_SENDER, useFactory: () => messageSenderFromEnv() }],
  exports: [MESSAGE_SENDER],
})
export class MessagesModule {}
