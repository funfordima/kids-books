import Link from "next/link";
import { StatusPanel } from "./status";

/** Same view for unknown, malformed and other parents' books: no book data. */
export function BookNotFoundNotice() {
  return (
    <StatusPanel
      title="We couldn't find this book"
      action={
        <Link className="button" href="/library">
          Back to library
        </Link>
      }
    >
      <p>It may have been removed, or the link may be wrong.</p>
    </StatusPanel>
  );
}
