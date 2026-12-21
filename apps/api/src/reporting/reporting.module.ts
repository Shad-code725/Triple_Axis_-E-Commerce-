import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog/catalog.module';
import { OrdersModule } from '../orders/orders.module';
import { DashboardController } from './dashboard.controller';
import { DashboardService } from './dashboard.service';

// Reporting module (Architecture 3): dashboard figures from the other modules' read interfaces.
@Module({ imports: [OrdersModule, CatalogModule], controllers: [DashboardController], providers: [DashboardService] })
export class ReportingModule {}
