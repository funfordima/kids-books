/** Version of the initial shared workspace contract. */
export const SHARED_PACKAGE_VERSION = "0.1.0" as const;

import { z } from "zod";

export const wizardAgeGroups = ["3-4", "5-6", "7-9"] as const;
export const wizardPronouns = ["he/him", "she/her", "they/them"] as const;
export const wizardPageCounts = [8, 12, 16] as const;

/** Books one subscriber may request per UTC calendar month. */
export const MONTHLY_BOOK_LIMIT = 10;

export const wizardStoryTypesByAgeGroup = {
  "3-4": [
    "educational",
    "big-feelings",
    "bedtime",
    "animals",
    "family",
    "humor",
    "identity",
    "nature"
  ],
  "5-6": [
    "educational",
    "big-feelings",
    "bedtime",
    "animals",
    "adventure",
    "family",
    "fantasy",
    "humor",
    "identity",
    "school",
    "nature"
  ],
  "7-9": [
    "educational",
    "animals",
    "adventure",
    "fantasy",
    "humor",
    "identity",
    "school",
    "nature",
    "mystery"
  ]
} as const;

export const wizardEducationalSubtypes = [
  "kindness-empathy",
  "numbers-counting",
  "letters-alphabet",
  "science-discovery",
  "healthy-habits",
  "community-helpers",
  "nature-care",
  "courage-resilience"
] as const;

export const wizardSettings = [
  "forest",
  "city",
  "space",
  "ocean",
  "magical-kingdom",
  "farm",
  "arctic",
  "hometown"
] as const;

export const wizardIllustrationStyles = [
  "watercolor",
  "cartoon",
  "storybook-flat",
  "crayon",
  "pastel"
] as const;

const boundedOptionalWizardText = z
  .string()
  .trim()
  .max(500)
  .optional()
  .transform((value) => (value && value.length > 0 ? value : undefined));

export const bookWizardSchema = z
  .object({
    childName: z.string().trim().min(1).max(80),
    ageGroup: z.enum(wizardAgeGroups),
    pronouns: z.enum(wizardPronouns),
    friendName: z.string().trim().max(80).optional(),
    petName: z.string().trim().max(80).optional(),
    petType: z.string().trim().max(80).optional(),
    siblingName: z.string().trim().max(80).optional(),
    storyDescription: boundedOptionalWizardText,
    storyType: z.string().trim().min(1),
    educationalSubtype: z.enum(wizardEducationalSubtypes).optional(),
    setting: z.enum(wizardSettings),
    illustrationStyle: z.enum(wizardIllustrationStyles),
    pageCount: z.union([z.literal(8), z.literal(12), z.literal(16)])
  })
  .strict()
  .superRefine((config, context) => {
    const supportedStories = wizardStoryTypesByAgeGroup[config.ageGroup];

    if (!supportedStories.includes(config.storyType as never)) {
      context.addIssue({
        code: "custom",
        path: ["storyType"],
        message: "Story type is not supported for the selected age group."
      });
    }

    if (config.storyType === "educational" && !config.educationalSubtype) {
      context.addIssue({
        code: "custom",
        path: ["educationalSubtype"],
        message: "Educational subtype is required for educational stories."
      });
    }
  });

export type BookWizardInput = z.input<typeof bookWizardSchema>;
export type BookWizardConfig = z.infer<typeof bookWizardSchema>;

/** Cookie that carries the backend session; the frontend forwards it server-side. */
export const SESSION_COOKIE_NAME = "kids_books_session";

// Browser URL parsers rewrite backslashes and drop some control characters, which
// can turn a relative path into a protocol-relative one.
const unsafeReturnPathCharacters = /[\\\p{Cc}]/u;

export const safeReturnPathSchema = z
  .string()
  .trim()
  .max(200)
  .default("/")
  .transform((value) => {
    if (
      !value.startsWith("/") ||
      value.startsWith("//") ||
      unsafeReturnPathCharacters.test(value)
    ) {
      return "/";
    }

    return value;
  })
  .catch("/");

export const libraryBookStatuses = [
  "queued",
  "generating",
  "completed",
  "failed"
] as const;
export type LibraryBookStatus = (typeof libraryBookStatuses)[number];

export interface LibraryBook {
  id: string;
  title: string;
  status: LibraryBookStatus;
}

export interface SubmittedBook {
  bookId: string;
  status: "queued";
}

export const BOOK_MONTHLY_LIMIT_ERROR_CODE = "BOOK_MONTHLY_LIMIT_REACHED";

/** Body of the 429 that `POST /books` returns at the monthly limit. */
export const bookMonthlyLimitErrorSchema = z.object({
  statusCode: z.literal(429),
  code: z.literal(BOOK_MONTHLY_LIMIT_ERROR_CODE),
  message: z.string(),
  /** Start of the next UTC month. */
  resetsAt: z.iso.datetime()
});
export type BookMonthlyLimitError = z.infer<typeof bookMonthlyLimitErrorSchema>;

export type BookImageState = "pending" | "generating" | "ready" | "failed";

export interface BookDetail extends LibraryBook {
  pagesReady: number;
  totalPages: number;
  pages: {
    pageNumber: number;
    text: string;
    imageState: BookImageState;
    /** Short-lived signed URL, present once the image is ready. */
    imageUrl?: string;
  }[];
}

/** Response of `POST /books/:bookId/pdf-exports`; the render is finished when it returns. */
export interface PdfExportCreated {
  exportId: string;
  status: "ready";
  contentVersion: string;
  layoutVersion: string;
}

/** Response of `GET /books/:bookId/pdf-exports/:exportId/download`. */
export interface PdfDownload {
  exportId: string;
  /** Short-lived signed URL to private storage. */
  url: string;
  expiresInSeconds: number;
  contentDisposition: string;
}
