import type { TranslationFunction } from "@core/lib/translations";
import { z } from "zod";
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

/**
 * The rows in the order the event type lists its fields, then the operators in
 * a fixed order. A stored condition does not keep the order its rows were
 * written in, so every view of a rule sorts them the same way.
 */
export function sortConditionRows<T extends Pick<RuleConditionRow, "path" | "operator">>(
  rows: T[],
  fieldPaths: string[]
) {
  const operatorOrder: EventFieldOperator[] = ["eq", "neq", "gt", "gte", "lt", "lte", "in", "notIn", "contains", "exists"];
  const rank = (path: string) => {
    const index = fieldPaths.indexOf(path);
    return index === -1 ? fieldPaths.length : index;
  };
  return [...rows].sort(
    (a, b) =>
      rank(a.path) - rank(b.path) ||
      a.path.localeCompare(b.path) ||
      operatorOrder.indexOf(a.operator) - operatorOrder.indexOf(b.operator)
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

const emailSchema = z.string().email();

/** Whether an email address is one the rules API accepts. */
export function isValidEmail(value: string) {
  return emailSchema.safeParse(value).success;
}

const urlSchema = z.string().url();

/** Whether a webhook URL is one the rules API accepts. */
export function isValidUrl(value: string) {
  return urlSchema.safeParse(value).success;
}

export function getConditionOperatorLabel(operator: EventFieldOperator, t: TranslationFunction) {
  switch (operator) {
    case "eq":
      return t`Equals`;
    case "neq":
      return t`Doesn't equal`;
    case "in":
      return t`Is one of`;
    case "notIn":
      return t`Is not one of`;
    case "contains":
      return t`Contains`;
    case "exists":
      return t`Exists`;
    case "gt":
      return t`Is more than`;
    case "gte":
      return t`Is at least`;
    case "lt":
      return t`Is less than`;
    case "lte":
      return t`Is at most`;
    case "includes":
      return t`Includes`;
  }
}
