import { afterEach, describe, expect, it, vi } from "vitest";
import { GoogleOAuthClient } from "./google-oauth.client";

const client = new GoogleOAuthClient({ getValue: (key) => `${key}-value` });
const json = (body: unknown, ok = true) => ({
  ok,
  json: () => Promise.resolve(body)
});
const token = json({ access_token: "access-token" });
const profile = {
  sub: "subject",
  email: "Parent@Example.test",
  email_verified: true,
  name: "Sam Parent"
};

describe("GoogleOAuthClient", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("builds an authorization URL without offline access", () => {
    const url = new URL(client.buildAuthorizationUrl("state-1"));

    expect(url.origin).toBe("https://accounts.google.com");
    expect(url.searchParams.get("state")).toBe("state-1");
    expect(url.searchParams.get("scope")).toBe("openid email profile");
    expect(url.searchParams.has("access_type")).toBe(false);
  });

  it("exchanges the code and returns a normalized profile", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(token)
      .mockResolvedValueOnce(json(profile));
    vi.stubGlobal("fetch", fetch);

    await expect(client.fetchProfile("code-1")).resolves.toEqual({
      ...profile,
      email: "parent@example.test"
    });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["a token error", [json({}, false)]],
    ["a token response without a token", [json({})]],
    ["a profile error", [token, json({}, false)]],
    ["an incomplete profile", [token, json({ sub: "subject" })]]
  ])("throws on %s", async (_label, responses) => {
    const fetch = vi.fn();
    responses.forEach((response) => fetch.mockResolvedValueOnce(response));
    vi.stubGlobal("fetch", fetch);

    await expect(client.fetchProfile("code-1")).rejects.toThrow();
  });
});
