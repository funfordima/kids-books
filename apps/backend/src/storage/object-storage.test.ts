import type {
  PutObjectCommand} from "@aws-sdk/client-s3";
import {
  DeleteObjectCommand,
  HeadBucketCommand,
  S3Client
} from "@aws-sdk/client-s3";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createOptionalObjectStorage,
  loadStorageConfig,
  S3ObjectStorage
} from "./object-storage";

const env = {
  S3_BUCKET: "kids-books-private",
  S3_ENDPOINT: "http://127.0.0.1:9000",
  S3_ACCESS_KEY_ID: "dummy-key",
  S3_SECRET_ACCESS_KEY: "dummy-secret-value"
};

describe("object storage", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("names missing or invalid variables without values", () => {
    expect(() => loadStorageConfig({ S3_BUCKET: "kids-books-private" })).toThrow(
      "S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY"
    );
    expect(() => loadStorageConfig({ ...env, S3_BUCKET: "Bad_Name" })).toThrow(
      "S3_BUCKET is not a valid bucket name."
    );
    expect(() => loadStorageConfig({ ...env, S3_ENDPOINT: "minio" })).toThrow(
      "S3_ENDPOINT must be an http or https URL."
    );
  });

  it("is optional for the API only when nothing is configured", () => {
    expect(createOptionalObjectStorage({})).toBeNull();
    expect(createOptionalObjectStorage(env)).toBeInstanceOf(S3ObjectStorage);
    expect(() => createOptionalObjectStorage({ S3_BUCKET: "books" })).toThrow(
      "Missing required environment variables"
    );
  });

  it("uploads privately to the configured bucket", async () => {
    const send = vi
      .spyOn(S3Client.prototype, "send")
      .mockImplementation(() => undefined);
    const storage = new S3ObjectStorage(loadStorageConfig(env));

    await storage.assertBucketAccess();
    const location = await storage.putObject({
      key: "users/u/books/b/pictures/p.png",
      bytes: new Uint8Array([1]),
      contentType: "image/png"
    });
    storage.close();

    expect(location).toEqual({
      bucket: "kids-books-private",
      key: "users/u/books/b/pictures/p.png"
    });
    expect(send.mock.calls[0]?.[0]).toBeInstanceOf(HeadBucketCommand);
    const put = send.mock.calls[1]?.[0] as PutObjectCommand;
    expect(put.input).not.toHaveProperty("ACL");
    expect(put.input.ContentType).toBe("image/png");
  });

  it("reads an object up to the size limit", async () => {
    vi.spyOn(S3Client.prototype, "send").mockImplementation(() => ({
      Body: Readable.from([Buffer.from("ab"), Buffer.from("cd")])
    }));
    const storage = new S3ObjectStorage(loadStorageConfig(env));
    const location = { bucket: "kids-books-private", key: "users/u/a.png" };

    await expect(storage.getObject(location, 4)).resolves.toEqual(
      Buffer.from("abcd")
    );
    await expect(storage.getObject(location, 3)).rejects.toThrow(
      "exceeds the size limit"
    );
  });

  it("reports the size, a missing object and other errors apart", async () => {
    const failure = (name: string) =>
      Object.assign(new Error(name), { name });
    vi.spyOn(S3Client.prototype, "send")
      .mockImplementationOnce(() => ({ ContentLength: 7 }))
      .mockImplementationOnce(() => {
        throw failure("NotFound");
      })
      .mockImplementationOnce(() => {
        throw failure("AccessDenied");
      });
    const storage = new S3ObjectStorage(loadStorageConfig(env));
    const location = { bucket: "kids-books-private", key: "users/u/a.pdf" };

    await expect(storage.getObjectSize(location)).resolves.toBe(7);
    await expect(storage.getObjectSize(location)).resolves.toBeNull();
    await expect(storage.getObjectSize(location)).rejects.toThrow(
      "AccessDenied"
    );
  });

  it("uploads with a disposition and checksum, and deletes", async () => {
    const send = vi
      .spyOn(S3Client.prototype, "send")
      .mockImplementation(() => undefined);
    const storage = new S3ObjectStorage(loadStorageConfig(env));

    await storage.putObject({
      key: "users/u/a.pdf",
      bytes: new Uint8Array([1]),
      contentType: "application/pdf",
      contentDisposition: 'attachment; filename="book.pdf"',
      sha256: "00".repeat(32)
    });
    await storage.deleteObject({
      bucket: "kids-books-private",
      key: "users/u/a.pdf"
    });

    const put = send.mock.calls[0]?.[0] as PutObjectCommand;
    expect(put.input.ContentDisposition).toBe('attachment; filename="book.pdf"');
    expect(put.input.ChecksumSHA256).toBe(
      Buffer.alloc(32).toString("base64")
    );
    expect(send.mock.calls[1]?.[0]).toBeInstanceOf(DeleteObjectCommand);
  });

  it("signs short-lived path-style URLs", async () => {
    const storage = new S3ObjectStorage(loadStorageConfig(env));

    const url = new URL(
      await storage.createSignedReadUrl(
        { bucket: "kids-books-private", key: "users/u/a.png" },
        300
      )
    );

    expect(url.origin).toBe("http://127.0.0.1:9000");
    expect(url.pathname).toBe("/kids-books-private/users/u/a.png");
    expect(url.searchParams.get("X-Amz-Expires")).toBe("300");
    expect(url.search).not.toContain("dummy-secret-value");
  });
});
