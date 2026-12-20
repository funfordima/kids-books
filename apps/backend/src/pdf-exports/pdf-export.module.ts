import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { BillingModule } from "../billing/billing.module";
import { DatabaseModule } from "../database/database.module";
import { createOptionalObjectStorage } from "../storage/object-storage";
import { StoredPdfAssetLoader } from "./pdf-asset-loader";
import { PuppeteerPdfBrowserFactory } from "./pdf-browser.factory";
import { PdfExportConfigService } from "./pdf-export.config";
import { PdfExportController } from "./pdf-export.controller";
import { PDF_OBJECT_STORE } from "./pdf-export.interfaces";
import { PrismaPdfExportRepository } from "./pdf-export.repository";
import { PdfExportService } from "./pdf-export.service";
import {
  HardenedPuppeteerPdfRenderer,
  PDF_BROWSER_FACTORY
} from "./pdf-renderer";
import { ObjectPdfStorage } from "./pdf-storage";

@Module({
  imports: [AuthModule, BillingModule, DatabaseModule],
  controllers: [PdfExportController],
  providers: [
    PdfExportConfigService,
    PrismaPdfExportRepository,
    {
      provide: PDF_OBJECT_STORE,
      useFactory: () => createOptionalObjectStorage()
    },
    StoredPdfAssetLoader,
    PuppeteerPdfBrowserFactory,
    {
      provide: PDF_BROWSER_FACTORY,
      useExisting: PuppeteerPdfBrowserFactory
    },
    HardenedPuppeteerPdfRenderer,
    ObjectPdfStorage,
    PdfExportService
  ],
  exports: [PdfExportService]
})
export class PdfExportModule {}
