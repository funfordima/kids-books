import {
  Controller,
  Get,
  HttpCode,
  Inject,
  Post,
  Query,
  Req,
  Res,
  UnauthorizedException
} from "@nestjs/common";
import { SESSION_COOKIE_NAME } from "@kids-books/shared";
import { OAUTH_STATE_COOKIE_NAME } from "./auth.constants";
import type {
  AuthSessionResponse,
  GoogleOAuthReadiness,
  GoogleOAuthStartResponse
} from "./auth.interfaces";
import { AuthService } from "./auth.service";
import { readCookie, type CookieOptions } from "./cookies";
import { SessionService } from "./session.service";

interface CookieRequest {
  readonly headers: { readonly cookie?: string };
}

interface CookieResponse {
  cookie(name: string, value: string, options: CookieOptions): void;
  clearCookie(name: string, options: CookieOptions): void;
  redirect(url: string): void;
}

@Controller("auth")
export class AuthController {
  public constructor(
    @Inject(AuthService) private readonly authService: AuthService,
    @Inject(SessionService) private readonly sessions: SessionService
  ) {}

  @Get("google/readiness")
  public getGoogleOAuthReadiness(): GoogleOAuthReadiness {
    return this.authService.getGoogleOAuthReadiness();
  }

  @Get("google")
  public getGoogleOAuthStartContract(): GoogleOAuthStartResponse {
    return this.authService.getGoogleOAuthStartContract();
  }

  @Get("google/start")
  public startGoogleSignIn(
    @Query("returnTo") returnTo: unknown,
    @Res() response: CookieResponse
  ): void {
    const start = this.authService.startGoogleSignIn(returnTo);

    response.cookie(
      OAUTH_STATE_COOKIE_NAME,
      start.stateNonce,
      start.stateCookieOptions
    );
    response.redirect(start.authorizationUrl);
  }

  @Get("google/callback")
  public async completeGoogleSignIn(
    @Query("code") code: unknown,
    @Query("state") state: unknown,
    @Query("error") error: unknown,
    @Req() request: CookieRequest,
    @Res() response: CookieResponse
  ): Promise<void> {
    const result = await this.authService.completeGoogleSignIn({
      code,
      state,
      error,
      browserNonce: readCookie(request.headers.cookie, OAUTH_STATE_COOKIE_NAME)
    });

    response.clearCookie(
      OAUTH_STATE_COOKIE_NAME,
      this.authService.cookieOptions()
    );

    if (result.session) {
      response.cookie(
        SESSION_COOKIE_NAME,
        result.session.token,
        result.session.options
      );
    }

    response.redirect(result.redirectUrl);
  }

  @Get("session")
  public getSession(@Req() request: CookieRequest): AuthSessionResponse {
    const session = this.sessions.readSession(request.headers.cookie);

    if (!session) {
      throw new UnauthorizedException("Authenticated session required.");
    }

    return { userId: session.parentId, displayName: session.displayName };
  }

  @Post("logout")
  @HttpCode(204)
  public signOut(@Res({ passthrough: true }) response: CookieResponse): void {
    response.clearCookie(SESSION_COOKIE_NAME, this.authService.cookieOptions());
  }
}
