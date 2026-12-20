import {
  BadRequestException,
  HttpException,
  Logger,
  NotFoundException,
  ServiceUnavailableException
} from "@nestjs/common";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseBookGenerationConfig } from "../generation/book-config";
import type { GenerationQueueProducer } from "../jobs/generation-queue.producer";
import { parseBookGenerationPayload } from "../jobs/queue.payloads";
import type {
  BooksRepository,
  CreateQueuedBookInput
} from "./books.interfaces";
import { BooksService } from "./books.service";

const parent = {
  parentId: "11111111-1111-4111-8111-111111111111",
  email: "parent@example.test",
  role: "guardian" as const
};
const bookId = "22222222-2222-4222-8222-222222222222";
const request = {
  childName: "Mila",
  ageGroup: "5-6",
  pronouns: "she/her",
  friendName: "Theo",
  petName: "Biscuit",
  siblingName: "Ada",
  storyType: "educational",
  educationalSubtype: "science-discovery",
  setting: "forest",
  illustrationStyle: "watercolor",
  pageCount: 8
};
const names = /Mila|Theo|Biscuit|Ada/u;

const setup = () => {
  const repository = {
    createQueuedBook: vi.fn().mockResolvedValue({ stored: true }),
    confirmEnqueued: vi.fn().mockResolvedValue(undefined),
    markEnqueueFailed: vi.fn().mockResolvedValue(undefined),
    listOwnedBooks: vi.fn().mockResolvedValue([]),
    findOwnedBook: vi.fn().mockResolvedValue(null)
  } satisfies BooksRepository;
  const queue = {
    canEnqueueBooks: true,
    enqueueBook: vi.fn().mockResolvedValue({ id: "queue-job-1" })
  };
  const service = new BooksService(
    repository,
    queue as unknown as GenerationQueueProducer
  );
  const storedInput = () =>
    repository.createQueuedBook.mock.calls[0]?.[0] as CreateQueuedBookInput;

  return { repository, queue, service, storedInput };
};

describe("book detail images", () => {
  it("signs URLs for ready pictures only, without exposing keys", async () => {
    const { repository, queue } = setup();
    const image = { bucket: "books", key: "users/u/books/b/pictures/p.png" };
    repository.findOwnedBook.mockResolvedValue({
      id: bookId,
      title: "Title",
      status: "GENERATING",
      config: {},
      job: undefined,
      pages: [
        { pageNumber: 1, textContent: "a", pictureStatus: "READY", image },
        { pageNumber: 2, textContent: "b", pictureStatus: "PENDING" }
      ]
    });
    const signer = {
      createSignedReadUrl: vi.fn().mockResolvedValue("https://signed.test/p")
    };
    const service = new BooksService(
      repository,
      queue as unknown as GenerationQueueProducer,
      signer
    );

    const detail = await service.getBook(parent, bookId);

    expect(signer.createSignedReadUrl).toHaveBeenCalledExactlyOnceWith(
      image,
      300
    );
    expect(detail.pages[0]?.imageUrl).toBe("https://signed.test/p");
    expect(detail.pages[1]).not.toHaveProperty("imageUrl");
    expect(JSON.stringify(detail)).not.toContain(image.key);
  });
});

