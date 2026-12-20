import { createHash } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";
import type { BookGenerationConfig } from "./book-config";
import type {
  ImageGenerationPort,
  ImageGenerationResult,
  ModerationPort,
  ModerationResult,
  StoryTextGenerationPort
} from "./provider.ports";

/**
 * Deterministic providers for tests and local runs. They call nothing and are
 * refused when `NODE_ENV=production`.
 */

/** Put this in a story description to exercise the flagged-content path. */
export const FAKE_FLAGGED_MARKER = "[fake-flagged]";

const IMAGE_SIZE = 256;

export class FakeModerationProvider implements ModerationPort {
  public moderateText(input: string): Promise<ModerationResult> {
    return Promise.resolve({ flagged: input.includes(FAKE_FLAGGED_MARKER) });
  }
}

export class FakeStoryTextProvider implements StoryTextGenerationPort {
  public generateStory(config: BookGenerationConfig): Promise<unknown> {
    return Promise.resolve({
      title: `A ${config.setting} story`,
      pages: Array.from({ length: config.pageCount }, (_value, index) => ({
        pageNumber: index + 1,
        text: `This is page ${index + 1} of a test story set in the ${config.setting}.`,
        illustrationDescription: `Scene ${index + 1} in the ${config.setting}`
      }))
    });
  }
}

const pngChunk = (type: string, data: Buffer): Buffer => {
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const chunk = Buffer.alloc(body.length + 8);
  chunk.writeUInt32BE(data.length, 0);
  body.copy(chunk, 4);
  chunk.writeUInt32BE(crc32(body), body.length + 4);
  return chunk;
};

/** A single-colour RGB PNG whose colour follows the prompt. */
export class FakeImageProvider implements ImageGenerationPort {
  public generateImage(prompt: string): Promise<ImageGenerationResult> {
    const color = createHash("sha256").update(prompt).digest().subarray(0, 3);
    const header = Buffer.alloc(13);
    header.writeUInt32BE(IMAGE_SIZE, 0);
    header.writeUInt32BE(IMAGE_SIZE, 4);
    header.set([8, 2, 0, 0, 0], 8);
    // Each row starts with filter type 0.
    const row = Buffer.concat([
      Buffer.from([0]),
      Buffer.alloc(IMAGE_SIZE * 3, color)
    ]);
    const bytes = Buffer.concat([
      Buffer.from("89504e470d0a1a0a", "hex"),
      pngChunk("IHDR", header),
      pngChunk(
        "IDAT",
        deflateSync(Buffer.concat(Array.from({ length: IMAGE_SIZE }, () => row)))
      ),
      pngChunk("IEND", Buffer.alloc(0))
    ]);

    return Promise.resolve({ bytes, contentType: "image/png" });
  }
}
