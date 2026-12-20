import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { DatabaseModule } from "../database/database.module";
import { BillingConfigService } from "./billing.config";
import { BillingController } from "./billing.controller";
import { PrismaBillingRepository } from "./billing.repository";
import { BillingService } from "./billing.service";
import { StripeSdkBillingClient } from "./stripe-billing.client";
import {
  BILLING_REPOSITORY,
  STRIPE_BILLING_CLIENT
} from "./billing.interfaces";

@Module({
  imports: [AuthModule, DatabaseModule],
  controllers: [BillingController],
  providers: [
    BillingConfigService,
    PrismaBillingRepository,
    StripeSdkBillingClient,
    {
      provide: BILLING_REPOSITORY,
      useExisting: PrismaBillingRepository
    },
    {
      provide: STRIPE_BILLING_CLIENT,
      useExisting: StripeSdkBillingClient
    },
    BillingService
  ],
  exports: [BillingService]
})
export class BillingModule {}
