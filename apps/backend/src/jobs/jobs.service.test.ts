import { NotFoundException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { JobsController } from "./jobs.controller";
import type { JobRecord, JobsRepository } from "./jobs.interfaces";
import { JobsService } from "./jobs.service";

const parent = {
  parentId: "11111111-1111-4111-8111-111111111111",
  email: "parent@example.test",
  role: "guardian" as const
};
const jobId = "33333333-3333-4333-8333-333333333333";
const record: JobRecord = {
  id: jobId,
  type: "BOOK_GENERATION",
  status: "QUEUED",
  externalJobId: "queue-job-1",
  createdAt: new Date(),
  attempts: 0,
  maxAttempts: 3,
  errorCode: null
};

const setup = (job: JobRecord | null = record) => {
  const repository = {
    findOwnedGenerationJob: vi.fn().mockResolvedValue(job)
  } satisfies JobsRepository;

  return { repository, service: new JobsService(repository) };
};

describe("JobsService", () => {
  it("reports the jobs module contract", () => {
    const controller = new JobsController(setup().service);

    expect(controller.getStatus()).toEqual({
      resource: "jobs",
      queue: process.env.REDIS_URL ? "configured" : "not-configured",
      queueProvider: "bullmq",
      supportedKinds: ["book-generation", "picture-generation"],
      attempts: 3,
      terminalRetentionSeconds: 86400
    });
  });

  it("returns stored status and attempts for the owner's job", async () => {
    const { repository, service } = setup({
      ...record,
      status: "ACTIVE",
      attempts: 2
    });

    await expect(
      new JobsController(service).getJobStatus({ parent }, jobId)
    ).resolves.toEqual({
      id: jobId,
      kind: "book-generation",
      status: "generating",
      attemptsMade: 2,
      maxAttempts: 3,
      errorCode: null
    });
    expect(repository.findOwnedGenerationJob).toHaveBeenCalledWith(
      parent.parentId,
      jobId
    );
  });

  it.each([
    ["GENERATION_PROVIDER_TIMEOUT", "GENERATION_PROVIDER_TIMEOUT"],
    ["provider said: child Mila", "GENERATION_FAILED"]
  ])("sanitizes the stored error code %s", async (stored, expected) => {
    const { service } = setup({
      ...record,
      type: "PICTURE_GENERATION",
      status: "FAILED",
      errorCode: stored
    });

    await expect(service.getJobStatus(parent, jobId)).resolves.toMatchObject({
      kind: "picture-generation",
      status: "failed",
      errorCode: expected
    });
  });

  it("reports a book job the queue never confirmed as failed", async () => {
    const { service } = setup({
      ...record,
      externalJobId: null,
      createdAt: new Date(0)
    });

    await expect(service.getJobStatus(parent, jobId)).resolves.toMatchObject({
      status: "failed",
      errorCode: "QUEUE_UNAVAILABLE"
    });
  });

  it("answers unknown and malformed ids with the same 404", async () => {
    const { repository, service } = setup(null);

    await expect(service.getJobStatus(parent, jobId)).rejects.toThrow(
      NotFoundException
    );
    await expect(service.getJobStatus(parent, "job-1")).rejects.toThrow(
      NotFoundException
    );
    expect(repository.findOwnedGenerationJob).toHaveBeenCalledOnce();
  });
});
