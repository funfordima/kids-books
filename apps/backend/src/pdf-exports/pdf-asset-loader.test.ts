import { ServiceUnavailableException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import type { PrivateObjectStore } from "../storage/object-storage";
import { StoredPdfAssetLoader } from "./pdf-asset-loader";
import type { PdfExportLimits } from "./pdf-export.interfaces";

const limits: PdfExportLimits = {
  maxPages: 16,
  maxImageBytes: 1024,
  maxTotalImageBytes: 2048,
  maxImageWidth: 128,
  maxImageHeight: 128,
  maxImagePixels: 16_384,
  maxPdfBytes: 4096,
  maxConcurrentRenders: 2,
  pendingExportStaleMs: 15 * 60 * 1000,
  renderTimeoutMs: 1000,
  signedUrlTtlSeconds: 300
};

const makePng = (width: number, height: number): Buffer => {
  const bytes = Buffer.alloc(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  bytes.write("IHDR", 12, "ascii");
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
};

const makeJpeg = (width: number, height: number): Buffer => {
  const bytes = Buffer.alloc(21);
  bytes.set([0xff, 0xd8, 0xff, 0xc0], 0);
  bytes.writeUInt16BE(17, 4);
  bytes[6] = 8;
  bytes.writeUInt16BE(height, 7);
  bytes.writeUInt16BE(width, 9);
  return bytes;
};

const makeWebp = (width: number, height: number): Buffer => {
  const bytes = Buffer.alloc(30);
  bytes.write("RIFF", 0, "ascii");
  bytes.write("WEBP", 8, "ascii");
  bytes.write("VP8X", 12, "ascii");
  const encodedWidth = width - 1;
  const encodedHeight = height - 1;
  bytes[24] = encodedWidth & 0xff;
  bytes[25] = (encodedWidth >> 8) & 0xff;
  bytes[26] = (encodedWidth >> 16) & 0xff;
  bytes[27] = encodedHeight & 0xff;
  bytes[28] = (encodedHeight >> 8) & 0xff;
  bytes[29] = (encodedHeight >> 16) & 0xff;
  return bytes;
};

const reference = {
  bucket: "kids-books-private",
  key: "users/u/books/b/pictures/1.png",
  altText: "A child looking at the moon",
  status: "READY" as const
};

const makeStore = (bytes: Buffer) => {
  const getObject = vi.fn().mockResolvedValue(bytes);
  const store = {
    bucket: reference.bucket,
    getObject
  } as unknown as PrivateObjectStore;

  return { getObject, loader: new StoredPdfAssetLoader(store) };
};

describe("StoredPdfAssetLoader", () => {
  it.each([
    ["image/png", makePng(64, 64)],
    ["image/jpeg", makeJpeg(48, 32)],
    ["image/webp", makeWebp(48, 32)]
  ])("loads a bounded %s from private storage", async (mimeType, bytes) => {
    const { loader, getObject } = makeStore(bytes);

    await expect(loader.loadImage(reference, limits)).resolves.toEqual({
      mimeType,
      bytes,
      altText: reference.altText
    });
    expect(getObject).toHaveBeenCalledWith(
      { bucket: reference.bucket, key: reference.key },
      limits.maxImageBytes
    );
  });

  it.each([
    ["an unknown type", Buffer.from("GIF89a", "ascii")],
    ["an empty object", Buffer.alloc(0)],
    ["a truncated header", makePng(64, 64).subarray(0, 8)],
    ["unsafe dimensions", makePng(4096, 4096)]
  ])("rejects %s", async (_label, bytes) => {
    await expect(
      makeStore(bytes).loader.loadImage(reference, limits)
    ).rejects.toThrow(ServiceUnavailableException);
  });

  it("fails rather than falling back when the object cannot be read", async () => {
    const { loader, getObject } = makeStore(makePng(64, 64));
    getObject.mockRejectedValueOnce(new Error("NoSuchKey"));

    await expect(loader.loadImage(reference, limits)).rejects.toThrow(
      "NoSuchKey"
    );
  });

  it("reads only from the configured bucket", async () => {
    const { loader, getObject } = makeStore(makePng(64, 64));

    await expect(
      loader.loadImage({ ...reference, bucket: "other-bucket" }, limits)
    ).rejects.toThrow(ServiceUnavailableException);
    await expect(
      new StoredPdfAssetLoader(null).loadImage(reference, limits)
    ).rejects.toThrow(ServiceUnavailableException);
    expect(getObject).not.toHaveBeenCalled();
  });
});
