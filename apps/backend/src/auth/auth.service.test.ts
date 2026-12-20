import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  GoogleOAuthConfigKey,
  GoogleOAuthConfigSource
} from "./auth.interfaces";
import type { AuthUserRecord, AuthUserRepository } from "./auth.repository";
import { AuthService } from "./auth.service";
import { GoogleOAuthClient, type GoogleProfile } from "./google-oauth.client";
import { SessionService } from "./session.service";

const values: Record<GoogleOAuthConfigKey, string> = {
  GOOGLE_CLIENT_ID: "client-id",
  GOOGLE_CLIENT_SECRET: "client-secret",
  GOOGLE_CALLBACK_URL: "http://localhost:3001/auth/google/callback",
  AUTH_SESSION_SECRET: "test-session-secret-0123456789abcdef",
  APP_ORIGIN: "http://localhost:3000"
};

const profile: GoogleProfile = {
  sub: "google-subject",
  email: "parent@example.test",
  email_verified: true,
  name: "Sam Parent"
};

const record: AuthUserRecord = {
  id: "user-1",
  email: "parent@example.test",
  displayName: "Sam Parent",
  googleSubject: "google-subject",
  role: "GUARDIAN"
};

function setup(overrides: Partial<Record<GoogleOAuthConfigKey, string>> = {}) {
  const config: GoogleOAuthConfigSource = {
    getValue: (key) => ({ ...values, ...overrides })[key]
  };
  const google = new GoogleOAuthClient(config);
  const sessions = new SessionService(config);
  const users = {
    findByGoogleSubject: vi.fn<AuthUserRepository["findByGoogleSubject"]>(() =>
      Promise.resolve(null)
    ),
    findByEmail: vi.fn<AuthUserRepository["findByEmail"]>(() =>
      Promise.resolve(null)
    ),
    create: vi.fn<AuthUserRepository["create"]>(() => Promise.resolve(record)),
    update: vi.fn<AuthUserRepository["update"]>(() => Promise.resolve(record))
  };
  const fetchProfile = vi
    .spyOn(google, "fetchProfile")
    .mockResolvedValue(profile);
  const service = new AuthService(config, google, sessions, users);
  const begin = (returnTo: unknown = "/create") => {
    const start = service.startGoogleSignIn(returnTo);
    return {
      code: "code-1",
      state:
        new URL(start.authorizationUrl).searchParams.get("state") ?? "",
      browserNonce: start.stateNonce
    };
  };

  return { service, sessions, users, fetchProfile, begin };
}

