import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { DatabaseModule } from "../database/database.module";
import { createGenerationQueueProducer } from "./generation-queue.factory";
import { GenerationQueueProducer } from "./generation-queue.producer";
import { JobsController } from "./jobs.controller";
import { JOBS_REPOSITORY } from "./jobs.interfaces";
import { PrismaJobsRepository } from "./jobs.repository";
import { JobsService } from "./jobs.service";
import { NoopGenerationQueueLifecycle } from "./queue.lifecycle";

@Module({
  imports: [AuthModule, DatabaseModule],
  controllers: [JobsController],
  providers: [
    JobsService,
    { provide: JOBS_REPOSITORY, useClass: PrismaJobsRepository },
    {
      provide: GenerationQueueProducer,
      useFactory: () => createGenerationQueueProducer()
    },
    NoopGenerationQueueLifecycle
  ],
  exports: [JobsService, GenerationQueueProducer, NoopGenerationQueueLifecycle]
})
export class JobsModule {}
