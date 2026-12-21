import { NestFactory } from "@nestjs/core";
import { BillingModule } from "./billing/billing.module";
import { BillingService } from "./billing/billing.service";
import { ConfigurationError } from "./common/environment";

// Operator command: npm run billing:backfill -w @kids-books/backend
// Prints counts only, never subscription, customer or personal data.
async function run(): Promise<void> {
  const context = await NestFactory.createApplicationContext(BillingModule, {
    logger: false
  });

  try {
    const result = await context.get(BillingService).backfillMissingPeriodEnds();
    process.stdout.write(`${JSON.stringify(result)}\n`);
    if (result.failed > 0) {
      process.exitCode = 1;
    }
  } finally {
    await context.close();
  }
}

run().catch((error: unknown) => {
  const reason =
    error instanceof ConfigurationError ? error.message : "Unexpected error.";
  process.stderr.write(`Billing backfill failed. ${reason}\n`);
  process.exit(1);
});
