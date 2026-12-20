import { crc32, deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { GENERATED_IMAGE_SIZE } from "../generation/openai.adapters";
import type {
  PdfExportBookSnapshot,
  PdfExportLimits
} from "./pdf-export.interfaces";
import { buildPdfHtml } from "./pdf-layout";
import { HardenedPuppeteerPdfRenderer } from "./pdf-renderer";
import { PuppeteerPdfBrowserFactory } from "./pdf-browser.factory";

const describeRealPdf =
  process.env.PDF_EXPORT_ENABLE_PUPPETEER_TESTS === "true"
    ? describe
    : describe.skip;

const limits: PdfExportLimits = {
  maxPages: 16,
  maxImageBytes: 10 * 1024 * 1024,
  maxTotalImageBytes: 100 * 1024 * 1024,
  maxImageWidth: 4096,
  maxImageHeight: 4096,
  maxImagePixels: 16_000_000,
  maxPdfBytes: 50 * 1024 * 1024,
  maxConcurrentRenders: 2,
  pendingExportStaleMs: 15 * 60 * 1000,
  renderTimeoutMs: 60_000,
  signedUrlTtlSeconds: 300
};

type PdfTextResult = {
  readonly text?: string;
  readonly total?: number;
  readonly numpages?: number;
  readonly pages?: readonly unknown[];
};

type PdfParseInstance = {
  getText(): Promise<PdfTextResult>;
  destroy(): Promise<void>;
};

type PdfParseModule = {
  readonly PDFParse: new (input: { readonly data: Buffer }) => PdfParseInstance;
};

const makeSnapshot = (pageCount: number): PdfExportBookSnapshot => ({
  bookId: "22222222-2222-4222-8222-222222222222",
  userId: "11111111-1111-4111-8111-111111111111",
  title: `Puppeteer Inspection ${pageCount}`,
  config: { pageCount },
  updatedAtIso: "2026-08-24T00:00:00.000Z",
  pages: Array.from({ length: pageCount }, (_, index) => {
    const pageNumber = index + 1;
    return {
      pageId: `page-${pageNumber}`,
      pageNumber,
      textContent: `Printable story text for inspected page ${pageNumber}.`,
      illustrationDescription: `Friendly full-page illustration ${pageNumber}.`,
      image: null
    };
  })
});

const pngChunk = (type: string, data: Buffer): Buffer => {
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const chunk = Buffer.alloc(body.length + 8);
  chunk.writeUInt32BE(data.length, 0);
  body.copy(chunk, 4);
  chunk.writeUInt32BE(crc32(body), body.length + 4);
  return chunk;
};

/** Seeded noise in every channel: the least compressible image of its size. */
const texturedPng = (width: number, height: number, seed: number): Buffer => {
  const rowLength = 1 + width * 3;
  const pixels = Buffer.alloc(rowLength * height);
  let state = seed;

  for (let index = 0; index < pixels.length; index += 1) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    // Each row starts with filter type 0.
    pixels[index] = index % rowLength === 0 ? 0 : state & 0xff;
  }

  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);

  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(pixels)),
    pngChunk("IEND", Buffer.alloc(0))
  ]);
};

const inspectPdf = async (
  pdf: Buffer
): Promise<{ readonly pageCount: number; readonly text: string }> => {
  const module = (await import("pdf-parse")) as unknown as PdfParseModule;
  const parser = new module.PDFParse({ data: pdf });

  try {
    const result = await parser.getText();
    const pageCount =
      result.total ?? result.numpages ?? result.pages?.length ?? 0;

    return { pageCount, text: result.text ?? "" };
  } finally {
    await parser.destroy();
  }
};

describeRealPdf("Puppeteer PDF export integration", () => {
  it("keeps a 16-page book of textured generated-size images within the limit", async () => {
    const [width = 0, height = 0] = GENERATED_IMAGE_SIZE.split("x").map(Number);
    const snapshot = makeSnapshot(16);
    const images = new Map(
      snapshot.pages.map((page) => [
        page.pageId,
        {
          mimeType: "image/png" as const,
          bytes: texturedPng(width, height, page.pageNumber),
          altText: page.illustrationDescription
        }
      ])
    );
    const renderer = new HardenedPuppeteerPdfRenderer(
      new PuppeteerPdfBrowserFactory()
    );

    const pdf = await renderer.render({
      snapshot,
      html: buildPdfHtml(snapshot, images),
      limits
    });
    const inspection = await inspectPdf(pdf);

    // The images are embedded, one to a page, and the whole book still fits.
    expect(pdf.length).toBeGreaterThan(16 * width * height);
    expect(pdf.length).toBeLessThan(limits.maxPdfBytes);
    expect(inspection.pageCount).toBe(17);
    expect(inspection.text).not.toContain("Illustration pending");
  }, 120_000);

  it.each([8, 12, 16])(
    "renders and inspects a %i-page book PDF",
    async (pageCount) => {
      const snapshot = makeSnapshot(pageCount);
      const html = buildPdfHtml(snapshot, new Map());
      const renderer = new HardenedPuppeteerPdfRenderer(
        new PuppeteerPdfBrowserFactory()
      );

      const pdf = await renderer.render({ snapshot, html, limits });
      const inspection = await inspectPdf(pdf);

      expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
      expect(pdf.length).toBeGreaterThan(10_000);
      expect(pdf.length).toBeLessThan(limits.maxPdfBytes);
      expect(inspection.pageCount).toBe(pageCount + 1);
      expect(inspection.text).toContain(snapshot.title);
      expect(inspection.text).toContain(
        `Printable story text for inspected page ${pageCount}.`
      );
    },
    120_000
  );
});
