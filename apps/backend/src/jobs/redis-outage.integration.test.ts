import { randomUUID } from "node:crypto";
import { createServer, connect, type Server, type Socket } from "node:net";
import { Queue, Worker } from "bullmq";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { GenerationQueueProducer } from "./generation-queue.producer";
import {
  createProducerQueueOptions,
  createQueueOptions,
  createWorkerOptions,
  loadRedisQueueConfig
} from "./queue.config";
import type { BookGenerationPayload } from "./queue.payloads";

// Opt-in: needs a disposable Redis. A local proxy stands in for the outage, so
// the server itself is left running.
const redisUrl = process.env["WORKER_TEST_REDIS_URL"];

/** Longer than BullMQ's blocking-fetch watchdog, which triggers the stall. */
const OUTAGE_MS = 12_000;

const createProxy = (host: string, port: number) => {
  const sockets = new Set<Socket>();
  let server: Server | undefined;
  let listenPort = 0;

  const track = (socket: Socket): void => {
    sockets.add(socket);
    socket.on("error", () => undefined);
    socket.on("close", () => sockets.delete(socket));
  };

  return {
    async start(): Promise<number> {
      const next = createServer((client) => {
        const upstream = connect(port, host);
        track(client);
        track(upstream);
        client.pipe(upstream).pipe(client);
        client.on("close", () => upstream.destroy());
        upstream.on("close", () => client.destroy());
      });
      await new Promise<void>((resolve) =>
        next.listen(listenPort, "127.0.0.1", resolve)
      );
      const address = next.address();
      listenPort = typeof address === "object" && address ? address.port : 0;
      server = next;
      return listenPort;
    },
    /** Drops every connection and refuses new ones. */
    async refuse(): Promise<void> {
      const closing = new Promise<void>((resolve) =>
        server ? server.close(() => resolve()) : resolve()
      );
      sockets.forEach((socket) => socket.destroy());
      await closing;
      server = undefined;
    }
  };
};

const payload = (): BookGenerationPayload => ({
  kind: "book-generation",
  version: 1,
  operationVersion: "v1",
  userId: "user-1",
  bookId: randomUUID(),
  correlationId: "corr-1"
});

describe.skipIf(!redisUrl)("Redis outage", () => {
  const name = `outage-${randomUUID()}`;
  const processed: string[] = [];
  const workers: Worker[] = [];
  let proxy: ReturnType<typeof createProxy>;
  let direct: Queue;
  let producer: GenerationQueueProducer;

  beforeAll(async () => {
    const target = loadRedisQueueConfig({ REDIS_URL: redisUrl });
    proxy = createProxy(target.host, target.port);
    const throughProxy = {
      ...target,
      host: "127.0.0.1",
      port: await proxy.start()
    };
    direct = new Queue(name, createQueueOptions(target));
    const queue = new Queue<BookGenerationPayload>(
      name,
      createProducerQueueOptions(throughProxy)
    );
    queue.on("error", () => undefined);
    producer = new GenerationQueueProducer(queue, undefined, undefined, 3000);

    for (const concurrency of [1, 3, 1]) {
      const worker = new Worker(
        name,
        (job) => {
          processed.push(job.id ?? "");
          return Promise.resolve();
        },
        createWorkerOptions(throughProxy, concurrency)
      );
      worker.on("error", () => undefined);
      workers.push(worker);
      await worker.waitUntilReady();
    }
  }, 30_000);

  afterAll(async () => {
    await Promise.all(workers.map((worker) => worker.close(true)));
    await producer?.onApplicationShutdown();
    await direct?.obliterate({ force: true });
    await direct?.close();
    await proxy?.refuse();
  }, 30_000);

  it("fails requests fast and keeps consuming afterwards", async () => {
    const before = await producer.enqueueBook(payload());
    await vi.waitFor(() => expect(processed).toContain(before.id), {
      timeout: 10_000
    });

    await proxy.refuse();
    const started = Date.now();
    const refused = payload();
    await expect(producer.enqueueBook(refused)).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(4000);
    await new Promise((resolve) => setTimeout(resolve, OUTAGE_MS));
    await proxy.start();

    // Added while every worker is meant to be waiting for work again.
    await new Promise((resolve) => setTimeout(resolve, 25_000));
    await direct.add("probe", {}, { jobId: "probe" });
    await vi.waitFor(() => expect(processed).toContain("probe"), {
      timeout: 15_000
    });
    // A request reported as failed is never enqueued later.
    expect(processed).toEqual([before.id, "probe"]);
    await expect(producer.enqueueBook(payload())).resolves.toBeDefined();
  }, 90_000);
});
