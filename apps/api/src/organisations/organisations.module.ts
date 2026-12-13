import { Module } from '@nestjs/common';
import { InvitationsController, OrganisationsController } from './organisations.controller';
import { OrganisationsService } from './organisations.service';

// Identity module, organisations and members (Architecture section 3; DB spec 11.1).
@Module({ controllers: [OrganisationsController, InvitationsController], providers: [OrganisationsService] })
export class OrganisationsModule {}
