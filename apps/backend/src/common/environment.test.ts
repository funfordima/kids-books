import { describe, expect, it } from "vitest";
import { parseAppOrigin } from "./app-origin";
import {
  assertRequiredEnvironment,
  requiredEnvironmentVariables
} from "./environment";

const valid: Record<string, string> = {
  DATABASE_URL: "postgresql://user:pass@127.0.0.1:5432/db",
  APP_ORIGIN: "http://localhost:3000",
  GOOGLE_CLIENT_ID: "client-id",
  GOOGLE_CLIENT_SECRET: "client-secret",
  GOOGLE_CALLBACK_URL: "http://localhost:3001/auth/google/callback",
  AUTH_SESSION_SECRET: "test-session-secret-0123456789abcdef",
  STRIPE_SECRET_KEY: "sk_test_dummy",
  STRIPE_WEBHOOK_SECRET: "whsec_dummy",
  STRIPE_MONTHLY_PRICE_ID: "price_dummy"
};

describe("assertRequiredEnvironment", () => {
  it("accepts a complete configuration", () => {
    expect(() => assertRequiredEnvironment(valid)).not.toThrow();
  });

  it.each(requiredEnvironmentVariables)("names %s when it is missing", (name) => {
    expect(() =>
      assertRequiredEnvironment({ ...valid, [name]: "  " })
    ).toThrow(`Missing required environment variables: ${name}`);
  });

  it.each([
    ["APP_ORIGIN", "http://localhost.evil.test"],
    ["GOOGLE_CALLBACK_URL", "http://evil.test/callback"],
    ["AUTH_SESSION_SECRET", "too-short"]
  ])("names an invalid %s without printing it", (name, value) => {
    let message = "";

    try {
      assertRequiredEnvironment({ ...valid, [name]: value });
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).toContain(name);
    expect(message).not.toContain(value);
  });
});

describe("parseAppOrigin", () => {
  it.each([
    ["https://app.example.test/", "https://app.example.test"],
    ["http://localhost:3000", "http://localhost:3000"],
    ["http://127.0.0.1:3000", "http://127.0.0.1:3000"]
  ])("accepts %s", (value, origin) => {
    expect(parseAppOrigin(value)).toBe(origin);
  });

  it.each([
    "http://localhost.evil.test",
    "http://localhost@evil.test",
    "http://app.example.test",
    "https://app.example.test/path",
    "ftp://localhost",
    "not a url"
  ])("rejects %s", (value) => {
    expect(() => parseAppOrigin(value)).toThrow("APP_ORIGIN");
  });
});
