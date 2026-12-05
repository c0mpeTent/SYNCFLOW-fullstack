# SyncFlow

**Enterprise Workflow Management & Collaborative Kanban Platform**

[![CI](https://github.com/c0mpeTent/SYNCFLOW-fullstack/actions/workflows/ci.yml/badge.svg)](https://github.com/c0mpeTent/SYNCFLOW-fullstack/actions/workflows/ci.yml)
![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=0F172A)
![Express](https://img.shields.io/badge/Express-5.x-000000?logo=express&logoColor=white)
![Prisma](https://img.shields.io/badge/Prisma-5.22-2D3748?logo=prisma&logoColor=white)
![MongoDB](https://img.shields.io/badge/MongoDB-Atlas-47A248?logo=mongodb&logoColor=white)

SyncFlow is a full-stack, multi-tenant workflow orchestration and collaborative project management platform engineered around **server-authoritative state machines**, **controlled optimistic UI updates with automated rollback**, **HTTP-only dual-token session security**, and **four-tier Role-Based Access Control (RBAC)**.

Rather than treating a Kanban board as a purely client-side layout, SyncFlow enforces strict domain invariants at the API boundary—guaranteeing transition graph validity, Work-In-Progress (WIP) capacity ceilings, hierarchical parent-child state derivation, and tamper-proof lifecycle auditability even under concurrent or adversarial client requests.

> For a deep dive into state-machine semantics, optimistic rollback concurrency, token rotation flows, and schema design tradeoffs, see **[ARCHITECTURE.md](./ARCHITECTURE.md)**.

---

## Key Engineering Highlights

### 1. Server-Authoritative Workflow State Machine
- **Directed Transition Graph Validation:** Workflows support both **strict left-to-right progression mode** (`leftToRightOnly`) and **custom forbidden transition rules** (`InvalidTransition` pairs mapping `fromColumnId -> toColumnId`), validated server-side before any status mutation commits.
- **Per-Stage WIP Capacity Ceilings:** Columns enforce configurable Work-In-Progress limits at the API layer (counting active `TASK` and `BUG` items while excluding macro `STORY` containers) so client manipulation cannot bypass team throughput constraints.
- **Automated Lifecycle Timestamping:** Server-managed `resolvedAt` and `closedAt` timestamps are computed deterministically on every transition—respecting admin-configured resolved columns (`resolvedColumnId`), falling back to `Done` or terminal stages, preserving original resolution timestamps across forward moves, and clearing automatically if an item is reopened.

### 2. Controlled Optimistic UI & Automated Rollback Architecture
- **Zero-Latency Drag-and-Drop:** Card transitions update React state immediately on drop so interactions feel instantaneous.
- **In-Flight Concurrency Serialization:** While a state transition is in transit, the board engages lane-level mutation locking (`isBoardBusy`) to prevent conflicting parallel moves or out-of-order state overwrites.
- **Snapshot Reconciliation & Rollback:** Prior board state (`previousTasks`) is captured before each optimistic mutation. On server-side validation rejection (e.g., forbidden transition pair, WIP limit breach, or network error), SyncFlow automatically restores card positions to their pre-mutation snapshot and surfaces contextual inline feedback banners.

### 3. Enterprise Session Security & Dual-Token Rotation
- **Zero `localStorage` Token Exposure:** Eliminates XSS token exfiltration by issuing credentials exclusively inside `HttpOnly`, `SameSite=Lax`, `Secure` (production) cookies.
- **Dual-Token Architecture:** Pairs short-lived (`15m`) signed JWT access tokens with long-lived (`7d`), high-entropy (`384-bit` CSPRNG) opaque refresh tokens.
- **Hashed Persistence & Revocation:** Raw refresh tokens are never stored in the database—only their `SHA-256` digests (`tokenHash`) are persisted in MongoDB. When an access token expires, authentication middleware transparently validates the hashed refresh token, re-issues a fresh access token, extends session TTL safely across concurrent browser requests, and performs immediate database-level revocation upon logout.

### 4. Multi-Tenant 4-Tier Role-Based Access Control (RBAC)
- **Hierarchical Authorization:** Enforces `GLOBAL_ADMIN`, `PROJECT_ADMIN`, `PROJECT_MEMBER`, and `PROJECT_VIEWER` permissions at the Express middleware and controller layers—never relying solely on hidden UI controls.
- **Governance & Archival Isolation:** Guards administrative operations (member invitations, role elevation, workflow rule mutations, column topology changes, and project archival), and freezes all board/task/comment mutations when a project enters archived (`isArchived`) state.

### 5. Relational & Hierarchical Data Modeling (`Story -> Task | Bug`)
- **Self-Referential Domain Schema:** Modeled with Prisma ORM over MongoDB using typed self-relations (`StoryChildren`) linking parent `STORY` deliverables to child `TASK` and `BUG` execution items.
- **Dynamic Parent Status Derivation:** Parent stories reside in a dedicated strategic strip above execution lanes rather than consuming column WIP slots. Whenever any child task is created, moved, relinked, or deleted, the backend dynamically recomputes the parent Story's status from the **leftmost active child item's workflow stage** and synchronizes its lifecycle timestamps and audit trail.

### 6. Event-Driven Audit Trail & Collaboration Pipeline
- **Structured Activity Ledger:** Appends immutable audit entries (`STATUS_CHANGE`, `ASSIGNEE_CHANGE`, `TASK_UPDATED`, `STORY_LINK_CHANGE`, `COMMENT_ADDED`, `COMMENT_EDITED`, `COMMENT_DELETED`) recording actor identity, ISO timestamps, and `oldValue -> newValue` diffs.
- **Contextual `@mentions` & Notifications:** Supports lightweight markdown-formatted threaded discussions with `@username` / `@email` mention resolution, generating persistent, deep-linked in-app notifications (`targetPath`) with unread counters and history management.

---

## System Architecture

```mermaid
flowchart LR
  subgraph Client["React 19 + TypeScript SPA"]
    UI["Kanban Board & Story Strip"]
    Opt["Optimistic State & Rollback Controller"]
    Collab["Task Workspace, @Mentions & Notifications"]
  end

  subgraph API["Express 5 + TypeScript Backend"]
    AuthMW["Dual-Token Cookie Auth & Silent Refresh"]
    RBAC["4-Tier RBAC & Archival Guards"]
    Engine["Workflow State Machine & WIP Validator"]
    Derive["Story Hierarchy & Lifecycle Timestamp Engine"]
    Audit["Audit Logger & Notification Dispatcher"]
  end

  subgraph Data["MongoDB + Prisma ORM"]
    DB[("Users, RefreshTokens, Projects,\nBoards, Columns, Tasks,\nComments, Notifications")]
  end

  UI --> Opt
  Opt -- "Credentials: HttpOnly Cookies" --> AuthMW
  Collab -- "Credentials: HttpOnly Cookies" --> AuthMW
  AuthMW --> RBAC
  RBAC --> Engine
  Engine --> Derive
  Derive --> Audit
  AuthMW --> DB
  Engine --> DB
  Derive --> DB
  Audit --> DB
```

### Controlled Optimistic Transition & Rollback Flow

```mermaid
sequenceDiagram
  actor User
  participant Board as React WorkflowBoard
  participant API as Express Workflow Engine
  participant DB as MongoDB (Prisma)

  User->>Board: Drag card from Col A to Col B
  Board->>Board: Snapshot previousTasks & lock lanes (isBoardBusy)
  Board->>Board: Optimistically render card in Col B
  Board->>API: PATCH /api/project/update-task/:workflowId/:taskId
  API->>DB: Verify RBAC, WIP ceiling & Transition Graph

  alt Valid Transition & Under WIP Ceiling
    API->>DB: Persist status, resolvedAt/closedAt & Audit Entry
    API->>DB: Recompute parent Story status (deriveStoryStatusId)
    API-->>Board: 200 OK (Authoritative Task Payload)
    Board->>Board: Reconcile state, unlock lanes & show success banner
  else Constraint Violation or Network Failure
    API-->>Board: 400 / 403 Error (e.g., Forbidden Transition / WIP Exceeded)
    Board->>Board: Rollback tasks to previousTasks snapshot
    Board->>Board: Unlock lanes & surface inline error banner
  end
```

---

## Role-Based Access Control (RBAC) Matrix

| Capability | `GLOBAL_ADMIN` | `PROJECT_ADMIN` | `PROJECT_MEMBER` | `PROJECT_VIEWER` |
| :--- | :---: | :---: | :---: | :---: |
| Update project metadata, archive/unarchive, delete project | ✅ | ❌ | ❌ | ❌ |
| Invite/remove project members & assign project roles | ✅ | ❌ | ❌ | ❌ |
| Create/rename/delete workflows & configure transition rules | ✅ | ✅ | ❌ | ❌ |
| Add/rename/reorder/delete columns & set WIP ceilings | ✅ | ✅ | ❌ | ❌ |
| Configure workflow `resolvedColumnId` milestone stage | ✅ | ✅ | ❌ | ❌ |
| Create, edit, assign, and transition Stories, Tasks, and Bugs | ✅ | ✅ | ✅ | ❌ |
| Post comments, `@mention` teammates, and manage own comments | ✅ | ✅ | ✅ | ❌ |
| Inspect boards, stories, task details, and audit timelines | ✅ | ✅ | ✅ | ✅ |

> **Archival Invariant:** When a project is archived (`isArchived = true`), all mutating workflow, column, work-item, and comment endpoints enforce a strict read-only lock across every role until unarchived by the `GLOBAL_ADMIN`.

---

## Tech Stack

| Layer | Technologies |
| :--- | :--- |
| **Frontend** | React 19, TypeScript 5.9, Vite 7, React Router 7, CSS Modules |
| **Backend** | Node.js, Express 5, TypeScript 5.9, Multer (avatar uploads) |
| **Data & ORM** | MongoDB (Replica Set / Atlas), Prisma ORM 5.22 |
| **Security** | `HttpOnly` Dual-Token Cookies, `jsonwebtoken`, `bcryptjs`, Node `crypto` (`SHA-256` + CSPRNG) |
| **Quality & CI** | Node Native Test Runner (`node:test`), Supertest, ESLint 9, GitHub Actions CI |

---

## Repository Structure

```text
SYNCFLOW-fullstack/
├── .github/workflows/
│   └── ci.yml                       # Automated build, lint & unit test pipeline
├── backend/
│   ├── prisma/
│   │   └── schema.prisma            # Typed MongoDB data model & relations
│   ├── src/
│   │   ├── controllers/             # Auth, RBAC, Project, Workflow, Comment & Notification handlers
│   │   ├── lib/                     # Pure state-machine engine, notification service & Prisma client
│   │   ├── routes/                  # Express modular route definitions
│   │   ├── tests/                   # Fast unit tests & Supertest API integration suites
│   │   ├── types/                   # Express request & JWT payload type extensions
│   │   └── main.ts                  # Express app bootstrap, CORS & cookie middleware
│   ├── .env.example                 # Backend environment template
│   └── package.json
├── frontend/
│   ├── public/
│   │   └── syncflow.svg             # Brand vector icon
│   ├── src/
│   │   ├── components/              # Kanban columns/modals, CommentThread, ActivityTimeline, Sidebar
│   │   ├── pages/                   # WorkflowBoard, TaskDetails, ProjectDetails, Dashboard, Notifications
│   │   ├── types/                   # Shared domain & API contract types
│   │   └── utils/                   # Date & formatting utilities
│   ├── .env.example                 # Frontend environment template
│   └── package.json
├── ARCHITECTURE.md                  # Deep-dive system design, concurrency & security architecture
└── README.md
```

---

## Getting Started

### Prerequisites
- **Node.js** `>= 20.x` (`22.x` LTS recommended)
- **npm** `>= 10.x`
- **MongoDB** (`MongoDB Atlas` cluster or local MongoDB Replica Set—required by Prisma for transactional writes)

### 1. Clone & Install Dependencies

```bash
git clone https://github.com/c0mpeTent/SYNCFLOW-fullstack.git
cd SYNCFLOW-fullstack

# Install backend dependencies & generate Prisma Client
cd backend
npm install

# Install frontend dependencies
cd ../frontend
npm install
```

### 2. Configure Environment Variables

Copy the example templates in both workspaces and populate your connection values:

```bash
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env
```

**`backend/.env`**
```env
PORT=3000
NODE_ENV=development
DATABASE_URL=mongodb+srv://<username>:<password>@<cluster>.mongodb.net/syncflow?retryWrites=true&w=majority
JWT_SECRET=replace_with_32_byte_high_entropy_secret
FRONTEND_ORIGIN=http://localhost:5173
BACKEND_ORIGIN=http://localhost:3000
```

**`frontend/.env`**
```env
VITE_BACKEND_ORIGIN=http://localhost:3000
```

Push the Prisma schema indexes to your MongoDB instance (first-time setup):

```bash
cd backend
npx prisma db push
```

### 3. Run in Development Mode

Start the backend API and frontend dev server in two terminals:

```bash
# Terminal 1 — Backend API (http://localhost:3000)
cd backend
npm run dev
```

```bash
# Terminal 2 — Frontend SPA (http://localhost:5173)
cd frontend
npm run dev
```

Open **[http://localhost:5173](http://localhost:5173)** in your browser.

---

## Testing & Verification

SyncFlow separates fast, zero-dependency domain unit tests from database-backed Supertest API integration suites:

```bash
# Backend: Prisma generate + TypeScript build + State Machine & RBAC unit tests
cd backend
npm test

# Backend: Full HTTP integration tests (requires test MongoDB instance in backend/.env.test)
npm run test:integration

# Frontend: Static ESLint verification & production bundle build
cd ../frontend
npm run lint
npm run build
```

---

## REST API Overview

| Domain | Method & Endpoint | Description |
| :--- | :--- | :--- |
| **Auth & Sessions** | `POST /api/auth/register` | Register account, hash password & issue dual-token cookies |
| | `POST /api/auth/login` | Authenticate credentials & establish `HttpOnly` session |
| | `POST /api/auth/refresh` | Validate hashed refresh token & rotate `15m` access token |
| | `POST /api/auth/logout` | Revoke database refresh token & clear session cookies |
| | `GET /api/auth/me` | Resolve authenticated user (with silent refresh fallback) |
| **User Profile** | `PATCH /api/profile/update` | Update display name or rotate password |
| | `POST /api/profile/update-avatar` | Upload profile avatar (`multipart/form-data`, 5 MB ceiling) |
| | `DELETE /api/profile/delete-avatar` | Reset profile avatar to generated initials badge |
| **Projects & RBAC** | `POST /api/project/create` | Provision multi-tenant project (`GLOBAL_ADMIN` owner) |
| | `GET /api/project/get` | List active and archived projects for current user |
| | `GET /api/project/get-project/:projectId` | Fetch project metadata, workflows & member roster |
| | `PATCH /api/project/update/:projectId` | Update project name and description |
| | `PATCH /api/project/archive/:projectId` | Toggle project archival (read-only freeze) |
| | `DELETE /api/project/delete/:projectId` | Cascade-delete project, boards, tasks, and comments |
| | `POST /api/project/add-member` | Invite user to project by email |
| | `PATCH /api/project/change-member-role` | Update member RBAC tier (`PROJECT_ADMIN` / `MEMBER` / `VIEWER`) |
| | `DELETE /api/project/delete-member` | Revoke user's project membership |
| **Workflow Engine** | `POST /api/project/add-workflow` | Create Kanban workflow with default stages |
| | `GET /api/project/get-workflow/:projectId/:workflowId` | Load board topology, transition rules, stories & tasks |
| | `PATCH /api/project/update-workflow/:workflowId` | Rename workflow board |
| | `DELETE /api/project/delete-workflow/:workflowId` | Delete workflow board and child work items |
| | `PATCH /api/project/transition-rules/:workflowId` | Toggle `leftToRightOnly` directional state machine rule |
| | `PATCH /api/project/resolved-column/:workflowId` | Configure custom `resolvedColumnId` lifecycle stage |
| | `POST /api/project/invalid-transition/:workflowId` | Register forbidden `(fromColumnId, toColumnId)` edge |
| | `DELETE /api/project/invalid-transition/:workflowId/:transitionId` | Remove forbidden transition constraint |
| **Columns & WIP** | `POST /api/project/add-column/:workflowId` | Append stage column with optional `wipLimit` |
| | `PATCH /api/project/update-column/:workflowId/:columnId` | Rename column or update WIP ceiling |
| | `PATCH /api/project/reorder-columns/:workflowId` | Atomically re-index column sequence & recompute timestamps |
| | `DELETE /api/project/delete-column/:workflowId/:columnId` | Delete empty workflow column |
| **Work Items** | `POST /api/project/add-task` | Create `STORY`, `TASK`, or `BUG` (validates WIP & story links) |
| | `GET /api/project/task/:workflowId/:taskId` | Fetch full item details, child tasks, comments & audit log |
| | `PATCH /api/project/update-task/:workflowId/:taskId` | Transition status, edit metadata, relink story & sync audit |
| | `DELETE /api/project/delete-task/:workflowId/:taskId` | Delete item (cascades child tasks for `STORY` & syncs parent) |
| **Collaboration** | `GET /api/comment/task/:workflowId/:taskId` | List chronological comment thread for a work item |
| | `POST /api/comment/task/:workflowId/:taskId` | Post formatted comment, parse `@mentions` & emit notifications |
| | `PATCH /api/comment/:commentId` | Edit own comment & record `COMMENT_EDITED` audit event |
| | `DELETE /api/comment/:commentId` | Delete own comment & record `COMMENT_DELETED` audit event |
| **Notifications** | `GET /api/notification` | Fetch unread count and recent persistent notification stream |
| | `PATCH /api/notification/:notificationId/read` | Mark individual notification as read |
| | `PATCH /api/notification/read-all` | Mark all unread notifications as read |
| | `DELETE /api/notification/clear-history` | Purge read notification history |

---

## License

Released under the [MIT License](https://opensource.org/licenses/MIT).
