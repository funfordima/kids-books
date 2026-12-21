import { libraryBookStatuses } from "@kids-books/shared";
import { describe, expect, it } from "vitest";
import {
  bookPath,
  getBookStatusLabel,
  isBookInProgress
} from "./book-status";

describe("book status helper", () => {
  it("has a plain-language label for every status", () => {
    expect(libraryBookStatuses.map(getBookStatusLabel)).toEqual([
      "Waiting to start",
      "Being written",
      "Ready",
      "Could not be created"
    ]);
  });

  it("treats only queued and generating books as in progress", () => {
    expect(libraryBookStatuses.filter(isBookInProgress)).toEqual([
      "queued",
      "generating"
    ]);
  });

  it("builds the reader path from the id only", () => {
    expect(bookPath("3f2b8c1e-5a7d-4e29-9c4f-0a1b2c3d4e5f")).toBe(
      "/book/3f2b8c1e-5a7d-4e29-9c4f-0a1b2c3d4e5f"
    );
  });
});
