import { describe, expect, test } from "bun:test";
import { groupPermissions, splitFolded } from "../lib/permission-groups";

const permission = (id: string, resource: string | null, delegation = "all") => ({ delegation, id, resource });
const name = (resource: string) => resource || "Other";

describe("grouping permissions", () => {
  test("puts groups with a deliberate permission first, then the rest alphabetically, without a resource last", () => {
    const groups = groupPermissions(
      [
        permission("misc.read", null),
        permission("webhooks.read", "Webhooks"),
        permission("webhooks.write", "Webhooks", "opt_in"),
        permission("companies.read", "Companies"),
        permission("members.read", "Members", "opt_in"),
        permission("api_keys.read", "API keys"),
      ],
      name,
      "en"
    );
    expect(groups.map((group) => [group.resource, group.hasOptIn])).toEqual([
      ["Members", true],
      ["Webhooks", true],
      ["API keys", false],
      ["Companies", false],
      ["", false],
    ]);
  });

  test("orders a group's permissions from reading to deleting", () => {
    const [group] = groupPermissions(
      [permission("documents.delete", "Documents"), permission("documents.send", "Documents"), permission("documents.write", "Documents"), permission("documents.read", "Documents")],
      name
    );
    expect(group!.permissions.map((p) => p.id)).toEqual(["documents.read", "documents.write", "documents.send", "documents.delete"]);
  });
});

describe("folding groups", () => {
  const groups = (optIn: number, rest: number) => [
    ...Array.from({ length: optIn }, () => ({ hasOptIn: true })),
    ...Array.from({ length: rest }, () => ({ hasOptIn: false })),
  ];

  test("folds what comes after the limit", () => {
    expect(splitFolded(groups(1, 9), 7)).toMatchObject({ folded: { length: 3 }, visible: { length: 7 } });
  });

  test("never folds a group with a deliberate permission", () => {
    expect(splitFolded(groups(9, 3), 7)).toMatchObject({ folded: { length: 3 }, visible: { length: 9 } });
  });

  test("shows a single group rather than folding it", () => {
    expect(splitFolded(groups(0, 8), 7)).toMatchObject({ folded: { length: 0 }, visible: { length: 8 } });
  });
});
