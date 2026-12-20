import { createHash } from "node:crypto";
import { ServiceUnavailableException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { ObjectPdfStorage } from "./pdf-storage";

const bytes = Buffer.from("%PDF-1.7\nok");
const location = {
  bucket: "kids-books-private",
  key: "users/u/books/b/pdf/file.pdf"
};
const upload = {
  ...location,
  bytes,
  sha256: createHash("sha256").update(bytes).digest("hex"),
  contentType: "application/pdf" as const,
  contentDisposition: 'attachment; filename="book.pdf"'
};
const download = {
  ...location,
  byteSize: bytes.length,
  contentDisposition: upload.contentDisposition,
  expiresInSeconds: 300
};

const makeStore = () => ({
  bucket: location.bucket,
  putObject: vi.fn().mockResolvedValue(location),
  getObject: vi.fn(),
  getObjectSize: vi.fn().mockResolvedValue(bytes.length),
  deleteObject: vi.fn().mockResolvedValue(undefined),
  createSignedReadUrl: vi.fn().mockResolvedValue("https://signed.example/file")
});

describe("ObjectPdfStorage", () => {
  it("fails closed without configured storage", async () => {
    const storage = new ObjectPdfStorage(null);

    expect(() => storage.bucket).toThrow(ServiceUnavailableException);
    await expect(storage.uploadPrivatePdf(upload)).rejects.toThrow(
      ServiceUnavailableException
    );
    await expect(storage.createSignedDownload(download)).rejects.toThrow(
      ServiceUnavailableException
    );
  });

  it("stores the disposition and checksum with the object", async () => {
    const store = makeStore();

    await new ObjectPdfStorage(store).uploadPrivatePdf(upload);

    expect(store.putObject).toHaveBeenCalledWith({
      key: location.key,
      bytes,
      contentType: "application/pdf",
      contentDisposition: upload.contentDisposition,
      sha256: upload.sha256
    });
  });

  it("signs a short-lived URL only for the stored size, without the filename", async () => {
    const store = makeStore();
    const storage = new ObjectPdfStorage(store);

    await expect(storage.createSignedDownload(download)).resolves.toEqual({
      url: "https://signed.example/file",
      expiresInSeconds: 300,
      contentDisposition: upload.contentDisposition
    });
    expect(store.createSignedReadUrl).toHaveBeenCalledWith(location, 300);

    for (const size of [null, bytes.length + 1]) {
      store.getObjectSize.mockResolvedValueOnce(size);
      await expect(storage.createSignedDownload(download)).rejects.toThrow(
        ServiceUnavailableException
      );
    }
    expect(store.createSignedReadUrl).toHaveBeenCalledOnce();
  });

  it("reports unreachable storage as unavailable", async () => {
    const store = makeStore();
    store.getObjectSize.mockRejectedValueOnce(new Error("ECONNREFUSED"));

    await expect(
      new ObjectPdfStorage(store).createSignedDownload(download)
    ).rejects.toThrow(ServiceUnavailableException);
    expect(store.createSignedReadUrl).not.toHaveBeenCalled();
  });

  it("deletes the object", async () => {
    const store = makeStore();

    await new ObjectPdfStorage(store).deleteObject(location.bucket, location.key);

    expect(store.deleteObject).toHaveBeenCalledWith(location);
  });

  it.each([
    ["another bucket", { bucket: "other-bucket" }],
    ["a traversal key", { key: "users/u/../x.pdf" }],
    ["a key outside users/", { key: "pictures/x.pdf" }]
  ])("rejects %s", async (_label, change) => {
    const store = makeStore();
    const storage = new ObjectPdfStorage(store);

    await expect(
      storage.uploadPrivatePdf({ ...upload, ...change })
    ).rejects.toThrow(ServiceUnavailableException);
    await expect(
      storage.createSignedDownload({ ...download, ...change })
    ).rejects.toThrow(ServiceUnavailableException);
    expect(store.putObject).not.toHaveBeenCalled();
    expect(store.getObjectSize).not.toHaveBeenCalled();
  });

  it("rejects a checksum mismatch", async () => {
    const store = makeStore();

    await expect(
      new ObjectPdfStorage(store).uploadPrivatePdf({
        ...upload,
        sha256: "0".repeat(64)
      })
    ).rejects.toThrow(ServiceUnavailableException);
    expect(store.putObject).not.toHaveBeenCalled();
  });
});
