import { describe, expect, it, test } from "bun:test";
import { buildCondition, isIncompleteConditionRow, isValidEmail, isValidUrl, sortConditionRows } from "../components/rules/rule-helpers";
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

describe("sortConditionRows", () => {
  const fields = ["payload.companyId", "payload.docType", "payload.senderId"];

  it("orders rows the way the event type lists its fields", () => {
    const rows = [
      { path: "payload.docType", operator: "eq" as const },
      { path: "payload.companyId", operator: "eq" as const },
    ];
    expect(sortConditionRows(rows, fields).map((row) => row.path)).toEqual([
      "payload.companyId",
      "payload.docType",
    ]);
  });

  it("puts unknown fields last and orders operators on one field", () => {
    const rows = [
      { path: "payload.unknown", operator: "eq" as const },
      { path: "payload.senderId", operator: "notIn" as const },
      { path: "payload.senderId", operator: "eq" as const },
    ];
    expect(sortConditionRows(rows, fields)).toEqual([
      { path: "payload.senderId", operator: "eq" },
      { path: "payload.senderId", operator: "notIn" },
      { path: "payload.unknown", operator: "eq" },
    ]);
  });
});

describe("isValidEmail and isValidUrl", () => {
  it("accept what the rules API accepts", () => {
    expect(isValidEmail("finance@example.com")).toBe(true);
    expect(isValidEmail("not-an-email")).toBe(false);
    expect(isValidUrl("https://example.com/webhook")).toBe(true);
    expect(isValidUrl("example.com/webhook")).toBe(false);
    expect(isValidUrl("")).toBe(false);
  });
});
