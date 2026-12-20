import { Inject, Injectable } from "@nestjs/common";
import { PrismaService } from "../database/prisma.service";
import { QUEUE_UNAVAILABLE_ERROR_CODE } from "./book-status";
import type {
  BookDetailRecord,
  BookRecord,
  BooksRepository,
  CreateQueuedBookInput
} from "./books.interfaces";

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

  public async createQueuedBook(input: CreateQueuedBookInput): Promise<void> {
    // A nested write is one transaction: no book without its job.
    await this.prisma.book.create({
      data: {
        id: input.bookId,
        userId: input.parentId,
        status: "DRAFT",
        config: input.config,
        jobs: {
          create: {
            id: input.jobId,
            userId: input.parentId,
            type: "BOOK_GENERATION",
            status: "QUEUED",
            payload: input.payload
          }
        }
      }
    });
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
            picture: { select: { status: true } }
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
        pictureStatus: picture?.status
      }))
    };
  }
}
