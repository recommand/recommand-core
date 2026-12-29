import { expect, test } from "bun:test";
import { getRolePermissions, getStartingRoles, memberPermission, registerPermission, registerStartingRole } from "../lib/permissions";

const permissionIdsOf = (id: string) => getStartingRoles().find((role) => role.id === id)!.permissionIds;
const register = (id: string) => registerPermission(memberPermission({ delegation: "never", description: id, id, name: id, resource: "Starting role test" }));

test("a starting role can hold permissions registered after it, whichever package loads first", () => {
  const isOurs = (id: string) => id.startsWith("starting_role_test.");
  registerStartingRole({ description: "", id: "starting_role_test.late", name: "Late", permissionIds: () => getRolePermissions().map((permission) => permission.id).filter(isOurs) });
  registerStartingRole({ description: "", id: "starting_role_test.late_list", name: "Late list", permissionIds: ["starting_role_test.late"] });
  expect(permissionIdsOf("starting_role_test.late")).toEqual([]);
  expect(permissionIdsOf("starting_role_test.late_list")).toEqual([]);

  register("starting_role_test.late");

  expect(permissionIdsOf("starting_role_test.late")).toEqual(["starting_role_test.late"]);
  expect(permissionIdsOf("starting_role_test.late_list")).toEqual(["starting_role_test.late"]);
});

test("a starting role never holds what a role can't hold", () => {
  registerStartingRole({ description: "", id: "starting_role_test.greedy", name: "Greedy", permissionIds: ["core.api_keys.read", "core.team.manage", "core.admin", "not.registered"] });

  expect(permissionIdsOf("starting_role_test.greedy")).toEqual(["core.api_keys.read"]);
});
