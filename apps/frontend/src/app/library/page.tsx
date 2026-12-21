import Link from "next/link";
import { redirect } from "next/navigation";
import { SubscriptionRequiredNotice } from "../../components/access-notice";
import { BookStatusBadge } from "../../components/book-status-badge";
import { StatusPanel } from "../../components/status";
import { getLibrary } from "../../lib/backend-client";
import { bookPath } from "../../lib/book-status";
import {
  getSessionRequestInit,
  requireParentSession
} from "../../lib/auth";

export const dynamic = "force-dynamic";

export default async function LibraryPage() {
  await requireParentSession("/library");
  const library = await getLibrary(await getSessionRequestInit());

  if (!library.ok && library.error.code === "unauthorized") {
    redirect(`/login?returnTo=${encodeURIComponent("/library")}`);
  }

  return (
    <main className="page-shell">
      <h1>Library</h1>
      {!library.ok ? (
        library.error.code === "forbidden" ? (
          <SubscriptionRequiredNotice title="Subscription needed" />
        ) : (
          <StatusPanel title="Library is unavailable">
            <p>We couldn&apos;t load your books. Try again in a moment.</p>
          </StatusPanel>
        )
      ) : library.data.length === 0 ? (
        <StatusPanel
          title="No books yet"
          action={
            <Link className="button" href="/create">
              Create a book
            </Link>
          }
        >
          <p>Your finished books will appear here. Create your first book to start.</p>
        </StatusPanel>
      ) : (
        <ul className="book-list" aria-label="Your books">
          {library.data.map((book) => (
            <li key={book.id}>
              <article className="book-card">
                <h2>{book.title}</h2>
                <p>
                  <BookStatusBadge status={book.status} />
                </p>
                <Link
                  className="button secondary"
                  href={bookPath(book.id)}
                  aria-label={`Open book: ${book.title}`}
                >
                  Open book
                </Link>
              </article>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
