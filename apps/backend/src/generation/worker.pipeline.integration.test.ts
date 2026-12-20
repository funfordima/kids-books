import { randomUUID } from "node:crypto";
import { Queue } from "bullmq";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { PrismaBooksRepository } from "../books/books.repository";
import type { BooksService } from "../books/books.service";
import type { PrismaService } from "../database/prisma.service";
import type { GenerationQueueProducer } from "../jobs/generation-queue.producer";
import type { GenerationWorkerRuntime } from "./worker.runtime";

// Opt-in: needs disposable PostgreSQL (migrated), Redis and an existing S3
// bucket, named by the WORKER_TEST_* variables. Providers are always fakes.
const env = {
  DATABASE_URL: process.env["WORKER_TEST_DATABASE_URL"],
  REDIS_URL: process.env["WORKER_TEST_REDIS_URL"],
  S3_ENDPOINT: process.env["WORKER_TEST_S3_ENDPOINT"],
  S3_BUCKET: process.env["WORKER_TEST_S3_BUCKET"],
  S3_ACCESS_KEY_ID: process.env["WORKER_TEST_S3_ACCESS_KEY_ID"],
  S3_SECRET_ACCESS_KEY: process.env["WORKER_TEST_S3_SECRET_ACCESS_KEY"],
  GENERATION_PROVIDERS: "fake"
};

const request = {
  childName: "Test",
  ageGroup: "5-6",
  pronouns: "they/them",
  storyType: "adventure",
  setting: "forest",
  illustrationStyle: "crayon",
  pageCount: 8
} as const;

