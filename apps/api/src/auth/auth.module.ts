import { Module } from '@nestjs/common';
import { AUTH_CONFIG, authConfigFromEnv } from './auth.config';
import { AuthController } from './auth.controller';
import { OtpService } from './otp.service';
import { PasswordAttempts } from './password-attempts.service';

@Module({
  controllers: [AuthController],
  providers: [{ provide: AUTH_CONFIG, useFactory: () => authConfigFromEnv() }, OtpService, PasswordAttempts],
  exports: [OtpService, PasswordAttempts],
})
export class AuthModule {}
