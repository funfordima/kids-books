import {
  bookMonthlyLimitErrorSchema,
  bookWizardSchema,
  MONTHLY_BOOK_LIMIT,
  safeReturnPathSchema,
  type BookWizardConfig,
  type BookDetail,
  type BookWizardInput,
  type LibraryBook,
  type PdfDownload,
  type PdfExportCreated,
  type SubmittedBook
} from "@kids-books/shared";

export type {
  BookDetail,
  LibraryBook,
  PdfDownload,
  PdfExportCreated,
  SubmittedBook
};

/** The export call renders synchronously (the API allows up to 60 s). */
export const PDF_EXPORT_TIMEOUT_MS = 70_000;

const DEFAULT_TIMEOUT_MS = 8_000;

export type ClientErrorCode =
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "rate_limited"
  | "monthly_limit_reached"
  | "validation_error"
  | "unavailable";

export interface ClientError {
  code: ClientErrorCode;
  message: string;
}

export type ClientResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: ClientError };

export interface ParentSession {
  userId: string;
  displayName: string;
}

export interface PublicTemplate {
  id: string;
  title: string;
  ageGroup: string;
  storyType: string;
}

export const getApiBaseUrl = (): string =>
  process.env.NEXT_PUBLIC_API_BASE_URL?.replace(/\/$/u, "") ?? "";

export const normalizeReturnPath = (value: string | null): string =>
  safeReturnPathSchema.parse(value ?? "/");

export const mapStatusToError = (status: number): ClientError => {
  if (status === 401) {
    return { code: "unauthorized", message: "Please sign in to continue." };
  }

  if (status === 403) {
    return { code: "forbidden", message: "This content is not available." };
  }

  if (status === 404) {
    return { code: "not_found", message: "We could not find this page." };
  }

  if (status === 409) {
    return {
      code: "conflict",
      message: "This is already in progress. Try again in a moment."
    };
  }

  if (status === 429) {
    return { code: "rate_limited", message: "Please wait and try again." };
  }

  if (status === 400 || status === 422) {
    return {
      code: "validation_error",
      message: "Please review the highlighted fields."
    };
  }

  return {
    code: "unavailable",
    message: "The service is temporarily unavailable."
  };
};

const resetDateFormat = new Intl.DateTimeFormat("en-US", {
  dateStyle: "long",
  timeZone: "UTC"
});

/** Other 429 responses keep the generic "wait and try again" message. */
const mapErrorResponse = async (response: Response): Promise<ClientError> => {
  if (response.status === 429) {
    const body: unknown = await response.json().catch(() => null);
    const limit = bookMonthlyLimitErrorSchema.safeParse(body);

    if (limit.success) {
      const resetDate = resetDateFormat.format(new Date(limit.data.resetsAt));

      return {
        code: "monthly_limit_reached",
        message: `You have reached the limit of ${MONTHLY_BOOK_LIMIT} books this month. You can create new books again on ${resetDate} at 00:00 UTC.`
      };
    }
  }

  return mapStatusToError(response.status);
};

export interface ApiFetchOptions {
  /** Abort after this many milliseconds (default 8 s). */
  timeoutMs?: number;
}

export async function apiFetch<T>(
  path: string,
  init?: RequestInit,
  options?: ApiFetchOptions
): Promise<ClientResult<T>> {
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    options?.timeoutMs ?? DEFAULT_TIMEOUT_MS
  );

  try {
    const response = await fetch(`${getApiBaseUrl()}${path}`, {
      ...init,
      credentials: "include",
      signal: controller.signal,
      headers: {
        "content-type": "application/json",
        ...init?.headers
      }
    });

    if (!response.ok) {
      return { ok: false, error: await mapErrorResponse(response) };
    }

    return { ok: true, data: (await response.json()) as T };
  } catch {
    return {
      ok: false,
      error: {
        code: "unavailable",
        message: "The service is temporarily unavailable."
      }
    };
  } finally {
    clearTimeout(timeout);
  }
}

export const getSession = (
  init?: RequestInit
): Promise<ClientResult<ParentSession>> =>
  apiFetch<ParentSession>("/auth/session", { ...init, cache: "no-store" });

export const getPublicTemplates = (): Promise<ClientResult<PublicTemplate[]>> =>
  apiFetch<PublicTemplate[]>("/templates/public", { cache: "no-store" });

export const getLibrary = (
  init?: RequestInit
): Promise<ClientResult<LibraryBook[]>> =>
  apiFetch<LibraryBook[]>("/books", { ...init, cache: "no-store" });

/** Book ids are uuids; anything else is never sent to the API or put in a URL. */
const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export const isBookId = (value: string): boolean => uuidPattern.test(value);

const notFound = <T>(): ClientResult<T> => ({
  ok: false,
  error: mapStatusToError(404)
});

export const getBook = (
  bookId: string,
  init?: RequestInit
): Promise<ClientResult<BookDetail>> =>
  isBookId(bookId)
    ? apiFetch<BookDetail>(`/books/${bookId}`, { ...init, cache: "no-store" })
    : Promise.resolve(notFound());

export const createPdfExport = (
  bookId: string
): Promise<ClientResult<PdfExportCreated>> =>
  isBookId(bookId)
    ? apiFetch<PdfExportCreated>(
        `/books/${bookId}/pdf-exports`,
        { method: "POST", cache: "no-store" },
        { timeoutMs: PDF_EXPORT_TIMEOUT_MS }
      )
    : Promise.resolve(notFound());

export const getPdfDownload = (
  bookId: string,
  exportId: string
): Promise<ClientResult<PdfDownload>> =>
  isBookId(bookId) && isBookId(exportId)
    ? apiFetch<PdfDownload>(
        `/books/${bookId}/pdf-exports/${exportId}/download`,
        { cache: "no-store" }
      )
    : Promise.resolve(notFound());

export const signOut = async (): Promise<boolean> => {
  try {
    const response = await fetch(`${getApiBaseUrl()}/auth/logout`, {
      method: "POST",
      credentials: "include"
    });

    return response.ok;
  } catch {
    return false;
  }
};

export const startLogin = (returnTo: string): string =>
  `${getApiBaseUrl()}/auth/google/start?returnTo=${encodeURIComponent(
    normalizeReturnPath(returnTo)
  )}`;

export const submitBookRequest = (
  input: BookWizardInput
): Promise<ClientResult<SubmittedBook>> => {
  const parsed = bookWizardSchema.safeParse(input);

  if (!parsed.success) {
    return Promise.resolve({
      ok: false,
      error: {
        code: "validation_error",
        message: "Please review the highlighted fields."
      }
    });
  }

  return apiFetch<SubmittedBook>("/books", {
    method: "POST",
    body: JSON.stringify(parsed.data satisfies BookWizardConfig)
  });
};
