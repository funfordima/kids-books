import { Inject, Injectable } from "@nestjs/common";
import type { AuthenticatedParentContext } from "../auth/authenticated-parent";
import {
  isLostJob,
  QUEUE_UNAVAILABLE_ERROR_CODE,
  toJobStatus
} from "../books/book-status";
import { createResourceNotFoundError } from "../common/not-found";
import { isUuid } from "../common/validation";
import { sanitizeJobErrorCode } from "./job-error-code";
import {
  JOBS_REPOSITORY,
  type GenerationJobStatus,
  type JobsModuleStatus,
  type JobsRepository
} from "./jobs.interfaces";
import { QUEUE_ATTEMPTS, QUEUE_RETENTION_SECONDS } from "./queue.constants";

@Injectable()
export class JobsService {
  public constructor(
    @Inject(JOBS_REPOSITORY) private readonly repository: JobsRepository
  ) {}

  public getStatus(): JobsModuleStatus {
    return {
      resource: "jobs",
      queue: process.env.REDIS_URL ? "configured" : "not-configured",
      queueProvider: "bullmq",
      supportedKinds: ["book-generation", "picture-generation"],
      attempts: QUEUE_ATTEMPTS,
      terminalRetentionSeconds: QUEUE_RETENTION_SECONDS
    };
  }

  public async getJobStatus(
    parent: AuthenticatedParentContext,
    jobId: string
  ): Promise<GenerationJobStatus> {
    const job = isUuid(jobId)
      ? await this.repository.findOwnedGenerationJob(parent.parentId, jobId)
      : null;

    if (!job) {
      throw createResourceNotFoundError();
    }

    // Only the API's own book jobs await a queue confirmation.
    const lost = job.type === "BOOK_GENERATION" && isLostJob(job, new Date());

    return {
      id: job.id,
      kind:
        job.type === "BOOK_GENERATION"
          ? "book-generation"
          : "picture-generation",
      status: lost ? "failed" : toJobStatus(job.status),
      attemptsMade: job.attempts,
      maxAttempts: job.maxAttempts,
      errorCode: lost
        ? QUEUE_UNAVAILABLE_ERROR_CODE
        : sanitizeJobErrorCode(job.errorCode)
    };
  }
}
