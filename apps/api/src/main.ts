import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { createApp } from './app';
import { assertSecrets } from './common/secrets';

async function main(): Promise<void> {
  // Before anything connects or reads a key (NFR-SEC-05): a missing secret stops the start, named, with a
  // non-zero exit so the container is marked failed.
  try {
    assertSecrets();
  } catch (e) {
    new Logger('Startup').error((e as Error).message);
    process.exitCode = 1;
    return;
  }
  const app = await createApp();
  const port = Number(process.env.PORT ?? 3001);
  await app.listen(port);
}

void main();
