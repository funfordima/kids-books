import { Logger, type INestApplication } from "@nestjs/common";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from "vitest";
import { createApp } from "../app.factory";
import { SessionService } from "../auth/session.service";
import { PrismaBillingRepository } from "../billing/billing.repository";
import { PrismaService } from "../database/prisma.service";
import { GenerationQueueProducer } from "../jobs/generation-queue.producer";
import { PrismaJobsRepository } from "../jobs/jobs.repository";
import { PrismaBooksRepository } from "./books.repository";

const appOrigin = "http://localhost:3000";
const owner = "11111111-1111-4111-8111-111111111111";
const stranger = "44444444-4444-4444-8444-444444444444";
const bookId = "22222222-2222-4222-8222-222222222222";
const jobId = "33333333-3333-4333-8333-333333333333";
const request = {
  childName: "Mila",
  ageGroup: "5-6",
  pronouns: "she/her",
  storyType: "adventure",
  setting: "forest",
  illustrationStyle: "watercolor",
  pageCount: 8
};
const storedBook = {
  id: bookId,
  title: null,
  status: "DRAFT" as const,
  job: {
    status: "QUEUED" as const,
    externalJobId: "queue-job-1",
    createdAt: new Date()
  }
};

// Boots the real AppModule with REDIS_URL pointing at a closed port; only the
// database repositories are replaced, and the enqueue where a test needs it.
describe("books API", () => {
  let app: INestApplication;
  let baseUrl: string;

  const call = (path: string, parentId?: string, body?: unknown) => {
    const token = parentId
      ? app.get(SessionService, { strict: false }).createToken({
          parentId,
          email: "parent@example.test",
          role: "guardian",
          displayName: "Sam Parent"
        })
      : "";

    return fetch(`${baseUrl}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        cookie: `kids_books_session=${token}`,
        origin: appOrigin,
        "content-type": "application/json"
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
  };
  const entitle = (status: string) =>
    vi
      .spyOn(PrismaBillingRepository.prototype, "getEntitlement")
      .mockResolvedValue({
        id: "sub-1",
        userId: owner,
        stripeSubscriptionId: "sub",
        stripeCustomerId: "cus",
        status,
        currentPeriodEnd: new Date(Date.now() + 86_400_000),
        // A stale trial date must not bound ACTIVE (#115).
        trialEndsAt:
          status === "TRIALING"
            ? new Date(Date.now() + 86_400_000)
            : new Date(Date.now() - 86_400_000),
        latestEventCreatedAt: null
      });
  const spyOnWrites = () => ({
    create: vi
      .spyOn(PrismaBooksRepository.prototype, "createQueuedBook")
      .mockResolvedValue({ stored: true }),
    enqueue: vi
      .spyOn(GenerationQueueProducer.prototype, "enqueueBook")
      .mockResolvedValue({ id: "queue-job-1", queueName: "generation.book" }),
    confirm: vi
      .spyOn(PrismaBooksRepository.prototype, "confirmEnqueued")
      .mockResolvedValue()
  });

  beforeAll(async () => {
    Object.entries({
      DATABASE_URL: "postgresql://user:pass@127.0.0.1:1/db",
      REDIS_URL: "redis://127.0.0.1:1",
      APP_ORIGIN: appOrigin,
      GOOGLE_CLIENT_ID: "client-id",
      GOOGLE_CLIENT_SECRET: "client-secret",
      GOOGLE_CALLBACK_URL: "http://localhost:3001/auth/google/callback",
      AUTH_SESSION_SECRET: "test-session-secret-0123456789abcdef",
      STRIPE_SECRET_KEY: "sk_test_dummy",
      STRIPE_WEBHOOK_SECRET: "whsec_test_dummy",
      STRIPE_MONTHLY_PRICE_ID: "price_dummy"
    }).forEach(([name, value]) => vi.stubEnv(name, value));
    vi.spyOn(PrismaService.prototype, "$connect").mockResolvedValue();
    app = await createApp({ logger: false });
    await app.listen(0, "127.0.0.1");
    baseUrl = await app.getUrl();
  }, 30_000);

  beforeEach(() => {
    vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await app?.close();
    vi.unstubAllEnvs();
  });

  it("creates a queued book for an entitled parent", async () => {
    entitle("ACTIVE");
    const writes = spyOnWrites();

    const response = await call("/books", owner, request);

    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toEqual({
      bookId: writes.create.mock.calls[0]?.[0].bookId,
      status: "queued"
    });
    expect(writes.enqueue).toHaveBeenCalledOnce();
  });

  it.each([
    [400, owner, "ACTIVE", { ...request, pageCount: 10 }],
    [400, owner, "TRIALING", { ...request, extra: "field" }],
    [401, undefined, "ACTIVE", request],
    [403, owner, "CANCELED", request]
  ] as const)(
    "returns %i without storing or enqueueing",
    async (status, parentId, subscription, body) => {
      entitle(subscription);
      const writes = spyOnWrites();

      const response = await call("/books", parentId, body);

      expect(response.status).toBe(status);
      expect(await response.text()).not.toContain("Mila");
      expect(writes.create).not.toHaveBeenCalled();
      expect(writes.enqueue).not.toHaveBeenCalled();
    }
  );

  it.each([
    [429, "ACTIVE"],
    [429, "TRIALING"],
    [403, "CANCELED"]
  ])("answers %i at the monthly limit when %s", async (status, subscription) => {
    entitle(subscription);
    const writes = spyOnWrites();
    writes.create.mockResolvedValue({
      stored: false,
      resetsAt: new Date("2027-01-01T00:00:00.000Z")
    });

    const response = await call("/books", owner, request);
    const body = (await response.json()) as Record<string, unknown>;

    expect(response.status).toBe(status);
    expect(writes.enqueue).not.toHaveBeenCalled();

    if (status === 429) {
      expect(body).toMatchObject({
        code: "BOOK_MONTHLY_LIMIT_REACHED",
        resetsAt: "2027-01-01T00:00:00.000Z"
      });
    } else {
      expect(writes.create).not.toHaveBeenCalled();
    }
  });

  it("returns a safe 503 within the client timeout when Redis is down", async () => {
    entitle("ACTIVE");
    vi.spyOn(
      PrismaBooksRepository.prototype,
      "createQueuedBook"
    ).mockResolvedValue({ stored: true });
    const markFailed = vi
      .spyOn(PrismaBooksRepository.prototype, "markEnqueueFailed")
      .mockResolvedValue();
    const startedAt = Date.now();

    const response = await call("/books", owner, request);

    expect(response.status).toBe(503);
    expect(Date.now() - startedAt).toBeLessThan(8000);
    expect(await response.text()).not.toMatch(/redis|Mila|127\.0\.0\.1/iu);
    expect(markFailed).toHaveBeenCalledOnce();
  }, 10_000);

  it("allows create and list for an ACTIVE subscriber whose trial date has passed, and refuses past the period end (#115)", async () => {
    entitle("ACTIVE");
    const writes = spyOnWrites();
    vi.spyOn(PrismaBooksRepository.prototype, "listOwnedBooks").mockResolvedValue([]);

    expect((await call("/books", owner, request)).status).toBe(201);
    expect(writes.create).toHaveBeenCalledOnce();
    expect((await call("/books", owner)).status).toBe(200);

    vi.spyOn(PrismaBillingRepository.prototype, "getEntitlement").mockResolvedValue({
      id: "sub-1",
      userId: owner,
      stripeSubscriptionId: "sub",
      stripeCustomerId: "cus",
      status: "ACTIVE",
      currentPeriodEnd: new Date(Date.now() - 1000),
      trialEndsAt: new Date(Date.now() + 86_400_000),
      latestEventCreatedAt: null
    });
    expect((await call("/books", owner)).status).toBe(403);
  });

  it("lists only what the repository returns for the signed-in parent", async () => {
    entitle("TRIALING");
    const list = vi
      .spyOn(PrismaBooksRepository.prototype, "listOwnedBooks")
      .mockResolvedValue([storedBook]);

    const response = await call("/books", owner);

    await expect(response.json()).resolves.toEqual([
      { id: bookId, title: "Untitled book", status: "queued" }
    ]);
    expect(list).toHaveBeenCalledWith(owner);
  });

  it("isolates books and requires entitlement for content", async () => {
    entitle("CANCELED");
    vi.spyOn(
      PrismaBooksRepository.prototype,
      "findOwnedBook"
    ).mockImplementation((parentId) =>
      Promise.resolve(
        parentId === owner
          ? { ...storedBook, config: request, pages: [] }
          : null
      )
    );

    const foreign = await call(`/books/${bookId}`, stranger);
    const malformed = await call("/books/not-a-uuid", stranger);
    const foreignBody = await foreign.text();

    expect(foreign.status).toBe(404);
    expect(malformed.status).toBe(404);
    expect(await malformed.text()).toBe(foreignBody);
    expect((await call(`/books/${bookId}`, owner)).status).toBe(403);
    expect((await call("/books", owner)).status).toBe(403);

    entitle("ACTIVE");
    const detail = await call(`/books/${bookId}`, owner);
    await expect(detail.json()).resolves.toEqual({
      id: bookId,
      title: "Untitled book",
      status: "queued",
      pagesReady: 0,
      totalPages: 8,
      pages: []
    });
  });

  it("serves job status to the owner and the same 404 to others", async () => {
    vi.spyOn(
      PrismaJobsRepository.prototype,
      "findOwnedGenerationJob"
    ).mockImplementation((parentId) =>
      Promise.resolve(
        parentId === owner
          ? {
              ...storedBook.job,
              id: jobId,
              type: "BOOK_GENERATION",
              attempts: 1,
              maxAttempts: 3,
              errorCode: null
            }
          : null
      )
    );

    const own = await call(`/jobs/${jobId}`, owner);
    const foreign = await call(`/jobs/${jobId}`, stranger);

    await expect(own.json()).resolves.toMatchObject({
      status: "queued",
      attemptsMade: 1
    });
    expect(foreign.status).toBe(404);
    await expect(foreign.json()).resolves.toMatchObject({
      message: "Resource not found."
    });
  });
});
