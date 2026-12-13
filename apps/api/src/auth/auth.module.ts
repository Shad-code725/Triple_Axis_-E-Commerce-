import { Module } from '@nestjs/common';
import { AUTH_CONFIG, authConfigFromEnv } from './auth.config';
import { AuthController } from './auth.controller';
import { OtpService } from './otp.service';
import { PasswordAttempts } from './password-attempts.service';
import { RegistrationService } from './registration.service';
import { SignInService } from './sign-in.service';

@Module({
  controllers: [AuthController],
  providers: [{ provide: AUTH_CONFIG, useFactory: () => authConfigFromEnv() }, OtpService, PasswordAttempts, RegistrationService, SignInService],
  exports: [OtpService, PasswordAttempts, AUTH_CONFIG],
})
export class AuthModule {}
