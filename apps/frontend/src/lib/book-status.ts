import type { LibraryBookStatus } from "@kids-books/shared";

/** One status text map, shared by the library and the reader. */
export const BOOK_STATUS_LABELS: Record<LibraryBookStatus, string> = {
  queued: "Waiting to start",
  generating: "Being written",
  completed: "Ready",
  failed: "Could not be created"
};

export const getBookStatusLabel = (status: LibraryBookStatus): string =>
  BOOK_STATUS_LABELS[status];

/** A book that may still change; the reader keeps looking at it. */
export const isBookInProgress = (status: LibraryBookStatus): boolean =>
  status === "queued" || status === "generating";

export const bookPath = (bookId: string): string => `/book/${bookId}`;
