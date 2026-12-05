export type WorkflowColumnLike = {
  id: string;
  name: string;
  order: number;
  wipLimit: number | null;
};

export type InvalidTransitionRuleLike = {
  fromColumnId: string;
  toColumnId: string;
};

export type WorkflowRole =
  | "GLOBAL_ADMIN"
  | "PROJECT_ADMIN"
  | "PROJECT_MEMBER"
  | "PROJECT_VIEWER";

export type TransitionEvaluationResult =
  | { allowed: true }
  | { allowed: false; reason: string };

export const parseDueDate = (value: unknown) => {
  if (value === undefined) {
    return undefined;
  }

  if (value === null || value === "") {
    return null;
  }

  if (typeof value !== "string") {
    throw new Error("Invalid due date format");
  }

  const parsedDate = new Date(value);
  if (Number.isNaN(parsedDate.getTime())) {
    throw new Error("Invalid due date format");
  }

  return parsedDate;
};

export const resolveEffectiveColumn = (
  columns: WorkflowColumnLike[],
  resolvedColumnId: string | null = null
): WorkflowColumnLike | null => {
  const orderedColumns = [...columns].sort((left, right) => left.order - right.order);
  if (orderedColumns.length === 0) {
    return null;
  }

  if (resolvedColumnId) {
    const configured = orderedColumns.find((column) => column.id === resolvedColumnId);
    if (configured) {
      return configured;
    }
  }

  return (
    orderedColumns.find((column) => column.name.trim().toLowerCase() === "done") ??
    orderedColumns[orderedColumns.length - 1] ??
    null
  );
};

export const getLifecycleDatesForStatus = (
  columns: WorkflowColumnLike[],
  statusId: string,
  currentResolvedAt: Date | null,
  currentClosedAt: Date | null,
  now = new Date(),
  resolvedColumnId: string | null = null
) => {
  const orderedColumns = [...columns].sort((left, right) => left.order - right.order);
  const lastColumn = orderedColumns[orderedColumns.length - 1] ?? null;
  const resolvedColumn = resolveEffectiveColumn(orderedColumns, resolvedColumnId);
  const currentColumn = orderedColumns.find((column) => column.id === statusId) ?? null;
  const hasReachedResolvedColumn = Boolean(
    currentColumn && resolvedColumn && currentColumn.order >= resolvedColumn.order
  );

  return {
    resolvedAt: hasReachedResolvedColumn ? currentResolvedAt ?? now : null,
    closedAt:
      lastColumn && statusId === lastColumn.id
        ? currentClosedAt ?? now
        : null,
  };
};

export const evaluateStatusTransition = (
  columns: WorkflowColumnLike[],
  currentStatusId: string,
  nextStatusId: string,
  options: {
    leftToRightOnly?: boolean;
    invalidTransitions?: InvalidTransitionRuleLike[];
  } = {}
): TransitionEvaluationResult => {
  if (currentStatusId === nextStatusId) {
    return { allowed: true };
  }

  const currentColumn = columns.find((column) => column.id === currentStatusId);
  const nextColumn = columns.find((column) => column.id === nextStatusId);

  if (!currentColumn || !nextColumn) {
    return { allowed: false, reason: "Invalid status transition" };
  }

  if (options.leftToRightOnly) {
    if (currentColumn.order >= nextColumn.order) {
      return {
        allowed: false,
        reason: "Invalid status transition. This workflow only allows left-to-right moves.",
      };
    }
    return { allowed: true };
  }

  const isExplicitlyBlocked = (options.invalidTransitions ?? []).some(
    (rule) =>
      rule.fromColumnId === currentStatusId && rule.toColumnId === nextStatusId
  );

  if (isExplicitlyBlocked) {
    return {
      allowed: false,
      reason: `Invalid status transition from ${currentColumn.name} to ${nextColumn.name}.`,
    };
  }

  return { allowed: true };
};

export const isWipLimitReached = (
  wipLimit: number | null | undefined,
  activeWorkItemCount: number
): boolean => {
  if (wipLimit === null || wipLimit === undefined || wipLimit <= 0) {
    return false;
  }
  return activeWorkItemCount >= wipLimit;
};

export const deriveStoryStatusId = (
  columns: WorkflowColumnLike[],
  childStatusIds: string[]
) => {
  const orderedColumns = [...columns].sort((left, right) => left.order - right.order);
  const firstColumn = orderedColumns[0] ?? null;

  if (!firstColumn) {
    return null;
  }

  if (childStatusIds.length === 0) {
    return firstColumn.id;
  }

  const columnById = new Map(orderedColumns.map((column) => [column.id, column]));
  const rankedStatuses = childStatusIds
    .map((statusId) => columnById.get(statusId))
    .filter((column): column is WorkflowColumnLike => Boolean(column));

  if (rankedStatuses.length === 0) {
    return firstColumn.id;
  }

  return rankedStatuses.reduce((leftmost, current) =>
    current.order < leftmost.order ? current : leftmost
  ).id;
};

export const getColumnOrderUpdates = (columnIds: string[]) =>
  columnIds.map((columnId, index) => ({
    id: columnId,
    order: index,
  }));

export const canManageWorkflow = (role: WorkflowRole): boolean =>
  role === "GLOBAL_ADMIN" || role === "PROJECT_ADMIN";

export const canMutateWorkItems = (role: WorkflowRole): boolean =>
  role === "GLOBAL_ADMIN" ||
  role === "PROJECT_ADMIN" ||
  role === "PROJECT_MEMBER";
