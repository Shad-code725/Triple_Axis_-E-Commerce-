import { Module } from '@nestjs/common';
import { CategoriesController, StaffCategoriesController } from './categories.controller';
import { CategoriesService } from './categories.service';
import { SellerProductsController, SellerVariantsController } from './products.controller';
import { ProductsService } from './products.service';

// Catalog module (Architecture 3; FR-PLT-14, FR-PLT-16; ADR 0009).
@Module({ controllers: [CategoriesController, StaffCategoriesController, SellerProductsController, SellerVariantsController], providers: [CategoriesService, ProductsService] })
export class CatalogModule {}
