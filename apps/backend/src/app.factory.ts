import type { INestApplication, NestApplicationOptions } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";
import { parseAppOrigin } from "./common/app-origin";
import { assertRequiredEnvironment } from "./common/environment";
import { createOriginCheck } from "./common/origin-check";

export async function createApp(
  options: NestApplicationOptions = {}
): Promise<INestApplication> {
  assertRequiredEnvironment(process.env);
  const appOrigin = parseAppOrigin(process.env.APP_ORIGIN?.trim() ?? "");
  const app = await NestFactory.create(AppModule, {
    ...options,
    rawBody: true,
    abortOnError: false
  });

  app.enableCors({ origin: appOrigin, credentials: true });
  app.use(createOriginCheck(appOrigin));

  return app;
}
