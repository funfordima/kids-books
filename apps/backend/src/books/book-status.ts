import type { LibraryBookStatus } from "@kids-books/shared";
import type { BookStatus, JobStatus } from "../generated/prisma/enums";

/** How long a new job may wait for queue confirmation before it counts as lost. */
export const ENQUEUE_CONFIRMATION_GRACE_MS = 30_000;

export const QUEUE_UNAVAILABLE_ERROR_CODE = "QUEUE_UNAVAILABLE";

export interface StoredJobState {
  readonly status: JobStatus;
  /** Set once the queue accepted the job. */
  readonly externalJobId: string | null;
  readonly createdAt: Date;
}

/** True for a job the API stored but the queue never confirmed. */
export const isLostJob = (job: StoredJobState, now: Date): boolean =>
  job.status === "QUEUED" &&
  job.externalJobId === null &&
  now.getTime() - job.createdAt.getTime() > ENQUEUE_CONFIRMATION_GRACE_MS;

export const toJobStatus = (status: JobStatus): LibraryBookStatus => {
  switch (status) {
    case "QUEUED":
      return "queued";
    case "ACTIVE":
      return "generating";
    case "COMPLETED":
      return "completed";
    case "FAILED":
    case "CANCELED":
    case "EXPIRED":
      return "failed";
  }
};

/**
 * Status shown to parents. Only a `READY` book is completed, and a book is
 * never queued or generating without a book-generation job behind it.
 */
export const toLibraryStatus = (
  bookStatus: BookStatus,
  job: StoredJobState | undefined,
  now: Date
): LibraryBookStatus => {
  if (bookStatus === "READY") {
    return "completed";
  }

  if (bookStatus === "FAILED" || !job || isLostJob(job, now)) {
    return "failed";
  }

  const jobStatus = toJobStatus(job.status);

  if (jobStatus === "failed") {
    return "failed";
  }

  // A finished book job does not finish the book; its pictures may be pending.
  return bookStatus === "DRAFT" && jobStatus === "queued"
    ? "queued"
    : "generating";
};
