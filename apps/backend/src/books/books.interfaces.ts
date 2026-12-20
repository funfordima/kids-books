import type { BookWizardConfig } from "@kids-books/shared";
import type { BookStatus, PictureStatus } from "../generated/prisma/enums";
import type { BookGenerationPayload } from "../jobs/queue.payloads";
import type { StoredJobState } from "./book-status";

export const BOOKS_REPOSITORY = Symbol("BOOKS_REPOSITORY");

export interface BooksModuleStatus {
  resource: "books";
  persistence: "postgresql";
  lifecycle: readonly ("draft" | "generating" | "ready" | "failed" | "archived")[];
  ownership: "guardian";
}

export interface CreateQueuedBookInput {
  readonly bookId: string;
  readonly jobId: string;
  readonly parentId: string;
  /** Personal data: stored for the worker, never logged or queued. */
  readonly config: BookWizardConfig;
  readonly payload: BookGenerationPayload;
}

export interface BookRecord {
  readonly id: string;
  readonly title: string | null;
  readonly status: BookStatus;
  readonly job: StoredJobState | undefined;
}

export interface BookDetailRecord extends BookRecord {
  readonly config: unknown;
  readonly pages: readonly {
    readonly pageNumber: number;
    readonly textContent: string;
    readonly pictureStatus: PictureStatus | undefined;
  }[];
}

export interface BooksRepository {
  createQueuedBook(input: CreateQueuedBookInput): Promise<void>;
  confirmEnqueued(jobId: string, externalJobId: string): Promise<void>;
  markEnqueueFailed(bookId: string, jobId: string): Promise<void>;
  listOwnedBooks(parentId: string): Promise<readonly BookRecord[]>;
  findOwnedBook(
    parentId: string,
    bookId: string
  ): Promise<BookDetailRecord | null>;
}
