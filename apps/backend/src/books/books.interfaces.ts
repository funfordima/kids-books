import type { BookWizardConfig } from "@kids-books/shared";
import type { BookStatus, PictureStatus } from "../generated/prisma/enums";
import type { BookGenerationPayload } from "../jobs/queue.payloads";
import type { StoredJobState } from "./book-status";

export const BOOKS_REPOSITORY = Symbol("BOOKS_REPOSITORY");
export const BOOK_IMAGE_URLS = Symbol("BOOK_IMAGE_URLS");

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

export type CreateQueuedBookResult =
  | { readonly stored: true }
  /** The monthly limit is reached; nothing was written. */
  | { readonly stored: false; readonly resetsAt: Date };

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
    /** Private object location; never returned to parents as stored. */
    readonly image?: { readonly bucket: string; readonly key: string };
  }[];
}

export interface BooksRepository {
  /** Checks the monthly limit and stores the book in one transaction. */
  createQueuedBook(
    input: CreateQueuedBookInput
  ): Promise<CreateQueuedBookResult>;
  confirmEnqueued(jobId: string, externalJobId: string): Promise<void>;
  markEnqueueFailed(bookId: string, jobId: string): Promise<void>;
  listOwnedBooks(parentId: string): Promise<readonly BookRecord[]>;
  findOwnedBook(
    parentId: string,
    bookId: string
  ): Promise<BookDetailRecord | null>;
}
