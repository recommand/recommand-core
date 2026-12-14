import { describe, expect, test } from "bun:test";
import { listOfferedPermissionIds, selectInitialPermissionIds, selectOfferedPermissionIds } from "../lib/oauth/consent-selection";

const consent = {
  permissions: [
    { delegation: "all" as const, id: "test.global", scope: "global" as const },
    { delegation: "opt_in" as const, id: "test.global_optional", scope: "global" as const },
    { delegation: "all" as const, id: "test.read", scope: "team" as const },
    { delegation: "opt_in" as const, id: "test.write", scope: "team" as const },
  ],
  teams: [
    { id: "none", permissionIds: [] },
    { id: "one", permissionIds: ["test.read"] },
    { id: "two", permissionIds: ["test.read", "test.write"] },
  ],
};

describe("choosing what to grant on the consent screen", () => {
  test("offers the picked teams' permissions and the global ones", () => {
    expect(listOfferedPermissionIds(consent, ["one"])).toEqual(new Set(["test.read", "test.global", "test.global_optional"]));
  });

  test("starts with the first team that offers anything, ticking its permissions and the global ones, except those granted deliberately", () => {
    expect(selectInitialPermissionIds(consent)).toEqual({ permissionIds: ["test.global", "test.read"], teamIds: ["one"] });
  });

  test("starts with the global permissions ticked without a team", () => {
    expect(selectInitialPermissionIds({ ...consent, teams: [] })).toEqual({ permissionIds: ["test.global"], teamIds: [] });
  });

  test("keeps the choices made so far when picking another team", () => {
    expect(selectOfferedPermissionIds(consent, ["one"], ["one", "two"], ["test.read"])).toEqual(["test.read"]);
    expect(selectOfferedPermissionIds(consent, ["one"], ["one", "two"], ["test.global_optional"])).toEqual(["test.global_optional"]);
  });
});
