import { Module } from '@nestjs/common';
import { MfaController } from '../mfa/mfa.controller';
import { MFA_CONFIG, mfaConfigFromEnv } from '../mfa/mfa.config';
import { MfaService } from '../mfa/mfa.service';
import { MfaTickets } from '../mfa/mfa-tickets';
import { AUTH_CONFIG, authConfigFromEnv } from './auth.config';
import { AuthController } from './auth.controller';
import { OtpService } from './otp.service';
import { PasswordAttempts } from './password-attempts.service';
import { RegistrationService } from './registration.service';
import { SignInService } from './sign-in.service';

@Module({
  // The authenticator routes (src/mfa) sit here too: sign-in needs them and they need the lockout.
  controllers: [AuthController, MfaController],
  providers: [
    { provide: AUTH_CONFIG, useFactory: () => authConfigFromEnv() },
    { provide: MFA_CONFIG, useFactory: () => mfaConfigFromEnv() },
    OtpService,
    PasswordAttempts,
    RegistrationService,
    SignInService,
    MfaService,
    MfaTickets,
  ],
  exports: [OtpService, PasswordAttempts, AUTH_CONFIG],
})
export class AuthModule {}
