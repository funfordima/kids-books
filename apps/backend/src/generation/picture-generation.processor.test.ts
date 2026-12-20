import { describe, expect, it, vi } from "vitest";
import type { GenerationProcessorContext } from "../jobs/queue.lifecycle";
import type { PictureGenerationPayload } from "../jobs/queue.payloads";
import {
  createNonRetryableGenerationError,
  createRetryableGenerationError
} from "./generation.errors";
import { PictureGenerationProcessor } from "./picture-generation.processor";

const payload: PictureGenerationPayload = {
  kind: "picture-generation",
  version: 1,
  operationVersion: "v1",
  userId: "user-1",
  bookId: "book-1",
  pageId: "page-1",
  pictureId: "picture-1",
  correlationId: "corr-1"
};

const page = {
  userId: "user-1",
  bookId: "book-1",
  pageId: "page-1",
  pictureId: "picture-1",
  illustrationDescription: "Mia studies a glowing leaf",
  illustrationStyle: "watercolor"
} as const;

const context: GenerationProcessorContext = {
  reportProgress: () => Promise.resolve()
};

const setup = () => {
  const pages = { loadApprovedPageForImage: vi.fn().mockResolvedValue(page) };
  const moderation = {
    moderateText: vi.fn().mockResolvedValue({ flagged: false })
  };
  const images = {
    generateImage: vi
      .fn()
      .mockResolvedValue({ bytes: new Uint8Array([1]), contentType: "image/png" })
  };
  const storage = {
    putObject: vi.fn().mockImplementation(({ key }: { key: string }) =>
      Promise.resolve({ bucket: "books", key })
    ),
    createSignedReadUrl: vi.fn()
  };
  const pictures = { saveImage: vi.fn().mockResolvedValue(undefined) };
  const processor = new PictureGenerationProcessor(
    pages,
    moderation,
    images,
    storage,
    pictures
  );

  return { pages, moderation, images, storage, pictures, processor };
};

const key = "users/user-1/books/book-1/pictures/picture-1.png";

describe("picture generation processor", () => {
  it("uploads the image under the owner's prefix and records the location", async () => {
    const { images, storage, pictures, processor } = setup();

    await processor.process(payload, context);

    expect(images.generateImage).toHaveBeenCalledWith(
      expect.stringContaining("no text, no words, no letters, no numbers")
    );
    expect(storage.putObject).toHaveBeenCalledWith(
      expect.objectContaining({ key, contentType: "image/png" })
    );
    expect(pictures.saveImage).toHaveBeenCalledWith({
      bookId: "book-1",
      pictureId: "picture-1",
      bucket: "books",
      key
    });
  });

  it("does nothing when no work is left for the picture", async () => {
    const { pages, moderation, images, processor } = setup();
    pages.loadApprovedPageForImage.mockResolvedValue(null);

    await processor.process(payload, context);

    expect(moderation.moderateText).not.toHaveBeenCalled();
    expect(images.generateImage).not.toHaveBeenCalled();
  });

  it("does not generate when moderation flags the prompt", async () => {
    const { moderation, images, processor } = setup();
    moderation.moderateText.mockResolvedValue({ flagged: true });

    await expect(processor.process(payload, context)).rejects.toMatchObject({
      code: "GENERATION_OUTPUT_FLAGGED",
      retryable: false
    });
    expect(images.generateImage).not.toHaveBeenCalled();
  });

  it("keeps the provider's error classification", async () => {
    const { images, processor } = setup();
    images.generateImage.mockRejectedValueOnce(
      createNonRetryableGenerationError(
        "GENERATION_PROVIDER_REJECTED",
        "Provider rejected image prompt."
      )
    );
    images.generateImage.mockRejectedValueOnce(
      createRetryableGenerationError(
        "GENERATION_PROVIDER_RATE_LIMIT",
        "Provider rate limit was reached."
      )
    );
    images.generateImage.mockRejectedValueOnce(new Error("raw"));

    await expect(processor.process(payload, context)).rejects.toMatchObject({
      code: "GENERATION_PROVIDER_REJECTED",
      retryable: false
    });
    await expect(processor.process(payload, context)).rejects.toMatchObject({
      code: "GENERATION_PROVIDER_RATE_LIMIT",
      retryable: true
    });
    await expect(processor.process(payload, context)).rejects.toMatchObject({
      code: "GENERATION_PROVIDER_UNAVAILABLE",
      retryable: true
    });
  });

  it("rejects unusable provider output without uploading", async () => {
    const { images, storage, processor } = setup();
    images.generateImage.mockResolvedValue({
      bytes: new Uint8Array([1]),
      contentType: "text/html"
    });

    await expect(processor.process(payload, context)).rejects.toMatchObject({
      code: "GENERATION_PROVIDER_REJECTED"
    });
    expect(storage.putObject).not.toHaveBeenCalled();
  });

  it("retries storage failures without recording the picture", async () => {
    const { storage, pictures, processor } = setup();
    storage.putObject.mockRejectedValue(new Error("raw storage detail"));

    await expect(processor.process(payload, context)).rejects.toMatchObject({
      code: "GENERATION_PERSISTENCE_FAILED",
      retryable: true,
      message: "Generated image could not be stored."
    });
    expect(pictures.saveImage).not.toHaveBeenCalled();
  });
});
