# SyncFlow System Architecture & Engineering Design

This document details the architectural invariants, concurrency protocols, security model, and data-modeling decisions behind **SyncFlow**.

---

## 1. Core Architectural Principles

1. **Server as the Single Authoritative Source of Truth:** Client UIs can be stale, concurrently operated by multiple teammates, or bypassed via direct HTTP requests. Every workflow constraint—transition graphs, Work-In-Progress (WIP) limits, role permissions, parent-story status derivation, and lifecycle timestamps—is validated and computed on the Express/Prisma backend.
2. **Instantaneous Perceived Latency via Controlled Optimism:** Users expect sub-frame feedback during Kanban drag-and-drop interactions. SyncFlow pairs optimistic client rendering with deterministic in-flight serialization and snapshot-based rollback so responsiveness never compromises data consistency.
3. **Defense-in-Depth Session & Tenant Isolation:** Credentials never touch JavaScript-accessible browser storage (`localStorage` / `sessionStorage`), refresh tokens are hashed at rest using `SHA-256`, and every project route resolves caller membership and project archival state prior to executing domain logic.

---

## 2. Server-Side Workflow State Machine

Each project can host multiple independent `Board` workflows, each acting as a configurable finite-state machine over ordered `Column` stages.

### Transition Validation Precedence
When a `TASK` or `BUG` transitions from `currentColumn` to `nextColumn` (`PATCH /api/project/update-task/:workflowId/:taskId`), the engine evaluates rules in strict order:

1. **Identity Short-Circuit:** If `currentStatusId === nextStatusId`, the status check succeeds idempotently.
2. **Topology Membership:** Both source and destination columns must exist on the target workflow board.
3. **Directional Progression Mode (`leftToRightOnly`):** When enabled on the board, transitions require strictly increasing column order (`nextColumn.order > currentColumn.order`), preventing backward status regressions.
4. **Custom Forbidden Edges (`InvalidTransition`):** When bidirectional transitions are allowed, administrators can blacklist specific directed pairs `(fromColumnId, toColumnId)` (e.g., blocking `Backlog -> Production` without passing through `QA Review`).
5. **Stage WIP Capacity (`enforceWipLimit`):** Queries the count of active non-`STORY` items currently occupying `nextColumn` (excluding the moving item itself). If `wipLimit > 0` and `activeCount >= wipLimit`, the mutation aborts with an explicit capacity error.

### Automated Lifecycle Timestamp State Machine
Rather than allowing users to manually spoof completion dates, `resolvedAt` and `closedAt` are managed exclusively by the server (`getLifecycleDatesForStatus`):

- **Effective Resolved Milestone (`resolveEffectiveColumn`):**
  1. Uses `board.resolvedColumnId` if explicitly configured by a workflow administrator.
  2. Falls back to the column named `"Done"` (case-insensitive).
  3. Falls back to the terminal (rightmost) column on the board.
- **State Transitions:**
  - Moving to any column with `order >= resolvedColumn.order` sets `resolvedAt = currentResolvedAt ?? now` (preserving original resolution time across post-resolution stages like `Done -> Verified`).
  - Moving to the terminal column (`lastColumn`) sets `closedAt = currentClosedAt ?? now`.
  - Moving backward to an earlier active stage (`order < resolvedColumn.order`) automatically resets `resolvedAt = null` and `closedAt = null`.
  - Reordering columns (`PATCH /api/project/reorder-columns/:workflowId`) triggers a batch recalculation of lifecycle dates across affected board items so audit timestamps remain consistent with the new topology.

```mermaid
stateDiagram-v2
  [*] --> ActiveStage: Item Created (resolvedAt = null, closedAt = null)
  ActiveStage --> ActiveStage: Valid Move (order < resolvedOrder)
  ActiveStage --> ResolvedStage: Reach Resolved Stage (set resolvedAt = now)
  ResolvedStage --> TerminalStage: Reach Final Column (keep resolvedAt, set closedAt = now)
  ResolvedStage --> ActiveStage: Reopened Backward (clear resolvedAt & closedAt)
  TerminalStage --> ActiveStage: Reopened Backward (clear resolvedAt & closedAt)
  TerminalStage --> ResolvedStage: Move Left of Final (keep resolvedAt, clear closedAt)
```

---

## 3. Controlled Optimistic UI & Rollback Protocol

Naive optimistic UI implementations allow multiple overlapping drag operations to race on the network, causing out-of-order responses to corrupt client state when an earlier request fails after a later request succeeds.

SyncFlow eliminates this class of race conditions in `WorkflowBoard.tsx` via **Controlled Optimistic Serialization**:

1. **Client-Side Fast Pre-Check:** Immediately checks known local WIP occupancy to avoid unnecessary network round-trips when a lane is visibly full.
2. **Pre-Mutation Snapshot:** Captures an immutable reference to `previousTasks` before mutating React state.
3. **In-Flight Lane Locking (`isBoardBusy`):** Sets `moveFeedback = { tone: "loading" }`, temporarily disabling concurrent drag mutations and column topology edits while the HTTP `PATCH` is in flight.
4. **Optimistic Commit & Authoritative Reconciliation:**
   - **Success (`200 OK`):** Merges the server's authoritative task payload (including server-computed `resolvedAt`, `closedAt`, and `updatedAt`), triggers a background board sync (`fetchBoardData`) to refresh derived parent Story badges, and displays a 2-second confirmation toast.
   - **Failure (`4xx` / `5xx` / Network Error):** Restores `setTasks(previousTasks)` atomically, unlocks the board, and displays the server's exact constraint violation reason in a 3-second inline error banner.

