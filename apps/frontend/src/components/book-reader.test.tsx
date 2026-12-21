// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BookDetail, ClientResult } from "../lib/backend-client";
import { DEFAULT_STALL_LIMIT_MS } from "../lib/book-poller";
import { seriousViolations as runAxe } from "../test-utils/axe";
import { BookReader } from "./book-reader";

const router = vi.hoisted(() => ({ replace: vi.fn() }));
const getBook = vi.hoisted(() => vi.fn());

vi.mock("./download-pdf-button", () => ({
  DownloadPdfButton: () => <button type="button">Download PDF</button>
}));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("../lib/backend-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/backend-client")>()),
  getBook
}));

const BOOK_ID = "3f2b8c1e-5a7d-4e29-9c4f-0a1b2c3d4e5f";

type PageInput = Partial<BookDetail["pages"][number]> & { pageNumber: number };

const page = (input: PageInput): BookDetail["pages"][number] => ({
  text: `Story text ${input.pageNumber}`,
  imageState: "ready",
  imageUrl: `https://files.test/p${input.pageNumber}.png?sig=a`,
  ...input
});

const book = (overrides: Partial<BookDetail> = {}): BookDetail => ({
  id: BOOK_ID,
  title: "The Brave Fox",
  status: "completed",
  pagesReady: 3,
  totalPages: 3,
  pages: [page({ pageNumber: 1 }), page({ pageNumber: 2 }), page({ pageNumber: 3 })],
  ...overrides
});

const ok = (data: BookDetail): ClientResult<BookDetail> => ({ ok: true, data });
const fail = (code: string): ClientResult<BookDetail> => ({
  ok: false,
  error: { code, message: "x" } as never
});

const tick = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

/** axe uses real timers, so fake timers are switched off first: run it last. */
const seriousViolations = (container: Element) => {
  vi.useRealTimers();
  return runAxe(container);
};

const position = () => document.querySelector(".reader-position")?.textContent;

const setHidden = (hidden: boolean) => {
  Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
  document.dispatchEvent(new Event("visibilitychange"));
};

