import type { CanActivate, ExecutionContext } from "@nestjs/common";
import { Inject, Injectable, UnauthorizedException } from "@nestjs/common";
import type { AuthenticatedParentContext } from "./authenticated-parent";
import { SessionService } from "./session.service";

interface GuardedRequest {
  readonly headers?: { readonly cookie?: string };
  parent?: AuthenticatedParentContext;
}

@Injectable()
export class AuthenticatedParentGuard implements CanActivate {
  public constructor(
    @Inject(SessionService) private readonly sessions: SessionService
  ) {}

  public canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<GuardedRequest>();

    if (request.parent) {
      return true;
    }

    const session = this.sessions.readSession(request.headers?.cookie);

    if (!session) {
      throw new UnauthorizedException("Authenticated parent context required.");
    }

    request.parent = {
      parentId: session.parentId,
      email: session.email,
      role: session.role
    };

    return true;
  }
}
