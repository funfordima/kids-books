import type { LibraryBookStatus } from "@kids-books/shared";
import type { JobType } from "../generated/prisma/enums";
import type { StoredJobState } from "../books/book-status";

export const JOBS_REPOSITORY = Symbol("JOBS_REPOSITORY");

export type JobKind = "book-generation" | "picture-generation";
export type JobStatus = LibraryBookStatus;

export interface GenerationJobStatus {
  id: string;
  kind: JobKind;
  status: JobStatus;
  attemptsMade: number;
  maxAttempts: number;
  errorCode: string | null;
}

export interface JobRecord extends StoredJobState {
  readonly id: string;
  readonly type: JobType;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly errorCode: string | null;
}

export interface JobsRepository {
  findOwnedGenerationJob(
    parentId: string,
    jobId: string
  ): Promise<JobRecord | null>;
}

export interface JobsModuleStatus {
  resource: "jobs";
  queue: "configured" | "not-configured";
  queueProvider: "bullmq";
  supportedKinds: readonly JobKind[];
  attempts: 3;
  terminalRetentionSeconds: 86400;
}
