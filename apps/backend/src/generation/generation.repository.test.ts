import { describe, expect, it, vi } from "vitest";
import type { PrismaService } from "../database/prisma.service";
import { PrismaGenerationRepository } from "./generation.repository";

// Real transactions and locking are covered by the opt-in pipeline test.
const setup = () => {
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([]),
    book: { findFirst: vi.fn(), update: vi.fn() },
    job: { findFirst: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    bookPage: { create: vi.fn() },
    picture: {
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      count: vi.fn().mockResolvedValue(0)
    }
  };
  const prisma = {
    $transaction: vi.fn((run: (client: typeof tx) => unknown) => run(tx)),
    book: { findFirst: vi.fn(), findMany: vi.fn() },
    job: { updateMany: vi.fn(), findMany: vi.fn() },
    picture: {
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      findUnique: vi.fn()
    }
  };
  const repository = new PrismaGenerationRepository(
    prisma as unknown as PrismaService
  );

  return { tx, prisma, repository };
};

const ids = { userId: "user-1", bookId: "book-1" };
const claim = { ...ids, externalJobId: "queue-1", attempt: 1 };
const job = {
  id: "job-1",
  status: "QUEUED",
  externalJobId: null,
  createdAt: new Date()
};

describe("PrismaGenerationRepository", () => {
  it("claims an unconfirmed job within the grace period", async () => {
    const { tx, repository } = setup();
    tx.job.findFirst.mockResolvedValue(job);

    await repository.startBookJob(claim);

    expect(tx.book.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: "GENERATING" } })
    );
    expect(tx.job.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { externalJobId: "queue-1", attempts: 1, status: "ACTIVE" }
      })
    );
  });

  it("fails a job the parent already sees as lost", async () => {
    const { tx, repository } = setup();
    tx.job.findFirst.mockResolvedValue({
      ...job,
      createdAt: new Date(Date.now() - 31_000)
    });

    await repository.startBookJob(claim);

    expect(tx.book.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: "FAILED" } })
    );
    expect(tx.job.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { status: "FAILED", errorCode: "QUEUE_UNAVAILABLE" }
      })
    );
  });

  it("writes nothing for finished books", async () => {
    const { tx, repository } = setup();
    tx.job.findFirst.mockResolvedValue(null);
    tx.book.findFirst.mockResolvedValue(null);
    tx.picture.updateMany.mockResolvedValue({ count: 0 });

    await repository.startBookJob(claim);
    await expect(
      repository.failBook({ bookId: "book-1", errorCode: "X" })
    ).resolves.toBe(false);
    await repository.saveImage({
      bookId: "book-1",
      pictureId: "picture-1",
      bucket: "b",
      key: "k"
    });
    await expect(
      repository.saveApprovedStory({
        ...ids,
        config: {} as never,
        story: { title: "t", pages: [] }
      })
    ).resolves.toEqual([]);

    expect(tx.book.update).not.toHaveBeenCalled();
    expect(tx.job.update).not.toHaveBeenCalled();
    expect(tx.bookPage.create).not.toHaveBeenCalled();
  });

  it("saves pages with pending pictures and the title", async () => {
    const { tx, repository } = setup();
    tx.book.findFirst.mockResolvedValue({ _count: { pages: 0 } });
    tx.bookPage.create.mockResolvedValue({
      id: "page-1",
      picture: { id: "picture-1" }
    });

    await expect(
      repository.saveApprovedStory({
        ...ids,
        config: { illustrationStyle: "crayon" } as never,
        story: {
          title: "Title",
          pages: [
            { pageNumber: 1, text: "text", illustrationDescription: "scene" }
          ]
        }
      })
    ).resolves.toEqual([
      { pageId: "page-1", pictureId: "picture-1", pageNumber: 1 }
    ]);
    expect(tx.book.update).toHaveBeenCalledOnce();
  });

  it("makes the book ready with the last picture", async () => {
    const { tx, repository } = setup();

    await repository.saveImage({
      bookId: "book-1",
      pictureId: "picture-1",
      bucket: "b",
      key: "k"
    });

    expect(tx.book.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: "READY" } })
    );
    expect(tx.job.updateMany).toHaveBeenCalledOnce();
  });

  it("returns only unfinished pictures of a generating book", async () => {
    const { prisma, repository } = setup();
    prisma.book.findFirst.mockResolvedValueOnce(null).mockResolvedValue({
      config: {},
      pages: [
        { id: "p1", pageNumber: 1, picture: { id: "i1", status: "READY" } },
        { id: "p2", pageNumber: 2, picture: { id: "i2", status: "PENDING" } }
      ]
    });

    await expect(
      repository.findGeneratingBook("user-1", "book-1")
    ).resolves.toBeNull();
    await expect(
      repository.findGeneratingBook("user-1", "book-1")
    ).resolves.toEqual({
      config: {},
      hasPages: true,
      pendingPages: [{ pageId: "p2", pictureId: "i2", pageNumber: 2 }]
    });
  });

  it("loads a page only when its picture can still be generated", async () => {
    const { prisma, repository } = setup();
    const input = {
      bookId: "book-1",
      pageId: "page-1",
      pictureId: "picture-1"
    };
    prisma.picture.updateMany.mockResolvedValueOnce({ count: 0 });
    prisma.picture.findUnique.mockResolvedValue({
      style: "crayon",
      page: { illustrationDescription: "scene" },
      book: { userId: "user-1" }
    });

    await expect(
      repository.loadApprovedPageForImage(input)
    ).resolves.toBeNull();
    await expect(repository.loadApprovedPageForImage(input)).resolves.toEqual({
      ...input,
      userId: "user-1",
      illustrationDescription: "scene",
      illustrationStyle: "crayon"
    });
  });

  it("lists confirmed queued jobs and fails one only while still queued", async () => {
    const { tx, prisma, repository } = setup();
    prisma.job.findMany.mockResolvedValue([
      { id: "job-1", bookId: "book-1", externalJobId: "queue-1" }
    ]);
    const target = { bookId: "book-1", jobId: "job-1", errorCode: "X" };
    tx.job.updateMany
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValue({ count: 1 });

    await expect(
      repository.listQueuedBookJobs({
        createdBefore: new Date(),
        afterId: "job-0",
        take: 10
      })
    ).resolves.toHaveLength(1);
    await expect(repository.failQueuedBook(target)).resolves.toBe(false);
    expect(tx.book.update).not.toHaveBeenCalled();
    await expect(repository.failQueuedBook(target)).resolves.toBe(true);
    expect(tx.book.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: "FAILED" } })
    );
  });

  it("completes the job and fails stale books with a safe code", async () => {
    const { tx, prisma, repository } = setup();
    prisma.book.findMany.mockResolvedValue([{ id: "book-1" }]);
    tx.book.findFirst.mockResolvedValue({ id: "book-1" });

    await repository.completeBookJob("book-1");
    await expect(repository.failStaleBooks(new Date())).resolves.toBe(1);

    expect(prisma.job.updateMany).toHaveBeenCalledOnce();
    expect(tx.job.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { status: "FAILED", errorCode: "GENERATION_FAILED" }
      })
    );
  });
});
