import { randomBytes } from "node:crypto";
import { Inject, Injectable, Logger } from "@nestjs/common";
import { safeReturnPathSchema } from "@kids-books/shared";
import { z } from "zod";
import { parseAppOrigin } from "../common/app-origin";
import { AUTH_CONFIG_SOURCE, requireConfigValue } from "./auth.config";
import {
  LINK_ACCOUNTS_BY_VERIFIED_EMAIL,
  OAUTH_STATE_TTL_SECONDS,
  SESSION_TTL_SECONDS
} from "./auth.constants";
import type {
  GoogleOAuthConfigKey,
  GoogleOAuthConfigSource,
  GoogleOAuthReadiness,
  GoogleOAuthStartResponse
} from "./auth.interfaces";
import {
  AUTH_USER_REPOSITORY,
  type AuthUserRecord,
  type AuthUserRepository,
  type GoogleUserData
} from "./auth.repository";
import type { CookieOptions } from "./cookies";
import { GoogleOAuthClient, type GoogleProfile } from "./google-oauth.client";
import { SessionService } from "./session.service";
import {
  createSignedToken,
  nowInSeconds,
  readSignedToken
} from "./signed-token";

const stateClaimsSchema = z.object({
  returnTo: z.string(),
  nonce: z.string().min(1),
  exp: z.number().int()
});

const maximumDisplayNameLength = 100;

export interface GoogleSignInStart {
  readonly authorizationUrl: string;
  readonly stateNonce: string;
  readonly stateCookieOptions: CookieOptions;
}

export interface GoogleCallbackInput {
  readonly code?: unknown;
  readonly state?: unknown;
  readonly error?: unknown;
  readonly browserNonce?: string;
}

export interface GoogleCallbackResult {
  readonly redirectUrl: string;
  readonly session?: {
    readonly token: string;
    readonly options: CookieOptions;
  };
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  private readonly requiredConfiguration = [
    "GOOGLE_CLIENT_ID",
    "GOOGLE_CLIENT_SECRET",
    "GOOGLE_CALLBACK_URL",
    "AUTH_SESSION_SECRET",
    "APP_ORIGIN"
  ] as const;

  public constructor(
    @Inject(AUTH_CONFIG_SOURCE)
    private readonly config: GoogleOAuthConfigSource,
    @Inject(GoogleOAuthClient) private readonly google: GoogleOAuthClient,
    @Inject(SessionService) private readonly sessions: SessionService,
    @Inject(AUTH_USER_REPOSITORY) private readonly users: AuthUserRepository
  ) {}

  public getGoogleOAuthReadiness(): GoogleOAuthReadiness {
    const missingConfiguration = this.requiredConfiguration.filter(
      (key) => !this.config.getValue(key)
    );

    return {
      provider: "google",
      protocol: "oauth2",
      callbackPath: "/auth/google/callback",
      requiredConfiguration: this.requiredConfiguration,
      missingConfiguration,
      configured: missingConfiguration.length === 0,
      implementationStatus:
        missingConfiguration.length === 0
          ? "ready-for-provider"
          : "configuration-required"
    };
  }

  public getGoogleOAuthStartContract(): GoogleOAuthStartResponse {
    const readiness = this.getGoogleOAuthReadiness();

    return {
      provider: "google",
      status: readiness.configured ? "ready" : "configuration-required",
      callbackPath: "/auth/google/callback",
      missingConfiguration: readiness.missingConfiguration
    };
  }

  public startGoogleSignIn(returnTo: unknown): GoogleSignInStart {
    const stateNonce = randomBytes(32).toString("base64url");
    const state = createSignedToken(
      {
        returnTo: safeReturnPathSchema.parse(returnTo),
        nonce: stateNonce,
        exp: nowInSeconds() + OAUTH_STATE_TTL_SECONDS
      },
      "oauth-state",
      this.requireValue("AUTH_SESSION_SECRET")
    );

    return {
      authorizationUrl: this.google.buildAuthorizationUrl(state),
      stateNonce,
      stateCookieOptions: this.cookieOptions(OAUTH_STATE_TTL_SECONDS)
    };
  }

  public async completeGoogleSignIn(
    input: GoogleCallbackInput
  ): Promise<GoogleCallbackResult> {
    const state =
      typeof input.state === "string"
        ? readSignedToken(
            input.state,
            "oauth-state",
            this.requireValue("AUTH_SESSION_SECRET"),
            stateClaimsSchema
          )
        : null;
    const returnTo = safeReturnPathSchema.parse(state?.returnTo ?? "/dashboard");

    if (
      !state ||
      state.nonce !== input.browserNonce ||
      input.error !== undefined ||
      typeof input.code !== "string" ||
      !input.code
    ) {
      return this.failedSignIn(returnTo);
    }

    try {
      const profile = await this.google.fetchProfile(input.code);

      if (!profile.email_verified) {
        return this.failedSignIn(returnTo);
      }

      const user = await this.saveParent(profile);

      return {
        redirectUrl: `${this.getAppOrigin()}${returnTo}`,
        session: {
          token: this.sessions.createToken({
            parentId: user.id,
            email: user.email,
            displayName:
              user.displayName?.slice(0, maximumDisplayNameLength) || "Parent",
            role: user.role === "ADMIN" ? "admin" : "guardian"
          }),
          options: this.cookieOptions(SESSION_TTL_SECONDS)
        }
      };
    } catch {
      // The cause is withheld because it can carry codes, tokens or emails.
      this.logger.warn("Google sign-in could not be completed.");
      return this.failedSignIn(returnTo);
    }
  }

  /** Attributes used both to set and to clear auth cookies. */
  public cookieOptions(maxAgeSeconds?: number): CookieOptions {
    return {
      httpOnly: true,
      sameSite: "lax",
      secure:
        this.getAppOrigin().startsWith("https://") ||
        this.requireValue("GOOGLE_CALLBACK_URL").startsWith("https://"),
      path: "/",
      ...(maxAgeSeconds === undefined ? {} : { maxAge: maxAgeSeconds * 1000 })
    };
  }

  private async saveParent(profile: GoogleProfile): Promise<AuthUserRecord> {
    const data: GoogleUserData = {
      googleSubject: profile.sub,
      email: profile.email,
      ...(profile.name ? { displayName: profile.name } : {})
    };
    const bySubject = await this.users.findByGoogleSubject(profile.sub);

    if (bySubject) {
      return this.users.update(bySubject.id, data);
    }

    const byEmail = await this.users.findByEmail(profile.email);

    if (!byEmail) {
      return this.users.create(data);
    }

    // An account already bound to another Google identity is never re-bound.
    if (!LINK_ACCOUNTS_BY_VERIFIED_EMAIL || byEmail.googleSubject) {
      throw new Error("An account with this email cannot be linked.");
    }

    return this.users.update(byEmail.id, data);
  }

  private failedSignIn(returnTo: string): GoogleCallbackResult {
    return {
      redirectUrl: `${this.getAppOrigin()}/login?returnTo=${encodeURIComponent(
        returnTo
      )}&error=google`
    };
  }

  private getAppOrigin(): string {
    return parseAppOrigin(this.requireValue("APP_ORIGIN"));
  }

  private requireValue(key: GoogleOAuthConfigKey): string {
    return requireConfigValue(this.config, key);
  }
}
