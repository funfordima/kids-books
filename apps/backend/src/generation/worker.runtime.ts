import { Logger } from "@nestjs/common";
import { Queue, type Job, type Worker } from "bullmq";
import { ConfigurationError } from "../common/environment";
import { PrismaService } from "../database/prisma.service";
import { GenerationQueueProducer } from "../jobs/generation-queue.producer";
import {
  createBookGenerationWorker,
  createPictureGenerationWorker
} from "../jobs/generation-worker.factory";
import {
  createProducerQueueOptions,
  createWorkerOptions
} from "../jobs/queue.config";
import {
  BOOK_GENERATION_QUEUE,
  DEFAULT_BOOK_WORKER_CONCURRENCY,
  DEFAULT_PICTURE_WORKER_CONCURRENCY,
  PICTURE_GENERATION_QUEUE
} from "../jobs/queue.constants";
import type { GenerationQueueLifecyclePort } from "../jobs/queue.lifecycle";
import {
  generationJobPayloadSchema,
  type BookGenerationPayload,
  type PictureGenerationPayload
} from "../jobs/queue.payloads";
import { S3ObjectStorage } from "../storage/object-storage";
import { BookGenerationProcessor } from "./book-generation.processor";
import { PersistingGenerationQueueLifecycle } from "./generation.lifecycle";
import { PrismaGenerationRepository } from "./generation.repository";
import { PictureGenerationProcessor } from "./picture-generation.processor";
import { reconcileQueuedBooks } from "./queue-reconciliation";
import { StoryGenerationService } from "./story-generation.service";
import type { WorkerConfig } from "./worker.config";

const STARTUP_TIMEOUT_MS = 10_000;
const STALE_CHECK_INTERVAL_MS = 60_000;
const QUEUED_CHECK_INTERVAL_MS = 30_000;
export const STALE_BOOK_MS = 30 * 60_000;

// Log fixed messages and identifiers only: errors can quote the story config.
const logger = new Logger("GenerationWorker");

const within = async <T>(operation: Promise<T>, ms: number): Promise<T> => {
  let timer: NodeJS.Timeout | undefined;

  try {
    return await Promise.race([
      operation,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("Timed out.")), ms);
      })
    ]);
  } finally {
    clearTimeout(timer);
  }
};

const reachable = async (
  operation: Promise<unknown>,
  failure: string
): Promise<void> => {
  try {
    await within(operation, STARTUP_TIMEOUT_MS);
  } catch {
    throw new ConfigurationError(failure);
  }
};

/**
 * BullMQ can fail a stalled job without running the processor, so terminal
 * failures are also settled from the worker's own event.
 */
export const settleFailedJob = async (
  job: Pick<Job, "id" | "data" | "attemptsMade" | "finishedOn"> | undefined,
  lifecycle: GenerationQueueLifecyclePort
): Promise<void> => {
  const payload = generationJobPayloadSchema.safeParse(job?.data);

  // `finishedOn` is unset while the queue will still retry the job.
  if (!job?.finishedOn || !payload.success) {
    return;
  }

  await lifecycle.failed({
    jobId: job.id ?? "",
    payload: payload.data,
    attemptsMade: job.attemptsMade,
    final: true,
    error: {
      code: "QUEUE_UNKNOWN",
      message: "Generation work failed.",
      retryable: false
    }
  });
};

export interface GenerationWorkerRuntime {
  /** Resolves `false` if active jobs did not finish in time. */
  stop(): Promise<boolean>;
}

export const startGenerationWorker = async (
  config: WorkerConfig
): Promise<GenerationWorkerRuntime> => {
  const prisma = new PrismaService(config.databaseUrl);
  const storage = new S3ObjectStorage(config.storage);
  const pictureQueue = new Queue<PictureGenerationPayload>(
    PICTURE_GENERATION_QUEUE,
    createProducerQueueOptions(config.redis)
  );
  pictureQueue.on("error", () => undefined);
  const bookQueue = new Queue<BookGenerationPayload>(
    BOOK_GENERATION_QUEUE,
    createProducerQueueOptions(config.redis)
  );
  bookQueue.on("error", () => undefined);

  await reachable(
    prisma.$queryRaw`SELECT 1`,
    "DATABASE_URL: the database is not reachable."
  );
  await reachable(
    storage.assertBucketAccess(),
    "S3_BUCKET: the bucket is not reachable with the S3 settings."
  );
  await reachable(
    Promise.all([pictureQueue.waitUntilReady(), bookQueue.waitUntilReady()]),
    "REDIS_URL: Redis is not reachable."
  );

  const repository = new PrismaGenerationRepository(prisma);
  const lifecycle = new PersistingGenerationQueueLifecycle(repository);
  const producer = new GenerationQueueProducer(bookQueue, pictureQueue);
  const { moderation, stories, images } = config.providers;
  const workers: Worker[] = [
    createBookGenerationWorker(
      new BookGenerationProcessor(
        repository,
        new StoryGenerationService(stories, moderation, repository, producer),
        producer
      ),
      lifecycle,
      createWorkerOptions(config.redis, DEFAULT_BOOK_WORKER_CONCURRENCY)
    ),
    createPictureGenerationWorker(
      new PictureGenerationProcessor(
        repository,
        moderation,
        images,
        storage,
        repository
      ),
      lifecycle,
      createWorkerOptions(config.redis, DEFAULT_PICTURE_WORKER_CONCURRENCY)
    )
  ];

  for (const worker of workers) {
    // Unhandled `error` events would print raw errors on every reconnect.
    worker.on("error", () => logger.error("Queue worker connection error."));
    worker.on("failed", (job) => {
      logger.warn(`Job ${job?.id ?? "unknown"} attempt failed.`);
      void settleFailedJob(job, lifecycle).catch(() =>
        logger.error(`Job ${job?.id ?? "unknown"} status was not saved.`)
      );
    });
  }

  const checkStaleBooks = (): void => {
    void repository
      .failStaleBooks(new Date(Date.now() - STALE_BOOK_MS))
      .then((count) => {
        if (count > 0) {
          logger.warn(`Failed ${count} books with no progress.`);
        }
      })
      .catch(() => logger.error("The stale book check failed."));
  };
  let reconciling = false;
  // Also at startup, so books stranded before a restart are settled.
  const checkQueuedBooks = (): void => {
    if (reconciling) {
      return;
    }

    reconciling = true;
    void reconcileQueuedBooks(repository, bookQueue)
      .then((count) => {
        if (count > 0) {
          logger.warn(`Failed ${count} queued books whose job is gone.`);
        }
      })
      .catch(() => logger.error("The queued book check failed."))
      .finally(() => {
        reconciling = false;
      });
  };
  checkStaleBooks();
  checkQueuedBooks();
  const staleTimer = setInterval(checkStaleBooks, STALE_CHECK_INTERVAL_MS);
  const queuedTimer = setInterval(checkQueuedBooks, QUEUED_CHECK_INTERVAL_MS);

  await Promise.all(workers.map((worker) => worker.waitUntilReady()));
  logger.log("Book and picture workers are consuming jobs.");

  return {
    async stop() {
      clearInterval(staleTimer);
      clearInterval(queuedTimer);

      try {
        await within(
          Promise.all(workers.map((worker) => worker.close())),
          config.shutdownTimeoutMs
        );
      } catch {
        // Leave connections open: closing them would turn running jobs into
        // failures. Exiting lets the queue hand them to another worker.
        logger.warn("Active jobs did not finish; they will be redelivered.");
        return false;
      }

      await producer.onApplicationShutdown();
      await prisma.$disconnect();
      storage.close();
      return true;
    }
  };
};
