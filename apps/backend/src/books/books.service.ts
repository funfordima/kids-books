import { randomUUID } from "node:crypto";
import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  Optional,
  ServiceUnavailableException
} from "@nestjs/common";
import {
  BOOK_MONTHLY_LIMIT_ERROR_CODE,
  bookWizardSchema,
  type BookDetail,
  type BookImageState,
  type BookMonthlyLimitError,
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
import { PdfExportConfigService } from "../pdf-exports/pdf-export.config";
import type { SignedUrlPort } from "../storage/object-storage";
import { toLibraryStatus } from "./book-status";
import {
  BOOK_IMAGE_URLS,
  BOOKS_REPOSITORY,
  type BookDetailRecord,
  type BookRecord,
  type BooksModuleStatus,
  type BooksRepository,
  type CreateQueuedBookResult
} from "./books.interfaces";
import { MONTHLY_BOOK_LIMIT } from "./monthly-limit";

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
    private readonly queue: GenerationQueueProducer,
    @Optional()
    @Inject(BOOK_IMAGE_URLS)
    private readonly imageUrls: SignedUrlPort | null = null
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

    const pages = await Promise.all(
      book.pages.map((page) => this.toPage(page))
    );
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

    let result: CreateQueuedBookResult;

    try {
      result = await this.repository.createQueuedBook({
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

    if (!result.stored) {
      throw this.monthlyLimitReached(result.resetsAt);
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

  private async toPage(
    page: BookDetailRecord["pages"][number]
  ): Promise<BookDetail["pages"][number]> {
    const result = {
      pageNumber: page.pageNumber,
      text: page.textContent,
      imageState: imageStates[page.pictureStatus ?? "PENDING"]
    };

    if (!this.imageUrls || page.pictureStatus !== "READY" || !page.image) {
      return result;
    }

    // Same lifetime as the PDF download URL.
    const ttl = new PdfExportConfigService().getLimits().signedUrlTtlSeconds;

    return {
      ...result,
      imageUrl: await this.imageUrls.createSignedReadUrl(page.image, ttl)
    };
  }

  private toLibraryBook(book: BookRecord, now: Date): LibraryBook {
    return {
      id: book.id,
      title: book.title ?? UNTITLED_BOOK,
      status: toLibraryStatus(book.status, book.job, now)
    };
  }

  private monthlyLimitReached(resetsAt: Date): HttpException {
    const body: BookMonthlyLimitError = {
      statusCode: HttpStatus.TOO_MANY_REQUESTS,
      code: BOOK_MONTHLY_LIMIT_ERROR_CODE,
      message: `The limit of ${MONTHLY_BOOK_LIMIT} books per month is reached.`,
      resetsAt: resetsAt.toISOString()
    };

    return new HttpException(body, HttpStatus.TOO_MANY_REQUESTS);
  }

  private unavailable(): ServiceUnavailableException {
    return new ServiceUnavailableException(
      "Book requests are temporarily unavailable."
    );
  }
}
