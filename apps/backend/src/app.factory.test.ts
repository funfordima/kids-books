import type { INestApplication } from "@nestjs/common";
import Stripe from "stripe";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createApp } from "./app.factory";
import { PrismaAuthUserRepository } from "./auth/auth.repository";
import { GoogleOAuthClient } from "./auth/google-oauth.client";
import { SessionService } from "./auth/session.service";
import { PrismaBillingRepository } from "./billing/billing.repository";
import { createSignedToken, nowInSeconds } from "./auth/signed-token";
import { PrismaService } from "./database/prisma.service";

const appOrigin = "http://localhost:3000";
const secret = "test-session-secret-0123456789abcdef";
const webhookSecret = "whsec_test_dummy";

// Boots the real AppModule; only the database and Google are replaced.
describe("application", () => {
  let app: INestApplication;
  let baseUrl: string;

  const request = (path: string, init: RequestInit = {}) =>
    fetch(`${baseUrl}${path}`, { redirect: "manual", ...init });
  const sessionCookie = () =>
    `kids_books_session=${app.get(SessionService, { strict: false }).createToken(
      {
        parentId: "user-1",
        email: "parent@example.test",
        role: "guardian",
        displayName: "Sam Parent"
      }
    )}`;

  beforeAll(async () => {
    Object.entries({
      DATABASE_URL: "postgresql://user:pass@127.0.0.1:1/db",
      APP_ORIGIN: appOrigin,
      GOOGLE_CLIENT_ID: "client-id",
      GOOGLE_CLIENT_SECRET: "client-secret",
      GOOGLE_CALLBACK_URL: "http://localhost:3001/auth/google/callback",
      AUTH_SESSION_SECRET: secret,
      STRIPE_SECRET_KEY: "sk_test_dummy",
      STRIPE_WEBHOOK_SECRET: webhookSecret,
      STRIPE_MONTHLY_PRICE_ID: "price_dummy"
    }).forEach(([name, value]) => vi.stubEnv(name, value));
    vi.spyOn(PrismaService.prototype, "$connect").mockResolvedValue();
    app = await createApp({ logger: false });
    await app.listen(0, "127.0.0.1");
    baseUrl = await app.getUrl();
  }, 30_000);

  afterAll(async () => {
    await app?.close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("signs a parent in, serves the session and signs them out", async () => {
    const user = {
      id: "user-1",
      email: "parent@example.test",
      displayName: "Sam Parent",
      googleSubject: "subject",
      role: "GUARDIAN" as const
    };
    vi.spyOn(GoogleOAuthClient.prototype, "fetchProfile").mockResolvedValue({
      sub: "subject",
      email: user.email,
      email_verified: true,
      name: user.displayName
    });
    const repository = PrismaAuthUserRepository.prototype;
    vi.spyOn(repository, "findByGoogleSubject").mockResolvedValue(null);
    vi.spyOn(repository, "findByEmail").mockResolvedValue(null);
    const create = vi.spyOn(repository, "create").mockResolvedValue(user);

    const start = await request("/auth/google/start?returnTo=%2Flibrary");
    const stateCookie = start.headers.getSetCookie()[0] ?? "";
    const state = new URL(
      start.headers.get("location") ?? ""
    ).searchParams.get("state");

    expect(start.status).toBe(302);
    expect(stateCookie).toContain("HttpOnly");
    expect(stateCookie).toContain("SameSite=Lax");

    const callback = await request(
      `/auth/google/callback?code=code-1&state=${state}`,
      { headers: { cookie: stateCookie.split(";")[0] ?? "" } }
    );
    const cookies = callback.headers.getSetCookie();
    const issued = cookies.find((value) =>
      value.startsWith("kids_books_session=")
    );

    expect(callback.headers.get("location")).toBe(`${appOrigin}/library`);
    expect(create).toHaveBeenCalledOnce();
    expect(issued).toContain("HttpOnly");
    expect(issued).toContain("SameSite=Lax");
    expect(issued).not.toContain("Secure");
    expect(cookies.join()).toContain("kids_books_oauth_state=;");

    const cookie = issued?.split(";")[0] ?? "";
    const session = await request("/auth/session", { headers: { cookie } });

    await expect(session.json()).resolves.toEqual({
      userId: "user-1",
      displayName: "Sam Parent"
    });

    const me = await request("/users/me", { headers: { cookie } });
    expect(me.status).not.toBe(401);

    const signOut = await request("/auth/logout", {
      method: "POST",
      headers: { cookie, origin: appOrigin }
    });

    expect(signOut.status).toBe(204);
    expect(signOut.headers.getSetCookie().join()).toMatch(
      /kids_books_session=;.*Expires=Thu, 01 Jan 1970/u
    );
  });

  const protectedRequests = [
    ["GET", "/users/me"],
    ["GET", "/books"],
    ["POST", "/books"],
    ["GET", "/templates"],
    ["DELETE", "/templates/template-1/publication"],
    ["GET", "/jobs/job-1"],
    ["POST", "/books/book-1/pdf-exports"],
    ["GET", "/billing/entitlement"],
    ["POST", "/billing/checkout"],
    ["GET", "/auth/session"]
  ] as const;

  it.each(protectedRequests)(
    "returns 401 for %s %s without a valid session",
    async (method, path) => {
      const stateValue = createSignedToken(
        { returnTo: "/", nonce: "nonce", exp: nowInSeconds() + 60 },
        "oauth-state",
        secret
      );

      for (const cookie of [
        "",
        "kids_books_session=tampered.value",
        `kids_books_session=${stateValue}`
      ]) {
        const response = await request(path, {
          method,
          headers: { cookie, origin: appOrigin }
        });

        expect(response.status).toBe(401);
      }
    }
  );

  it("rejects state-changing requests from other origins", async () => {
    const cookie = sessionCookie();

    for (const origin of ["https://evil.test", "null", undefined]) {
      const response = await request("/auth/logout", {
        method: "POST",
        headers: { cookie, ...(origin ? { origin } : {}) }
      });

      expect(response.status).toBe(403);
    }
  });

  it("allows credentialed CORS for the app origin only", async () => {
    const response = await request("/auth/session", {
      method: "OPTIONS",
      headers: {
        origin: "https://evil.test",
        "access-control-request-method": "GET"
      }
    });

    expect(response.headers.get("access-control-allow-origin")).toBe(appOrigin);
    expect(response.headers.get("access-control-allow-credentials")).toBe(
      "true"
    );
  });

  it("still accepts a signed Stripe webhook without an origin", async () => {
    const receipt = vi
      .spyOn(PrismaBillingRepository.prototype, "createWebhookReceipt")
      .mockResolvedValue("completed_duplicate");
    const payload = JSON.stringify({
      id: "evt_1",
      object: "event",
      type: "customer.created",
      created: nowInSeconds(),
      data: { object: { id: "cus_1", object: "customer" } }
    });
    const signature = new Stripe("sk_test_dummy").webhooks
      .generateTestHeaderString({ payload, secret: webhookSecret });

    const response = await request("/billing/webhook", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "stripe-signature": signature
      },
      body: payload
    });

    expect(response.status).toBe(200);
    expect(receipt).toHaveBeenCalledOnce();
  });
});
