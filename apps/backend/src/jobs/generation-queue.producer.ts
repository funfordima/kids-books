import { Injectable } from "@nestjs/common";
import type { OnApplicationShutdown } from "@nestjs/common";
import type { Queue } from "bullmq";
import { createGenerationJobOptions } from "./queue.config";
import { QUEUE_ENQUEUE_TIMEOUT_MS } from "./queue.constants";
import { QueuePipelineError } from "./queue.errors";
import {
  createBookGenerationJobId,
  createPictureGenerationJobId
} from "./queue.idempotency";
import type { GenerationQueueLifecyclePort } from "./queue.lifecycle";
import {
  parseBookGenerationPayload,
  parsePictureGenerationPayload,
  type BookGenerationPayload,
  type PictureGenerationPayload
} from "./queue.payloads";

export interface EnqueuedGenerationJob {
  id: string;
  queueName: string;
}

const withDeadline = async <T>(
  operation: Promise<T>,
  deadline: number
): Promise<T> => {
  let timer: NodeJS.Timeout | undefined;

  try {
    return await Promise.race([
      operation,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new QueuePipelineError(
                "QUEUE_REDIS_UNAVAILABLE",
                "The generation queue did not respond in time.",
                true
              )
            ),
          Math.max(0, deadline - Date.now())
        );
      })
    ]);
  } finally {
    clearTimeout(timer);
  }
};

@Injectable()
export class GenerationQueueProducer implements OnApplicationShutdown {
  public constructor(
    private readonly bookQueue?: Queue<BookGenerationPayload>,
    private readonly pictureQueue?: Queue<PictureGenerationPayload>,
    private readonly lifecycle?: GenerationQueueLifecyclePort,
    private readonly timeoutMs: number = QUEUE_ENQUEUE_TIMEOUT_MS
  ) {}

  public get canEnqueueBooks(): boolean {
    return this.bookQueue !== undefined;
  }

  public async enqueueBook(
    payload: BookGenerationPayload
  ): Promise<EnqueuedGenerationJob> {
    const validatedPayload = parseBookGenerationPayload(payload);
    const jobId = createBookGenerationJobId(validatedPayload);
    const queue = this.requireBookQueue();
    const job = await this.addWithinDeadline(queue, validatedPayload, jobId);

    await this.lifecycle?.queued({
      jobId,
      payload: validatedPayload,
      attemptsMade: job.attemptsMade
    });

    return { id: jobId, queueName: queue.name };
  }

  public async enqueuePicture(
    payload: PictureGenerationPayload
  ): Promise<EnqueuedGenerationJob> {
    const validatedPayload = parsePictureGenerationPayload(payload);
    const jobId = createPictureGenerationJobId(validatedPayload);
    const queue = this.requirePictureQueue();
    const job = await this.addWithinDeadline(queue, validatedPayload, jobId);

    await this.lifecycle?.queued({
      jobId,
      payload: validatedPayload,
      attemptsMade: job.attemptsMade
    });

    return { id: jobId, queueName: queue.name };
  }

  public async onApplicationShutdown(): Promise<void> {
    // A broken Redis connection must not block or fail application shutdown.
    await Promise.allSettled([
      this.bookQueue?.close(),
      this.pictureQueue?.close()
    ]);
  }

  private async addWithinDeadline<
    Payload extends BookGenerationPayload | PictureGenerationPayload
  >(queue: Queue<Payload>, payload: Payload, jobId: string) {
    const deadline = Date.now() + this.timeoutMs;

    // `add` waits for a first connection indefinitely, so only call it once
    // the connection is ready: a request that gave up never enqueues later.
    await withDeadline(queue.waitUntilReady(), deadline);

    const adding = (queue as unknown as Queue).add(
      payload.kind,
      payload,
      createGenerationJobOptions(jobId)
    );

    try {
      return await withDeadline(adding, deadline);
    } catch (error) {
      // Best effort: discard a job that Redis accepts after the deadline.
      void adding.then((job) => job.remove()).catch(() => undefined);
      throw error;
    }
  }

  private requireBookQueue(): Queue<BookGenerationPayload> {
    if (!this.bookQueue) {
      throw new Error("Book generation queue is not configured.");
    }

    return this.bookQueue;
  }

  private requirePictureQueue(): Queue<PictureGenerationPayload> {
    if (!this.pictureQueue) {
      throw new Error("Picture generation queue is not configured.");
    }

    return this.pictureQueue;
  }
}