---

## 4. Dual-Token Authentication & Session Recovery

```mermaid
sequenceDiagram
  participant Browser as React SPA (credentials: include)
  participant Auth as Express Auth Middleware
  participant Crypto as JWT + SHA-256 Engine
  participant DB as MongoDB RefreshToken Store

  Browser->>Auth: API Request + HttpOnly Cookies (token, refreshToken)
  alt Access Token Valid (<= 15m)
    Auth->>Crypto: jwt.verify(token, JWT_SECRET)
    Auth-->>Browser: Execute Protected Controller
  else Access Token Expired or Missing
    Auth->>Crypto: SHA-256(refreshToken)
    Auth->>DB: Lookup RefreshToken by tokenHash
    alt Valid & Unexpired (<= 7d)
      Auth->>Crypto: Mint new 15m JWT Access Token
      Auth->>DB: Extend RefreshToken expiresAt (+7d)
      Auth-->>Browser: Set-Cookie (new token) + Execute Controller
    else Revoked or Expired
      Auth->>DB: Delete stale RefreshToken record
      Auth-->>Browser: Clear Cookies + 401 Unauthorized
    end
  end
```

### Security Design Choices
- **`HttpOnly` + `SameSite=Lax` + Conditional `Secure`:** Prevents malicious client scripts from reading tokens while allowing seamless same-site navigation.
- **Hashed Refresh Tokens at Rest:** Even in the event of a database read leak, attackers cannot replay `RefreshToken` rows because only `SHA-256(rawToken)` is stored.
- **Concurrent-Request Safe Refresh:** During silent refresh (`rotateRefreshSession`), SyncFlow issues a new `15m` JWT access token and extends the sliding `7d` expiration window while preserving the active opaque refresh token—preventing parallel dashboard/notification `fetch` requests from invalidating each other's session recovery path.

---

## 5. Relational & Hierarchical Data Model

```mermaid
erDiagram
  USER ||--o{ REFRESH_TOKEN : owns
  USER ||--o{ PROJECT_MEMBER : has
  USER ||--o{ TASK : reports
  USER ||--o{ TASK : assigned_to
  USER ||--o{ COMMENT : authors
  USER ||--o{ NOTIFICATION : receives

  PROJECT ||--o{ PROJECT_MEMBER : scopes
  PROJECT ||--o{ BOARD : contains

  BOARD ||--o{ COLUMN : orders
  BOARD ||--o{ INVALID_TRANSITION : restricts
  BOARD ||--o{ TASK : hosts

  COLUMN ||--o{ TASK : positions
  TASK ||--o{ TASK : "parentStory -> subTasks"
  TASK ||--o{ COMMENT : threads
```

### Dynamic Story Status Derivation (`syncStoryStatus`)
- `STORY` items represent macro deliverables and are rendered in a dedicated horizontal **Story Strip** above the Kanban columns rather than inside execution lanes.
- Stories cannot be manually dragged across columns; instead, `deriveStoryStatusId` computes a Story's status as `min_order(childTask.status)` across all linked `TASK` and `BUG` children (defaulting to the workflow's initial column when a Story has zero children).
- Every child item creation, status transition, story relinking, or deletion automatically invokes `syncStoryStatus`, keeping parent Story status, `resolvedAt`/`closedAt` timestamps, and Story `STATUS_CHANGE` audit entries strictly synchronized.

---

## 6. Engineering Tradeoffs & Production Evolution

| Area | Current Implementation | Rationale | Production Scaling Path |
| :--- | :--- | :--- | :--- |
| **Notification Delivery** | Periodic HTTP polling (`10s` unread badge sync) backed by MongoDB persistence | Stateless across Express instances; resilient to proxy timeouts without sticky sessions | Add Redis Pub/Sub + Server-Sent Events (SSE) or WebSockets for sub-second push delivery and live multi-user board cursors |
| **Audit Trail Storage** | Embedded `history: Json[]` array on `Task` documents | Single-query atomic reads when opening the Task Details timeline | Partition high-volume audit events into an indexed `AuditEvent` collection with cursor pagination once tasks exceed thousands of mutations |
| **Avatar Storage** | Local disk storage via `multer` (`5 MB` limit) served under `/uploads` | Zero external cloud dependency for local development and self-hosted deployments | Offload uploads to S3 / Cloud Storage via pre-signed PUT URLs and serve through a CDN |
| **Rate Limiting & Validation** | Controller-level payload validation & Prisma schema constraints | Keeps runtime dependency footprint lean and explicit | Layer `zod` request-schema middleware and Redis-backed sliding-window rate limiting on `/api/auth/*` endpoints |
