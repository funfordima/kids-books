import { createApp } from "./app.factory";
import { ConfigurationError } from "./common/environment";

async function bootstrap(): Promise<void> {
  const app = await createApp();
  // Closes the queue and database connections on SIGINT/SIGTERM.
  app.enableShutdownHooks();
  await app.listen(process.env.PORT ?? 3001);
}

bootstrap().catch((error: unknown) => {
  const reason =
    error instanceof ConfigurationError ? error.message : "Unexpected error.";
  process.stderr.write(`API failed to start. ${reason}\n`);
  process.exit(1);
});
