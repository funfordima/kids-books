// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClientResult } from "../lib/backend-client";
import { seriousViolations } from "../test-utils/axe";
import { DownloadPdfButton } from "./download-pdf-button";

const router = vi.hoisted(() => ({ replace: vi.fn() }));
const createPdfExport = vi.hoisted(() => vi.fn());
const getPdfDownload = vi.hoisted(() => vi.fn());

vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("../lib/backend-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/backend-client")>()),
  createPdfExport,
  getPdfDownload
}));

const BOOK_ID = "3f2b8c1e-5a7d-4e29-9c4f-0a1b2c3d4e5f";
const EXPORT_ID = "9d8c7b6a-1234-4abc-8def-0123456789ab";
const SIGNED_URL = "https://files.test/exports/book.pdf?X-Signature=secret-token";

const created = {
  ok: true,
  data: { exportId: EXPORT_ID, status: "ready", contentVersion: "c", layoutVersion: "l" }
};
const link = {
  ok: true,
  data: { exportId: EXPORT_ID, url: SIGNED_URL, expiresInSeconds: 300, contentDisposition: "attachment" }
};
const fail = (code: string): ClientResult<never> => ({
  ok: false,
  error: { code, message: "server text" } as never
});

const clicked: string[] = [];

const click = async () => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /PDF/u }));
    await Promise.resolve();
  });
};

