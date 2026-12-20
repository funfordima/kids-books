import { ConfigurationError } from "./common/environment";
import { loadWorkerConfig } from "./generation/worker.config";
import {
  startGenerationWorker,
  type GenerationWorkerRuntime
} from "./generation/worker.runtime";

async function bootstrap(): Promise<void> {
  const running: { worker?: GenerationWorkerRuntime } = {};
  let stopping = false;

  const shutdown = (): void => {
    if (stopping) {
      return;
    }

    stopping = true;

    // No job has been taken before startup completes.
    if (!running.worker) {
      process.exit(0);
    }

    running.worker.stop().then(
      () => process.exit(0),
      () => process.exit(1)
    );
  };

  // Registered first: a signal during a slow start must still stop the process.
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);

  running.worker = await startGenerationWorker(loadWorkerConfig());
}

bootstrap().catch((error: unknown) => {
  const reason =
    error instanceof ConfigurationError ? error.message : "Unexpected error.";
  process.stderr.write(`Worker failed to start. ${reason}\n`);
  process.exit(1);
});
