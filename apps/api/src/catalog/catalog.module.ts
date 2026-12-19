import { Module } from '@nestjs/common';
import { DocumentsModule } from '../documents/documents.module';
import { CategoriesController, StaffCategoriesController } from './categories.controller';
import { CategoriesService } from './categories.service';
import { ImagesService } from './images.service';
import { CatalogImagesController, SellerProductImagesController, SellerProductsController, SellerVariantsController } from './products.controller';
import { ProductsService } from './products.service';

// Catalog module (Architecture 3; FR-PLT-14, FR-PLT-16; ADR 0009). Photos take the upload checks of the
// documents module (ADR 0008).
@Module({
  imports: [DocumentsModule],
  controllers: [CategoriesController, StaffCategoriesController, SellerProductsController, SellerVariantsController, SellerProductImagesController, CatalogImagesController],
  providers: [CategoriesService, ProductsService, ImagesService],
})
export class CatalogModule {}
