import { describe, expect, it, vi } from "vitest";
import type { PrismaService } from "../database/prisma.service";
import { PrismaAuthUserRepository } from "./auth.repository";

describe("PrismaAuthUserRepository", () => {
  it("maps each operation to one user query", async () => {
    const user = {
      findUnique: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({ id: "user-1" }),
      update: vi.fn().mockResolvedValue({ id: "user-1" })
    };
    const repository = new PrismaAuthUserRepository({
      user
    } as unknown as PrismaService);
    const data = { googleSubject: "subject", email: "parent@example.test" };

    await repository.findByGoogleSubject("subject");
    await repository.findByEmail("parent@example.test");
    await repository.create(data);
    await repository.update("user-1", data);

    expect(user.findUnique).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ where: { googleSubject: "subject" } })
    );
    expect(user.findUnique).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ where: { email: "parent@example.test" } })
    );
    expect(user.create).toHaveBeenCalledWith(expect.objectContaining({ data }));
    expect(user.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "user-1" }, data })
    );
  });
});
