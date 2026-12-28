import { Module } from '@nestjs/common';
import { SellerOrdersReader } from './orders.reader';

// Orders module (Architecture 3). Until checkout (Sprint 7) it only reads: the seller dashboard's figures
// come from it (ADR 0009). Its tables are read by no other module.
@Module({ providers: [SellerOrdersReader], exports: [SellerOrdersReader] })
export class OrdersModule {}
