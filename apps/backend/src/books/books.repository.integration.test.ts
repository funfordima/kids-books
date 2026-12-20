import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaService } from "../database/prisma.service";
import type { PrismaBooksRepository } from "./books.repository";

// Opt-in: needs a disposable PostgreSQL with the migrations applied.
const databaseUrl = process.env["BOOKS_TEST_DATABASE_URL"];

describe.skipIf(!databaseUrl)("monthly book limit on PostgreSQL", () => {
  let prisma: PrismaService;
  let repository: PrismaBooksRepository;
  const parents: string[] = [];

  const createParent = async (): Promise<string> => {
    const id = randomUUID();
    await prisma.user.create({
      data: { id, email: `${id}@example.test` }
    });
    parents.push(id);
    return id;
  };
  const request = (parentId: string) => {
    const bookId = randomUUID();

    return repository.createQueuedBook({
      bookId,
      jobId: randomUUID(),
      parentId,
      config: {
        childName: "Test",
        ageGroup: "5-6",
        pronouns: "they/them",
        storyType: "adventure",
        setting: "forest",
        illustrationStyle: "crayon",
        pageCount: 8,
        storyDescription: undefined
      },
      payload: {
        kind: "book-generation",
        version: 1,
        operationVersion: "v1",
        userId: parentId,
        bookId,
        correlationId: randomUUID()
      }
    });
  };
  const seed = async (
    parentId: string,
    amount: number,
    book: { createdAt?: Date; status?: "ARCHIVED" | "FAILED" } = {},
    job: {
      status?: "FAILED" | "QUEUED";
      errorCode?: string;
      externalJobId?: null;
      createdAt?: Date;
    } = {}
  ) => {
    for (let index = 0; index < amount; index += 1) {
      await prisma.book.create({
        data: {
          userId: parentId,
          config: {},
          ...book,
          jobs: {
            create: {
              userId: parentId,
              type: "BOOK_GENERATION",
              payload: {},
              externalJobId: randomUUID(),
              ...job
            }
          }
        }
      });
    }
  };

  beforeAll(async () => {
    // Imported here so the default run does not need the generated client.
    const { PrismaService: Service } = await import(
      "../database/prisma.service"
    );
    const { PrismaBooksRepository: Repository } = await import(
      "./books.repository"
    );
    prisma = new Service(databaseUrl);
    repository = new Repository(prisma);
    // Open the pool first: connecting one by one would serialize requests and
    // hide a missing lock.
    await Promise.all(
      Array.from({ length: 10 }, () => prisma.$queryRaw`SELECT pg_sleep(0.1)::text`)
    );
  });

  afterAll(async () => {
    await prisma?.user.deleteMany({ where: { id: { in: parents } } });
    await prisma?.$disconnect();
  });

  it("accepts exactly one of many concurrent requests at nine", async () => {
    const parent = await createParent();
    await seed(parent, 9);

    const results = await Promise.all(
      Array.from({ length: 25 }, () => request(parent))
    );

    expect(results.filter((result) => result.stored)).toHaveLength(1);
    expect(await prisma.book.count({ where: { userId: parent } })).toBe(10);
    expect(await prisma.job.count({ where: { userId: parent } })).toBe(10);
  });

  it("keeps parents independent", async () => {
    const [first, second] = [await createParent(), await createParent()];

    const results = await Promise.all(
      [first, second].flatMap((parent) =>
        Array.from({ length: 12 }, () => request(parent))
      )
    );

    expect(results.filter((result) => result.stored)).toHaveLength(20);
    expect(await prisma.book.count({ where: { userId: first } })).toBe(10);
  });

  it("ignores other months and requests that never reached the queue", async () => {
    const parent = await createParent();
    const now = new Date();
    const monthStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
    await seed(parent, 3, { createdAt: new Date(monthStart - 1) });
    await seed(
      parent,
      3,
      { status: "FAILED" },
      { status: "FAILED", errorCode: "QUEUE_UNAVAILABLE" }
    );
    await seed(
      parent,
      3,
      {},
      { externalJobId: null, createdAt: new Date(Date.now() - 31_000) }
    );
    await seed(parent, 7);

    // Generation failures, archived books and in-flight requests all count.
    await seed(
      parent,
      1,
      { status: "FAILED" },
      { status: "FAILED", errorCode: "GENERATION_FAILED" }
    );
    await seed(parent, 1, { status: "ARCHIVED" });
    await expect(request(parent)).resolves.toEqual({ stored: true });
    await expect(request(parent)).resolves.toMatchObject({ stored: false });
  });
});
