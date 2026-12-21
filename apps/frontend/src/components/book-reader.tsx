"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { SubscriptionRequiredNotice } from "./access-notice";
import { BookNotFoundNotice } from "./book-not-found";
import { BookStatusBadge } from "./book-status-badge";
import { DownloadPdfButton } from "./download-pdf-button";
import { getBook, type BookDetail } from "../lib/backend-client";
import {
  createBookPoller,
  getStallLimitMs,
  POLL_INTERVAL_MS,
  type BookPoller,
  type PollOutcome
} from "../lib/book-poller";
import {
  bookPath,
  getBookStatusLabel,
  isBookInProgress
} from "../lib/book-status";

interface BookReaderProps {
  readonly bookId: string;
  /** `null` when the server could not reach the API; the reader offers Refresh. */
  readonly initialBook: BookDetail | null;
}

type Blocked = "forbidden" | "not_found" | null;

const sortPages = (pages: BookDetail["pages"]): BookDetail["pages"] =>
  [...pages].sort((a, b) => a.pageNumber - b.pageNumber);

export function BookReader({ bookId, initialBook }: BookReaderProps) {
  const router = useRouter();
  const [book, setBook] = useState<BookDetail | null>(
    initialBook ? { ...initialBook, pages: sortPages(initialBook.pages) } : null
  );
  const [index, setIndex] = useState(0);
  const [blocked, setBlocked] = useState<Blocked>(null);
  const [connectionProblem, setConnectionProblem] = useState(initialBook === null);
  const [stalled, setStalled] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  // Page numbers whose picture could not be loaded from the current response.
  const [brokenPictures, setBrokenPictures] = useState<ReadonlySet<number>>(
    () => new Set()
  );

  const mounted = useRef(false);
  const poller = useRef<BookPoller | null>(null);
  const openedAt = useRef<number | null>(null);
  const stalledRef = useRef(false);
  const lastStatus = useRef(initialBook?.status);
  const pictureRetryUsed = useRef(false);
  const refreshInFlight = useRef(false);
  const hadConnectionProblem = useRef(initialBook === null);
  const pictureElement = useRef<HTMLImageElement | null>(null);

  const announce = useCallback((message: string) => {
    setAnnouncement(message);
  }, []);

  /** One look at the book; never keeps URLs beyond the response it came from. */
  const load = useCallback(async (): Promise<PollOutcome> => {
    const result = await getBook(bookId);

    if (!mounted.current) {
      return "stop";
    }

    if (result.ok) {
      const next = { ...result.data, pages: sortPages(result.data.pages) };
      setBook(next);
      setConnectionProblem(false);

      if (hadConnectionProblem.current) {
        hadConnectionProblem.current = false;
        announce("Connection restored. Showing the latest pages.");
      }
      setBrokenPictures(new Set());

      if (lastStatus.current !== next.status) {
        lastStatus.current = next.status;
        announce(`${getBookStatusLabel(next.status)}.`);
      }

      return isBookInProgress(next.status) ? "continue" : "stop";
    }

    switch (result.error.code) {
      case "unauthorized":
        router.replace(`/login?returnTo=${encodeURIComponent(bookPath(bookId))}`);
        return "stop";
      case "forbidden":
        setBlocked("forbidden");
        return "stop";
      case "not_found":
        setBlocked("not_found");
        return "stop";
      default:
        // Keep the last good content; the next look tries again.
        setConnectionProblem(true);
        hadConnectionProblem.current = true;
        announce("We couldn't check for updates. We'll try again.");
        return "continue";
    }
  }, [announce, bookId, router]);

  const startPolling = useCallback(() => {
    poller.current?.stop();
    const next = createBookPoller({
      intervalMs: POLL_INTERVAL_MS,
      stallMs: getStallLimitMs(),
      startedAt: openedAt.current ?? Date.now(),
      tick: load,
      isHidden: () => document.hidden,
      onStall: () => {
        stalledRef.current = true;
        setStalled(true);
        announce("This book is taking longer than expected.");
      }
    });
    poller.current = next;
    next.start();
  }, [announce, load]);

  useEffect(() => {
    mounted.current = true;
    openedAt.current ??= Date.now();

    if (initialBook && isBookInProgress(initialBook.status)) {
      startPolling();
    }

    const onVisibility = (): void => {
      if (!document.hidden) {
        poller.current?.resume();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      mounted.current = false;
      document.removeEventListener("visibilitychange", onVisibility);
      poller.current?.stop();
      poller.current = null;
    };
    // Polling starts once per page open; later refreshes restart it explicitly.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const refresh = useCallback(async () => {
    if (refreshInFlight.current) {
      return;
    }

    refreshInFlight.current = true;
    setRefreshing(true);
    const outcome = await load();

    refreshInFlight.current = false;
    if (mounted.current) {
      setRefreshing(false);

      if (outcome === "continue" && !stalledRef.current && !poller.current?.isRunning()) {
        startPolling();
      }
    }
  }, [load, startPolling]);

  const handlePictureError = (pageNumber: number): void => {
    setBrokenPictures((current) => new Set(current).add(pageNumber));

    // The signed URL may have expired: ask for fresh ones, once.
    if (!pictureRetryUsed.current) {
      pictureRetryUsed.current = true;
      void refresh();
    }
  };

  // The server-rendered <img> may fail before React attaches onError (an
  // expired link on first load), so check it again once hydrated.
  const shownPageNumber = book?.pages[Math.min(index, Math.max(book.pages.length - 1, 0))]?.pageNumber;
  const shownPictureUrl = book?.pages.find((entry) => entry.pageNumber === shownPageNumber)?.imageUrl;
  useEffect(() => {
    const element = pictureElement.current;

    if (element?.complete && element.naturalWidth === 0 && shownPageNumber !== undefined) {
      handlePictureError(shownPageNumber);
    }
    // Only a new picture link or page needs checking.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownPageNumber, shownPictureUrl]);

  const handlePictureLoad = (): void => {
    pictureRetryUsed.current = false;
  };

  if (blocked === "forbidden") {
    return (
      <main className="page-shell narrow">
        <SubscriptionRequiredNotice title="Subscription needed" />
      </main>
    );
  }

  if (blocked === "not_found") {
    return (
      <main className="page-shell narrow">
        <BookNotFoundNotice />
      </main>
    );
  }

  const pages = book?.pages ?? [];
  const total = Math.max(book?.totalPages ?? 0, pages.length);
  const safeIndex = Math.min(index, Math.max(pages.length - 1, 0));
  const page = pages[safeIndex];
  const inProgress = book ? isBookInProgress(book.status) : false;

  const goTo = (target: number): void => {
    setIndex(target);
    announce(`Page ${target + 1} of ${total}`);
  };

  return (
    <main className="page-shell reader">
      <p className="live-region" role="status" aria-live="polite">
        {announcement}
      </p>

      {book ? (
        <>
          <h1>{book.title}</h1>
          <p className="reader-meta">
            <BookStatusBadge status={book.status} />
            {inProgress && !stalled ? (
              <span>
                {book.pagesReady} of {book.totalPages} pictures ready
              </span>
            ) : null}
          </p>
        </>
      ) : (
        <h1>Your book</h1>
      )}

      {book?.status === "failed" ? (
        <section className="notice notice-error" aria-labelledby="notice-failed">
          <h2 id="notice-failed">We couldn&apos;t finish this book</h2>
          <p>
            {pages.length > 0
              ? "The pages below are all that was made."
              : "No pages were made."}{" "}
            Create a new book to try again.
          </p>
          <Link className="button" href="/create">
            Create a new book
          </Link>
        </section>
      ) : null}

      {stalled ? (
        <section className="notice notice-warning" aria-labelledby="notice-stalled">
          <h2 id="notice-stalled">This book is taking longer than expected</h2>
          <p>We stopped checking for updates. Refresh to look again.</p>
          <div className="button-row">
            <RefreshButton refreshing={refreshing} onRefresh={refresh} />
            <Link className="button secondary" href="/create">
              Create a new book
            </Link>
          </div>
        </section>
      ) : connectionProblem ? (
        <section className="notice notice-warning" aria-labelledby="notice-offline">
          <h2 id="notice-offline">We couldn&apos;t reach your book</h2>
          <p>
            {book
              ? "Showing what we have. We'll keep trying."
              : "Check your connection, then refresh."}
          </p>
          <div className="button-row">
            <RefreshButton refreshing={refreshing} onRefresh={refresh} />
          </div>
        </section>
      ) : null}

      {page ? (
        <article
          key={page.pageNumber}
          className="reader-page"
          aria-labelledby="reader-page-title"
        >
          <h2 id="reader-page-title">Page {page.pageNumber}</h2>
          {page.imageState === "ready" &&
          page.imageUrl &&
          !brokenPictures.has(page.pageNumber) ? (
            // A plain <img>: the signed URL is short-lived and must not be
            // proxied or cached by the Next.js image optimizer.
            // eslint-disable-next-line @next/next/no-img-element
            <img
              ref={pictureElement}
              className="reader-picture"
              src={page.imageUrl}
              alt={`Illustration for page ${page.pageNumber}`}
              onError={() => handlePictureError(page.pageNumber)}
              onLoad={handlePictureLoad}
            />
          ) : (
            <div className="picture-placeholder">
              {brokenPictures.has(page.pageNumber)
                ? "This picture could not be loaded."
                : page.imageState === "failed" || book?.status === "failed"
                  ? "This picture could not be made."
                  : "The picture for this page is on its way."}
            </div>
          )}
          <p className="reader-text">{page.text}</p>
        </article>
      ) : book && book.status !== "failed" ? (
        <p className="muted">Your story is being written. Pages appear here as they are ready.</p>
      ) : null}

      {pages.length > 0 ? (
        <nav className="reader-controls" aria-label="Book pages">
          <button
            type="button"
            className="button secondary"
            onClick={() => goTo(safeIndex - 1)}
            disabled={safeIndex === 0}
          >
            Previous page
          </button>
          <span className="reader-position">
            Page {safeIndex + 1} of {total}
          </span>
          <button
            type="button"
            className="button secondary"
            onClick={() => goTo(safeIndex + 1)}
            disabled={safeIndex >= pages.length - 1}
          >
            Next page
          </button>
        </nav>
      ) : null}

      {book?.status === "completed" ? <DownloadPdfButton bookId={bookId} /> : null}

      <p>
        <Link href="/library">Back to library</Link>
      </p>
    </main>
  );
}

function RefreshButton({
  refreshing,
  onRefresh
}: {
  readonly refreshing: boolean;
  readonly onRefresh: () => void;
}) {
  return (
    <button
      type="button"
      className="button"
      onClick={() => void onRefresh()}
      disabled={refreshing}
      aria-busy={refreshing}
    >
      {refreshing ? "Refreshing..." : "Refresh"}
    </button>
  );
}
