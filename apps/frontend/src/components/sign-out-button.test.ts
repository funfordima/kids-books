import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SignOutButton } from "./sign-out-button";

const router = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const clickSignOut = async (): Promise<ReactTestRenderer> => {
  let renderer: ReactTestRenderer | undefined;
  await act(() => {
    renderer = create(createElement(SignOutButton));
    return Promise.resolve();
  });
  await act(async () => {
    const button = renderer?.root.findByType("button");
    await (button?.props as { onClick: () => Promise<void> }).onClick();
  });

  return renderer as ReactTestRenderer;
};

describe("SignOutButton", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("ends the backend session and returns to login", async () => {
    const fetch = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", fetch);

    await clickSignOut();

    expect(fetch).toHaveBeenCalledWith("/auth/logout", {
      method: "POST",
      credentials: "include"
    });
    expect(router.replace).toHaveBeenCalledWith("/login");
    expect(router.refresh).toHaveBeenCalled();
  });

  it.each([
    ["a rejected request", () => Promise.resolve({ ok: false })],
    ["a network failure", () => Promise.reject(new Error("offline"))]
  ])("stays on the page after %s", async (_label, response) => {
    vi.stubGlobal("fetch", vi.fn(response));

    const renderer = await clickSignOut();

    expect(renderer.root.findByProps({ role: "alert" })).toBeDefined();
    expect(router.replace).not.toHaveBeenCalled();
  });
});
