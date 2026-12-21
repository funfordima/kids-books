// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { seriousViolations } from "../../test-utils/axe";
import LibraryPage from "./page";

vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`);
  }
}));

vi.mock("next/headers", () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) => ({ name, value: "signed-token" })
    })
}));

const id = (n: number) => `3f2b8c1e-5a7d-4e29-9c4f-0a1b2c3d4e5${n}`;
const session = { userId: "u", displayName: "Parent" };
const ok = (data: unknown) => ({ ok: true, json: () => Promise.resolve(data) });
const stubBackend = (library: unknown) =>
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValueOnce(ok(session)).mockResolvedValueOnce(library)
  );

describe("library page", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("lists each book with a text status and a link to its reader", async () => {
    stubBackend(
      ok([
        { id: id(1), title: "The Brave Fox", status: "queued" },
        { id: id(2), title: "Moon Garden", status: "generating" },
        { id: id(3), title: "Sea Song", status: "completed" },
        { id: id(4), title: "Lost Kite", status: "failed" }
      ])
    );

    const { container } = render(await LibraryPage());

    const items = screen.getAllByRole("listitem");
    expect(items).toHaveLength(4);
    expect(
      items.map((item) => item.querySelector(".status-badge")?.textContent)
    ).toEqual(["Waiting to start", "Being written", "Ready", "Could not be created"]);
    expect(
      screen.getByRole("link", { name: "Open book: Sea Song" }).getAttribute("href")
    ).toBe(`/book/${id(3)}`);
    // WCAG 2.5.3 (label in name): jsdom's axe cannot see this, real Chromium can.
    for (const link of screen.getAllByRole("link", { name: /^Open book/u })) {
      expect(link.getAttribute("aria-label")?.startsWith(link.textContent ?? "")).toBe(true);
    }
    expect(await seriousViolations(container)).toEqual([]);
  });

  it("shows an empty state that links to /create", async () => {
    stubBackend(ok([]));

    const { container } = render(await LibraryPage());

    expect(screen.getByRole("heading", { name: "No books yet" })).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Create a book" }).getAttribute("href")
    ).toBe("/create");
    expect(await seriousViolations(container)).toEqual([]);
  });

  it("links to pricing when the subscription is missing (403)", async () => {
    stubBackend({ ok: false, status: 403 });

    const { container } = render(await LibraryPage());

    expect(
      screen.getByRole("link", { name: "See pricing" }).getAttribute("href")
    ).toBe("/pricing");
    expect(await seriousViolations(container)).toEqual([]);
  });

  it("shows a safe unavailable message for other failures", async () => {
    stubBackend({ ok: false, status: 503 });

    render(await LibraryPage());

    expect(screen.getByText("Library is unavailable")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "See pricing" })).toBeNull();
  });

  it("redirects to login when the session has expired", async () => {
    stubBackend({ ok: false, status: 401 });

    await expect(LibraryPage()).rejects.toThrow(
      "redirect:/login?returnTo=%2Flibrary"
    );
  });
});
