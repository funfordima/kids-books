import { MONTHLY_BOOK_LIMIT } from "@kids-books/shared";

export { MONTHLY_BOOK_LIMIT };

/** The calendar month in UTC that holds `now`; `end` is the next month start. */
export const utcMonthWindow = (now: Date): { start: Date; end: Date } => ({
  start: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
  end: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1))
});
