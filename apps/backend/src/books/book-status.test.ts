import { describe, expect, it } from "vitest";
import {
  ENQUEUE_CONFIRMATION_GRACE_MS,
  isLostJob,
  toJobStatus,
  toLibraryStatus,
  type StoredJobState
} from "./book-status";

const now = new Date("2026-01-01T12:00:00Z");
const job = (overrides: Partial<StoredJobState> = {}): StoredJobState => ({
  status: "QUEUED",
  externalJobId: "book-1",
  createdAt: now,
  ...overrides
});
const unconfirmed = (ageMs: number) =>
  job({ externalJobId: null, createdAt: new Date(now.getTime() - ageMs) });

describe("stored status mapping", () => {
  it.each([
    ["DRAFT", job(), "queued"],
    ["DRAFT", job({ status: "ACTIVE" }), "generating"],
    ["DRAFT", job({ status: "COMPLETED" }), "generating"],
    ["GENERATING", job(), "generating"],
    ["GENERATING", job({ status: "COMPLETED" }), "generating"],
    ["READY", job({ status: "COMPLETED" }), "completed"],
    ["READY", undefined, "completed"],
    ["FAILED", job(), "failed"],
    ["DRAFT", job({ status: "FAILED" }), "failed"],
    ["GENERATING", job({ status: "CANCELED" }), "failed"],
    ["DRAFT", job({ status: "EXPIRED" }), "failed"]
  ] as const)("maps %s with its job", (bookStatus, stored, expected) => {
    expect(toLibraryStatus(bookStatus, stored, now)).toBe(expected);
  });

  it("never shows queued or generating without a job", () => {
    expect(toLibraryStatus("DRAFT", undefined, now)).toBe("failed");
    expect(toLibraryStatus("GENERATING", undefined, now)).toBe("failed");
  });

  it("treats a job the queue never confirmed as lost after the grace period", () => {
    const fresh = unconfirmed(1000);
    const stale = unconfirmed(ENQUEUE_CONFIRMATION_GRACE_MS + 1);

    expect(toLibraryStatus("DRAFT", fresh, now)).toBe("queued");
    expect(toLibraryStatus("DRAFT", stale, now)).toBe("failed");
    expect(isLostJob({ ...stale, status: "ACTIVE" }, now)).toBe(false);
  });

  it("maps job states", () => {
    expect(toJobStatus("QUEUED")).toBe("queued");
    expect(toJobStatus("ACTIVE")).toBe("generating");
    expect(toJobStatus("COMPLETED")).toBe("completed");
    expect(toJobStatus("EXPIRED")).toBe("failed");
  });
});
