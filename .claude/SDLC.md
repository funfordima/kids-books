# DarkFactory SDLC on Claude Code

Shared rules for the orchestrator and every role agent. The process itself is defined in `docs/AGENT_SYSTEM_OPERATING_MODEL.md` and `docs/SDLC_PLAN.md`. The role specs in `.github/agents/` and skills in `.github/skills/` were written for Copilot; **this file overrides them where they differ**.

## Roles

| Role | Agent | Writes |
|---|---|---|
| Orchestrator | main session, `/orchestrate` | board status of parent stories |
| Business analyst (was ProjectManager) | `business-analyst` | issues, subtasks, board items |
| Developer | `developer` | code, tests, its subtask, the PR |
| Tester / QualityGate | `tester` | its subtask |
| CodeReviewer | `code-reviewer` | PR review, its subtask |
| WikiCurator | `wiki-curator` | GitHub Wiki, its subtask |
| Integrator | `integrator` | the merge into `development` |

Subagents cannot start other subagents, so only the main session orchestrates. A subagent does not see the conversation: give it the issue numbers, branch, base and candidate SHA.

## GitHub access

Run every `gh` command through the wrapper, which loads `GH_TOKEN` from `.env` into that process only:

```bash
bash .claude/scripts/gh.sh auth status
bash .claude/scripts/gh.sh project item-list 1 --owner funfordima --limit 200 --format json
```

Never read, print or copy `.env`. Never run `gh auth login` or `logout`. If access fails, stop before implementation and report it. There is no GitHub MCP server.

## Board

Project 1 `DarkFactory SDLC`, repository `funfordima/kids-books`. Status has only `Todo`, `In Progress`, `Done`. "Ready for Dev", "In Review" and "Changes Requested" are `In Progress` plus a structured comment. Discover field and option IDs before moving items. No GitHub Actions automate the board: move items explicitly.

## Branches and merging

- `feature/N-short-title` from `development`; PR back into `development` with `Closes #N`. GitHub does not auto-close issues on merges into a non-default branch, so the integrator closes them.
- Merge only when Tester reported `PASS` and CodeReviewer `APPROVE` for the **same head SHA**. Any new commit voids both.
- Never push to or merge into `main`. Never force-push or rewrite shared history.

## Quality gate

From the repository root, all must exit 0:

```bash
npm ci
npm run build
npm run typecheck
npm run lint
npm run test:coverage
```

`test:coverage` enforces 65% per workspace. Do not use a bare `npx vitest run` at the root; it skips those thresholds. Prettier is not installed: ESLint is the only formatter/linter.

## Code layout corrections

The HTTP API is NestJS in `apps/backend/src/<feature>/`, not Next.js `app/api` routes. There is no `modules/` folder, `middleware.ts` or `class-validator` setup yet: follow the existing hand-written and Zod validation.
