import { describe, expect, it, vi } from "vitest";
import type { PrismaService } from "../database/prisma.service";
import { PrismaJobsRepository } from "./jobs.repository";

describe("PrismaJobsRepository", () => {
  it("scopes the lookup to the parent and reads no payload or message", async () => {
    const findFirst = vi.fn().mockResolvedValue(null);
    const repository = new PrismaJobsRepository({
      job: { findFirst }
    } as unknown as PrismaService);

    await expect(
      repository.findOwnedGenerationJob("parent-1", "job-1")
    ).resolves.toBeNull();

    const query: unknown = findFirst.mock.calls[0]?.[0];
    expect(query).toMatchObject({
      where: { id: "job-1", userId: "parent-1" }
    });
    expect(JSON.stringify(query)).not.toMatch(/payload|result|errorMessage/u);
  });
});
