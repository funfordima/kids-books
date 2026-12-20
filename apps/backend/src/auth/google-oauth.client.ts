import { Inject, Injectable } from "@nestjs/common";
import { z } from "zod";
import { AUTH_CONFIG_SOURCE, requireConfigValue } from "./auth.config";
import type { GoogleOAuthConfigSource } from "./auth.interfaces";

const requestTimeoutMs = 8_000;

const tokenResponseSchema = z.object({ access_token: z.string().min(1) });

const profileSchema = z.object({
  sub: z.string().min(1),
  email: z.email().transform((email) => email.toLowerCase()),
  email_verified: z.boolean(),
  name: z.string().optional()
});

export type GoogleProfile = z.infer<typeof profileSchema>;

/** Errors are deliberately generic: provider payloads must not reach logs. */
@Injectable()
export class GoogleOAuthClient {
  public constructor(
    @Inject(AUTH_CONFIG_SOURCE)
    private readonly config: GoogleOAuthConfigSource
  ) {}

  public buildAuthorizationUrl(state: string): string {
    const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    url.searchParams.set("client_id", this.requireValue("GOOGLE_CLIENT_ID"));
    url.searchParams.set(
      "redirect_uri",
      this.requireValue("GOOGLE_CALLBACK_URL")
    );
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", "openid email profile");
    url.searchParams.set("state", state);
    url.searchParams.set("prompt", "select_account");
    return url.toString();
  }

  public async fetchProfile(code: string): Promise<GoogleProfile> {
    const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: this.requireValue("GOOGLE_CLIENT_ID"),
        client_secret: this.requireValue("GOOGLE_CLIENT_SECRET"),
        redirect_uri: this.requireValue("GOOGLE_CALLBACK_URL"),
        grant_type: "authorization_code"
      }),
      signal: AbortSignal.timeout(requestTimeoutMs)
    });

    if (!tokenResponse.ok) {
      throw new Error("Google token exchange failed.");
    }

    const token = tokenResponseSchema.parse(await tokenResponse.json());
    const profileResponse = await fetch(
      "https://openidconnect.googleapis.com/v1/userinfo",
      {
        headers: { authorization: `Bearer ${token.access_token}` },
        signal: AbortSignal.timeout(requestTimeoutMs)
      }
    );

    if (!profileResponse.ok) {
      throw new Error("Google profile lookup failed.");
    }

    return profileSchema.parse(await profileResponse.json());
  }

  private requireValue(
    key: "GOOGLE_CLIENT_ID" | "GOOGLE_CLIENT_SECRET" | "GOOGLE_CALLBACK_URL"
  ): string {
    return requireConfigValue(this.config, key);
  }
}
