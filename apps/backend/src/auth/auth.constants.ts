/** Session lifetime. Sessions are stateless: there is no server-side revocation. */
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;

export const OAUTH_STATE_TTL_SECONDS = 60 * 10;

/** Attach a Google subject to an existing account that has the same verified email. */
export const LINK_ACCOUNTS_BY_VERIFIED_EMAIL = true;

/** Binds the OAuth `state` value to the browser that started sign-in. */
export const OAUTH_STATE_COOKIE_NAME = "kids_books_oauth_state";