describe.skipIf(!env.DATABASE_URL)("generation worker pipeline", () => {
  let prisma: PrismaService;
  let books: PrismaBooksRepository;
  let service: BooksService;
  let producer: GenerationQueueProducer;
  let worker: GenerationWorkerRuntime;
  const parentId = randomUUID();
  const parent = {
    parentId,
    email: "parent@example.test",
    role: "guardian" as const
  };

  const settled = (bookId: string) =>
    vi.waitFor(
      async () => {
        const book = await prisma.book.findUniqueOrThrow({
          where: { id: bookId },
          include: { jobs: true, pictures: true, pages: true }
        });
        expect(["READY", "FAILED"]).toContain(book.status);
        return book;
      },
      { timeout: 30_000, interval: 200 }
    );

  beforeAll(async () => {
    // Imported here so the default run does not need the generated client.
    const { PrismaService: Database } = await import(
      "../database/prisma.service"
    );
    const { PrismaBooksRepository: Books } = await import(
      "../books/books.repository"
    );
    const { BooksService: Service } = await import("../books/books.service");
    const { createGenerationQueueProducer } = await import(
      "../jobs/generation-queue.factory"
    );
    const { createImageUrlSigner } = await import("../storage/object-storage");
    const { loadWorkerConfig } = await import("./worker.config");
    const { startGenerationWorker } = await import("./worker.runtime");

    prisma = new Database(env.DATABASE_URL);
    books = new Books(prisma);
    producer = createGenerationQueueProducer(env);
    service = new Service(books, producer, createImageUrlSigner(env));
    await prisma.user.create({
      data: { id: parentId, email: `${parentId}@example.test` }
    });
    worker = await startGenerationWorker(loadWorkerConfig(env));
  }, 30_000);

  afterAll(async () => {
    await worker?.stop();
    await producer?.onApplicationShutdown();
    await prisma?.user.deleteMany({ where: { id: parentId } });
    await prisma?.$disconnect();
  }, 30_000);

  it("turns a request into a ready book with private images", async () => {
    const { bookId } = await service.createBook(parent, request);
    const book = await settled(bookId);

    expect(book.status).toBe("READY");
    expect(book.jobs).toMatchObject([
      { status: "COMPLETED", errorCode: null }
    ]);
    expect(book.pages).toHaveLength(8);
    expect(book.pictures).toHaveLength(8);
    expect(book.pictures.every((picture) => picture.imageUrl === null)).toBe(
      true
    );

    const detail = await service.getBook(parent, bookId);
    expect(detail).toMatchObject({ status: "completed", pagesReady: 8 });

    const url = detail.pages[0]?.imageUrl ?? "";
    expect(url).toContain(`/users/${parentId}/books/${bookId}/pictures/`);
    const signed = await fetch(url);
    expect(signed.status).toBe(200);
    expect(signed.headers.get("content-type")).toBe("image/png");
    const unsigned = await fetch(url.split("?")[0] ?? "");
    expect(unsigned.status).toBe(403);
  }, 60_000);

  it("changes nothing when a finished book's job is delivered again", async () => {
    const { bookId } = await service.createBook(parent, request);
    const before = await settled(bookId);
    const queue = new Queue("generation.book", {
      connection: connection()
    });
    const job = await queue.getJob(`book-1-v1-${bookId}`);
    const payload = job?.data as Record<string, unknown>;
    await job?.remove();
    const again = await queue.add("book-generation", payload, {
      jobId: `book-1-v1-${bookId}`
    });
    await vi.waitFor(
      async () => expect(await again.getState()).toBe("completed"),
      { timeout: 10_000 }
    );
    await queue.close();

    await expect(settled(bookId)).resolves.toEqual(before);
  }, 60_000);

  it("fails flagged input once, persisting nothing generated", async () => {
    const { bookId } = await service.createBook(parent, {
      ...request,
      storyDescription: "[fake-flagged]"
    });
    const book = await settled(bookId);

    expect(book.status).toBe("FAILED");
    expect(book.title).toBeNull();
    expect(book.pages).toHaveLength(0);
    expect(book.jobs).toMatchObject([
      { status: "FAILED", errorCode: "GENERATION_INPUT_FLAGGED", attempts: 1 }
    ]);
  }, 60_000);

  it("never generates a job that already reads as lost", async () => {
    const bookId = randomUUID();
    const payload = {
      kind: "book-generation",
      version: 1,
      operationVersion: "v1",
      userId: parentId,
      bookId,
      correlationId: randomUUID()
    } as const;
    await books.createQueuedBook({
      bookId,
      jobId: randomUUID(),
      parentId,
      config: { ...request, storyDescription: undefined },
      payload
    });
    await prisma.job.updateMany({
      where: { bookId },
      data: { createdAt: new Date(Date.now() - 60_000) }
    });

    await producer.enqueueBook(payload);
    const book = await settled(bookId);

    expect(book.status).toBe("FAILED");
    expect(book.pages).toHaveLength(0);
    expect(book.jobs).toMatchObject([{ errorCode: "QUEUE_UNAVAILABLE" }]);
  }, 60_000);

  const seedGenerating = async (pages: number, at: Date) => {
    const book = await prisma.book.create({
      data: {
        userId: parentId,
        config: {},
        status: "GENERATING",
        updatedAt: at,
        jobs: {
          create: {
            userId: parentId,
            type: "BOOK_GENERATION",
            status: "COMPLETED",
            payload: {},
            updatedAt: at
          }
        }
      }
    });
    const pictureIds: string[] = [];

    for (let pageNumber = 1; pageNumber <= pages; pageNumber += 1) {
      const picture = await prisma.picture.create({
        data: {
          prompt: "scene",
          style: "crayon",
          updatedAt: at,
          book: { connect: { id: book.id } },
          page: {
            create: {
              bookId: book.id,
              pageNumber,
              textContent: "text",
              illustrationDescription: "scene"
            }
          }
        }
      });
      pictureIds.push(picture.id);
    }

    return { bookId: book.id, pictureIds };
  };

  it("makes a book ready when its pictures finish at the same time", async () => {
    const { PrismaGenerationRepository } = await import(
      "./generation.repository"
    );
    const repository = new PrismaGenerationRepository(prisma);

    for (let round = 0; round < 5; round += 1) {
      const { bookId, pictureIds } = await seedGenerating(8, new Date());

      await Promise.all(
        pictureIds.map((pictureId) =>
          repository.saveImage({
            bookId,
            pictureId,
            bucket: "books",
            key: pictureId
          })
        )
      );

      await expect(
        prisma.book.findUniqueOrThrow({ where: { id: bookId } })
      ).resolves.toMatchObject({ status: "READY" });
    }
  }, 60_000);

  it("fails only books without progress", async () => {
    const { PrismaGenerationRepository } = await import(
      "./generation.repository"
    );
    const { STALE_BOOK_MS } = await import("./worker.runtime");
    const repository = new PrismaGenerationRepository(prisma);
    const old = new Date(Date.now() - STALE_BOOK_MS - 60_000);
    const stale = await seedGenerating(2, old);
    const moving = await seedGenerating(2, old);
    await prisma.picture.update({
      where: { id: moving.pictureIds[0] },
      data: { status: "GENERATING" }
    });

    await repository.failStaleBooks(new Date(Date.now() - STALE_BOOK_MS));

    await expect(
      prisma.book.findUniqueOrThrow({
        where: { id: stale.bookId },
        include: { jobs: true }
      })
    ).resolves.toMatchObject({
      status: "FAILED",
      jobs: [{ status: "FAILED", errorCode: "GENERATION_FAILED" }]
    });
    await expect(
      prisma.book.findUniqueOrThrow({ where: { id: moving.bookId } })
    ).resolves.toMatchObject({ status: "GENERATING" });
  }, 60_000);

  function connection() {
    const url = new URL(env.REDIS_URL ?? "");

    return {
      host: url.hostname,
      port: Number(url.port),
      password: decodeURIComponent(url.password)
    };
  }
});