describe("BooksService", () => {
  let logged: string[];

  beforeEach(() => {
    logged = [];
    vi.spyOn(Logger.prototype, "error").mockImplementation((message) => {
      logged.push(String(message));
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("createBook", () => {
    it("stores the book, enqueues identifiers only and confirms the job", async () => {
      const { repository, queue, service, storedInput } = setup();

      const result = await service.createBook(parent, request);
      const stored = storedInput();

      expect(result).toEqual({ bookId: stored.bookId, status: "queued" });
      expect(stored.parentId).toBe(parent.parentId);
      expect(stored.config).toMatchObject(request);
      expect(queue.enqueueBook).toHaveBeenCalledExactlyOnceWith(stored.payload);
      expect(parseBookGenerationPayload(stored.payload)).toMatchObject({
        userId: parent.parentId,
        bookId: stored.bookId
      });
      expect(JSON.stringify(stored.payload)).not.toMatch(names);
      expect(repository.confirmEnqueued).toHaveBeenCalledWith(
        stored.jobId,
        "queue-job-1"
      );
    });

    it("stores a config the worker can build its generation input from", async () => {
      const { service, storedInput } = setup();

      await service.createBook(parent, request);
      const { config, payload } = storedInput();

      expect(() =>
        parseBookGenerationConfig({
          ...config,
          userId: payload.userId,
          bookId: payload.bookId,
          correlationId: payload.correlationId
        })
      ).not.toThrow();
    });

    it.each([
      ["age and story combination", { ageGroup: "3-4", storyType: "mystery" }],
      ["page count", { pageCount: 10 }],
      ["missing educational subtype", { educationalSubtype: undefined }],
      ["unknown field", { userId: "someone-else" }]
    ])("rejects an invalid %s without side effects", async (_name, change) => {
      const { repository, queue, service } = setup();

      await expect(
        service.createBook(parent, { ...request, ...change })
      ).rejects.toThrow(BadRequestException);
      expect(repository.createQueuedBook).not.toHaveBeenCalled();
      expect(queue.enqueueBook).not.toHaveBeenCalled();
    });

    it("stores nothing when no queue is configured", async () => {
      const { repository, queue, service } = setup();
      queue.canEnqueueBooks = false;

      await expect(service.createBook(parent, request)).rejects.toThrow(
        ServiceUnavailableException
      );
      expect(repository.createQueuedBook).not.toHaveBeenCalled();
    });

    it("rejects with a stable 429 and enqueues nothing at the limit", async () => {
      const { repository, queue, service } = setup();
      repository.createQueuedBook.mockResolvedValue({
        stored: false,
        resetsAt: new Date("2027-01-01T00:00:00.000Z")
      });

      const error: unknown = await service
        .createBook(parent, request)
        .catch((thrown: unknown) => thrown);

      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getStatus()).toBe(429);
      expect((error as HttpException).getResponse()).toEqual({
        statusCode: 429,
        code: "BOOK_MONTHLY_LIMIT_REACHED",
        message: "The limit of 10 books per month is reached.",
        resetsAt: "2027-01-01T00:00:00.000Z"
      });
      expect(queue.enqueueBook).not.toHaveBeenCalled();
      expect(repository.confirmEnqueued).not.toHaveBeenCalled();
      expect(repository.markEnqueueFailed).not.toHaveBeenCalled();
    });

    it("enqueues nothing and logs no names when storing fails", async () => {
      const { repository, queue, service } = setup();
      repository.createQueuedBook.mockRejectedValue(new Error("Mila"));

      await expect(service.createBook(parent, request)).rejects.toThrow(
        ServiceUnavailableException
      );
      expect(queue.enqueueBook).not.toHaveBeenCalled();
      expect(logged).toHaveLength(1);
      expect(logged.join()).not.toMatch(names);
    });

    it("marks the book failed when enqueueing fails", async () => {
      const { repository, queue, service, storedInput } = setup();
      queue.enqueueBook.mockRejectedValue(new Error("redis down"));

      await expect(service.createBook(parent, request)).rejects.toThrow(
        "Book requests are temporarily unavailable."
      );
      expect(repository.markEnqueueFailed).toHaveBeenCalledWith(
        storedInput().bookId,
        storedInput().jobId
      );
      expect(repository.confirmEnqueued).not.toHaveBeenCalled();
      expect(logged.join()).not.toMatch(names);
    });

    it("still returns 503 when the failure cannot be recorded", async () => {
      const { repository, queue, service } = setup();
      queue.enqueueBook.mockRejectedValue(new Error("redis down"));
      repository.markEnqueueFailed.mockRejectedValue(new Error("db down"));

      await expect(service.createBook(parent, request)).rejects.toThrow(
        ServiceUnavailableException
      );
      expect(logged).toHaveLength(2);
    });

    it("succeeds when only the queue confirmation cannot be written", async () => {
      const { repository, service } = setup();
      repository.confirmEnqueued.mockRejectedValue(new Error("db down"));

      await expect(service.createBook(parent, request)).resolves.toMatchObject({
        status: "queued"
      });
    });
  });

  describe("reading", () => {
    const record = {
      id: bookId,
      title: null,
      status: "GENERATING" as const,
      job: {
        status: "COMPLETED" as const,
        externalJobId: "queue-job-1",
        createdAt: new Date()
      }
    };

    it("lists books with a placeholder title and mapped status", async () => {
      const { repository, service } = setup();
      repository.listOwnedBooks.mockResolvedValue([
        record,
        { ...record, id: "other", title: "Moon Trip", status: "READY" }
      ]);

      await expect(service.listBooks(parent)).resolves.toEqual([
        { id: bookId, title: "Untitled book", status: "generating" },
        { id: "other", title: "Moon Trip", status: "completed" }
      ]);
      expect(repository.listOwnedBooks).toHaveBeenCalledWith(parent.parentId);
    });

    it("returns page progress without config or names", async () => {
      const { repository, service } = setup();
      repository.findOwnedBook.mockResolvedValue({
        ...record,
        config: { ...request, pageCount: 12 },
        pages: [
          { pageNumber: 1, textContent: "One", pictureStatus: "READY" },
          { pageNumber: 2, textContent: "Two", pictureStatus: "FAILED" },
          { pageNumber: 3, textContent: "Three", pictureStatus: undefined }
        ]
      });

      await expect(service.getBook(parent, bookId)).resolves.toEqual({
        id: bookId,
        title: "Untitled book",
        status: "generating",
        pagesReady: 1,
        totalPages: 12,
        pages: [
          { pageNumber: 1, text: "One", imageState: "ready" },
          { pageNumber: 2, text: "Two", imageState: "failed" },
          { pageNumber: 3, text: "Three", imageState: "pending" }
        ]
      });
    });

    it("falls back to the stored page count for an unreadable config", async () => {
      const { repository, service } = setup();
      repository.findOwnedBook.mockResolvedValue({
        ...record,
        config: {},
        pages: []
      });

      await expect(service.getBook(parent, bookId)).resolves.toMatchObject({
        totalPages: 0,
        pages: []
      });
    });

    it("answers unknown and malformed ids with the same 404", async () => {
      const { repository, service } = setup();

      await expect(service.getBook(parent, bookId)).rejects.toThrow(
        NotFoundException
      );
      await expect(service.getBook(parent, "book-1")).rejects.toThrow(
        NotFoundException
      );
      expect(repository.findOwnedBook).toHaveBeenCalledOnce();
    });
  });

  it("reports the book module contract", () => {
    expect(setup().service.getStatus()).toEqual({
      resource: "books",
      persistence: "postgresql",
      lifecycle: ["draft", "generating", "ready", "failed", "archived"],
      ownership: "guardian"
    });
  });
});
