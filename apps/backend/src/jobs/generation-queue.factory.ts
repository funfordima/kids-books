import { Queue } from "bullmq";
import { GenerationQueueProducer } from "./generation-queue.producer";
import {
  createProducerQueueOptions,
  loadRedisQueueConfig
} from "./queue.config";
import { BOOK_GENERATION_QUEUE } from "./queue.constants";
import type { BookGenerationPayload } from "./queue.payloads";

/**
 * Builds the API's producer. Without `REDIS_URL` it has no queue and book
 * requests are refused; an invalid URL stops startup.
 */
export const createGenerationQueueProducer = (
  env: NodeJS.ProcessEnv = process.env,
  timeoutMs?: number
): GenerationQueueProducer => {
  if (!env.REDIS_URL?.trim()) {
    return new GenerationQueueProducer();
  }

  const bookQueue = new Queue<BookGenerationPayload>(
    BOOK_GENERATION_QUEUE,
    createProducerQueueOptions(loadRedisQueueConfig(env))
  );
  // Failures surface on the enqueue call; an unhandled `error` event would
  // otherwise be printed for every reconnect attempt.
  bookQueue.on("error", () => undefined);

  return new GenerationQueueProducer(
    bookQueue,
    undefined,
    undefined,
    timeoutMs
  );
};
