---
paths:
  - "apps/backend/src/**/*.ts"
---

Before changing these files, read `.github/instructions/api.instructions.md` and apply it.

That file shows Next.js route handlers. In this repo the HTTP API is NestJS in `apps/backend`: apply the same order (validate, authenticate, authorize, process, typed response) in controllers, guards and services.
