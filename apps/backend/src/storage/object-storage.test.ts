import type {
  PutObjectCommand} from "@aws-sdk/client-s3";
import {
  HeadBucketCommand,
  S3Client
} from "@aws-sdk/client-s3";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createImageUrlSigner,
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
    expect(createImageUrlSigner({})).toBeNull();
    expect(createImageUrlSigner(env)).toBeInstanceOf(S3ObjectStorage);
    expect(() => createImageUrlSigner({ S3_BUCKET: "books" })).toThrow(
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
