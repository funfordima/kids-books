# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

npm workspaces monorepo (`apps/backend`, `apps/frontend`, `packages/shared`). Run everything from the repo root unless noted. Node >= 20.9, npm >= 10.

- Build all: `npm run build` (builds shared, then backend, then frontend)
- Typecheck: `npm run typecheck` (builds shared first, then typechecks each workspace)
- Lint: `npm run lint` (ESLint 9 flat config at root plus per-workspace configs; `--max-warnings=0`)
- Test: `npm test` (runs vitest in shared, backend, frontend)
- Coverage: `npm run test:coverage` (V8; enforces 65% lines/branches/functions/statements per workspace)
- Single test file: `npm test -w @kids-books/backend -- src/books/books.service.test.ts`
  or from inside a workspace: `cd apps/backend && npx vitest run src/books/books.service.test.ts`
- Single test by name: add `-t "name pattern"` to the vitest command
- Dev servers: `npm run dev -w @kids-books/frontend` (Next.js); backend has `start:dev` (tsc watch) and `start` (runs `dist/main.js`)
- Prisma: `npm run prisma:generate|prisma:format|prisma:validate -w @kids-books/backend`
- Local infra (PostgreSQL, Redis, MinIO): see `infra/docker/README.md`. Requires `infra/docker/.env` created from `.env.example`.

## Build order and gotchas

- `@kids-books/shared` must be built before backend or frontend can consume it: both resolve it through its `dist/` output (`packages/shared/package.json` exports point at `dist/index.js`). The root scripts already do this; running a single workspace's tests without building shared first can fail.
- The frontend also aliases `@kids-books/shared` to `packages/shared/src/index.ts` in the root `tsconfig.json` paths, so typecheck sees source, but runtime resolution goes through `dist`.
- The backend's `prebuild` and `pretypecheck` run `prisma generate`, writing the client to `apps/backend/src/generated/prisma/` (gitignored, excluded from lint and coverage). Run it after changing `prisma/schema.prisma`.
- The root `tsconfig.json` is the strict typecheck gate across backend, frontend, and shared (including co-located tests). The workspace tsconfigs are used by their own builds.
- Coverage includes only `src/**`; `main.ts`, tests, and generated Prisma code are excluded in the backend.

## Architecture

**Product:** a SaaS that generates personalized, illustrated children's books (text from OpenAI, images from DALL-E, PDF via Puppeteer). Customers are parents; children's personal data must not be collected (COPPA). Billing is Stripe (monthly subscription with a 7-day trial), auth is Google OAuth.

**Backend (`apps/backend`, NestJS 11):** `main.ts` starts the API through `createApp()` in `app.factory.ts`, which keeps `rawBody: true` (needed for Stripe webhook signature verification), checks the required environment variables, allows credentialed CORS for `APP_ORIGIN` only, and rejects state-changing requests from other origins (the signed Stripe webhook is exempt). Feature modules live under `src/<feature>/` and are composed in `app.module.ts`: auth, billing, users, books, templates, jobs, pdf-exports, generation. Each feature generally follows controller (thin) -> service (logic) -> repository/port interfaces, with the concrete adapters (Prisma, Stripe, OpenAI, Puppeteer, object storage) injected behind interfaces so unit tests mock them.

**Fail-closed design:** the codebase is built incrementally by numbered "steps" (see `docs/PROJECT_STATE.md`). Many services deliberately return explicit service-unavailable or deferred errors until their persistence or provider is wired, and protected endpoints reject requests without an authenticated parent context. Don't "fix" those paths by fabricating data; check `PROJECT_STATE.md` for what is intentionally stubbed.

