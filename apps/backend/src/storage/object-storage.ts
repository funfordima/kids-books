import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { addAbortSignal, type Readable } from "node:stream";
import { ConfigurationError } from "../common/environment";

/** Bounds one storage request; BullMQ owns the retries. */
const STORAGE_TIMEOUT_MS = 30_000;

export const requiredStorageVariables = [
  "S3_BUCKET",
  "S3_ACCESS_KEY_ID",
  "S3_SECRET_ACCESS_KEY"
] as const;

export interface StorageConfig {
  readonly bucket: string;
  /** Set for MinIO and other S3-compatible servers; unset means AWS S3. */
  readonly endpoint: string | undefined;
  readonly region: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
}

export interface ObjectLocation {
  readonly bucket: string;
  readonly key: string;
}

export interface SignedUrlPort {
  createSignedReadUrl(
    location: ObjectLocation,
    expiresInSeconds: number
  ): Promise<string>;
}

export interface ObjectStorage extends SignedUrlPort {
  /** Stores a private object in the configured bucket. */
  putObject(input: PutObjectInput): Promise<ObjectLocation>;
}

export interface PutObjectInput {
  readonly key: string;
  readonly bytes: Uint8Array;
  readonly contentType: string;
  /** Served with the object, so it never has to travel in a signed URL. */
  readonly contentDisposition?: string;
  /** Hex digest that the server verifies against the received bytes. */
  readonly sha256?: string;
}

/** What the PDF export needs beyond storing and signing. */
export interface PrivateObjectStore extends ObjectStorage {
  readonly bucket: string;
  /** Rejects a missing object and one larger than `maxBytes`. */
  getObject(location: ObjectLocation, maxBytes: number): Promise<Buffer>;
  /** `null` when there is no such object. */
  getObjectSize(location: ObjectLocation): Promise<number | null>;
  deleteObject(location: ObjectLocation): Promise<void>;
}

export const loadStorageConfig = (
  env: NodeJS.ProcessEnv = process.env
): StorageConfig => {
  const missing = requiredStorageVariables.filter((name) => !env[name]?.trim());

  if (missing.length > 0) {
    throw new ConfigurationError(
      `Missing required environment variables: ${missing.join(", ")}`
    );
  }

  const bucket = env.S3_BUCKET?.trim() ?? "";

  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/u.test(bucket)) {
    throw new ConfigurationError("S3_BUCKET is not a valid bucket name.");
  }

  const endpoint = env.S3_ENDPOINT?.trim() || undefined;

  if (endpoint && !/^https?:\/\/[^/]/u.test(endpoint)) {
    throw new ConfigurationError("S3_ENDPOINT must be an http or https URL.");
  }

  return {
    bucket,
    endpoint,
    region: env.S3_REGION?.trim() || "us-east-1",
    accessKeyId: env.S3_ACCESS_KEY_ID?.trim() ?? "",
    secretAccessKey: env.S3_SECRET_ACCESS_KEY?.trim() ?? ""
  };
};

export class S3ObjectStorage implements PrivateObjectStore {
  public readonly bucket: string;
  private readonly client: S3Client;

  public constructor(private readonly config: StorageConfig) {
    this.bucket = config.bucket;
    this.client = new S3Client({
      region: config.region,
      endpoint: config.endpoint,
      // MinIO serves buckets as paths, not as subdomains.
      forcePathStyle: config.endpoint !== undefined,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey
      },
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED"
    });
  }

  public async assertBucketAccess(): Promise<void> {
    await this.client.send(
      new HeadBucketCommand({ Bucket: this.config.bucket }),
      { abortSignal: AbortSignal.timeout(STORAGE_TIMEOUT_MS) }
    );
  }

  public async putObject(input: PutObjectInput): Promise<ObjectLocation> {
    // No ACL: objects stay private.
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.config.bucket,
        Key: input.key,
        Body: input.bytes,
        ContentType: input.contentType,
        ContentDisposition: input.contentDisposition,
        ChecksumSHA256:
          input.sha256 && Buffer.from(input.sha256, "hex").toString("base64")
      }),
      { abortSignal: AbortSignal.timeout(STORAGE_TIMEOUT_MS) }
    );

    return { bucket: this.config.bucket, key: input.key };
  }

  public async getObject(
    location: ObjectLocation,
    maxBytes: number
  ): Promise<Buffer> {
    // Covers the body too, which can stall after the response has started.
    const abortSignal = AbortSignal.timeout(STORAGE_TIMEOUT_MS);
    const response = await this.client.send(
      new GetObjectCommand({ Bucket: location.bucket, Key: location.key }),
      { abortSignal }
    );
    // In Node the SDK returns the response stream itself.
    const body = addAbortSignal(abortSignal, response.Body as Readable);
    const chunks: Buffer[] = [];
    let size = 0;

    // Leaving the loop early destroys the stream.
    for await (const chunk of body as AsyncIterable<Buffer>) {
      size += chunk.length;

      if (size > maxBytes) {
        throw new Error("Stored object exceeds the size limit.");
      }

      chunks.push(chunk);
    }

    return Buffer.concat(chunks);
  }

  public async getObjectSize(location: ObjectLocation): Promise<number | null> {
    try {
      const head = await this.client.send(
        new HeadObjectCommand({ Bucket: location.bucket, Key: location.key }),
        { abortSignal: AbortSignal.timeout(STORAGE_TIMEOUT_MS) }
      );

      return head.ContentLength ?? null;
    } catch (error) {
      if (error instanceof Error && error.name === "NotFound") {
        return null;
      }

      throw error;
    }
  }

  public async deleteObject(location: ObjectLocation): Promise<void> {
    await this.client.send(
      new DeleteObjectCommand({ Bucket: location.bucket, Key: location.key }),
      { abortSignal: AbortSignal.timeout(STORAGE_TIMEOUT_MS) }
    );
  }

  public createSignedReadUrl(
    location: ObjectLocation,
    expiresInSeconds: number
  ): Promise<string> {
    return getSignedUrl(
      this.client,
      new GetObjectCommand({ Bucket: location.bucket, Key: location.key }),
      { expiresIn: expiresInSeconds }
    );
  }

  public close(): void {
    this.client.destroy();
  }
}

/**
 * Storage is optional in the API: without any storage variable, book details
 * carry no image URLs and PDF export is unavailable. A partial setup stops
 * startup.
 */
export const createOptionalObjectStorage = (
  env: NodeJS.ProcessEnv = process.env
): PrivateObjectStore | null =>
  [...requiredStorageVariables, "S3_ENDPOINT"].some((name) => env[name]?.trim())
    ? new S3ObjectStorage(loadStorageConfig(env))
    : null;
