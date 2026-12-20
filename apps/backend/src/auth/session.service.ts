import { Inject, Injectable } from "@nestjs/common";
import { SESSION_COOKIE_NAME } from "@kids-books/shared";
import { z } from "zod";
import { AUTH_CONFIG_SOURCE, requireConfigValue } from "./auth.config";
import { SESSION_TTL_SECONDS } from "./auth.constants";
import type { GoogleOAuthConfigSource } from "./auth.interfaces";
import type { AuthenticatedParentContext } from "./authenticated-parent";
import { readCookie } from "./cookies";
import {
  createSignedToken,
  nowInSeconds,
  readSignedToken
} from "./signed-token";

const sessionClaimsSchema = z.object({
  sub: z.string().min(1),
  email: z.string().min(1),
  name: z.string().min(1),
  role: z.enum(["guardian", "admin"]),
  exp: z.number().int()
});

export type ParentSession = AuthenticatedParentContext & {
  readonly displayName: string;
};

@Injectable()
export class SessionService {
  public constructor(
    @Inject(AUTH_CONFIG_SOURCE)
    private readonly config: GoogleOAuthConfigSource
  ) {}

  public createToken(session: ParentSession): string {
    return createSignedToken(
      {
        sub: session.parentId,
        email: session.email,
        name: session.displayName,
        role: session.role,
        exp: nowInSeconds() + SESSION_TTL_SECONDS
      },
      "session",
      requireConfigValue(this.config, "AUTH_SESSION_SECRET")
    );
  }

  public readSession(cookieHeader: string | undefined): ParentSession | null {
    const token = readCookie(cookieHeader, SESSION_COOKIE_NAME);
    const secret = this.config.getValue("AUTH_SESSION_SECRET")?.trim();

    if (!token || !secret) {
      return null;
    }

    const claims = readSignedToken(token, "session", secret, sessionClaimsSchema);

    return claims
      ? {
          parentId: claims.sub,
          email: claims.email,
          role: claims.role,
          displayName: claims.name
        }
      : null;
  }
}
