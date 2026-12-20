import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { BillingModule } from "../billing/billing.module";
import { DatabaseModule } from "../database/database.module";
import { JobsModule } from "../jobs/jobs.module";
import { BooksController } from "./books.controller";
import { BOOKS_REPOSITORY } from "./books.interfaces";
import { PrismaBooksRepository } from "./books.repository";
import { BooksService } from "./books.service";

@Module({
  imports: [AuthModule, BillingModule, DatabaseModule, JobsModule],
  controllers: [BooksController],
  providers: [
    BooksService,
    { provide: BOOKS_REPOSITORY, useClass: PrismaBooksRepository }
  ],
  exports: [BooksService]
})
export class BooksModule {}