**Cross-cutting backend flows:**
- Generation pipeline: book creation in `books` checks billing entitlement (`billing`) before deferring generation; the queue wiring is in place but persistence of the resulting book is still a later step. Story text and picture generation run as separate BullMQ job types (`src/jobs/` for queue config, payloads, idempotency IDs, producers, worker factories; `src/generation/` for prompt building, the OpenAI adapters, moderation ports, and `StoryGenerationService` / the picture processor). Retry default is 3 attempts with exponential backoff; processors must be idempotent.
- Billing: Checkout is created server-side only. Webhooks use the raw body and `Stripe-Signature` before any side effect; events are stored once by event ID; subscription state is reconciled against Stripe before entitlements change. Entitlement is granted only for synchronized `trialing`/`active` states within their time bounds.
- PDF export: authenticated, entitlement-checked, built from a validated ready-book snapshot into escaped print HTML and rendered by a locked-down Puppeteer session (JavaScript disabled, external requests aborted). Renders are lease-fenced in the database so duplicate or stale workers cannot overwrite a completed PDF; downloads use short-lived signed URLs from private storage.
- Template publication: a generalized, privacy-scanned candidate from a finished book goes through moderation, then fingerprint and semantic-similarity checks against the active public catalog. Accepted templates are created atomically; every decision (accept/duplicate/review/hold) is recorded as a sanitized audit row. No raw source text, names, or prompts reach public templates.
- Persistence: Prisma 7 with the PostgreSQL adapter (`@prisma/adapter-pg`). `DatabaseModule`/`PrismaService` require `DATABASE_URL`. Use Prisma Migrate for schema changes (migrations live in `apps/backend/prisma/migrations`). Store object keys/URLs in the DB, never binaries.

**Frontend (`apps/frontend`, Next.js 16 App Router, React 19):** `src/app/` holds public pages (landing, pricing, templates, login, auth callback) and protected pages (dashboard, library, create, billing). Protected routes validate the backend session via `src/lib/backend-client.ts` and `src/lib/auth.ts`, and redirect to login with a same-origin return path. Prefer server components; client components are used for the book wizard (`src/components/book-wizard.tsx`) and billing actions. Business rules live in the backend, not the UI. The frontend design system is in `src/design-system/` (tokens, generated preview CSS, content style guide).

**Shared (`packages/shared`):** Zod schemas and constants used by both apps: the wizard contract, the age/story-type matrix, approved enums, allowed page counts (8/12/16), and same-origin return-path validation. Changes here affect both apps; keep the backend and frontend in agreement.

**Tests:** Vitest per workspace, co-located `*.test.ts`. Real external services are mocked (OpenAI, Stripe, BullMQ/Redis, S3/MinIO, OAuth, Puppeteer). A few PDF tests are opt-in real-Chromium inspections (`pdf-renderer.integration.test.ts`). No Playwright E2E setup exists yet (no `e2e/` folder or dependency), despite being referenced in the testing standards.

## Project governance (read before starting feature work)

This repo runs a multi-agent "DarkFactory" SDLC. The authoritative rules are in `.github/copilot-instructions.md`, `docs/SDLC_PLAN.md`, and `docs/AGENT_SYSTEM_OPERATING_MODEL.md`. Points that affect how you code here:

- Implement only what the active user story asks for; ask for clarification on ambiguous requirements.
- Commit in logical slices, each referencing the issue number (e.g. `feat: add queue retry handling (#42)`). Don't rewrite shared history.
- After each completed implementation slice, update `docs/PROJECT_STATE.md` in the same change set.
- Quality gate: `tsc --noEmit` clean, Vitest passing, coverage >= 65% (line and branch). `.github/skills/quality-gate-check/scripts/run-gates.sh` runs the TypeScript and coverage gate.
- Never print or commit `.env` contents or secrets. Configuration is env-var only; `NEXT_PUBLIC_*` values are the only ones safe for the client.
- Git access and board details are in `.github/AGENT_GITHUB_ACCESS.md`; do not run `gh auth login` during routine work.

## Claude Code SDLC setup

Story work runs through `/orchestrate`, which delegates to the role agents in `.claude/agents/`. Skills in `.claude/skills/` and rules in `.claude/rules/` are thin wrappers over `.github/`, which stays the shared source: edit the content there. Claude-specific overrides live in `.claude/SDLC.md`:

@.claude/SDLC.md
