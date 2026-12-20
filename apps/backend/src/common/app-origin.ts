const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Accepts https, or plain http on a loopback host only. */
export function isSecureOrLoopbackUrl(url: URL): boolean {
  return (
    url.protocol === "https:" ||
    (url.protocol === "http:" && loopbackHosts.has(url.hostname))
  );
}

/** Returns the normalized origin, rejecting anything that is not a bare origin. */
export function parseAppOrigin(value: string): string {
  const url = URL.canParse(value) ? new URL(value) : null;

  if (
    !url ||
    !isSecureOrLoopbackUrl(url) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new Error("APP_ORIGIN must be an https or localhost origin.");
  }

  return url.origin;
}
