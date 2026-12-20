import { Inject, Injectable } from "@nestjs/common";
import { PrismaService } from "../database/prisma.service";
import {
  ENQUEUE_CONFIRMATION_GRACE_MS,
  QUEUE_UNAVAILABLE_ERROR_CODE
} from "./book-status";
import type {
  BookDetailRecord,
  BookRecord,
  BooksRepository,
  CreateQueuedBookInput,
  CreateQueuedBookResult
} from "./books.interfaces";
import { MONTHLY_BOOK_LIMIT, utcMonthWindow } from "./monthly-limit";

const latestBookJob = {
  where: { type: "BOOK_GENERATION" },
  orderBy: { createdAt: "desc" },
  take: 1,
  select: { status: true, externalJobId: true, createdAt: true }
} as const;

@Injectable()
export class PrismaBooksRepository implements BooksRepository {
  public constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService
  ) {}

  public createQueuedBook(
    input: CreateQueuedBookInput
  ): Promise<CreateQueuedBookResult> {
    return this.prisma.$transaction(
      async (tx) => {
        // Serializes a parent's requests until commit, so concurrent ones
        // cannot all see a free slot. It does not block inserts that only
        // reference the user row.
        await tx.$queryRaw`SELECT id FROM users WHERE id = ${input.parentId}::uuid FOR NO KEY UPDATE`;

        const now = new Date();
        const month = utcMonthWindow(now);
        const counted = await tx.book.count({
          where: {
            userId: input.parentId,
            createdAt: { gte: month.start, lt: month.end },
            // Requests that never reached the queue do not count. The second
            // case is `isLostJob`; a younger unconfirmed job is in flight.
            jobs: {
              none: {
                type: "BOOK_GENERATION",
                OR: [
                  {
                    status: "FAILED",
                    errorCode: QUEUE_UNAVAILABLE_ERROR_CODE
                  },
                  {
                    status: "QUEUED",
                    externalJobId: null,
                    createdAt: {
                      lt: new Date(
                        now.getTime() - ENQUEUE_CONFIRMATION_GRACE_MS
                      )
                    }
                  }
                ]
              }
            }
          }
        });

        if (counted >= MONTHLY_BOOK_LIMIT) {
          return { stored: false, resetsAt: month.end };
        }

        // A nested write: no book without its job.
        await tx.book.create({
          data: {
            id: input.bookId,
            userId: input.parentId,
            status: "DRAFT",
            config: input.config,
            createdAt: now,
            jobs: {
              create: {
                id: input.jobId,
                userId: input.parentId,
                type: "BOOK_GENERATION",
                status: "QUEUED",
                payload: input.payload,
                createdAt: now
              }
            }
          }
        });

        return { stored: true };
      },
      // The count must see books committed while this waited for the lock.
      { isolationLevel: "ReadCommitted" }
    );
  }

  public async confirmEnqueued(
    jobId: string,
    externalJobId: string
  ): Promise<void> {
    await this.prisma.job.update({
      where: { id: jobId },
      data: { externalJobId }
    });
  }

  public async markEnqueueFailed(bookId: string, jobId: string): Promise<void> {
    // Conditional, so a book a worker already picked up is left alone.
    await this.prisma.$transaction([
      this.prisma.book.updateMany({
        where: { id: bookId, status: "DRAFT" },
        data: { status: "FAILED" }
      }),
      this.prisma.job.updateMany({
        where: { id: jobId, status: "QUEUED" },
        data: { status: "FAILED", errorCode: QUEUE_UNAVAILABLE_ERROR_CODE }
      })
    ]);
  }

  public async listOwnedBooks(
    parentId: string
  ): Promise<readonly BookRecord[]> {
    const books = await this.prisma.book.findMany({
      where: { userId: parentId, status: { not: "ARCHIVED" } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { id: true, title: true, status: true, jobs: latestBookJob }
    });

    return books.map(({ jobs, ...book }) => ({ ...book, job: jobs[0] }));
  }

  public async findOwnedBook(
    parentId: string,
    bookId: string
  ): Promise<BookDetailRecord | null> {
    const book = await this.prisma.book.findFirst({
      where: { id: bookId, userId: parentId, status: { not: "ARCHIVED" } },
      select: {
        id: true,
        title: true,
        status: true,
        config: true,
        jobs: latestBookJob,
        pages: {
          orderBy: { pageNumber: "asc" },
          select: {
            pageNumber: true,
            textContent: true,
            picture: {
              select: { status: true, storageBucket: true, storageKey: true }
            }
          }
        }
      }
    });

    if (!book) {
      return null;
    }

    const { jobs, pages, ...rest } = book;

    return {
      ...rest,
      job: jobs[0],
      pages: pages.map(({ picture, ...page }) => ({
        ...page,
        pictureStatus: picture?.status,
        image:
          picture?.storageBucket && picture.storageKey
            ? { bucket: picture.storageBucket, key: picture.storageKey }
            : undefined
      }))
    };
  }
}
