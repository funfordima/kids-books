import { inflateSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import type { GenerationQueueProducer } from "../jobs/generation-queue.producer";
import type { QueueFailureEvent } from "../jobs/queue.lifecycle";
import type {
  BookGenerationPayload,
  PictureGenerationPayload
} from "../jobs/queue.payloads";
import { BookGenerationProcessor } from "./book-generation.processor";
import {
  FAKE_FLAGGED_MARKER,
  FakeImageProvider,
  FakeModerationProvider,
  FakeStoryTextProvider
} from "./fake-providers";
import { PersistingGenerationQueueLifecycle } from "./generation.lifecycle";
import { OpenAiImageAdapter } from "./openai.adapters";
import { parseGeneratedStory } from "./story.schema";
import { loadWorkerConfig } from "./worker.config";
import { settleFailedJob } from "./worker.runtime";

const bookPayload: BookGenerationPayload = {
  kind: "book-generation",
  version: 1,
  operationVersion: "v1",
  userId: "user-1",
  bookId: "book-1",
  correlationId: "corr-1"
};
const picturePayload: PictureGenerationPayload = {
  ...bookPayload,
  kind: "picture-generation",
  pageId: "page-1",
  pictureId: "picture-1"
};
const context = { reportProgress: () => Promise.resolve() };

const env = {
  DATABASE_URL: "postgresql://user:dummy@127.0.0.1:1/db",
  REDIS_URL: "redis://:p%40ss%23@127.0.0.1:1",
  S3_BUCKET: "kids-books-private",
  S3_ACCESS_KEY_ID: "dummy",
  S3_SECRET_ACCESS_KEY: "dummy-secret",
  GENERATION_PROVIDERS: "fake"
};

describe("worker configuration", () => {
  it("builds fake providers and decodes Redis credentials", () => {
    const config = loadWorkerConfig(env);

    expect(config.redis.password).toBe("p@ss#");
    expect(config.shutdownTimeoutMs).toBe(25_000);
    expect(config.providers.stories).toBeInstanceOf(FakeStoryTextProvider);
  });

  it("uses OpenAI by default with a longer image timeout", () => {
    const config = loadWorkerConfig({
      ...env,
      GENERATION_PROVIDERS: undefined,
      OPENAI_API_KEY: "dummy-key",
      NODE_ENV: "production"
    });

    expect(config.providers.images).toBeInstanceOf(OpenAiImageAdapter);
  });

  it.each([
    [{}, "DATABASE_URL, REDIS_URL, S3_BUCKET"],
    [{ ...env, GENERATION_PROVIDERS: "" }, "OPENAI_API_KEY"],
    [{ ...env, NODE_ENV: "production" }, "refused when NODE_ENV is production"],
    [{ ...env, GENERATION_PROVIDERS: "other" }, "must be openai or fake"],
    [{ ...env, REDIS_URL: "redis://:%E0%A4%A@127.0.0.1" }, "REDIS_URL"],
    [{ ...env, WORKER_SHUTDOWN_TIMEOUT_MS: "soon" }, "WORKER_SHUTDOWN"],
    [
      {
        ...env,
        GENERATION_PROVIDERS: "openai",
        OPENAI_API_KEY: "dummy-key",
        OPENAI_TIMEOUT_MS: "1"
      },
      "OpenAI configuration is invalid"
    ]
  ])("fails fast naming the variable", (input, message) => {
    expect(() => loadWorkerConfig(input)).toThrow(message);
    expect(() => loadWorkerConfig(input)).not.toThrow(/dummy-secret/u);
  });
});

describe("fake providers", () => {
  it("are deterministic and satisfy the story contract", async () => {
    const stories = new FakeStoryTextProvider();
    const config = { setting: "forest", pageCount: 12 } as never;
    const story = await stories.generateStory(config);

    expect(parseGeneratedStory(story, 12).pages).toHaveLength(12);
    await expect(stories.generateStory(config)).resolves.toEqual(story);
    await expect(
      new FakeModerationProvider().moderateText(`a ${FAKE_FLAGGED_MARKER}`)
    ).resolves.toEqual({ flagged: true });
  });

  it("produces a valid PNG", async () => {
    const images = new FakeImageProvider();
    const { bytes, contentType } = await images.generateImage("scene");
    const png = Buffer.from(bytes);
    const idatLength = png.readUInt32BE(33);

    expect(contentType).toBe("image/png");
    expect(png.subarray(1, 4).toString()).toBe("PNG");
    expect(png.readUInt32BE(16)).toBe(256);
    expect(inflateSync(png.subarray(41, 41 + idatLength))).toHaveLength(
      256 * (1 + 256 * 3)
    );
    await expect(images.generateImage("scene")).resolves.toEqual({
      bytes,
      contentType
    });
  });
});

describe("book generation processor", () => {
  const setup = (book: unknown) => {
    const stories = { generate: vi.fn().mockResolvedValue({}) };
    const queue = {
      enqueuePicture: vi.fn().mockResolvedValue({ id: "picture-job" })
    };
    const processor = new BookGenerationProcessor(
      { findGeneratingBook: vi.fn().mockResolvedValue(book) },
      stories,
      queue as unknown as GenerationQueueProducer
    );

    return { stories, queue, processor };
  };

  it("adds the identifiers to the stored config", async () => {
    const { stories, processor } = setup({
      config: { childName: "Test" },
      hasPages: false,
      pendingPages: []
    });

    await processor.process(bookPayload, context);

    expect(stories.generate).toHaveBeenCalledWith({
      childName: "Test",
      userId: "user-1",
      bookId: "book-1",
      correlationId: "corr-1"
    });
  });

  it("reuses saved pages instead of paying for a new story", async () => {
    const { stories, queue, processor } = setup({
      config: {},
      hasPages: true,
      pendingPages: [{ pageId: "p2", pictureId: "i2", pageNumber: 2 }]
    });

    await processor.process(bookPayload, context);

    expect(stories.generate).not.toHaveBeenCalled();
    expect(queue.enqueuePicture).toHaveBeenCalledOnce();
  });

  it("skips a late job", async () => {
    const { stories, queue, processor } = setup(null);

    await processor.process(bookPayload, context);

    expect(stories.generate).not.toHaveBeenCalled();
    expect(queue.enqueuePicture).not.toHaveBeenCalled();
  });
});

describe("queue lifecycle", () => {
  const setup = () => {
    const store = {
      startBookJob: vi.fn().mockResolvedValue(undefined),
      completeBookJob: vi.fn().mockResolvedValue(undefined),
      failBook: vi.fn().mockResolvedValue(true)
    };

    return { store, lifecycle: new PersistingGenerationQueueLifecycle(store) };
  };
  const failure = (
    payload: BookGenerationPayload | PictureGenerationPayload,
    final: boolean
  ): QueueFailureEvent => ({
    jobId: "job",
    payload,
    attemptsMade: 3,
    final,
    error: {
      code: "GENERATION_INPUT_FLAGGED",
      message: "safe",
      retryable: false
    }
  });
  const event = { jobId: "job", payload: bookPayload, attemptsMade: 0 };

  it("moves only the book job on start and completion", async () => {
    const { store, lifecycle } = setup();

    await lifecycle.queued();
    await lifecycle.progress();
    await lifecycle.active(event);
    await lifecycle.completed(event);
    await lifecycle.active({ ...event, payload: picturePayload });
    await lifecycle.completed({ ...event, payload: picturePayload });

    expect(store.startBookJob).toHaveBeenCalledExactlyOnceWith({
      userId: "user-1",
      bookId: "book-1",
      externalJobId: "job",
      attempt: 1
    });
    expect(store.completeBookJob).toHaveBeenCalledExactlyOnceWith("book-1");
  });

  it("fails the book only on a final failure, keeping the safe code", async () => {
    const { store, lifecycle } = setup();

    await lifecycle.failed(failure(bookPayload, false));
    expect(store.failBook).not.toHaveBeenCalled();

    await lifecycle.failed(failure(picturePayload, true));
    expect(store.failBook).toHaveBeenCalledWith({
      bookId: "book-1",
      errorCode: "GENERATION_INPUT_FLAGGED",
      pictureId: "picture-1"
    });
  });

  it("settles a job the queue gave up on, not one it will retry", async () => {
    const { store, lifecycle } = setup();
    const job = { id: "job", data: bookPayload, attemptsMade: 1 };

    await settleFailedJob(job, lifecycle);
    await settleFailedJob(undefined, lifecycle);
    expect(store.failBook).not.toHaveBeenCalled();

    await settleFailedJob({ ...job, finishedOn: Date.now() }, lifecycle);
    expect(store.failBook).toHaveBeenCalledWith(
      expect.objectContaining({ errorCode: "GENERATION_FAILED" })
    );
  });
});
