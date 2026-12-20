/**
 * A book job can run out of attempts, or vanish from Redis, without its status
 * ever being saved, for example while the database is down. This settles such
 * books from the queue's own job state.
 */

/** Younger jobs may still be on their way through the API and the worker. */
export const QUEUED_JOB_MIN_AGE_MS = 30_000;

const BATCH_SIZE = 100;

export interface QueuedBookJob {
  /** Database job ID; also the paging cursor. */
  readonly id: string;
  readonly bookId: string;
  readonly externalJobId: string;
}

export interface QueuedBookStore {
  /** Confirmed jobs still `QUEUED` and created before `createdBefore`, by ID. */
  listQueuedBookJobs(input: {
    createdBefore: Date;
    afterId: string | undefined;
    take: number;
  }): Promise<readonly QueuedBookJob[]>;
  /** Fails the book only if its job is still `QUEUED`. */
  failQueuedBook(input: {
    bookId: string;
    jobId: string;
    errorCode: string;
  }): Promise<boolean>;
}

export interface JobStatePort {
  getJobState(jobId: string): Promise<string>;
}

/**
 * Only a job the queue has given up on (`failed`) or no longer holds
 * (`unknown`) is settled, so waiting, delayed and active work is left alone
 * however old it is.
 */
const terminalErrorCodes: Readonly<Record<string, string>> = {
  failed: "GENERATION_FAILED",
  unknown: "GENERATION_QUEUE_FAILED"
};

/** Returns the number of books failed. Safe to repeat and to run anywhere. */
export const reconcileQueuedBooks = async (
  store: QueuedBookStore,
  queue: JobStatePort,
  now: Date = new Date()
): Promise<number> => {
  const createdBefore = new Date(now.getTime() - QUEUED_JOB_MIN_AGE_MS);
  let afterId: string | undefined;
  let failed = 0;

  // Pages through everything: a long healthy backlog must not hide lost jobs.
  for (;;) {
    const jobs = await store.listQueuedBookJobs({
      createdBefore,
      afterId,
      take: BATCH_SIZE
    });

    for (const job of jobs) {
      const errorCode =
        terminalErrorCodes[await queue.getJobState(job.externalJobId)];

      if (
        errorCode &&
        (await store.failQueuedBook({
          bookId: job.bookId,
          jobId: job.id,
          errorCode
        }))
      ) {
        failed += 1;
      }
    }

    if (jobs.length < BATCH_SIZE) {
      return failed;
    }

    afterId = jobs.at(-1)?.id;
  }
};
