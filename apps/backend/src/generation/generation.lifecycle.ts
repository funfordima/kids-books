import { sanitizeJobErrorCode } from "../jobs/job-error-code";
import type {
  GenerationQueueLifecyclePort,
  QueueFailureEvent,
  QueueTerminalEvent
} from "../jobs/queue.lifecycle";
import type { PrismaGenerationRepository } from "./generation.repository";

export type GenerationStatusStore = Pick<
  PrismaGenerationRepository,
  "startBookJob" | "completeBookJob" | "failBook"
>;

/** Persists job and book status from queue events. */
export class PersistingGenerationQueueLifecycle implements GenerationQueueLifecyclePort {
  public constructor(private readonly store: GenerationStatusStore) {}

  public queued(): Promise<void> {
    return Promise.resolve();
  }

  public async active(event: QueueTerminalEvent): Promise<void> {
    if (event.payload.kind === "book-generation") {
      await this.store.startBookJob({
        userId: event.payload.userId,
        bookId: event.payload.bookId,
        externalJobId: event.jobId,
        attempt: event.attemptsMade + 1
      });
    }
  }

  public progress(): Promise<void> {
    return Promise.resolve();
  }

  public async completed(event: QueueTerminalEvent): Promise<void> {
    if (event.payload.kind === "book-generation") {
      await this.store.completeBookJob(event.payload.bookId);
    }
  }

  public async failed(event: QueueFailureEvent): Promise<void> {
    if (!event.final) {
      return;
    }

    await this.store.failBook({
      bookId: event.payload.bookId,
      errorCode: sanitizeJobErrorCode(event.error.code) ?? "GENERATION_FAILED",
      pictureId:
        event.payload.kind === "picture-generation"
          ? event.payload.pictureId
          : undefined
    });
  }
}
