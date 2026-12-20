import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { GenerationQueueProducer } from "./generation-queue.producer";
import { JobsController } from "./jobs.controller";
import { JobsService } from "./jobs.service";
import { NoopGenerationQueueLifecycle } from "./queue.lifecycle";

@Module({
  imports: [AuthModule],
  controllers: [JobsController],
  providers: [JobsService, GenerationQueueProducer, NoopGenerationQueueLifecycle],
  exports: [JobsService, GenerationQueueProducer, NoopGenerationQueueLifecycle]
})
export class JobsModule {}
