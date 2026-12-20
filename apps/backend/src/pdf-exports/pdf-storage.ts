import {
  Inject,
  Injectable,
  Optional,
  ServiceUnavailableException
} from "@nestjs/common";
import { createHash } from "node:crypto";
import type { PrivateObjectStore } from "../storage/object-storage";
import {
  PDF_OBJECT_STORE,
  type PdfDownloadInput,
  type PdfDownloadResponse,
  type PdfStorage,
  type PdfUploadInput
} from "./pdf-export.interfaces";

/** Finished PDFs in private storage, downloadable only through signed URLs. */
@Injectable()
export class ObjectPdfStorage implements PdfStorage {
  public constructor(
    @Optional()
    @Inject(PDF_OBJECT_STORE)
    private readonly store: PrivateObjectStore | null = null
  ) {}

  /** The configured private bucket. */
  public get bucket(): string {
    return this.requireStore().bucket;
  }

  public async uploadPrivatePdf(input: PdfUploadInput): Promise<void> {
    const store = this.requireStore(input);
    const actualSha256 = createHash("sha256").update(input.bytes).digest("hex");
    if (actualSha256 !== input.sha256) {
      throw new ServiceUnavailableException("PDF checksum validation failed.");
    }

    await store.putObject({
      key: input.key,
      bytes: input.bytes,
      contentType: input.contentType,
      contentDisposition: input.contentDisposition,
      sha256: input.sha256
    });
  }

  public async createSignedDownload(
    input: PdfDownloadInput
  ): Promise<PdfDownloadResponse> {
    const store = this.requireStore(input);
    const location = { bucket: input.bucket, key: input.key };
    // Signing needs no stored object, so check it before handing out a URL.
    const storedSize = await store
      .getObjectSize(location)
      .catch((error: unknown) => {
        throw new ServiceUnavailableException("PDF storage is unavailable.", {
          cause: error
        });
      });
    if (storedSize !== input.byteSize) {
      throw new ServiceUnavailableException("PDF object is not available.");
    }

    return {
      url: await store.createSignedReadUrl(location, input.expiresInSeconds),
      expiresInSeconds: input.expiresInSeconds,
      contentDisposition: input.contentDisposition
    };
  }

  public async deleteObject(bucket: string, key: string): Promise<void> {
    await this.requireStore({ bucket, key }).deleteObject({ bucket, key });
  }

  private requireStore(location?: {
    readonly bucket: string;
    readonly key: string;
  }): PrivateObjectStore {
    if (!this.store) {
      throw new ServiceUnavailableException("PDF storage is not configured.");
    }

    if (
      location &&
      (location.bucket !== this.store.bucket ||
        !location.key.startsWith("users/") ||
        location.key.includes("..") ||
        !/^[A-Za-z0-9._/-]+$/u.test(location.key))
    ) {
      throw new ServiceUnavailableException("PDF object location validation failed.");
    }

    return this.store;
  }
}
