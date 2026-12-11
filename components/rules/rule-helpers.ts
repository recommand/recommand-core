import type { EventFieldOperator, VersionedCondition } from "../../lib/rules/types";
import type { RuleConditionRow } from "./types";

export function flattenCondition(condition: VersionedCondition | null) {
  if (!condition) {
    return [] as RuleConditionRow[];
  }

  const rows: RuleConditionRow[] = [];
  for (const [path, operators] of Object.entries(condition.match)) {
    for (const [operator, value] of Object.entries(operators)) {
      if (value === undefined) {
        continue;
      }

      rows.push({
        id: crypto.randomUUID(),
        path,
        operator: operator as EventFieldOperator,
        value,
      });
    }
  }

  return rows;
}

/** Whether a condition row still needs a value: building the condition would leave it out. */
export function isIncompleteConditionRow(row: RuleConditionRow) {
  if (!row.path || !row.operator || row.operator === "exists") {
    return false;
  }
  return (
    row.value === null ||
    row.value === undefined ||
    row.value === "" ||
    (Array.isArray(row.value) && row.value.length === 0)
  );
}

export function buildCondition(rows: RuleConditionRow[]) {
  const match: Record<string, Record<string, unknown>> = {};

  for (const row of rows) {
    if (!row.path || !row.operator) {
      continue;
    }

    const requiresArray = row.operator === "in" || row.operator === "notIn";
    const requiresValue = row.operator !== "exists";
    const isEmptyArray = Array.isArray(row.value) && row.value.length === 0;
    const isEmptyValue =
      row.value === null ||
      row.value === undefined ||
      row.value === "" ||
      isEmptyArray;

    if (requiresValue && isEmptyValue) {
      continue;
    }

    if (!match[row.path]) {
      match[row.path] = {};
    }

    match[row.path][row.operator] = requiresArray && !Array.isArray(row.value)
      ? [row.value]
      : row.value;
  }

  return Object.keys(match).length === 0
    ? null
    : ({
        version: 1,
        match,
      } satisfies VersionedCondition);
}

export function normalizeConditionValueForOperator(
  value: unknown,
  operator: EventFieldOperator
) {
  if (operator === "exists") {
    return true;
  }

  if (operator === "in" || operator === "notIn") {
    if (Array.isArray(value)) {
      return value;
    }

    if (value === null || value === undefined || value === "") {
      return [];
    }

    return [value];
  }

  if (Array.isArray(value)) {
    return value[0] ?? "";
  }

  return value;
}

export function parseRecipients(raw: string) {
  return raw
    .split(/[\n,]/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}
