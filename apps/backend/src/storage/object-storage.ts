import {
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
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
  putObject(input: {
    key: string;
    bytes: Uint8Array;
    contentType: string;
  }): Promise<ObjectLocation>;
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

export class S3ObjectStorage implements ObjectStorage {
  private readonly client: S3Client;

  public constructor(private readonly config: StorageConfig) {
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

  public async putObject(input: {
    key: string;
    bytes: Uint8Array;
    contentType: string;
  }): Promise<ObjectLocation> {
    // No ACL: objects stay private.
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.config.bucket,
        Key: input.key,
        Body: input.bytes,
        ContentType: input.contentType
      }),
      { abortSignal: AbortSignal.timeout(STORAGE_TIMEOUT_MS) }
    );

    return { bucket: this.config.bucket, key: input.key };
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
 * The API only signs URLs, so storage is optional there: without any storage
 * variable, book details carry no image URLs. A partial setup stops startup.
 */
export const createImageUrlSigner = (
  env: NodeJS.ProcessEnv = process.env
): SignedUrlPort | null =>
  [...requiredStorageVariables, "S3_ENDPOINT"].some((name) => env[name]?.trim())
    ? new S3ObjectStorage(loadStorageConfig(env))
    : null;
