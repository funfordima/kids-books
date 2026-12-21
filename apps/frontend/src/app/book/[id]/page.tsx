import { notFound, redirect } from "next/navigation";
import { SubscriptionRequiredNotice } from "../../../components/access-notice";
import { BookReader } from "../../../components/book-reader";
import { getBook, isBookId } from "../../../lib/backend-client";
import { bookPath } from "../../../lib/book-status";
import {
  getSessionRequestInit,
  requireParentSession
} from "../../../lib/auth";

export const dynamic = "force-dynamic";

interface BookPageProps {
  readonly params: Promise<{ id: string }>;
}

export default async function BookPage({ params }: BookPageProps) {
  const { id } = await params;

  // A malformed id never reaches the API, a redirect or a URL.
  if (!isBookId(id)) {
    notFound();
  }

  await requireParentSession(bookPath(id));
  const result = await getBook(id, await getSessionRequestInit());

  if (!result.ok) {
    switch (result.error.code) {
      case "unauthorized":
        redirect(`/login?returnTo=${encodeURIComponent(bookPath(id))}`);
      case "not_found":
        notFound();
      case "forbidden":
        return (
          <main className="page-shell narrow">
            <SubscriptionRequiredNotice title="Subscription needed" />
          </main>
        );
      default:
        return <BookReader bookId={id} initialBook={null} />;
    }
  }

  return <BookReader bookId={id} initialBook={result.data} />;
}
