import { Module } from "@nestjs/common";
import { CatalogSeedService } from "./catalog-seed.service";

@Module({
  providers: [CatalogSeedService],
  exports: [CatalogSeedService],
})
export class CatalogModule {}
