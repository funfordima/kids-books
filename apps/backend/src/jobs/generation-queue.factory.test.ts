import { describe, expect, it } from "vitest";
import { createGenerationQueueProducer } from "./generation-queue.factory";
import type { BookGenerationPayload } from "./queue.payloads";

const payload: BookGenerationPayload = {
  kind: "book-generation",
  version: 1,
  operationVersion: "v1",
  userId: "user-1",
  bookId: "book-1",
  correlationId: "corr-1"
};

describe("createGenerationQueueProducer", () => {
  it("has no book queue without REDIS_URL", async () => {
    const producer = createGenerationQueueProducer({});

    expect(producer.canEnqueueBooks).toBe(false);
    await expect(producer.enqueueBook(payload)).rejects.toThrow(
      "Book generation queue is not configured."
    );
    await producer.onApplicationShutdown();
  });

  it("rejects an invalid REDIS_URL", () => {
    expect(() =>
      createGenerationQueueProducer({ REDIS_URL: "http://localhost" })
    ).toThrow("Redis queue configuration is invalid.");
  });

  // Uses the real BullMQ and ioredis clients against a closed port.
  it("fails in time and still shuts down when Redis is unreachable", async () => {
    const producer = createGenerationQueueProducer(
      { REDIS_URL: "redis://127.0.0.1:1" },
      200
    );
    const startedAt = Date.now();

    expect(producer.canEnqueueBooks).toBe(true);
    await expect(producer.enqueueBook(payload)).rejects.toMatchObject({
      code: "QUEUE_REDIS_UNAVAILABLE"
    });
    expect(Date.now() - startedAt).toBeLessThan(2000);
    await producer.onApplicationShutdown();
  }, 10_000);
});
