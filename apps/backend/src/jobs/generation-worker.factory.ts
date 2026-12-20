import { UnrecoverableError, Worker, type Job, type WorkerOptions } from "bullmq";
import {
  BOOK_GENERATION_QUEUE,
  PICTURE_GENERATION_QUEUE
} from "./queue.constants";
import { sanitizeQueueError, QueuePipelineError } from "./queue.errors";
import type {
  BookGenerationProcessorPort,
  GenerationProcessorContext,
  GenerationQueueLifecyclePort,
  PictureGenerationProcessorPort
} from "./queue.lifecycle";
import {
  parseBookGenerationPayload,
  parsePictureGenerationPayload,
  type BookGenerationPayload,
  type PictureGenerationPayload
} from "./queue.payloads";

const createProcessorContext = (
  jobId: string,
  payload: BookGenerationPayload | PictureGenerationPayload,
  attempt: number,
  lifecycle: GenerationQueueLifecyclePort
): GenerationProcessorContext => ({
  reportProgress: async ({ stage, percent }) => {
    if (
      percent !== undefined &&
      (!Number.isInteger(percent) || percent < 0 || percent > 100)
    ) {
      throw new QueuePipelineError(
        "QUEUE_PAYLOAD_INVALID",
        "Queue progress percent must be an integer from 0 to 100.",
        false
      );
    }

    await lifecycle.progress({
      jobId,
      payload,
      stage,
      attempt,
      percent
    });
  }
});

const runGenerationJob = async <
  Payload extends BookGenerationPayload | PictureGenerationPayload
>(
  job: Job<Payload>,
  payload: Payload,
  processor: {
    process(input: Payload, context: GenerationProcessorContext): Promise<void>;
  },
  lifecycle: GenerationQueueLifecyclePort
): Promise<void> => {
  const jobId = job.id ?? "";
  const attempt = job.attemptsMade + 1;

  try {
    await lifecycle.active({
      jobId,
      payload,
      attemptsMade: job.attemptsMade
    });
    await processor.process(
      payload,
      createProcessorContext(jobId, payload, attempt, lifecycle)
    );
    await lifecycle.completed({
      jobId,
      payload,
      attemptsMade: attempt
    });
  } catch (error) {
    const sanitized = sanitizeQueueError(error);
    // A failed write here must not replace the job's error; the worker's
    // `failed` event and the stale-book check settle the status later.
    await lifecycle
      .failed({
        jobId,
        payload,
        attemptsMade: attempt,
        error: sanitized,
        final: !sanitized.retryable || attempt >= (job.opts?.attempts ?? 1)
      })
      .catch(() => undefined);

    // BullMQ stores the thrown message and stack in Redis.
    if (!sanitized.retryable) {
      throw new UnrecoverableError(sanitized.message);
    }

    throw sanitized.code === "QUEUE_UNKNOWN"
      ? new Error(sanitized.message)
      : error;
  }
};

export const processBookGenerationJob = (
  job: Job<BookGenerationPayload>,
  processor: BookGenerationProcessorPort,
  lifecycle: GenerationQueueLifecyclePort
): Promise<void> =>
  runGenerationJob(
    job,
    parseBookGenerationPayload(job.data),
    processor,
    lifecycle
  );

export const processPictureGenerationJob = (
  job: Job<PictureGenerationPayload>,
  processor: PictureGenerationProcessorPort,
  lifecycle: GenerationQueueLifecyclePort
): Promise<void> =>
  runGenerationJob(
    job,
    parsePictureGenerationPayload(job.data),
    processor,
    lifecycle
  );

export const createBookGenerationWorker = (
  processor: BookGenerationProcessorPort,
  lifecycle: GenerationQueueLifecyclePort,
  options: WorkerOptions
): Worker<BookGenerationPayload> =>
  new Worker(
    BOOK_GENERATION_QUEUE,
    (job) => processBookGenerationJob(job, processor, lifecycle),
    options
  );

export const createPictureGenerationWorker = (
  processor: PictureGenerationProcessorPort,
  lifecycle: GenerationQueueLifecyclePort,
  options: WorkerOptions
): Worker<PictureGenerationPayload> =>
  new Worker(
    PICTURE_GENERATION_QUEUE,
    (job) => processPictureGenerationJob(job, processor, lifecycle),
    options
  );
