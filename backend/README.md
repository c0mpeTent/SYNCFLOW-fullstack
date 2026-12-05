# SyncFlow API (`syncflow-api`)

Express 5 + TypeScript + Prisma + MongoDB backend powering **SyncFlow**'s server-authoritative workflow state machine, dual-token cookie session layer, 4-tier multi-tenant RBAC, hierarchical Story status derivation, and persistent audit/notification pipeline.

## Key Modules

- **`src/controllers/authController.ts`:** Dual-token session issuance (`15m` JWT access token + `7d` CSPRNG refresh token in `HttpOnly` cookies), `SHA-256` refresh token hashing, transparent session renewal, and database-backed logout revocation.
- **`src/controllers/projectWorkflowController.ts`:** Workflow state machine enforcement (`leftToRightOnly`, `InvalidTransition` pairs, per-column `wipLimit`), parent Story status synchronization, and immutable task `history` ledger.
- **`src/lib/workflowUtils.ts`:** Pure, deterministic domain engine functions for transition graph evaluation, WIP capacity checks, `resolvedAt`/`closedAt` lifecycle timestamps, Story status derivation, and RBAC permission helpers.
- **`src/lib/notificationService.ts`:** Deduplicated persistent notification fan-out for assignments, status transitions, comments, and `@mentions`.
- **`prisma/schema.prisma`:** Typed MongoDB data schema and relational constraints.

## Scripts

```bash
# Start hot-reloading development server
npm run dev

# Generate Prisma Client & compile TypeScript to dist/
npm run build

# Run fast, zero-DB unit tests for workflow state machine & RBAC helpers
npm test

# Run Supertest HTTP + MongoDB integration suite (uses .env.test)
npm run test:integration
```
