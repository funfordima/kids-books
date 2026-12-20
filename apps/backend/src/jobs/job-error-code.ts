import { QUEUE_UNAVAILABLE_ERROR_CODE } from "../books/book-status";

const publicErrorCodes: ReadonlySet<string> = new Set([
  QUEUE_UNAVAILABLE_ERROR_CODE,
  "GENERATION_CONFIG_INVALID",
  "GENERATION_INPUT_FLAGGED",
  "GENERATION_OUTPUT_FLAGGED",
  "GENERATION_SCHEMA_INVALID",
  "GENERATION_PROVIDER_TIMEOUT",
  "GENERATION_PROVIDER_RATE_LIMIT",
  "GENERATION_PROVIDER_UNAVAILABLE",
  "GENERATION_PROVIDER_REJECTED",
  "GENERATION_PERSISTENCE_FAILED",
  "GENERATION_QUEUE_FAILED"
]);

/** Stored text outside the known codes may be a raw provider message. */
export const sanitizeJobErrorCode = (code: string | null): string | null => {
  if (code === null) {
    return null;
  }

  return publicErrorCodes.has(code) ? code : "GENERATION_FAILED";
};
