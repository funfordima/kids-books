// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { isValidElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BookReader } from "../../../components/book-reader";
import { seriousViolations } from "../../../test-utils/axe";
import BookNotFound from "./not-found";
import BookPage from "./page";

vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`);
  },
  notFound: () => {
    throw new Error("not-found");
  },
  useRouter: () => ({ replace: vi.fn() })
}));

vi.mock("next/headers", () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) => ({ name, value: "signed-token" })
    })
}));

const ID = "3f2b8c1e-5a7d-4e29-9c4f-0a1b2c3d4e5f";
const params = (id: string) => ({ params: Promise.resolve({ id }) });
const ok = (data: unknown) => ({ ok: true, json: () => Promise.resolve(data) });
const stub = (...responses: unknown[]) => {
  const fetch = vi.fn();
  for (const response of responses) {
    fetch.mockResolvedValueOnce(response);
  }
  vi.stubGlobal("fetch", fetch);
  return fetch;
};
const session = ok({ userId: "u", displayName: "Parent" });
const detail = {
  id: ID,
  title: "The Brave Fox",
  status: "completed",
  pagesReady: 1,
  totalPages: 1,
  pages: [{ pageNumber: 1, text: "Once.", imageState: "pending" }]
};

describe("book page", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("passes the owner's book to the reader, forwarding only the session cookie", async () => {
    const fetch = stub(session, ok(detail));

    const element = await BookPage(params(ID));

    expect(isValidElement(element)).toBe(true);
    expect(element).toMatchObject({
      type: BookReader,
      props: { bookId: ID, initialBook: detail }
    });
    expect(fetch).toHaveBeenLastCalledWith(
      `/books/${ID}`,
      expect.objectContaining({
        headers: expect.objectContaining({ cookie: "kids_books_session=signed-token" })
      })
    );
  });

  it.each(["not-a-uuid", "../library", `${ID}/x`])(
    "gives %s a not-found without calling the API",
    async (id) => {
      const fetch = stub();

      await expect(BookPage(params(id))).rejects.toThrow("not-found");
      expect(fetch).not.toHaveBeenCalled();
    }
  );

  it("treats another parent's or unknown book (404) as not found", async () => {
    stub(session, { ok: false, status: 404 });

    await expect(BookPage(params(ID))).rejects.toThrow("not-found");
  });

  it("redirects to sign-in with the book path when the session is gone", async () => {
    stub({ ok: false, status: 401 });

    await expect(BookPage(params(ID))).rejects.toThrow(
      `redirect:/login?returnTo=${encodeURIComponent(`/book/${ID}`)}`
    );
  });

  it("redirects when only the book read says 401", async () => {
    stub(session, { ok: false, status: 401 });

    await expect(BookPage(params(ID))).rejects.toThrow(
      `redirect:/login?returnTo=${encodeURIComponent(`/book/${ID}`)}`
    );
  });

  it("links to pricing without a subscription (403)", async () => {
    stub(session, { ok: false, status: 403 });

    const { container } = render(await BookPage(params(ID)));

    expect(
      screen.getByRole("link", { name: "See pricing" }).getAttribute("href")
    ).toBe("/pricing");
    expect(await seriousViolations(container)).toEqual([]);
  });

  it("hands an unreachable API to the reader, which offers Refresh", async () => {
    stub(session, { ok: false, status: 503 });

    const element = await BookPage(params(ID));

    expect(element).toMatchObject({
      type: BookReader,
      props: { bookId: ID, initialBook: null }
    });
  });

  it("renders a generic not-found view with a link to the library", async () => {
    const { container } = render(<BookNotFound />);

    expect(screen.getByRole("link", { name: "Back to library" }).getAttribute("href")).toBe(
      "/library"
    );
    expect(container.textContent).not.toMatch(/fox|page \d/iu);
    expect(await seriousViolations(container)).toEqual([]);
  });
});
