import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  canManageWorkflow,
  canMutateWorkItems,
  deriveStoryStatusId,
  evaluateStatusTransition,
  getColumnOrderUpdates,
  getLifecycleDatesForStatus,
  isWipLimitReached,
  parseDueDate,
  resolveEffectiveColumn,
  type WorkflowColumnLike,
} from "../lib/workflowUtils.js";

const sampleColumns: WorkflowColumnLike[] = [
  { id: "col-backlog", name: "Backlog", order: 0, wipLimit: null },
  { id: "col-in-progress", name: "In Progress", order: 1, wipLimit: 3 },
  { id: "col-review", name: "Code Review", order: 2, wipLimit: 2 },
  { id: "col-done", name: "Done", order: 3, wipLimit: null },
  { id: "col-archived", name: "Closed", order: 4, wipLimit: null },
];

describe("Server-Side Workflow State Machine", () => {
  test("permits forward transitions and rejects regressions when leftToRightOnly is enabled", () => {
    const forward = evaluateStatusTransition(
      sampleColumns,
      "col-backlog",
      "col-in-progress",
      { leftToRightOnly: true }
    );
    assert.deepEqual(forward, { allowed: true });

    const backward = evaluateStatusTransition(
      sampleColumns,
      "col-review",
      "col-in-progress",
      { leftToRightOnly: true }
    );
    assert.equal(backward.allowed, false);
    if (!backward.allowed) {
      assert.match(backward.reason, /left-to-right/i);
    }
  });

  test("blocks explicit forbidden status pairs in custom transition graphs", () => {
    const blocked = evaluateStatusTransition(
      sampleColumns,
      "col-backlog",
      "col-done",
      {
        leftToRightOnly: false,
        invalidTransitions: [
          { fromColumnId: "col-backlog", toColumnId: "col-done" },
        ],
      }
    );
    assert.equal(blocked.allowed, false);
    if (!blocked.allowed) {
      assert.equal(
        blocked.reason,
        "Invalid status transition from Backlog to Done."
      );
    }

    const allowedReverse = evaluateStatusTransition(
      sampleColumns,
      "col-done",
      "col-backlog",
      {
        leftToRightOnly: false,
        invalidTransitions: [
          { fromColumnId: "col-backlog", toColumnId: "col-done" },
        ],
      }
    );
    assert.deepEqual(allowedReverse, { allowed: true });
  });

  test("treats no-op transitions within the same column as idempotent", () => {
    const sameColumn = evaluateStatusTransition(
      sampleColumns,
      "col-review",
      "col-review",
      { leftToRightOnly: true }
    );
    assert.deepEqual(sameColumn, { allowed: true });
  });

  test("rejects unknown source or destination columns", () => {
    const unknown = evaluateStatusTransition(
      sampleColumns,
      "col-backlog",
      "col-nonexistent"
    );
    assert.deepEqual(unknown, {
      allowed: false,
      reason: "Invalid status transition",
    });
  });

  test("enforces per-column Work-In-Progress (WIP) ceilings accurately", () => {
    assert.equal(isWipLimitReached(null, 50), false);
    assert.equal(isWipLimitReached(0, 50), false);
    assert.equal(isWipLimitReached(3, 2), false);
    assert.equal(isWipLimitReached(3, 3), true);
    assert.equal(isWipLimitReached(3, 4), true);
  });
});

