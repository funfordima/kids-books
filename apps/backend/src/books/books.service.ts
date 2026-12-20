import { randomUUID } from "node:crypto";
import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException
} from "@nestjs/common";
import {
  bookWizardSchema,
  type BookDetail,
  type BookImageState,
  type BookWizardConfig,
  type LibraryBook,
  type SubmittedBook
} from "@kids-books/shared";
import type { AuthenticatedParentContext } from "../auth/authenticated-parent";
import { createResourceNotFoundError } from "../common/not-found";
import { isUuid } from "../common/validation";
import type { PictureStatus } from "../generated/prisma/enums";
import { GenerationQueueProducer } from "../jobs/generation-queue.producer";
import { GENERATION_QUEUE_VERSION } from "../jobs/queue.constants";
import { toLibraryStatus } from "./book-status";
import {
  BOOKS_REPOSITORY,
  type BookRecord,
  type BooksModuleStatus,
  type BooksRepository
} from "./books.interfaces";

const UNTITLED_BOOK = "Untitled book";

const imageStates: Record<PictureStatus, BookImageState> = {
  PENDING: "pending",
  GENERATING: "generating",
  READY: "ready",
  FAILED: "failed"
};

@Injectable()
export class BooksService {
  // Log fixed messages and identifiers only: errors here can quote the config,
  // which holds child and character names.
  private readonly logger = new Logger(BooksService.name);

  public constructor(
    @Inject(BOOKS_REPOSITORY) private readonly repository: BooksRepository,
    @Inject(GenerationQueueProducer)
    private readonly queue: GenerationQueueProducer
  ) {}

  public getStatus(): BooksModuleStatus {
    return {
      resource: "books",
      persistence: "postgresql",
      lifecycle: ["draft", "generating", "ready", "failed", "archived"],
      ownership: "guardian"
    };
  }

  public async listBooks(
    parent: AuthenticatedParentContext
  ): Promise<LibraryBook[]> {
    const books = await this.repository.listOwnedBooks(parent.parentId);
    const now = new Date();

    return books.map((book) => this.toLibraryBook(book, now));
  }

  public async getBook(
    parent: AuthenticatedParentContext,
    bookId: string
  ): Promise<BookDetail> {
    const book = isUuid(bookId)
      ? await this.repository.findOwnedBook(parent.parentId, bookId)
      : null;

    if (!book) {
      throw createResourceNotFoundError();
    }

    const pages = book.pages.map((page) => ({
      pageNumber: page.pageNumber,
      text: page.textContent,
      imageState: imageStates[page.pictureStatus ?? "PENDING"]
    }));
    const config = bookWizardSchema.safeParse(book.config);

    return {
      ...this.toLibraryBook(book, new Date()),
      pagesReady: pages.filter((page) => page.imageState === "ready").length,
      totalPages: config.success ? config.data.pageCount : pages.length,
      pages
    };
  }

  public async createBook(
    parent: AuthenticatedParentContext,
    request: unknown
  ): Promise<SubmittedBook> {
    const config = this.validateCreateBookRequest(request);

    if (!this.queue.canEnqueueBooks) {
      throw this.unavailable();
    }

    const bookId = randomUUID();
    const jobId = randomUUID();
    const payload = {
      kind: "book-generation",
      version: GENERATION_QUEUE_VERSION,
      operationVersion: "v1",
      userId: parent.parentId,
      bookId,
      correlationId: randomUUID()
    } as const;

    try {
      await this.repository.createQueuedBook({
        bookId,
        jobId,
        parentId: parent.parentId,
        config,
        payload
      });
    } catch {
      this.logger.error(`Book ${bookId} could not be stored.`);
      throw this.unavailable();
    }

    let externalJobId: string;

    try {
      externalJobId = (await this.queue.enqueueBook(payload)).id;
    } catch {
      this.logger.error(`Book ${bookId} could not be queued.`);
      // If this also fails, the unconfirmed job reads as failed after a grace
      // period (see book-status.ts).
      await this.repository
        .markEnqueueFailed(bookId, jobId)
        .catch(() =>
          this.logger.error(`Book ${bookId} could not be marked as failed.`)
        );
      throw this.unavailable();
    }

    // The job is queued, so the request succeeded even if this write fails.
    await this.repository
      .confirmEnqueued(jobId, externalJobId)
      .catch(() =>
        this.logger.error(`Book ${bookId} queue job could not be confirmed.`)
      );

    return { bookId, status: "queued" };
  }

  public validateCreateBookRequest(request: unknown): BookWizardConfig {
    const parsed = bookWizardSchema.safeParse(request);

    if (!parsed.success) {
      throw new BadRequestException("Invalid book creation request.");
    }

    return parsed.data;
  }

  private toLibraryBook(book: BookRecord, now: Date): LibraryBook {
    return {
      id: book.id,
      title: book.title ?? UNTITLED_BOOK,
      status: toLibraryStatus(book.status, book.job, now)
    };
  }

  private unavailable(): ServiceUnavailableException {
    return new ServiceUnavailableException(
      "Book requests are temporarily unavailable."
    );
  }
}
