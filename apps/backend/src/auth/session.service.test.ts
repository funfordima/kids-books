import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionService } from "./session.service";
import { createSignedToken, nowInSeconds } from "./signed-token";

const secret = "test-session-secret-0123456789abcdef";
const sessions = new SessionService({ getValue: () => secret });
const claims = {
  sub: "user-1",
  email: "parent@example.test",
  name: "Sam Parent",
  role: "guardian",
  exp: nowInSeconds() + 60
};
const read = (token: string) =>
  sessions.readSession(`kids_books_session=${token}`);

describe("SessionService", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("round-trips a session", () => {
    expect(read(createSignedToken(claims, "session", secret))).toEqual({
      parentId: "user-1",
      email: "parent@example.test",
      role: "guardian",
      displayName: "Sam Parent"
    });
  });

  it.each([
    ["no subject", { ...claims, sub: undefined }],
    ["an empty subject", { ...claims, sub: "" }],
    ["no role", { ...claims, role: undefined }],
    ["an unknown role", { ...claims, role: "owner" }],
    ["no expiry", { ...claims, exp: undefined }],
    ["a past expiry", { ...claims, exp: nowInSeconds() - 1 }]
  ])("rejects a correctly signed token with %s", (_label, invalid) => {
    expect(read(createSignedToken(invalid, "session", secret))).toBeNull();
  });

  it("rejects a token signed for another purpose or with another secret", () => {
    expect(read(createSignedToken(claims, "oauth-state", secret))).toBeNull();
    expect(
      read(createSignedToken(claims, "session", `${secret}-other`))
    ).toBeNull();
  });

  it("rejects absent, malformed and tampered cookies", () => {
    const token = createSignedToken(claims, "session", secret);
    const [, signature] = token.split(".");
    const forged = Buffer.from(
      JSON.stringify({ ...claims, role: "admin" })
    ).toString("base64url");

    expect(sessions.readSession(undefined)).toBeNull();
    expect(sessions.readSession("other=1")).toBeNull();
    expect(read("garbage")).toBeNull();
    expect(read(`${token}.extra`)).toBeNull();
    expect(read(`${forged}.${signature}`)).toBeNull();
    expect(read(token.slice(0, -2))).toBeNull();
  });

  it("expires after the configured lifetime", () => {
    vi.useFakeTimers();
    const token = sessions.createToken({
      parentId: "user-1",
      email: "parent@example.test",
      role: "guardian",
      displayName: "Sam Parent"
    });

    vi.advanceTimersByTime(60 * 60 * 24 * 7 * 1000 - 2000);
    expect(read(token)).not.toBeNull();
    vi.advanceTimersByTime(3000);
    expect(read(token)).toBeNull();
  });

  it("fails closed without a signing secret", () => {
    const unconfigured = new SessionService({ getValue: () => undefined });

    expect(
      unconfigured.readSession(
        `kids_books_session=${createSignedToken(claims, "session", secret)}`
      )
    ).toBeNull();
  });
});
