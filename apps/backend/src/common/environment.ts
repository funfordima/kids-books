import { isSecureOrLoopbackUrl, parseAppOrigin } from "./app-origin";

export const requiredEnvironmentVariables = [
  "DATABASE_URL",
  "APP_ORIGIN",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "GOOGLE_CALLBACK_URL",
  "AUTH_SESSION_SECRET",
  "STRIPE_SECRET_KEY",
  "STRIPE_WEBHOOK_SECRET",
  "STRIPE_MONTHLY_PRICE_ID"
] as const;

export const minimumSessionSecretLength = 32;

/** Error messages name variables only and must never include their values. */
export class ConfigurationError extends Error {}

export function assertRequiredEnvironment(
  env: Readonly<Record<string, string | undefined>>
): void {
  const missing = requiredEnvironmentVariables.filter(
    (name) => !env[name]?.trim()
  );

  if (missing.length > 0) {
    throw new ConfigurationError(
      `Missing required environment variables: ${missing.join(", ")}`
    );
  }

  try {
    parseAppOrigin(env.APP_ORIGIN?.trim() ?? "");
  } catch {
    throw new ConfigurationError(
      "APP_ORIGIN must be an https or localhost origin."
    );
  }

  const callbackUrl = env.GOOGLE_CALLBACK_URL?.trim() ?? "";

  if (
    !URL.canParse(callbackUrl) ||
    !isSecureOrLoopbackUrl(new URL(callbackUrl))
  ) {
    throw new ConfigurationError(
      "GOOGLE_CALLBACK_URL must be an https or localhost URL."
    );
  }

  if (
    (env.AUTH_SESSION_SECRET?.trim().length ?? 0) < minimumSessionSecretLength
  ) {
    throw new ConfigurationError(
      `AUTH_SESSION_SECRET must be at least ${minimumSessionSecretLength} characters.`
    );
  }
}
