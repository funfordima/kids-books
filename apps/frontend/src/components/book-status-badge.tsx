import type { LibraryBookStatus } from "@kids-books/shared";
import { getBookStatusLabel } from "../lib/book-status";

/** The label is text, so the status never depends on colour alone. */
export function BookStatusBadge({
  status
}: {
  readonly status: LibraryBookStatus;
}) {
  return (
    <span className={`status-badge status-badge-${status}`}>
      {getBookStatusLabel(status)}
    </span>
  );
}