describe("BookReader", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    getBook.mockReset();
    getBook.mockResolvedValue(fail("unavailable"));
    router.replace.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    setHidden(false);
  });

  describe("completed book", () => {
    it("shows pages in order with position, controls and alt text", async () => {
      const unordered = book({
        pages: [page({ pageNumber: 3 }), page({ pageNumber: 1 }), page({ pageNumber: 2 })]
      });
      const { container } = render(<BookReader bookId={BOOK_ID} initialBook={unordered} />);

      expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("The Brave Fox");
      expect(position()).toBe("Page 1 of 3");
      expect(screen.getByText("Story text 1")).toBeTruthy();
      expect(screen.getByRole("img").getAttribute("alt")).toBe("Illustration for page 1");
      expect(
        (screen.getByRole("button", { name: "Previous page" }) as HTMLButtonElement).disabled
      ).toBe(true);

      fireEvent.click(screen.getByRole("button", { name: "Next page" }));
      expect(position()).toBe("Page 2 of 3");
      expect(screen.getByText("Story text 2")).toBeTruthy();
      expect(screen.getByRole("status").textContent).toBe("Page 2 of 3");

      fireEvent.click(screen.getByRole("button", { name: "Next page" }));
      expect(screen.getByText("Story text 3")).toBeTruthy();
      expect(
        (screen.getByRole("button", { name: "Next page" }) as HTMLButtonElement).disabled
      ).toBe(true);

      fireEvent.click(screen.getByRole("button", { name: "Previous page" }));
      expect(screen.getByText("Story text 2")).toBeTruthy();
      expect(await seriousViolations(container)).toEqual([]);
    });

    it("offers Download PDF only for a completed book", () => {
      const { rerender } = render(<BookReader bookId={BOOK_ID} initialBook={book()} />);
      expect(screen.getByRole("button", { name: "Download PDF" })).toBeTruthy();

      for (const status of ["queued", "generating", "failed"] as const) {
        rerender(<BookReader key={status} bookId={BOOK_ID} initialBook={book({ status })} />);
        expect(screen.queryByRole("button", { name: "Download PDF" })).toBeNull();
      }
    });

    it("does not poll a completed book", async () => {
      render(<BookReader bookId={BOOK_ID} initialBook={book()} />);

      await tick(60_000);

      expect(getBook).not.toHaveBeenCalled();
    });

    it("shows a labelled placeholder when a picture is not ready", async () => {
      const pending = book({
        pages: [
          page({ pageNumber: 1, imageState: "pending", imageUrl: undefined }),
          page({ pageNumber: 2, imageState: "failed", imageUrl: undefined })
        ],
        totalPages: 2
      });
      const { container } = render(<BookReader bookId={BOOK_ID} initialBook={pending} />);

      expect(screen.queryByRole("img")).toBeNull();
      expect(screen.getByText("The picture for this page is on its way.")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Next page" }));
      expect(screen.getByText("This picture could not be made.")).toBeTruthy();
      expect(await seriousViolations(container)).toEqual([]);
    });

    it("is described without any child name in the alt text", () => {
      render(<BookReader bookId={BOOK_ID} initialBook={book()} />);

      expect(screen.getByRole("img").getAttribute("alt")).toBe("Illustration for page 1");
    });
  });

  describe("progressive loading", () => {
    const generating = (ready: number, status: BookDetail["status"] = "generating") =>
      book({
        status,
        pagesReady: ready,
        totalPages: 3,
        pages: [1, 2, 3].map((pageNumber) =>
          pageNumber <= ready
            ? page({ pageNumber })
            : page({ pageNumber, imageState: "generating", imageUrl: undefined })
        )
      });

    it("re-fetches about every 3 seconds, shows new pictures and stops when completed", async () => {
      getBook
        .mockResolvedValueOnce(ok(generating(2)))
        .mockResolvedValueOnce(ok(generating(3, "completed")));
      const { container } = render(
        <BookReader bookId={BOOK_ID} initialBook={generating(1)} />
      );

      expect(screen.getByText("1 of 3 pictures ready")).toBeTruthy();
      expect(getBook).not.toHaveBeenCalled();

      await tick(3_000);
      expect(getBook).toHaveBeenCalledTimes(1);
      expect(screen.getByText("2 of 3 pictures ready")).toBeTruthy();

      await tick(3_000);
      expect(getBook).toHaveBeenCalledTimes(2);
      expect(screen.getByText("Ready")).toBeTruthy();
      expect(screen.queryByText(/pictures ready/u)).toBeNull();
      expect(screen.getByRole("status").textContent).toBe("Ready.");

      await tick(30_000);
      expect(getBook).toHaveBeenCalledTimes(2);
      expect(await seriousViolations(container)).toEqual([]);
    });

    it("keeps the reader's page while new pages arrive", async () => {
      const early = book({
        status: "generating",
        pagesReady: 1,
        totalPages: 3,
        pages: [page({ pageNumber: 1 }), page({ pageNumber: 2, imageState: "pending", imageUrl: undefined })]
      });
      getBook.mockResolvedValue(ok(generating(2)));
      render(<BookReader bookId={BOOK_ID} initialBook={early} />);

      fireEvent.click(screen.getByRole("button", { name: "Next page" }));
      expect(position()).toBe("Page 2 of 3");
      expect(
        (screen.getByRole("button", { name: "Next page" }) as HTMLButtonElement).disabled
      ).toBe(true);

      await tick(3_000);

      expect(position()).toBe("Page 2 of 3");
      expect(
        (screen.getByRole("button", { name: "Next page" }) as HTMLButtonElement).disabled
      ).toBe(false);
      expect(screen.getByRole("img").getAttribute("alt")).toBe("Illustration for page 2");
    });

    it("explains a queued book that has no pages yet", async () => {
      const queued = book({ status: "queued", pagesReady: 0, totalPages: 0, pages: [] });
      const { container } = render(<BookReader bookId={BOOK_ID} initialBook={queued} />);

      expect(screen.getByText("Waiting to start")).toBeTruthy();
      expect(screen.getByText(/Your story is being written/u)).toBeTruthy();
      expect(screen.queryByRole("navigation", { name: "Book pages" })).toBeNull();
      expect(await seriousViolations(container)).toEqual([]);
    });

    it("pauses while the tab is hidden and looks at once when it is visible", async () => {
      getBook.mockResolvedValue(ok(generating(2)));
      render(<BookReader bookId={BOOK_ID} initialBook={generating(1)} />);

      setHidden(true);
      await tick(30_000);
      expect(getBook).not.toHaveBeenCalled();

      setHidden(false);
      await tick(0);
      expect(getBook).toHaveBeenCalledTimes(1);
    });

    it("keeps the last good content and retries after a transient failure", async () => {
      getBook
        .mockResolvedValueOnce(fail("unavailable"))
        .mockResolvedValueOnce(ok(generating(2)));
      const { container } = render(
        <BookReader bookId={BOOK_ID} initialBook={generating(1)} />
      );

      await tick(3_000);
      expect(screen.getByText("Story text 1")).toBeTruthy();
      expect(screen.getByRole("heading", { name: "We couldn't reach your book" })).toBeTruthy();

      await tick(3_000);
      expect(screen.getByText("2 of 3 pictures ready")).toBeTruthy();
      expect(screen.queryByText("We couldn't reach your book")).toBeNull();
      expect(screen.getByRole("status").textContent).toBe(
        "Connection restored. Showing the latest pages."
      );
      expect(await seriousViolations(container)).toEqual([]);
    });

    it("stops polling when the reader is closed", async () => {
      getBook.mockResolvedValue(ok(generating(2)));
      const { unmount } = render(
        <BookReader bookId={BOOK_ID} initialBook={generating(1)} />
      );

      unmount();
      await tick(30_000);

      expect(getBook).not.toHaveBeenCalled();
    });

    it("ignores a response that arrives after the reader was closed", async () => {
      let release: ((value: ClientResult<BookDetail>) => void) | undefined;
      getBook.mockImplementation(
        () => new Promise((resolve) => { release = resolve; })
      );
      const { unmount } = render(
        <BookReader bookId={BOOK_ID} initialBook={generating(1)} />
      );

      await tick(3_000);
      unmount();
      await act(async () => {
        release?.(ok(generating(2)));
        await Promise.resolve();
      });
      await tick(30_000);

      expect(getBook).toHaveBeenCalledTimes(1);
    });

    it.each([
      ["not_found", "We couldn't find this book", "/library"],
      ["forbidden", "Subscription needed", "/pricing"]
    ])("stops and shows a safe view on %s", async (code, heading, href) => {
      getBook.mockResolvedValueOnce(fail(code));
      const { container } = render(
        <BookReader bookId={BOOK_ID} initialBook={generating(1)} />
      );

      await tick(3_000);

      expect(screen.getByRole("heading", { name: heading })).toBeTruthy();
      expect(screen.queryByText("The Brave Fox")).toBeNull();
      expect(screen.queryByText("Story text 1")).toBeNull();
      expect(
        screen.getAllByRole("link").some((link) => link.getAttribute("href") === href)
      ).toBe(true);
      await tick(30_000);
      expect(getBook).toHaveBeenCalledTimes(1);
      expect(await seriousViolations(container)).toEqual([]);
    });

    it("returns to sign-in with the book as return path on 401", async () => {
      getBook.mockResolvedValueOnce(fail("unauthorized"));
      render(<BookReader bookId={BOOK_ID} initialBook={generating(1)} />);

      await tick(3_000);
      await tick(30_000);

      expect(router.replace).toHaveBeenCalledWith(`/login?returnTo=%2Fbook%2F${BOOK_ID}`);
      expect(getBook).toHaveBeenCalledTimes(1);
    });

    it("stops after 10 minutes, offers Refresh and never fabricates pages", async () => {
      getBook.mockResolvedValue(ok(generating(1)));
      const { container } = render(
        <BookReader bookId={BOOK_ID} initialBook={generating(1)} />
      );

      await tick(DEFAULT_STALL_LIMIT_MS + 3_000);

      expect(
        screen.getByRole("heading", { name: "This book is taking longer than expected" })
      ).toBeTruthy();
      expect(screen.getByRole("link", { name: "Create a new book" }).getAttribute("href")).toBe(
        "/create"
      );
      expect(screen.queryByText(/pictures ready/u)).toBeNull();
      expect(screen.queryByRole("button", { name: /regenerate|retry/iu })).toBeNull();
      const looks = getBook.mock.calls.length;
      await tick(60_000);
      expect(getBook).toHaveBeenCalledTimes(looks);

      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
        await Promise.resolve();
      });
      expect(getBook).toHaveBeenCalledTimes(looks + 1);
      await tick(60_000);
      expect(getBook).toHaveBeenCalledTimes(looks + 1);
      expect(await seriousViolations(container)).toEqual([]);
    });
  });

  describe("failed book", () => {
    const failed = book({
      status: "failed",
      pagesReady: 1,
      totalPages: 3,
      pages: [
        page({ pageNumber: 1 }),
        page({ pageNumber: 2, imageState: "pending", imageUrl: undefined })
      ]
    });

    it("shows existing pages under a notice with a next step and no retry", async () => {
      const { container } = render(<BookReader bookId={BOOK_ID} initialBook={failed} />);

      expect(screen.getByText("Could not be created")).toBeTruthy();
      expect(screen.getByRole("heading", { name: "We couldn't finish this book" })).toBeTruthy();
      expect(screen.getByText("Story text 1")).toBeTruthy();
      expect(screen.getByRole("link", { name: "Create a new book" }).getAttribute("href")).toBe(
        "/create"
      );
      expect(screen.queryByRole("button", { name: /retry|regenerate|refresh/iu })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Next page" }));
      expect(screen.getByText("This picture could not be made.")).toBeTruthy();

      await tick(60_000);
      expect(getBook).not.toHaveBeenCalled();
      expect(await seriousViolations(container)).toEqual([]);
    });

    it("says so when no pages were made", () => {
      render(
        <BookReader
          bookId={BOOK_ID}
          initialBook={book({ status: "failed", pagesReady: 0, totalPages: 0, pages: [] })}
        />
      );

      expect(screen.getByText(/No pages were made/u)).toBeTruthy();
      expect(screen.queryByRole("navigation", { name: "Book pages" })).toBeNull();
    });
  });

  describe("unreachable backend on first load", () => {
    it("offers Refresh, then shows the book and polls when it is still being made", async () => {
      getBook.mockResolvedValueOnce(
        ok(book({ status: "generating", pagesReady: 1, totalPages: 3, pages: [page({ pageNumber: 1 })] }))
      );
      render(<BookReader bookId={BOOK_ID} initialBook={null} />);

      expect(screen.getByRole("heading", { name: "We couldn't reach your book" })).toBeTruthy();

      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
        await Promise.resolve();
      });

      expect(screen.getByText("Story text 1")).toBeTruthy();
      getBook.mockResolvedValue(ok(book()));
      await tick(3_000);
      expect(screen.getByText("Ready")).toBeTruthy();
    });

    it("has no serious accessibility violations", async () => {
      const { container } = render(<BookReader bookId={BOOK_ID} initialBook={null} />);

      expect(await seriousViolations(container)).toEqual([]);
    });

    it("ignores a second Refresh click while one is running", async () => {
      let release: ((value: ClientResult<BookDetail>) => void) | undefined;
      getBook.mockImplementation(
        () => new Promise((resolve) => { release = resolve; })
      );
      render(<BookReader bookId={BOOK_ID} initialBook={null} />);

      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
        await Promise.resolve();
      });
      expect(
        (screen.getByRole("button", { name: "Refreshing..." }) as HTMLButtonElement).disabled
      ).toBe(true);
      await act(async () => {
        release?.(ok(book()));
        await Promise.resolve();
      });

      expect(getBook).toHaveBeenCalledTimes(1);
    });
  });

  describe("expired picture links", () => {
    it("re-fetches once when a picture fails and shows the fresh one", async () => {
      getBook.mockResolvedValueOnce(
        ok(book({ pages: [page({ pageNumber: 1, imageUrl: "https://files.test/fresh.png" })] , totalPages: 1}))
      );
      render(
        <BookReader
          bookId={BOOK_ID}
          initialBook={book({ pages: [page({ pageNumber: 1 })], totalPages: 1 })}
        />
      );

      await act(async () => {
        fireEvent.error(screen.getByRole("img"));
        await Promise.resolve();
      });

      expect(getBook).toHaveBeenCalledTimes(1);
      expect(screen.getByRole("img").getAttribute("src")).toBe("https://files.test/fresh.png");
    });

    it("re-fetches when the picture already failed before the page was interactive", async () => {
      // A server-rendered image can fail before React attaches onError.
      const complete = vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(true);
      const width = vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(0);
      getBook.mockResolvedValueOnce(
        ok(book({ pages: [page({ pageNumber: 1, imageUrl: "https://files.test/fresh.png" })], totalPages: 1 }))
      );
      try {
        await act(async () => {
          render(
            <BookReader
              bookId={BOOK_ID}
              initialBook={book({ pages: [page({ pageNumber: 1 })], totalPages: 1 })}
            />
          );
          await Promise.resolve();
        });

        expect(getBook).toHaveBeenCalledTimes(1);
      } finally {
        complete.mockRestore();
        width.mockRestore();
      }
    });

    it("does not loop when the fresh picture also fails, and says so", async () => {
      getBook.mockResolvedValue(ok(book({ pages: [page({ pageNumber: 1 })], totalPages: 1 })));
      render(
        <BookReader
          bookId={BOOK_ID}
          initialBook={book({ pages: [page({ pageNumber: 1 })], totalPages: 1 })}
        />
      );

      await act(async () => {
        fireEvent.error(screen.getByRole("img"));
        await Promise.resolve();
      });
      await act(async () => {
        fireEvent.error(screen.getByRole("img"));
        await Promise.resolve();
      });

      expect(getBook).toHaveBeenCalledTimes(1);
      expect(screen.getByText("This picture could not be loaded.")).toBeTruthy();
      expect(screen.queryByRole("img")).toBeNull();
    });

    it("allows another re-fetch after a picture loads", async () => {
      getBook.mockResolvedValue(ok(book({ pages: [page({ pageNumber: 1 })], totalPages: 1 })));
      render(
        <BookReader
          bookId={BOOK_ID}
          initialBook={book({ pages: [page({ pageNumber: 1 })], totalPages: 1 })}
        />
      );

      await act(async () => {
        fireEvent.error(screen.getByRole("img"));
        await Promise.resolve();
      });
      fireEvent.load(screen.getByRole("img"));
      await act(async () => {
        fireEvent.error(screen.getByRole("img"));
        await Promise.resolve();
      });

      expect(getBook).toHaveBeenCalledTimes(2);
    });
  });

  describe("privacy and motion", () => {
    it("never logs book content or picture links", async () => {
      const spies = (["log", "info", "warn", "error", "debug"] as const).map((method) =>
        vi.spyOn(console, method).mockImplementation(() => undefined)
      );
      getBook.mockResolvedValueOnce(fail("unavailable"));
      render(
        <BookReader
          bookId={BOOK_ID}
          initialBook={book({ status: "generating", pagesReady: 1 })}
        />
      );

      await tick(3_000);
      fireEvent.error(screen.getByRole("img"));

      for (const spy of spies) {
        expect(spy).not.toHaveBeenCalled();
        spy.mockRestore();
      }
    });

    it("turns page animation off when reduced motion is requested", () => {
      const css = readFileSync(resolve(process.cwd(), "src/app/globals.css"), "utf8");

      expect(css).toMatch(
        /@media \(prefers-reduced-motion: reduce\)[\s\S]*animation: none !important/u
      );
    });
  });
});
