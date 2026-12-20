import { isLostJob, QUEUE_UNAVAILABLE_ERROR_CODE } from "../books/book-status";
import type { PrismaService } from "../database/prisma.service";
import type { Prisma } from "../generated/prisma/client";
import type {
  GeneratingBook,
  GeneratingBookPort
} from "./book-generation.processor";
import type { BookGenerationConfig } from "./book-config";
import { buildImagePrompt } from "./prompt-builder";
import type {
  QueuedBookJob,
  QueuedBookStore
} from "./queue-reconciliation";
import type {
  ApprovedPageContent,
  ApprovedPageContentPort,
  ApprovedStoryPersistencePort,
  PictureImagePort,
  SavedStoryPage
} from "./provider.ports";
import type { GeneratedStory } from "./story.schema";

const BOOK_JOB = "BOOK_GENERATION" as const;
const UNFINISHED_BOOK: Prisma.EnumBookStatusFilter = {
  in: ["DRAFT", "GENERATING"]
};

/**
 * Worker-side persistence. Every write is conditional on the book still being
 * unfinished, so late and duplicate jobs change nothing.
 */
export class PrismaGenerationRepository
  implements
    ApprovedStoryPersistencePort,
    ApprovedPageContentPort,
    PictureImagePort,
    GeneratingBookPort,
    QueuedBookStore
{
  public constructor(private readonly prisma: PrismaService) {}

  /**
   * Claims a book job: records the queue ID and moves job and book to running.
   * A job the parent already sees as lost (unconfirmed past the grace period)
   * is failed instead, so it is never generated without counting toward the
   * monthly limit.
   */
  public async startBookJob(input: {
    userId: string;
    bookId: string;
    externalJobId: string;
    attempt: number;
  }): Promise<void> {
    await this.transaction(async (tx) => {
      // The same lock as the monthly count in `createQueuedBook`.
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${input.userId}::uuid FOR NO KEY UPDATE`;
      await this.lockBook(tx, input.bookId);
      const job = await tx.job.findFirst({
        where: {
          bookId: input.bookId,
          userId: input.userId,
          type: BOOK_JOB,
          status: { in: ["QUEUED", "ACTIVE", "COMPLETED"] },
          book: { status: UNFINISHED_BOOK }
        },
        select: {
          id: true,
          status: true,
          externalJobId: true,
          createdAt: true
        }
      });

      if (!job) {
        return;
      }

      const lost = isLostJob(job, new Date());

      await tx.book.update({
        where: { id: input.bookId },
        data: { status: lost ? "FAILED" : "GENERATING" }
      });
      await tx.job.update({
        where: { id: job.id },
        data: lost
          ? { status: "FAILED", errorCode: QUEUE_UNAVAILABLE_ERROR_CODE }
          : {
              externalJobId: input.externalJobId,
              attempts: input.attempt,
              status: job.status === "COMPLETED" ? "COMPLETED" : "ACTIVE"
            }
      });
    });
  }

  public async findGeneratingBook(
    userId: string,
    bookId: string
  ): Promise<GeneratingBook | null> {
    const book = await this.prisma.book.findFirst({
      where: { id: bookId, userId, status: "GENERATING" },
      select: {
        config: true,
        pages: {
          orderBy: { pageNumber: "asc" },
          select: {
            id: true,
            pageNumber: true,
            picture: { select: { id: true, status: true } }
          }
        }
      }
    });

    if (!book) {
      return null;
    }

    return {
      config: book.config,
      hasPages: book.pages.length > 0,
      pendingPages: book.pages.flatMap((page) =>
        page.picture && page.picture.status !== "READY"
          ? [
              {
                pageId: page.id,
                pictureId: page.picture.id,
                pageNumber: page.pageNumber
              }
            ]
          : []
      )
    };
  }

  public saveApprovedStory(input: {
    userId: string;
    bookId: string;
    config: BookGenerationConfig;
    story: GeneratedStory;
  }): Promise<readonly SavedStoryPage[]> {
    return this.transaction(async (tx) => {
      await this.lockBook(tx, input.bookId);
      const book = await tx.book.findFirst({
        where: {
          id: input.bookId,
          userId: input.userId,
          status: "GENERATING"
        },
        select: { _count: { select: { pages: true } } }
      });

      // Finished meanwhile, or a concurrent delivery saved the story first;
      // that delivery or the retry enqueues the pictures.
      if (!book || book._count.pages > 0) {
        return [];
      }

      const saved: SavedStoryPage[] = [];

      for (const page of input.story.pages) {
        const created = await tx.bookPage.create({
          data: {
            bookId: input.bookId,
            pageNumber: page.pageNumber,
            textContent: page.text,
            illustrationDescription: page.illustrationDescription,
            picture: {
              create: {
                bookId: input.bookId,
                style: input.config.illustrationStyle,
                prompt: buildImagePrompt({
                  illustrationDescription: page.illustrationDescription,
                  illustrationStyle: input.config.illustrationStyle
                })
              }
            }
          },
          select: { id: true, picture: { select: { id: true } } }
        });

        if (created.picture) {
          saved.push({
            pageId: created.id,
            pictureId: created.picture.id,
            pageNumber: page.pageNumber
          });
        }
      }

      await tx.book.update({
        where: { id: input.bookId },
        data: {
          title: input.story.title,
          storyText: input.story,
          moderationResult: { flagged: false }
        }
      });

      return saved;
    });
  }

  public async loadApprovedPageForImage(input: {
    bookId: string;
    pageId: string;
    pictureId: string;
  }): Promise<ApprovedPageContent | null> {
    const claimed = await this.prisma.picture.updateMany({
      where: {
        id: input.pictureId,
        pageId: input.pageId,
        bookId: input.bookId,
        status: { in: ["PENDING", "GENERATING"] },
        book: { status: "GENERATING" }
      },
      data: { status: "GENERATING" }
    });

    if (claimed.count === 0) {
      return null;
    }

    const picture = await this.prisma.picture.findUnique({
      where: { id: input.pictureId },
      select: {
        style: true,
        page: { select: { illustrationDescription: true } },
        book: { select: { userId: true } }
      }
    });

    return picture
      ? {
          ...input,
          userId: picture.book.userId,
          illustrationDescription: picture.page.illustrationDescription,
          illustrationStyle:
            picture.style as BookGenerationConfig["illustrationStyle"]
        }
      : null;
  }

  /** Records a stored image; the last one makes the book ready. */
  public async saveImage(input: {
    bookId: string;
    pictureId: string;
    bucket: string;
    key: string;
  }): Promise<void> {
    await this.transaction(async (tx) => {
      // Serializes a book's pictures, so the last one sees all the others.
      await this.lockBook(tx, input.bookId);
      const saved = await tx.picture.updateMany({
        where: {
          id: input.pictureId,
          bookId: input.bookId,
          book: { status: "GENERATING" }
        },
        data: {
          status: "READY",
          storageBucket: input.bucket,
          storageKey: input.key
        }
      });

      if (saved.count === 0) {
        return;
      }

      const waiting = await tx.picture.count({
        where: { bookId: input.bookId, status: { not: "READY" } }
      });

      if (waiting === 0) {
        await tx.book.update({
          where: { id: input.bookId },
          data: { status: "READY" }
        });
        await tx.job.updateMany({
          where: {
            bookId: input.bookId,
            type: BOOK_JOB,
            status: { in: ["QUEUED", "ACTIVE"] }
          },
          data: { status: "COMPLETED", errorCode: null }
        });
      }
    });
  }

  public async completeBookJob(bookId: string): Promise<void> {
    await this.prisma.job.updateMany({
      where: {
        bookId,
        type: BOOK_JOB,
        status: "ACTIVE",
        book: { status: { in: ["GENERATING", "READY"] } }
      },
      data: { status: "COMPLETED" }
    });
  }

  /**
   * Fails an unfinished book with a safe code, kept on its book job. With
   * `pictureId`, does nothing if that picture is already stored.
   */
  public failBook(input: {
    bookId: string;
    errorCode: string;
    pictureId?: string;
    /** Fail only if nothing about the book changed since this time. */
    idleSince?: Date;
  }): Promise<boolean> {
    return this.transaction(async (tx) => {
      await this.lockBook(tx, input.bookId);
      const book = await tx.book.findFirst({
        where: {
          id: input.bookId,
          status: UNFINISHED_BOOK,
          ...(input.pictureId
            ? { pictures: { none: { id: input.pictureId, status: "READY" } } }
            : {}),
          ...(input.idleSince
            ? { AND: [this.idleSince(input.idleSince)] }
            : {})
        },
        select: { id: true }
      });

      if (!book) {
        return false;
      }

      await tx.book.update({
        where: { id: input.bookId },
        data: { status: "FAILED" }
      });
      await tx.picture.updateMany({
        where: { bookId: input.bookId, status: { not: "READY" } },
        data: { status: "FAILED" }
      });
      await tx.job.updateMany({
        where: { bookId: input.bookId, type: BOOK_JOB },
        data: { status: "FAILED", errorCode: input.errorCode }
      });

      return true;
    });
  }

  /** Fails generating books with no progress since `cutoff`. */
  public async failStaleBooks(cutoff: Date): Promise<number> {
    const stale = await this.prisma.book.findMany({
      where: { status: "GENERATING", ...this.idleSince(cutoff) },
      select: { id: true },
      take: 100
    });
    let failed = 0;

    for (const book of stale) {
      const done = await this.failBook({
        bookId: book.id,
        errorCode: "GENERATION_FAILED",
        idleSince: cutoff
      });
      failed += done ? 1 : 0;
    }

    return failed;
  }

  public async listQueuedBookJobs(input: {
    createdBefore: Date;
    afterId: string | undefined;
    take: number;
  }): Promise<readonly QueuedBookJob[]> {
    const jobs = await this.prisma.job.findMany({
      where: {
        type: BOOK_JOB,
        status: "QUEUED",
        externalJobId: { not: null },
        createdAt: { lt: input.createdBefore },
        book: { status: UNFINISHED_BOOK },
        ...(input.afterId ? { id: { gt: input.afterId } } : {})
      },
      orderBy: { id: "asc" },
      take: input.take,
      select: { id: true, bookId: true, externalJobId: true }
    });

    return jobs.flatMap(({ id, bookId, externalJobId }) =>
      bookId && externalJobId ? [{ id, bookId, externalJobId }] : []
    );
  }

  public failQueuedBook(input: {
    bookId: string;
    jobId: string;
    errorCode: string;
  }): Promise<boolean> {
    return this.transaction(async (tx) => {
      await this.lockBook(tx, input.bookId);
      // A worker that claimed the job meanwhile wins.
      const failed = await tx.job.updateMany({
        where: {
          id: input.jobId,
          status: "QUEUED",
          book: { status: UNFINISHED_BOOK }
        },
        data: { status: "FAILED", errorCode: input.errorCode }
      });

      if (failed.count === 0) {
        return false;
      }

      await tx.book.update({
        where: { id: input.bookId },
        data: { status: "FAILED" }
      });

      return true;
    });
  }

  private idleSince(cutoff: Date): Prisma.BookWhereInput {
    return {
      updatedAt: { lt: cutoff },
      pictures: { none: { updatedAt: { gte: cutoff } } },
      jobs: { none: { updatedAt: { gte: cutoff } } }
    };
  }

  private async lockBook(
    tx: Prisma.TransactionClient,
    bookId: string
  ): Promise<void> {
    await tx.$queryRaw`SELECT id FROM books WHERE id = ${bookId}::uuid FOR NO KEY UPDATE`;
  }

  private transaction<T>(
    run: (tx: Prisma.TransactionClient) => Promise<T>
  ): Promise<T> {
    // Reads after a lock must see what the previous holder committed.
    return this.prisma.$transaction(run, { isolationLevel: "ReadCommitted" });
  }
}
