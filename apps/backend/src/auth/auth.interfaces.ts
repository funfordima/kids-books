export type GoogleOAuthConfigKey =
  | "GOOGLE_CLIENT_ID"
  | "GOOGLE_CLIENT_SECRET"
  | "GOOGLE_CALLBACK_URL"
  | "AUTH_SESSION_SECRET"
  | "APP_ORIGIN";

export interface GoogleOAuthConfigSource {
  getValue(key: GoogleOAuthConfigKey): string | undefined;
}

export interface GoogleOAuthReadiness {
  provider: "google";
  protocol: "oauth2";
  callbackPath: "/auth/google/callback";
  requiredConfiguration: readonly GoogleOAuthConfigKey[];
  missingConfiguration: readonly GoogleOAuthConfigKey[];
  configured: boolean;
  implementationStatus: "ready-for-provider" | "configuration-required";
}

export interface GoogleOAuthStartResponse {
  provider: "google";
  status: "ready" | "configuration-required";
  callbackPath: "/auth/google/callback";
  missingConfiguration: readonly GoogleOAuthConfigKey[];
}

export interface AuthSessionResponse {
  userId: string;
  displayName: string;
}
