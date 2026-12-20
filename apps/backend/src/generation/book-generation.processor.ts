import type { GenerationQueueProducer } from "../jobs/generation-queue.producer";
import type {
  BookGenerationProcessorPort,
  GenerationProcessorContext
} from "../jobs/queue.lifecycle";
import type { BookGenerationPayload } from "../jobs/queue.payloads";
import type { SavedStoryPage } from "./provider.ports";
import {
  enqueuePictureJobs,
  type StoryGenerationService
} from "./story-generation.service";

export interface GeneratingBook {
  /** Stored wizard fields; validated by the story stage. */
  readonly config: unknown;
  readonly hasPages: boolean;
  /** Saved pages whose picture is not ready yet. */
  readonly pendingPages: readonly SavedStoryPage[];
}

export interface GeneratingBookPort {
  /** `null` unless the book is still generating. */
  findGeneratingBook(
    userId: string,
    bookId: string
  ): Promise<GeneratingBook | null>;
}

export class BookGenerationProcessor implements BookGenerationProcessorPort {
  public constructor(
    private readonly books: GeneratingBookPort,
    private readonly stories: Pick<StoryGenerationService, "generate">,
    private readonly queue: GenerationQueueProducer
  ) {}

  public async process(
    payload: BookGenerationPayload,
    context: GenerationProcessorContext
  ): Promise<void> {
    const book = await this.books.findGeneratingBook(
      payload.userId,
      payload.bookId
    );

    // Late or duplicate job: the book is finished, failed or gone.
    if (!book) {
      return;
    }

    await context.reportProgress({ stage: "story", percent: 10 });

    if (book.hasPages) {
      // The story is paid for; only the picture jobs may be missing.
      await enqueuePictureJobs(this.queue, payload, book.pendingPages);
    } else {
      await this.stories.generate({
        ...(book.config as Record<string, unknown>),
        userId: payload.userId,
        bookId: payload.bookId,
        correlationId: payload.correlationId
      });
    }

    await context.reportProgress({ stage: "story", percent: 100 });
  }
}
