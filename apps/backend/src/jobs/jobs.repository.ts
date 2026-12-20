import { Inject, Injectable } from "@nestjs/common";
import { PrismaService } from "../database/prisma.service";
import type { JobRecord, JobsRepository } from "./jobs.interfaces";

@Injectable()
export class PrismaJobsRepository implements JobsRepository {
  public constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService
  ) {}

  public findOwnedGenerationJob(
    parentId: string,
    jobId: string
  ): Promise<JobRecord | null> {
    return this.prisma.job.findFirst({
      where: {
        id: jobId,
        userId: parentId,
        type: { in: ["BOOK_GENERATION", "PICTURE_GENERATION"] }
      },
      // `payload`, `result` and `errorMessage` are never read for parents.
      select: {
        id: true,
        type: true,
        status: true,
        externalJobId: true,
        createdAt: true,
        attempts: true,
        maxAttempts: true,
        errorCode: true
      }
    });
  }
}
