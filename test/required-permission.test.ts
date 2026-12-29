import { describe, expect, test } from "bun:test";
import { firstPermittedPage, type MenuItem } from "../lib/menu-store";
import { isStepPermitted } from "../lib/onboarding-store";
import { meetsRequirement } from "../lib/required-permission";

const holds =
  (...permissions: string[]) =>
  (permission: string) =>
    permissions.includes(permission);

const item = (id: string, extra: Partial<MenuItem> = {}): MenuItem => ({
  id,
  title: id,
  href: `/${id}`,
  requiredPermission: `${id}.read`,
  ...extra,
});

describe("meeting a required permission", () => {
  test("nothing required is open to everyone", () => {
    expect(meetsRequirement(undefined, holds())).toBe(true);
  });

  test("a single permission has to be held", () => {
    expect(meetsRequirement("labels.read", holds("labels.read"))).toBe(true);
    expect(meetsRequirement("labels.read", holds("labels.write"))).toBe(false);
  });

  test("of several permissions, any one will do", () => {
    const required = ["customers.read", "suppliers.read"];
    expect(meetsRequirement(required, holds("suppliers.read"))).toBe(true);
    expect(meetsRequirement(required, holds("labels.read"))).toBe(false);
  });
});

describe("the first page a user has access to", () => {
  const groups = [
    { id: "automation", title: "Automation" },
    { id: "developer", title: "Developer" },
  ];

  test("follows the menu: the main items, then the groups in their order", () => {
    const labels = item("labels", { groupId: "automation" });
    const keys = item("keys", { groupId: "developer" });
    expect(firstPermittedPage([keys, labels, item("main.companies")], groups)).toBe("/main.companies");
    expect(firstPermittedPage([keys, labels], groups)).toBe("/labels");
  });

  test("falls back to a page outside the sidebar, such as billing", () => {
    expect(firstPermittedPage([item("user.billing")], groups)).toBe("/user.billing");
  });

  test("passes over links that leave the app and pages open to everyone", () => {
    const docs = item("docs", { groupId: "developer", external: true });
    const team = item("team", { requiredPermission: undefined });
    expect(firstPermittedPage([docs, team], groups)).toBeNull();
  });
});

describe("the onboarding steps a user can do", () => {
  test("a team step needs all its permissions", () => {
    const step = { scope: "team" as const, requiredPermissions: ["billing.read", "billing.write"] };
    expect(isStepPermitted(step, holds("billing.read", "billing.write"))).toBe(true);
    expect(isStepPermitted(step, holds("billing.read"))).toBe(false);
  });

  test("a step without permissions, or of the user's own, is for everyone", () => {
    expect(isStepPermitted({ scope: "team" }, holds())).toBe(true);
    expect(isStepPermitted({ scope: "user", requiredPermissions: ["billing.read"] }, holds())).toBe(true);
  });
});