describe("Automated Lifecycle Timestamp Engine (resolvedAt / closedAt)", () => {
  const fixedNow = new Date("2026-06-15T10:00:00.000Z");

  test("sets resolvedAt on reaching Done and closedAt only on reaching terminal column", () => {
    const atDone = getLifecycleDatesForStatus(
      sampleColumns,
      "col-done",
      null,
      null,
      fixedNow
    );
    assert.deepEqual(atDone.resolvedAt, fixedNow);
    assert.equal(atDone.closedAt, null);

    const atTerminal = getLifecycleDatesForStatus(
      sampleColumns,
      "col-archived",
      atDone.resolvedAt,
      null,
      new Date("2026-06-16T12:00:00.000Z")
    );
    assert.deepEqual(atTerminal.resolvedAt, fixedNow);
    assert.deepEqual(
      atTerminal.closedAt,
      new Date("2026-06-16T12:00:00.000Z")
    );
  });

  test("clears resolvedAt and closedAt when a work item is reopened to an earlier column", () => {
    const reopened = getLifecycleDatesForStatus(
      sampleColumns,
      "col-in-progress",
      fixedNow,
      fixedNow,
      new Date("2026-06-17T08:00:00.000Z")
    );
    assert.equal(reopened.resolvedAt, null);
    assert.equal(reopened.closedAt, null);
  });

  test("prioritizes admin-configured resolvedColumnId over default Done column", () => {
    const effective = resolveEffectiveColumn(sampleColumns, "col-review");
    assert.equal(effective?.id, "col-review");

    const atReview = getLifecycleDatesForStatus(
      sampleColumns,
      "col-review",
      null,
      null,
      fixedNow,
      "col-review"
    );
    assert.deepEqual(atReview.resolvedAt, fixedNow);
    assert.equal(atReview.closedAt, null);
  });

  test("falls back to terminal column when neither resolvedColumnId nor Done exists", () => {
    const customColumns: WorkflowColumnLike[] = [
      { id: "c1", name: "Queued", order: 0, wipLimit: null },
      { id: "c2", name: "Active", order: 1, wipLimit: 2 },
      { id: "c3", name: "Shipped", order: 2, wipLimit: null },
    ];
    const effective = resolveEffectiveColumn(customColumns, null);
    assert.equal(effective?.id, "c3");
  });
});

describe("Hierarchical Story Status Derivation & Column Ordering", () => {
  test("derives parent Story status from the leftmost active child Task/Bug", () => {
    const unsortedColumns = [
      sampleColumns[3]!,
      sampleColumns[1]!,
      sampleColumns[0]!,
      sampleColumns[2]!,
    ];
    const originalOrderSnapshot = unsortedColumns.map((c) => c.id);

    const derivedId = deriveStoryStatusId(unsortedColumns, [
      "col-done",
      "col-in-progress",
      "col-review",
    ]);

    assert.equal(derivedId, "col-in-progress");
    // Ensure input column array is never mutated in place
    assert.deepEqual(
      unsortedColumns.map((c) => c.id),
      originalOrderSnapshot
    );
  });

  test("defaults parent Story to initial column when it has no child items", () => {
    assert.equal(deriveStoryStatusId(sampleColumns, []), "col-backlog");
    assert.equal(deriveStoryStatusId([], ["col-done"]), null);
  });

  test("computes deterministic zero-indexed column reorder payloads", () => {
    assert.deepEqual(getColumnOrderUpdates(["c-3", "c-1", "c-2"]), [
      { id: "c-3", order: 0 },
      { id: "c-1", order: 1 },
      { id: "c-2", order: 2 },
    ]);
  });

  test("validates and normalizes ISO due dates while rejecting malformed values", () => {
    assert.equal(parseDueDate(undefined), undefined);
    assert.equal(parseDueDate(null), null);
    assert.equal(parseDueDate(""), null);
    const parsed = parseDueDate("2026-12-31");
    assert.ok(parsed instanceof Date);
    assert.throws(() => parseDueDate("not-a-date"), /Invalid due date format/);
    assert.throws(() => parseDueDate(12345), /Invalid due date format/);
  });
});

describe("Multi-Tenant 4-Tier RBAC Authorization Matrix", () => {
  test("restricts workflow topology and governance mutations to GLOBAL_ADMIN and PROJECT_ADMIN", () => {
    assert.equal(canManageWorkflow("GLOBAL_ADMIN"), true);
    assert.equal(canManageWorkflow("PROJECT_ADMIN"), true);
    assert.equal(canManageWorkflow("PROJECT_MEMBER"), false);
    assert.equal(canManageWorkflow("PROJECT_VIEWER"), false);
  });

  test("enforces read-only access for PROJECT_VIEWER while permitting member work-item mutations", () => {
    assert.equal(canMutateWorkItems("GLOBAL_ADMIN"), true);
    assert.equal(canMutateWorkItems("PROJECT_ADMIN"), true);
    assert.equal(canMutateWorkItems("PROJECT_MEMBER"), true);
    assert.equal(canMutateWorkItems("PROJECT_VIEWER"), false);
  });
});