describe("AuthService", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reports readiness from the config source", () => {
    expect(setup().service.getGoogleOAuthStartContract()).toEqual({
      provider: "google",
      status: "ready",
      callbackPath: "/auth/google/callback",
      missingConfiguration: []
    });

    const { service } = setup({ GOOGLE_CLIENT_ID: "" });

    expect(service.getGoogleOAuthReadiness()).toMatchObject({
      configured: false,
      missingConfiguration: ["GOOGLE_CLIENT_ID"],
      implementationStatus: "configuration-required"
    });
    expect(service.getGoogleOAuthStartContract().status).toBe(
      "configuration-required"
    );
    expect(() => service.startGoogleSignIn("/")).toThrow("GOOGLE_CLIENT_ID");
  });

  it("creates one parent and a session after a verified sign-in", async () => {
    const { service, sessions, users, begin } = setup();

    const result = await service.completeGoogleSignIn(begin());

    expect(result.redirectUrl).toBe("http://localhost:3000/create");
    expect(users.create).toHaveBeenCalledExactlyOnceWith({
      googleSubject: "google-subject",
      email: "parent@example.test",
      displayName: "Sam Parent"
    });
    expect(users.update).not.toHaveBeenCalled();
    expect(result.session?.options).toEqual({
      httpOnly: true,
      sameSite: "lax",
      secure: false,
      path: "/",
      maxAge: 60 * 60 * 24 * 7 * 1000
    });
    expect(
      sessions.readSession(`kids_books_session=${result.session?.token}`)
    ).toMatchObject({ parentId: "user-1", role: "guardian" });
  });

  it("updates the parent already bound to the Google subject", async () => {
    const { service, users, begin } = setup();
    users.findByGoogleSubject.mockResolvedValue(record);

    await service.completeGoogleSignIn(begin());

    expect(users.update).toHaveBeenCalledOnce();
    expect(users.create).not.toHaveBeenCalled();
  });

  it("links an unbound account with the same verified email", async () => {
    const { service, users, begin } = setup();
    users.findByEmail.mockResolvedValue({ ...record, googleSubject: null });

    const result = await service.completeGoogleSignIn(begin());

    expect(result.session).toBeDefined();
    expect(users.update).toHaveBeenCalledWith(
      "user-1",
      expect.objectContaining({ googleSubject: "google-subject" })
    );
  });

  it("never re-binds an account owned by another Google identity", async () => {
    const { service, users, begin } = setup();
    users.findByEmail.mockResolvedValue({
      ...record,
      googleSubject: "someone-else"
    });

    const result = await service.completeGoogleSignIn(begin());

    expect(result.session).toBeUndefined();
    expect(users.update).not.toHaveBeenCalled();
    expect(users.create).not.toHaveBeenCalled();
  });

  it("uses a neutral display name, never the email, when Google sends none", async () => {
    const { service, sessions, users, fetchProfile, begin } = setup();
    fetchProfile.mockResolvedValue({ ...profile, name: undefined });
    users.create.mockResolvedValue({ ...record, displayName: null });

    const result = await service.completeGoogleSignIn(begin());

    expect(users.create).toHaveBeenCalledWith({
      googleSubject: "google-subject",
      email: "parent@example.test"
    });
    expect(
      sessions.readSession(`kids_books_session=${result.session?.token}`)
        ?.displayName
    ).toBe("Parent");
  });

  it("marks cookies Secure on HTTPS", () => {
    const { service } = setup({
      APP_ORIGIN: "https://app.example.test",
      GOOGLE_CALLBACK_URL: "https://app.example.test/auth/google/callback"
    });

    expect(service.startGoogleSignIn("/").stateCookieOptions.secure).toBe(true);
  });

  it.each(["//evil.test", "/\\evil.test", "https://evil.test", ["/a"]])(
    "replaces the unsafe return path %s",
    async (returnTo) => {
      const { service, begin } = setup();

      const result = await service.completeGoogleSignIn(begin(returnTo));

      expect(result.redirectUrl).toBe("http://localhost:3000/");
    }
  );

  it.each([
    ["denied consent", { error: "access_denied" }],
    ["a missing code", { code: undefined }],
    ["a repeated code parameter", { code: ["a", "b"] }],
    ["a missing state", { state: undefined }],
    ["an invalid state", { state: "forged.state" }],
    ["a state from another browser", { browserNonce: "other-nonce" }],
    ["no state cookie", { browserNonce: undefined }]
  ])("fails without side effects on %s", async (_label, override) => {
    const { service, users, fetchProfile, begin } = setup();

    const result = await service.completeGoogleSignIn({
      ...begin(),
      ...override
    });

    expect(result.session).toBeUndefined();
    expect(result.redirectUrl).toMatch(
      /^http:\/\/localhost:3000\/login\?returnTo=.+&error=google$/u
    );
    expect(fetchProfile).not.toHaveBeenCalled();
    expect(users.create).not.toHaveBeenCalled();
    expect(users.update).not.toHaveBeenCalled();
  });

  it("rejects an expired state", async () => {
    vi.useFakeTimers();
    const { service, fetchProfile, begin } = setup();
    const callback = begin();
    vi.advanceTimersByTime(11 * 60 * 1000);

    const result = await service.completeGoogleSignIn(callback);

    expect(result.session).toBeUndefined();
    expect(fetchProfile).not.toHaveBeenCalled();
  });

  it("does not accept a session token as state", async () => {
    const { service, sessions, fetchProfile, begin } = setup();
    const state = sessions.createToken({
      parentId: "user-1",
      email: "parent@example.test",
      role: "guardian",
      displayName: "Sam Parent"
    });

    const result = await service.completeGoogleSignIn({ ...begin(), state });

    expect(result.session).toBeUndefined();
    expect(fetchProfile).not.toHaveBeenCalled();
  });

  it("fails on provider errors and unverified email without logging details", async () => {
    const { service, users, fetchProfile, begin } = setup();
    const write = vi.spyOn(process.stdout, "write");
    fetchProfile.mockRejectedValueOnce(
      new Error("code-1 parent@example.test access-token")
    );
    fetchProfile.mockResolvedValueOnce({ ...profile, email_verified: false });

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const result = await service.completeGoogleSignIn(begin());

      expect(result.session).toBeUndefined();
      expect(result.redirectUrl).toContain("/login?returnTo=%2Fcreate");
    }

    expect(users.create).not.toHaveBeenCalled();
    expect(write.mock.calls.join("")).not.toMatch(/code-1|@example|access-token/u);
    write.mockRestore();
  });
});
