import { Injectable } from "@nestjs/common";
import type {
  GenerationProcessorContext,
  PictureGenerationProcessorPort
} from "../jobs/queue.lifecycle";
import type { PictureGenerationPayload } from "../jobs/queue.payloads";
import type { ObjectStorage } from "../storage/object-storage";
import {
  createNonRetryableGenerationError,
  createRetryableGenerationError,
  GenerationPipelineError
} from "./generation.errors";
import { buildImagePrompt } from "./prompt-builder";
import type {
  ApprovedPageContentPort,
  ImageGenerationPort,
  ImageGenerationResult,
  ModerationPort,
  PictureImagePort
} from "./provider.ports";

/** Same ceiling as the PDF export accepts for one image. */
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

const imageExtensions: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp"
};

@Injectable()
export class PictureGenerationProcessor implements PictureGenerationProcessorPort {
  public constructor(
    private readonly pages: ApprovedPageContentPort,
    private readonly moderation: ModerationPort,
    private readonly images: ImageGenerationPort,
    private readonly storage: ObjectStorage,
    private readonly pictures: PictureImagePort
  ) {}

  public async process(
    payload: PictureGenerationPayload,
    context: GenerationProcessorContext
  ): Promise<void> {
    await context.reportProgress({ stage: "illustration", percent: 10 });

    const page = await this.pages.loadApprovedPageForImage({
      bookId: payload.bookId,
      pageId: payload.pageId,
      pictureId: payload.pictureId
    });

    if (!page) {
      return;
    }

    const prompt = buildImagePrompt({
      illustrationDescription: page.illustrationDescription,
      illustrationStyle: page.illustrationStyle
    });
    const image = await this.generate(prompt);
    const extension = imageExtensions[image.contentType];

    if (
      !extension ||
      image.bytes.length === 0 ||
      image.bytes.length > MAX_IMAGE_BYTES
    ) {
      throw createNonRetryableGenerationError(
        "GENERATION_PROVIDER_REJECTED",
        "Provider image output was not usable."
      );
    }

    await context.reportProgress({ stage: "illustration", percent: 60 });

    try {
      // The key depends only on identifiers, so a repeat overwrites.
      const location = await this.storage.putObject({
        key: `users/${page.userId}/books/${page.bookId}/pictures/${page.pictureId}.${extension}`,
        bytes: image.bytes,
        contentType: image.contentType
      });
      await this.pictures.saveImage({
        bookId: page.bookId,
        pictureId: page.pictureId,
        ...location
      });
    } catch {
      throw createRetryableGenerationError(
        "GENERATION_PERSISTENCE_FAILED",
        "Generated image could not be stored."
      );
    }

    await context.reportProgress({ stage: "illustration", percent: 100 });
  }

  private async generate(prompt: string): Promise<ImageGenerationResult> {
    let image: ImageGenerationResult | undefined;

    try {
      const { flagged } = await this.moderation.moderateText(prompt);
      image = flagged ? undefined : await this.images.generateImage(prompt);
    } catch (error) {
      if (error instanceof GenerationPipelineError) {
        throw error;
      }

      throw createRetryableGenerationError(
        "GENERATION_PROVIDER_UNAVAILABLE",
        "Image provider could not complete the request."
      );
    }

    if (!image) {
      throw createNonRetryableGenerationError(
        "GENERATION_OUTPUT_FLAGGED",
        "Image prompt failed content safety checks."
      );
    }

    return image;
  }
}
