import { afterEach, describe, expect, it, vi } from "vitest";
import {
  apiFetch,
  createPdfExport,
  getBook,
  getPdfDownload,
  isBookId,
  mapStatusToError,
  normalizeReturnPath,
  startLogin,
  submitBookRequest
} from "./backend-client";

const validWizardInput = {
  childName: "Mia",
  ageGroup: "5-6",
  pronouns: "she/her",
  storyType: "educational",
  educationalSubtype: "science-discovery",
  setting: "forest",
  illustrationStyle: "watercolor",
  pageCount: 8
} as const;

describe("frontend backend client", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("normalizes same-origin return paths and maps safe auth entry URLs", () => {
    vi.stubEnv("NEXT_PUBLIC_API_BASE_URL", "https://api.example.test/");

    expect(normalizeReturnPath("/create")).toBe("/create");
    expect(normalizeReturnPath("https://evil.test")).toBe("/");
    expect(startLogin("/dashboard")).toBe(
      "https://api.example.test/auth/google/start?returnTo=%2Fdashboard"
    );
  });

  it("maps backend failure states without provider details", () => {
    expect(mapStatusToError(401).code).toBe("unauthorized");
    expect(mapStatusToError(403).code).toBe("forbidden");
    expect(mapStatusToError(429).code).toBe("rate_limited");
    expect(mapStatusToError(500).code).toBe("unavailable");
    expect(mapStatusToError(503).code).toBe("unavailable");
  });

  it("maps 404 and 409 to their own codes, not unavailable", () => {
    expect(mapStatusToError(404).code).toBe("not_found");
    expect(mapStatusToError(409).code).toBe("conflict");
    expect(mapStatusToError(422).code).toBe("validation_error");
  });

  it("explains the monthly limit and when it resets", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 429,
        json: () =>
          Promise.resolve({
            statusCode: 429,
            code: "BOOK_MONTHLY_LIMIT_REACHED",
            message: "server text",
            resetsAt: "2027-01-01T00:00:00.000Z"
          })
      })
    );

    await expect(submitBookRequest(validWizardInput)).resolves.toEqual({
      ok: false,
      error: {
        code: "monthly_limit_reached",
        message:
          "You have reached the limit of 10 books this month. You can create new books again on January 1, 2027 at 00:00 UTC."
      }
    });
  });

  it.each([
    ["an unknown body", () => Promise.resolve({ code: "OTHER" })],
    ["no JSON body", () => Promise.reject(new SyntaxError("html"))]
  ])("keeps the generic message for a 429 with %s", async (_name, json) => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, status: 429, json })
    );

    await expect(submitBookRequest(validWizardInput)).resolves.toEqual({
      ok: false,
      error: { code: "rate_limited", message: "Please wait and try again." }
    });
  });

  it("validates and submits one typed book request with credentials", async () => {
    const fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ bookId: "book-1", status: "queued" })
    });
    vi.stubGlobal("fetch", fetch);

    await expect(submitBookRequest(validWizardInput)).resolves.toEqual({
      ok: true,
      data: { bookId: "book-1", status: "queued" }
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith(
      "/books",
      expect.objectContaining({
        credentials: "include",
        method: "POST"
      })
    );
  });

  describe("book reader and export calls", () => {
    const bookId = "3f2b8c1e-5a7d-4e29-9c4f-0a1b2c3d4e5f";
    const exportId = "9d8c7b6a-1234-4abc-8def-0123456789ab";

    it("accepts only uuid book ids", () => {
      expect(isBookId(bookId)).toBe(true);
      expect(isBookId("../etc/passwd")).toBe(false);
      expect(isBookId(`${bookId}/x`)).toBe(false);
      expect(isBookId("")).toBe(false);
    });

    it("reads a book detail with credentials and no caching", async () => {
      const fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ id: bookId })
      });
      vi.stubGlobal("fetch", fetch);

      await expect(getBook(bookId, { headers: { cookie: "a=b" } })).resolves.toEqual({
        ok: true,
        data: { id: bookId }
      });
      expect(fetch).toHaveBeenCalledWith(
        `/books/${bookId}`,
        expect.objectContaining({ credentials: "include", cache: "no-store" })
      );
    });

    it("does not call the API for a malformed id", async () => {
      const fetch = vi.fn();
      vi.stubGlobal("fetch", fetch);

      for (const result of [
        await getBook("not-a-uuid"),
        await createPdfExport("not-a-uuid"),
        await getPdfDownload(bookId, "not-a-uuid")
      ]) {
        expect(result).toMatchObject({ ok: false, error: { code: "not_found" } });
      }
      expect(fetch).not.toHaveBeenCalled();
    });

    it.each([
      [404, "not_found"],
      [403, "forbidden"],
      [401, "unauthorized"],
      [409, "conflict"],
      [503, "unavailable"]
    ])("maps a %s book read to %s", async (status, code) => {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status }));

      await expect(getBook(bookId)).resolves.toMatchObject({
        ok: false,
        error: { code }
      });
    });

    it("creates an export with a 70 second timeout, not the default 8 seconds", async () => {
      vi.useFakeTimers();
      try {
        let aborted = false;
        vi.stubGlobal(
          "fetch",
          vi.fn((_url: string, init: RequestInit) =>
            new Promise((_resolve, reject) => {
              init.signal?.addEventListener("abort", () => {
                aborted = true;
                reject(new DOMException("aborted", "AbortError"));
              });
            })
          )
        );

        const pending = createPdfExport(bookId);
        await vi.advanceTimersByTimeAsync(8_001);
        expect(aborted).toBe(false);
        await vi.advanceTimersByTimeAsync(62_000);
        expect(aborted).toBe(true);
        await expect(pending).resolves.toMatchObject({
          ok: false,
          error: { code: "unavailable" }
        });
      } finally {
        vi.useRealTimers();
      }
    });

    it("posts the export and then reads the download without caching", async () => {
      const fetch = vi
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({ exportId, status: "ready" })
        })
        .mockResolvedValueOnce({
          ok: true,
          json: () => Promise.resolve({ exportId, url: "https://files.test/x" })
        });
      vi.stubGlobal("fetch", fetch);

      await createPdfExport(bookId);
      await getPdfDownload(bookId, exportId);

      expect(fetch).toHaveBeenNthCalledWith(
        1,
        `/books/${bookId}/pdf-exports`,
        expect.objectContaining({ method: "POST", credentials: "include" })
      );
      expect(fetch).toHaveBeenNthCalledWith(
        2,
        `/books/${bookId}/pdf-exports/${exportId}/download`,
        expect.objectContaining({ cache: "no-store", credentials: "include" })
      );
    });

    it("keeps the default timeout for ordinary calls", async () => {
      vi.useFakeTimers();
      try {
        let aborted = false;
        vi.stubGlobal(
          "fetch",
          vi.fn((_url: string, init: RequestInit) =>
            new Promise((_resolve, reject) => {
              init.signal?.addEventListener("abort", () => {
                aborted = true;
                reject(new DOMException("aborted", "AbortError"));
              });
            })
          )
        );

        const pending = apiFetch("/x");
        await vi.advanceTimersByTimeAsync(8_001);
        expect(aborted).toBe(true);
        await expect(pending).resolves.toMatchObject({ ok: false });
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
