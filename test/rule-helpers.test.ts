import { describe, expect, test } from "bun:test";
import { buildCondition, isIncompleteConditionRow } from "../components/rules/rule-helpers";
import type { RuleConditionRow } from "../components/rules/types";

const row = (operator: RuleConditionRow["operator"], value: unknown): RuleConditionRow => ({
  id: "row",
  path: "companyId",
  operator,
  value,
});

describe("isIncompleteConditionRow", () => {
  test("a condition without a value is incomplete", () => {
    expect(isIncompleteConditionRow(row("eq", ""))).toBe(true);
    expect(isIncompleteConditionRow(row("eq", null))).toBe(true);
    expect(isIncompleteConditionRow(row("in", []))).toBe(true);
  });

  test("a condition with a value, or one that needs none, is complete", () => {
    expect(isIncompleteConditionRow(row("eq", "c_1"))).toBe(false);
    expect(isIncompleteConditionRow(row("in", ["c_1"]))).toBe(false);
    expect(isIncompleteConditionRow(row("eq", false))).toBe(false);
    expect(isIncompleteConditionRow(row("exists", undefined))).toBe(false);
  });

  test("exactly the incomplete conditions are the ones buildCondition leaves out", () => {
    expect(buildCondition([row("eq", "")])).toBeNull();
    expect(buildCondition([row("eq", "c_1")])).toEqual({ version: 1, match: { companyId: { eq: "c_1" } } });
  });
});
