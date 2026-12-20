import { createHmac, timingSafeEqual } from "node:crypto";
import type { z } from "zod";

export type TokenPurpose = "session" | "oauth-state";

// Each purpose has its own derived key, so a token cannot be replayed as another kind.
function sign(payload: string, purpose: TokenPurpose, secret: string): Buffer {
  const key = createHmac("sha256", secret)
    .update(`kids-books:${purpose}`)
    .digest();
  return createHmac("sha256", key).update(payload).digest();
}

export function createSignedToken(
  claims: object,
  purpose: TokenPurpose,
  secret: string
): string {
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return `${payload}.${sign(payload, purpose, secret).toString("base64url")}`;
}

/** Returns claims only for an untampered, unexpired token that matches the schema. */
export function readSignedToken<T extends { readonly exp: number }>(
  token: string,
  purpose: TokenPurpose,
  secret: string,
  schema: z.ZodType<T>
): T | null {
  const [payload, signature, ...rest] = token.split(".");

  if (!payload || !signature || rest.length > 0) {
    return null;
  }

  const actual = Buffer.from(signature, "base64url");
  const expected = sign(payload, purpose, secret);

  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    return null;
  }

  try {
    const claims = schema.safeParse(
      JSON.parse(Buffer.from(payload, "base64url").toString("utf8"))
    );

    return claims.success && claims.data.exp > nowInSeconds()
      ? claims.data
      : null;
  } catch {
    return null;
  }
}

export function nowInSeconds(): number {
  return Math.floor(Date.now() / 1000);
}
