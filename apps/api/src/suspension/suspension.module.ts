import { Module } from '@nestjs/common';
import { OrganisationSuspensionController, UserSuspensionController } from './suspension.controller';
import { SuspensionService } from './suspension.service';

// Identity module, suspension of organisations and people (FR-PLT-13; ADR 0008).
@Module({ controllers: [OrganisationSuspensionController, UserSuspensionController], providers: [SuspensionService] })
export class SuspensionModule {}