describe("DownloadPdfButton", () => {
  beforeEach(() => {
    clicked.length = 0;
    router.replace.mockReset();
    createPdfExport.mockReset();
    getPdfDownload.mockReset();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement
    ) {
      clicked.push(this.href);
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("is idle with a plain label first", async () => {
    const { container } = render(<DownloadPdfButton bookId={BOOK_ID} />);

    expect(
      (screen.getByRole("button", { name: "Download PDF" }) as HTMLButtonElement).disabled
    ).toBe(false);
    expect(await seriousViolations(container)).toEqual([]);
  });

  it("shows a busy state, ignores duplicate clicks, then starts the download at once", async () => {
    let finishExport: ((value: unknown) => void) | undefined;
    createPdfExport.mockImplementation(
      () => new Promise((resolve) => { finishExport = resolve; })
    );
    getPdfDownload.mockResolvedValue(link);
    render(<DownloadPdfButton bookId={BOOK_ID} />);

    await click();

    const busyButton = screen.getByRole("button", { name: "Preparing PDF..." }) as HTMLButtonElement;
    expect(busyButton.disabled).toBe(true);
    expect(screen.getByRole("status").textContent).toBe(
      "Preparing your PDF, this can take up to a minute."
    );
    fireEvent.click(busyButton);
    fireEvent.click(busyButton);
    expect(createPdfExport).toHaveBeenCalledTimes(1);

    await act(async () => {
      finishExport?.(created);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(createPdfExport).toHaveBeenCalledWith(BOOK_ID);
    expect(getPdfDownload).toHaveBeenCalledWith(BOOK_ID, EXPORT_ID);
    expect(clicked).toEqual([SIGNED_URL]);
    expect(document.querySelector("a[download]")).toBeNull();
    expect(document.body.innerHTML).not.toContain("secret-token");
    expect(screen.getByRole("status").textContent).toMatch(/download should start now/u);
    expect(
      (screen.getByRole("button", { name: "Download PDF" }) as HTMLButtonElement).disabled
    ).toBe(false);
  });

  it("returns focus to the enabled button after the download starts", async () => {
    let finishExport: ((value: unknown) => void) | undefined;
    createPdfExport.mockImplementation(
      () => new Promise((resolve) => { finishExport = resolve; })
    );
    getPdfDownload.mockResolvedValue(link);
    render(<DownloadPdfButton bookId={BOOK_ID} />);
    const button = screen.getByRole("button", { name: "Download PDF" });
    await click();
    // Browsers drop focus from a button that becomes disabled; jsdom does not.
    const active = vi.spyOn(document, "activeElement", "get").mockReturnValue(document.body);
    await act(async () => {
      finishExport?.(created);
      await Promise.resolve();
      await Promise.resolve();
    });
    active.mockRestore();

    expect((button as HTMLButtonElement).disabled).toBe(false);
    expect(document.activeElement).toBe(button);
  });

  it("fetches a fresh link on every click and keeps none", async () => {
    createPdfExport.mockResolvedValue(created);
    getPdfDownload.mockResolvedValue(link);
    render(<DownloadPdfButton bookId={BOOK_ID} />);

    await click();
    await click();

    expect(getPdfDownload).toHaveBeenCalledTimes(2);
    expect(clicked).toHaveLength(2);
  });

  it.each([
    ["conflict", "Your PDF is already being prepared. Try again in a moment."],
    ["unavailable", "We couldn't prepare the PDF. Please try again."],
    ["rate_limited", "We couldn't prepare the PDF. Please try again."],
    ["validation_error", "This book cannot be exported."],
    ["not_found", "We couldn't find this book."],
    ["forbidden", "An active subscription is needed to download PDFs."]
  ])("shows a safe message for an export failure (%s) and allows retry", async (code, message) => {
    createPdfExport.mockResolvedValueOnce(fail(code));
    const { container } = render(<DownloadPdfButton bookId={BOOK_ID} />);

    await click();

    expect(screen.getByRole("alert").textContent).toContain(message);
    expect(screen.getByRole("alert").textContent).not.toContain("server text");
    expect(getPdfDownload).not.toHaveBeenCalled();
    expect(clicked).toEqual([]);
    expect(
      (screen.getByRole("button", { name: "Download PDF" }) as HTMLButtonElement).disabled
    ).toBe(false);
    expect(await seriousViolations(container)).toEqual([]);
  });

  it("links to pricing on 403 and to the library on a missing book", async () => {
    createPdfExport.mockResolvedValueOnce(fail("forbidden"));
    render(<DownloadPdfButton bookId={BOOK_ID} />);
    await click();
    expect(screen.getByRole("link", { name: "See pricing" }).getAttribute("href")).toBe("/pricing");

    createPdfExport.mockResolvedValueOnce(fail("not_found"));
    await click();
    expect(screen.getByRole("link", { name: "Back to library" }).getAttribute("href")).toBe(
      "/library"
    );
  });

  it("goes to sign-in with the book path on 401", async () => {
    createPdfExport.mockResolvedValueOnce(fail("unauthorized"));
    render(<DownloadPdfButton bookId={BOOK_ID} />);

    await click();

    expect(router.replace).toHaveBeenCalledWith(`/login?returnTo=%2Fbook%2F${BOOK_ID}`);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("treats a failed download-link step as retryable, not as a missing book", async () => {
    createPdfExport.mockResolvedValue(created);
    getPdfDownload.mockResolvedValueOnce(fail("not_found"));
    render(<DownloadPdfButton bookId={BOOK_ID} />);

    await click();

    expect(screen.getByRole("alert").textContent).toContain("We couldn't prepare the PDF.");
    expect(screen.queryByRole("link", { name: "Back to library" })).toBeNull();
    expect(clicked).toEqual([]);
  });

  it("refuses a download link that is not http or https", async () => {
    createPdfExport.mockResolvedValue(created);
    getPdfDownload.mockResolvedValue({
      ok: true,
      data: { ...link.data, url: "javascript:alert(1)" }
    });
    render(<DownloadPdfButton bookId={BOOK_ID} />);

    await click();

    expect(clicked).toEqual([]);
    expect(screen.getByRole("alert").textContent).toContain("We couldn't prepare the PDF.");
  });

  it("refuses an unparsable download link", async () => {
    createPdfExport.mockResolvedValue(created);
    getPdfDownload.mockResolvedValue({ ok: true, data: { ...link.data, url: "not a url" } });
    render(<DownloadPdfButton bookId={BOOK_ID} />);

    await click();

    expect(clicked).toEqual([]);
    expect(screen.getByRole("alert")).toBeTruthy();
  });

  it("does not start a download after the reader was closed", async () => {
    let finishExport: ((value: unknown) => void) | undefined;
    createPdfExport.mockImplementation(
      () => new Promise((resolve) => { finishExport = resolve; })
    );
    const { unmount } = render(<DownloadPdfButton bookId={BOOK_ID} />);

    await click();
    unmount();
    await act(async () => {
      finishExport?.(created);
      await Promise.resolve();
    });

    expect(getPdfDownload).not.toHaveBeenCalled();
    expect(clicked).toEqual([]);
  });

  it("has no serious accessibility violations while busy", async () => {
    createPdfExport.mockImplementation(() => new Promise(() => undefined));
    const { container } = render(<DownloadPdfButton bookId={BOOK_ID} />);

    await click();

    expect(await seriousViolations(container)).toEqual([]);
  });
});
