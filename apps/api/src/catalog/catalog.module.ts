import { Module } from '@nestjs/common';
import { DocumentsModule } from '../documents/documents.module';
import { CategoriesController, StaffCategoriesController } from './categories.controller';
import { CategoriesService } from './categories.service';
import { ImagesService } from './images.service';
import { CatalogImagesController, SellerProductImagesController, SellerProductsController, SellerStockController, SellerVariantsController } from './products.controller';
import { ProductsService } from './products.service';
import { StaffProductsController } from './staff-products.controller';
import { StaffProductsService } from './staff-products.service';
import { StockService } from './stock.service';

// Catalog module (Architecture 3; FR-PLT-14, FR-PLT-16; ADR 0009), with staff review of products (Sprint 5). Photos take the upload checks of the
// documents module (ADR 0008).
@Module({
  imports: [DocumentsModule],
  controllers: [CategoriesController, StaffCategoriesController, SellerProductsController, SellerVariantsController, SellerProductImagesController, CatalogImagesController, SellerStockController, StaffProductsController],
  providers: [CategoriesService, ProductsService, ImagesService, StockService, StaffProductsService],
  // Read by the Reporting module for the seller dashboard (ADR 0009).
  exports: [ProductsService, StockService],
})
export class CatalogModule {}
