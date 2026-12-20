import { SESSION_COOKIE_NAME } from "@kids-books/shared";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import {
  getSession,
  normalizeReturnPath,
  type ParentSession
} from "./backend-client";

/**
 * Server-side fetches do not carry the browser's cookies, so pages forward the
 * session cookie (and only that one) to the API.
 */
export const getSessionRequestInit = async (): Promise<RequestInit> => {
  const session = (await cookies()).get(SESSION_COOKIE_NAME);

  return session
    ? { headers: { cookie: `${SESSION_COOKIE_NAME}=${session.value}` } }
    : {};
};

export const requireParentSession = async (
  returnTo: string
): Promise<ParentSession> => {
  const session = await getSession(await getSessionRequestInit());

  if (!session.ok) {
    redirect(
      `/login?returnTo=${encodeURIComponent(normalizeReturnPath(returnTo))}`
    );
  }

  return session.data;
};
