# SyncFlow Web (`syncflow-web`)

React 19 + TypeScript + Vite single-page client for **SyncFlow**, featuring controlled optimistic Kanban drag-and-drop, automated rollback on constraint failure, hierarchical Story strips, `@mention` collaboration threads, and role-aware workflow administration.

## Architectural Highlights

- **Controlled Optimistic Kanban (`src/pages/WorkflowBoard.tsx`):** Updates card placement instantaneously on drop, engages in-flight board locking (`isBoardBusy`) to prevent conflicting parallel moves, reconciles authoritative backend responses, and rolls back to pre-mutation snapshots with inline feedback banners on WIP or transition rule violations.
- **Role-Aware UI Surface:** Dynamically adapts controls across `GLOBAL_ADMIN`, `PROJECT_ADMIN`, `PROJECT_MEMBER`, and `PROJECT_VIEWER` tiers (and archived read-only projects) while delegating authoritative enforcement to the API.
- **Scoped Design System:** Built with modular CSS (`*.module.css`) for deterministic dark-theme styling across Dashboard, Project Governance, Workflow Boards, Task Workspaces, and Notification Center.

## Scripts

```bash
# Start Vite HMR dev server on http://localhost:5173
npm run dev

# Run ESLint across TypeScript & React sources
npm run lint

# Typecheck (tsc -b) and build production bundle to dist/
npm run build

# Preview production build locally
npm run preview
```

## Environment Variables

Copy `.env.example` to `.env`:

```env
VITE_BACKEND_ORIGIN=http://localhost:3000
```
