import { describe, expect, it, vi } from "vitest";
import {
  QUEUED_JOB_MIN_AGE_MS,
  reconcileQueuedBooks,
  type QueuedBookJob
} from "./queue-reconciliation";

const job = (state: string, index = 0): QueuedBookJob => ({
  id: `${state}-${index}`,
  bookId: `book-${state}-${index}`,
  externalJobId: state
});

const setup = (...pages: QueuedBookJob[][]) => {
  const store = {
    listQueuedBookJobs: vi.fn().mockResolvedValue([]),
    failQueuedBook: vi.fn().mockResolvedValue(true)
  };
  pages.forEach((page) => store.listQueuedBookJobs.mockResolvedValueOnce(page));
  // The external ID of each test job names its queue state.
  const queue = {
    getJobState: vi.fn((id: string) => Promise.resolve(id))
  };

  return { store, queue };
};

describe("queued book reconciliation", () => {
  it("fails only jobs the queue gave up on or lost", async () => {
    const states = [
      "failed",
      "unknown",
      "waiting",
      "active",
      "delayed",
      "prioritized",
      "waiting-children",
      "completed"
    ];
    const { store, queue } = setup(states.map((state) => job(state)));
    const now = new Date();

    await expect(reconcileQueuedBooks(store, queue, now)).resolves.toBe(2);

    expect(store.listQueuedBookJobs).toHaveBeenCalledWith(
      expect.objectContaining({
        createdBefore: new Date(now.getTime() - QUEUED_JOB_MIN_AGE_MS)
      })
    );
    expect(store.failQueuedBook.mock.calls.map(([input]): unknown => input)).toEqual([
      {
        bookId: "book-failed-0",
        jobId: "failed-0",
        errorCode: "GENERATION_FAILED"
      },
      {
        bookId: "book-unknown-0",
        jobId: "unknown-0",
        errorCode: "GENERATION_QUEUE_FAILED"
      }
    ]);
  });

  it("reaches lost jobs behind a long healthy backlog", async () => {
    const backlog = Array.from({ length: 100 }, (_value, index) =>
      job("waiting", index)
    );
    const { store, queue } = setup(backlog, [job("failed")]);

    await expect(reconcileQueuedBooks(store, queue)).resolves.toBe(1);
    expect(store.listQueuedBookJobs).toHaveBeenLastCalledWith(
      expect.objectContaining({ afterId: "waiting-99" })
    );
  });

  it("changes nothing when the queue cannot be read", async () => {
    const { store, queue } = setup([job("failed")]);
    queue.getJobState.mockRejectedValue(new Error("Redis is down"));

    await expect(reconcileQueuedBooks(store, queue)).rejects.toThrow();
    expect(store.failQueuedBook).not.toHaveBeenCalled();
  });
});
