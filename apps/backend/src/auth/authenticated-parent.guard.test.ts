import type {
  ContextType,
  ExecutionContext,
  Type
} from "@nestjs/common";
import { UnauthorizedException } from "@nestjs/common";
import { describe, expect, it } from "vitest";
import type { AuthenticatedRequest } from "./authenticated-parent";
import { AuthenticatedParentGuard } from "./authenticated-parent.guard";
import { SessionService } from "./session.service";

class StubExecutionContext implements ExecutionContext {
  public constructor(private readonly request: AuthenticatedRequest) {}

  public getClass<T = Type<unknown>>(): T {
    return class {} as T;
  }

  public getHandler(): () => void {
    return () => undefined;
  }

  public getArgs<T extends unknown[] = unknown[]>(): T {
    return [this.request] as T;
  }

  public getArgByIndex<T = unknown>(index: number): T {
    return this.getArgs()[index] as T;
  }

  public getType<TContext extends string = ContextType>(): TContext {
    return "http" as TContext;
  }

  public switchToHttp(): ReturnType<ExecutionContext["switchToHttp"]> {
    return {
      getRequest: <T = AuthenticatedRequest>() => this.request as T,
      getResponse: <T = unknown>() => undefined as T,
      getNext: <T = unknown>() => undefined as T
    };
  }

  public switchToRpc(): never {
    throw new Error("RPC context is not used in these tests.");
  }

  public switchToWs(): never {
    throw new Error("WebSocket context is not used in these tests.");
  }
}

const sessions = new SessionService({
  getValue: () => "test-session-secret-0123456789abcdef"
});
const createGuard = () => new AuthenticatedParentGuard(sessions);

describe("AuthenticatedParentGuard", () => {
  it("fails closed when no authenticated parent context exists", () => {
    expect(() =>
      createGuard().canActivate(new StubExecutionContext({}))
    ).toThrow(UnauthorizedException);
  });

  it("allows requests with an authenticated parent context", () => {
    expect(
      createGuard().canActivate(
        new StubExecutionContext({
          parent: {
            parentId: "parent-123",
            email: "parent@example.local",
            role: "guardian"
          }
        })
      )
    ).toBe(true);
  });

  it("builds the parent context from a valid session cookie only", () => {
    const token = sessions.createToken({
      parentId: "parent-123",
      email: "parent@example.local",
      role: "guardian",
      displayName: "Parent"
    });
    const request: AuthenticatedRequest & { headers: { cookie: string } } = {
      headers: { cookie: `other=1; kids_books_session=${token}` }
    };

    expect(createGuard().canActivate(new StubExecutionContext(request))).toBe(
      true
    );
    expect(request.parent).toEqual({
      parentId: "parent-123",
      email: "parent@example.local",
      role: "guardian"
    });
  });
});
