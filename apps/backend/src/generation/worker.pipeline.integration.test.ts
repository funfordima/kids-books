import { randomUUID } from "node:crypto";
import { Queue, type Job } from "bullmq";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { PrismaBooksRepository } from "../books/books.repository";
import type { BooksService } from "../books/books.service";
import type { BillingService } from "../billing/billing.service";
import type { PrismaService } from "../database/prisma.service";
import type { GenerationQueueProducer } from "../jobs/generation-queue.producer";
import type { BookGenerationPayload } from "../jobs/queue.payloads";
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
  const extraParents: string[] = [];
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
    const { createOptionalObjectStorage } = await import("../storage/object-storage");
    const { loadWorkerConfig } = await import("./worker.config");
    const { startGenerationWorker } = await import("./worker.runtime");

    prisma = new Database(env.DATABASE_URL);
    books = new Books(prisma);
    producer = createGenerationQueueProducer(env);
    service = new Service(books, producer, createOptionalObjectStorage(env));
    await prisma.user.create({
      data: { id: parentId, email: `${parentId}@example.test` }
    });
    worker = await startGenerationWorker(loadWorkerConfig(env));
  }, 30_000);

  afterAll(async () => {
    await worker?.stop();
    await producer?.onApplicationShutdown();
    await prisma?.user.deleteMany({
      where: { id: { in: [parentId, ...extraParents] } }
    });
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

  /** A confirmed book job, old enough to be reconciled. */
  const submitAged = async (): Promise<string> => {
    // A parent of its own, clear of the monthly limit.
    const owner = { ...parent, parentId: randomUUID() };
    extraParents.push(owner.parentId);
    await prisma.user.create({
      data: {
        id: owner.parentId,
        email: `${owner.parentId}@example.test`
      }
    });
    const { bookId } = await service.createBook(owner, request);
    await prisma.job.updateMany({
      where: { bookId },
      data: { createdAt: new Date(Date.now() - 120_000) }
    });
    return bookId;
  };
  const stored = (bookId: string) =>
    prisma.book.findUniqueOrThrow({
      where: { id: bookId },
      select: {
        status: true,
        jobs: { select: { status: true, errorCode: true } }
      }
    });
  const stranded = { status: "DRAFT", jobs: [{ status: "QUEUED" }] };

  // Real Chromium as well as real storage.
  it.skipIf(process.env["PDF_EXPORT_ENABLE_PUPPETEER_TESTS"] !== "true")(
    "exports a generated 16-page book with its stored images",
    async () => {
      const { PdfExportConfigService } = await import(
        "../pdf-exports/pdf-export.config"
      );
      const { PrismaPdfExportRepository } = await import(
        "../pdf-exports/pdf-export.repository"
      );
      const { PdfExportService } = await import(
        "../pdf-exports/pdf-export.service"
      );
      const { StoredPdfAssetLoader } = await import(
        "../pdf-exports/pdf-asset-loader"
      );
      const { ObjectPdfStorage } = await import("../pdf-exports/pdf-storage");
      const { HardenedPuppeteerPdfRenderer } = await import(
        "../pdf-exports/pdf-renderer"
      );
      const { PuppeteerPdfBrowserFactory } = await import(
        "../pdf-exports/pdf-browser.factory"
      );
      const { createOptionalObjectStorage } = await import(
        "../storage/object-storage"
      );
      const store = createOptionalObjectStorage(env);
      // Entitlement has its own tests.
      const billing = { assertCanGenerate: () => Promise.resolve() };
      const exports = new PdfExportService(
        new PdfExportConfigService(),
        new PrismaPdfExportRepository(prisma),
        billing as unknown as BillingService,
        new StoredPdfAssetLoader(store),
        new HardenedPuppeteerPdfRenderer(new PuppeteerPdfBrowserFactory()),
        new ObjectPdfStorage(store)
      );
      // A parent of its own, clear of the monthly limit.
      const owner = { ...parent, parentId: randomUUID() };
      extraParents.push(owner.parentId);
      await prisma.user.create({
        data: {
          id: owner.parentId,
          email: `${owner.parentId}@example.test`
        }
      });
      const { bookId } = await service.createBook(owner, {
        ...request,
        pageCount: 16
      });
      await expect(settled(bookId)).resolves.toMatchObject({
        status: "READY"
      });

      const { exportId } = await exports.createExport(owner, bookId);
      const download = await exports.createDownload(owner, bookId, exportId);
      const response = await fetch(download.url);
      const pdf = Buffer.from(await response.arrayBuffer());

      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("application/pdf");
      expect(response.headers.get("content-disposition")).toContain(
        "attachment"
      );
      expect((await fetch(download.url.split("?")[0] ?? "")).status).toBe(403);
      const { PDFParse } = await import("pdf-parse");
      const parser = new PDFParse({ data: pdf });
      const text = await parser.getText();
      const images = await parser.getImage();
      await parser.destroy();
      expect(text.total).toBe(17);
      expect(text.text).not.toContain("Illustration pending");
      expect(images.pages.flatMap((page) => page.images)).toHaveLength(16);

      const stranger = { ...parent, parentId: randomUUID() };
      await expect(exports.createExport(stranger, bookId)).rejects.toThrow(
        "Book not found."
      );
      await expect(
        exports.createDownload(stranger, bookId, exportId)
      ).rejects.toThrow("PDF export not found.");
    },
    180_000
  );

  // These stop the shared worker, so they stay last.
  it("settles a book whose attempts ran out while the database was down", async () => {
    const { Worker } = await import("bullmq");
    const { PrismaService: Database } = await import(
      "../database/prisma.service"
    );
    const { processBookGenerationJob } = await import(
      "../jobs/generation-worker.factory"
    );
    const { PrismaGenerationRepository } = await import(
      "./generation.repository"
    );
    const { PersistingGenerationQueueLifecycle } = await import(
      "./generation.lifecycle"
    );
    const { loadWorkerConfig } = await import("./worker.config");
    const { startGenerationWorker } = await import("./worker.runtime");
    await worker.stop();

    // A worker process whose database is unreachable.
    const down = new Database("postgresql://x:dummy@127.0.0.1:1/x");
    const lifecycle = new PersistingGenerationQueueLifecycle(
      new PrismaGenerationRepository(down)
    );
    const bookId = await submitAged();
    const outage = new Worker(
      "generation.book",
      (job: Job<BookGenerationPayload>) =>
        processBookGenerationJob(
          job,
          { process: () => Promise.resolve() },
          lifecycle
        ),
      { connection: { ...connection(), maxRetriesPerRequest: null } }
    );
    const queue = new Queue("generation.book", { connection: connection() });
    await vi.waitFor(
      async () =>
        expect(await queue.getJobState(`book-1-v1-${bookId}`)).toBe("failed"),
      { timeout: 30_000, interval: 200 }
    );
    await outage.close();
    await queue.close();
    await down.$disconnect();
    await expect(stored(bookId)).resolves.toMatchObject(stranded);

    worker = await startGenerationWorker(loadWorkerConfig(env));

    await expect(settled(bookId)).resolves.toMatchObject({
      status: "FAILED",
      jobs: [{ status: "FAILED", errorCode: "GENERATION_FAILED" }]
    });
  }, 90_000);

  it("fails jobs lost from Redis, never ones still in the queue", async () => {
    const { PrismaGenerationRepository } = await import(
      "./generation.repository"
    );
    const { reconcileQueuedBooks } = await import("./queue-reconciliation");
    const repository = new PrismaGenerationRepository(prisma);
    await worker.stop();
    const queue = new Queue("generation.book", { connection: connection() });
    const state = (bookId: string) =>
      queue.getJobState(`book-1-v1-${bookId}`);

    const lost = await submitAged();
    await (await queue.getJob(`book-1-v1-${lost}`))?.remove();
    const waiting = await submitAged();
    const delayed = await submitAged();
    await (await queue.getJob(`book-1-v1-${delayed}`))?.remove();
    await queue.add(
      "book-generation",
      {},
      { jobId: `book-1-v1-${delayed}`, delay: 600_000 }
    );
    const active = await submitAged();
    await (await queue.getJob(`book-1-v1-${active}`))?.changePriority({
      lifo: true
    });
    const { Worker } = await import("bullmq");
    const holder = new Worker("generation.book", undefined, {
      connection: { ...connection(), maxRetriesPerRequest: null },
      autorun: false
    });
    await holder.getNextJob("held");
    await expect(state(active)).resolves.toBe("active");
    await expect(state(delayed)).resolves.toBe("delayed");

    await queue.pause();
    await reconcileQueuedBooks(repository, queue);
    await queue.resume();

    await expect(stored(lost)).resolves.toMatchObject({
      status: "FAILED",
      jobs: [{ errorCode: "GENERATION_QUEUE_FAILED" }]
    });
    for (const bookId of [waiting, delayed, active]) {
      await expect(stored(bookId)).resolves.toMatchObject(stranded);
    }

    await holder.close(true);
    await queue.obliterate({ force: true });
    await queue.close();
  }, 90_000);

  function connection() {
    const url = new URL(env.REDIS_URL ?? "");

    return {
      host: url.hostname,
      port: Number(url.port),
      password: decodeURIComponent(url.password)
    };
  }
});
