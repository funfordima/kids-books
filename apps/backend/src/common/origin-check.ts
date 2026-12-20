export interface OriginCheckRequest {
  readonly method: string;
  readonly path: string;
  readonly headers: { readonly origin?: string };
}

export interface OriginCheckResponse {
  status(code: number): { json(body: unknown): void };
}

const safeMethods = new Set(["GET", "HEAD", "OPTIONS"]);

// Server-to-server and authenticated by the Stripe signature instead of a cookie.
const signedWebhookPaths = new Set(["/billing/webhook"]);

/** Rejects state-changing requests that do not come from the frontend origin. */
export function createOriginCheck(appOrigin: string) {
  return (
    request: OriginCheckRequest,
    response: OriginCheckResponse,
    next: () => void
  ): void => {
    if (
      safeMethods.has(request.method) ||
      signedWebhookPaths.has(request.path) ||
      request.headers.origin === appOrigin
    ) {
      next();
      return;
    }

    response
      .status(403)
      .json({ statusCode: 403, message: "Request origin is not allowed." });
  };
}
