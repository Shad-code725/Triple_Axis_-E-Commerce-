import { Global, Module } from '@nestjs/common';
import { DB_POOL, DatabaseService, poolFromEnv } from './database.service';

@Global()
@Module({
  providers: [{ provide: DB_POOL, useFactory: poolFromEnv }, DatabaseService],
  exports: [DatabaseService],
})
export class DatabaseModule {}
