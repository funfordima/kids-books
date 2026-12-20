import { describe, expect, it, vi } from "vitest";
import type { PrismaService } from "../database/prisma.service";
import { PrismaBooksRepository } from "./books.repository";

const createPrisma = () => {
  const prisma = {
    book: {
      create: vi.fn().mockResolvedValue({}),
      findMany: vi.fn().mockResolvedValue([]),
      findFirst: vi.fn().mockResolvedValue(null),
      updateMany: vi.fn().mockReturnValue("book-update")
    },
    job: {
      update: vi.fn().mockResolvedValue({}),
      updateMany: vi.fn().mockReturnValue("job-update")
    },
    $transaction: vi.fn().mockResolvedValue([])
  };

  return {
    prisma,
    repository: new PrismaBooksRepository(prisma as unknown as PrismaService)
  };
};

const storedJob = {
  status: "QUEUED" as const,
  externalJobId: "book-1",
  createdAt: new Date()
};

describe("PrismaBooksRepository", () => {
  it("stores the book and its job in one nested write", async () => {
    const { prisma, repository } = createPrisma();
    const payload = {
      kind: "book-generation" as const,
      version: 1 as const,
      operationVersion: "v1",
      userId: "parent-1",
      bookId: "book-1",
      correlationId: "corr-1"
    };
    const config = {
      childName: "Mia",
      ageGroup: "5-6" as const,
      pronouns: "she/her" as const,
      storyType: "adventure",
      setting: "forest" as const,
      illustrationStyle: "crayon" as const,
      pageCount: 8 as const,
      storyDescription: undefined
    };

    await repository.createQueuedBook({
      bookId: "book-1",
      jobId: "job-1",
      parentId: "parent-1",
      config,
      payload
    });

    expect(prisma.book.create).toHaveBeenCalledWith({
      data: {
        id: "book-1",
        userId: "parent-1",
        status: "DRAFT",
        config,
        jobs: {
          create: {
            id: "job-1",
            userId: "parent-1",
            type: "BOOK_GENERATION",
            status: "QUEUED",
            payload
          }
        }
      }
    });
  });

  it("records the queue confirmation and a failed enqueue conditionally", async () => {
    const { prisma, repository } = createPrisma();

    await repository.confirmEnqueued("job-1", "book-1-v1-book-1");
    await repository.markEnqueueFailed("book-1", "job-1");

    expect(prisma.job.update).toHaveBeenCalledWith({
      where: { id: "job-1" },
      data: { externalJobId: "book-1-v1-book-1" }
    });
    expect(prisma.book.updateMany).toHaveBeenCalledWith({
      where: { id: "book-1", status: "DRAFT" },
      data: { status: "FAILED" }
    });
    expect(prisma.job.updateMany).toHaveBeenCalledWith({
      where: { id: "job-1", status: "QUEUED" },
      data: { status: "FAILED", errorCode: "QUEUE_UNAVAILABLE" }
    });
    expect(prisma.$transaction).toHaveBeenCalledWith([
      "book-update",
      "job-update"
    ]);
  });

  it("lists only the parent's books, newest first", async () => {
    const { prisma, repository } = createPrisma();
    prisma.book.findMany.mockResolvedValue([
      { id: "book-1", title: null, status: "DRAFT", jobs: [storedJob] }
    ]);

    await expect(repository.listOwnedBooks("parent-1")).resolves.toEqual([
      { id: "book-1", title: null, status: "DRAFT", job: storedJob }
    ]);
    expect(prisma.book.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: "parent-1", status: { not: "ARCHIVED" } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }]
      })
    );
  });

  it("reads one owned book without prompts or storage fields", async () => {
    const { prisma, repository } = createPrisma();

    await expect(
      repository.findOwnedBook("parent-1", "book-1")
    ).resolves.toBeNull();

    prisma.book.findFirst.mockResolvedValue({
      id: "book-1",
      title: "Title",
      status: "GENERATING",
      config: {},
      jobs: [],
      pages: [
        { pageNumber: 1, textContent: "One", picture: { status: "READY" } },
        { pageNumber: 2, textContent: "Two", picture: null }
      ]
    });

    await expect(
      repository.findOwnedBook("parent-1", "book-1")
    ).resolves.toMatchObject({
      job: undefined,
      pages: [
        { pageNumber: 1, textContent: "One", pictureStatus: "READY" },
        { pageNumber: 2, textContent: "Two", pictureStatus: undefined }
      ]
    });

    const query: unknown = prisma.book.findFirst.mock.calls[0]?.[0];
    expect(query).toMatchObject({
      where: { id: "book-1", userId: "parent-1" }
    });
    expect(JSON.stringify(query)).not.toMatch(
      /prompt|moderation|storage|imageUrl|illustrationDescription|storyText/u
    );
  });
});
