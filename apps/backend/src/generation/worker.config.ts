import { ConfigurationError } from "../common/environment";
import {
  loadRedisQueueConfig,
  type RedisQueueConfig
} from "../jobs/queue.config";
import {
  loadStorageConfig,
  requiredStorageVariables,
  type StorageConfig
} from "../storage/object-storage";
import {
  FakeImageProvider,
  FakeModerationProvider,
  FakeStoryTextProvider
} from "./fake-providers";
import {
  OpenAiImageAdapter,
  OpenAiModerationAdapter,
  OpenAiStoryTextAdapter
} from "./openai.adapters";
import { loadOpenAiProviderConfig } from "./provider.config";
import type {
  ImageGenerationPort,
  ModerationPort,
  StoryTextGenerationPort
} from "./provider.ports";

const DEFAULT_SHUTDOWN_TIMEOUT_MS = 25_000;

export interface GenerationProviders {
  readonly moderation: ModerationPort;
  readonly stories: StoryTextGenerationPort;
  readonly images: ImageGenerationPort;
}

export interface WorkerConfig {
  readonly databaseUrl: string;
  readonly redis: RedisQueueConfig;
  readonly storage: StorageConfig;
  readonly providers: GenerationProviders;
  /** How long a shutdown waits for active jobs before releasing them. */
  readonly shutdownTimeoutMs: number;
}

const providerMode = (env: NodeJS.ProcessEnv): string =>
  env.GENERATION_PROVIDERS?.trim() || "openai";

const loadProviders = (env: NodeJS.ProcessEnv): GenerationProviders => {
  const mode = providerMode(env);

  if (mode === "fake") {
    if (env.NODE_ENV?.trim() === "production") {
      throw new ConfigurationError(
        "GENERATION_PROVIDERS=fake is refused when NODE_ENV is production."
      );
    }

    return {
      moderation: new FakeModerationProvider(),
      stories: new FakeStoryTextProvider(),
      images: new FakeImageProvider()
    };
  }

  if (mode !== "openai") {
    throw new ConfigurationError("GENERATION_PROVIDERS must be openai or fake.");
  }

  let config;

  try {
    config = loadOpenAiProviderConfig(env);
  } catch {
    throw new ConfigurationError(
      "OpenAI configuration is invalid; check OPENAI_API_KEY, the OPENAI_*_MODEL and the OPENAI_*TIMEOUT_MS variables."
    );
  }

  return {
    moderation: new OpenAiModerationAdapter(config),
    stories: new OpenAiStoryTextAdapter(config),
    images: new OpenAiImageAdapter(config)
  };
};

/** Errors name variables only and never include their values. */
export const loadWorkerConfig = (
  env: NodeJS.ProcessEnv = process.env
): WorkerConfig => {
  const missing = [
    "DATABASE_URL",
    "REDIS_URL",
    ...requiredStorageVariables,
    ...(providerMode(env) === "openai" ? ["OPENAI_API_KEY"] : [])
  ].filter((name) => !env[name]?.trim());

  if (missing.length > 0) {
    throw new ConfigurationError(
      `Missing required environment variables: ${missing.join(", ")}`
    );
  }

  let redis: RedisQueueConfig;

  try {
    redis = loadRedisQueueConfig(env);
  } catch {
    throw new ConfigurationError("REDIS_URL must be a valid redis:// URL.");
  }

  const shutdownTimeoutMs = Number(
    env.WORKER_SHUTDOWN_TIMEOUT_MS?.trim() || DEFAULT_SHUTDOWN_TIMEOUT_MS
  );

  if (
    !Number.isInteger(shutdownTimeoutMs) ||
    shutdownTimeoutMs < 0 ||
    shutdownTimeoutMs > 600_000
  ) {
    throw new ConfigurationError(
      "WORKER_SHUTDOWN_TIMEOUT_MS must be an integer from 0 to 600000."
    );
  }

  return {
    databaseUrl: env.DATABASE_URL?.trim() ?? "",
    redis,
    storage: loadStorageConfig(env),
    providers: loadProviders(env),
    shutdownTimeoutMs
  };
};
