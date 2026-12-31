import { beforeEach, describe, expect, test } from "bun:test";
import type { PermissionGrant } from "../../lib/permissions";
import { pool, useTestDatabase } from "./harness";

// Resetting a password goes through `api/auth`, which needs a signing key for sessions
process.env.JWT_SECRET = "oauth-grants-test-only-signing-key";
const { registerPermission, registerResourceScopeType } = await import("../../lib/permissions");
const { hasPrincipalGlobalPermission, hasPrincipalPermission, listPrincipalTeamPermissionIds, removeResourceFromResourceScopes } = await import(
  "../../data/principal-permissions"
);
const { createGrant, deleteGrant, findGrant, listGrantGlobalPermissionIds, listGrantPermissionGrants } = await import("../../data/oauth-grants");
const { findClient } = await import("../../data/oauth-clients");
const { addTeamMember, removeTeamMember } = await import("../../data/team-members");
const { deleteTeam } = await import("../../data/teams");
const { default: auth } = await import("../../api/auth");

registerPermission({ delegation: "all", id: "test.read", name: "Read", prerequisiteActorPermissionIds: [] });
registerPermission({ delegation: "all", id: "test.write", name: "Write", prerequisiteActorPermissionIds: [] });
registerPermission({ delegation: "opt_in", id: "test.optional", name: "Optional", prerequisiteActorPermissionIds: [] });
registerPermission({ id: "test.undelegated", name: "Undelegated", prerequisiteActorPermissionIds: [] });
registerPermission({ delegation: "all", id: "test.global", name: "Global", prerequisiteActorPermissionIds: [], scope: "global" });
registerPermission({ delegation: "never", id: "test.global_own", name: "Global own", prerequisiteActorPermissionIds: [], scope: "global" });
// About the team's things, which a consent can limit it to; every team has the same two
registerPermission({ delegation: "all", id: "test.things", name: "Things", prerequisiteActorPermissionIds: [], resourceScopeType: "test.thing" });
registerResourceScopeType({
  id: "test.thing",
  listResources: async () => [
    { id: "thing_a", name: "A" },
    { id: "thing_b", name: "B" },
  ],
  name: "Things",
  readPermissionId: "test.things",
});

useTestDatabase();
beforeEach(async () => {
  await pool.query("TRUNCATE users, teams, oauth_clients, principal_permissions, principal_global_permissions CASCADE");
  await pool.query(`INSERT INTO users (id, email, password_hash, is_admin) VALUES
    ('member', 'member@example.com', 'unused', false),
    ('admin', 'admin@example.com', 'unused', true)`);
  await pool.query("INSERT INTO teams (id, name) VALUES ('one', 'One'), ('two', 'Two'), ('three', 'Three')");
  await pool.query(`INSERT INTO team_members (team_id, user_id) VALUES
    ('one', 'member'), ('two', 'member'), ('one', 'admin')`);
  await pool.query(`INSERT INTO user_permissions (user_id, team_id, permission_id) VALUES
    ('member', 'one', 'test.read'), ('member', 'one', 'test.write'), ('member', 'two', 'test.read'),
    ('admin', 'one', 'test.read')`);
  await pool.query("INSERT INTO user_global_permissions (user_id, permission_id) VALUES ('admin', 'test.global')");
  await pool.query(`INSERT INTO oauth_clients (id, kind, allowed_permissions, grant_types, redirect_uris, token_endpoint_auth_method) VALUES
    ('dcr_any', 'dynamic', NULL, '{authorization_code}', '{https://app.example.com/callback}', 'none'),
    ('dcr_read', 'dynamic', '{test.read}', '{authorization_code}', '{https://app.example.com/callback}', 'none'),
    ('first_party_cli', 'first_party', '{test.global}', '{authorization_code,refresh_token}', '{http://127.0.0.1/callback}', 'none')`);
});

const grantFor = async (userId: string, teamIds: string[], permissionIds: string[], clientId = "dcr_any") => {
  const client = (await findClient(clientId))!;

  return createGrant({ client, permissionIds, teamIds, userId });
};
// The permissions per team, whatever each reaches
const idsByTeam = (permissionGrantsByTeam: Map<string, { permissionId: string }[]>) =>
  new Map([...permissionGrantsByTeam].map(([teamId, permissionGrants]) => [teamId, permissionGrants.map(({ permissionId }) => permissionId)]));
const can = (grantId: string, userId: string, teamId: string, permissionId: string) =>
  hasPrincipalPermission({ grantId, type: "oauth_grant", userId }, teamId, permissionId);

describe("creating a grant", () => {
  test("grants the requested permissions the user holds in each picked team", async () => {
    const { grant, permissionGrantsByTeam } = await grantFor("member", ["one", "two"], ["test.read", "test.write"]);
    const expected = new Map([
      ["one", ["test.read", "test.write"]],
      ["two", ["test.read"]],
    ]);
    expect(idsByTeam(permissionGrantsByTeam)).toEqual(expected);
    expect(idsByTeam(await listGrantPermissionGrants(grant.id))).toEqual(expected);
  });

  test("grants an opt-in permission like any other, once the user chose it", async () => {
    await pool.query("INSERT INTO user_permissions (user_id, team_id, permission_id) VALUES ('member', 'two', 'test.optional')");
    const { grant, permissionGrantsByTeam } = await grantFor("member", ["two"], ["test.optional"]);
    expect(idsByTeam(permissionGrantsByTeam)).toEqual(new Map([["two", ["test.optional"]]]));
    expect(idsByTeam(await listGrantPermissionGrants(grant.id))).toEqual(new Map([["two", ["test.optional"]]]));
  });

  test("refuses a team the user can't grant anything in", async () => {
    await expect(grantFor("member", ["one", "three"], ["test.read"])).rejects.toThrow("Nothing can be granted in these teams: three");
  });

  test("refuses undelegated and unknown permissions, and ones the client may not get", async () => {
    await pool.query("INSERT INTO user_permissions (user_id, team_id, permission_id) VALUES ('member', 'one', 'test.undelegated')");
    await expect(grantFor("member", ["one"], ["test.global_own"])).rejects.toThrow("can't be granted");
    await expect(grantFor("member", ["one"], ["test.undelegated"])).rejects.toThrow("can't be granted");
    await expect(grantFor("member", ["one"], ["test.unknown"])).rejects.toThrow("can't be granted");
    await expect(grantFor("member", ["one"], ["test.read", "test.write"], "dcr_read")).rejects.toThrow("test.write");
    await pool.query("UPDATE oauth_clients SET allowed_permissions = '{test.read}' WHERE id = 'first_party_cli'");
    await expect(grantFor("member", ["one"], ["test.read", "test.write"], "first_party_cli")).rejects.toThrow("test.write");
  });

  test("gives an admin only what they hold as a member", async () => {
    await expect(grantFor("admin", ["two"], ["test.read"])).rejects.toThrow("Nothing can be granted");
    const { permissionGrantsByTeam } = await grantFor("admin", ["one"], ["test.read", "test.write"]);
    expect(idsByTeam(permissionGrantsByTeam)).toEqual(new Map([["one", ["test.read"]]]));
  });

  test("grants global permissions to a first-party client without needing a team", async () => {
    await expect(grantFor("member", [], ["test.global"], "first_party_cli")).rejects.toThrow("Nothing can be granted");
    const { grant, globalPermissionIds, permissionGrantsByTeam } = await grantFor("admin", [], ["test.global"], "first_party_cli");
    expect(globalPermissionIds).toEqual(["test.global"]);
    expect(idsByTeam(permissionGrantsByTeam)).toEqual(new Map());
    expect(await listGrantGlobalPermissionIds(grant.id)).toEqual(["test.global"]);
    expect(await hasPrincipalGlobalPermission({ grantId: grant.id, type: "oauth_grant", userId: "admin" }, "test.global")).toBe(true);

    expect(await deleteGrant(grant.id)).toBe(true);
    expect(await listGrantGlobalPermissionIds(grant.id)).toEqual([]);
  });
});

describe("using a grant", () => {
  test("allows only granted permissions in granted teams", async () => {
    const { grant } = await grantFor("member", ["one"], ["test.read"]);
    expect(await can(grant.id, "member", "one", "test.read")).toBe(true);
    expect(await can(grant.id, "member", "one", "test.write")).toBe(false);
    expect(await can(grant.id, "member", "two", "test.read")).toBe(false);
  });

  test("follows the user's current permissions and membership", async () => {
    const { grant } = await grantFor("member", ["one", "two"], ["test.read", "test.write"]);
    await pool.query("DELETE FROM user_permissions WHERE user_id = 'member' AND team_id = 'one' AND permission_id = 'test.write'");
    await pool.query("DELETE FROM team_members WHERE user_id = 'member' AND team_id = 'two'");
    expect(await can(grant.id, "member", "one", "test.read")).toBe(true);
    expect(await can(grant.id, "member", "one", "test.write")).toBe(false);
    expect(await can(grant.id, "member", "two", "test.read")).toBe(false);
  });

  test("never lets an admin's grant through the admin bypass", async () => {
    const { grant } = await grantFor("admin", ["one"], ["test.read"]);
    await pool.query("DELETE FROM user_permissions WHERE user_id = 'admin'");
    expect(await can(grant.id, "admin", "one", "test.read")).toBe(false);
    expect(await can(grant.id, "admin", "two", "test.read")).toBe(false);
  });

  test("stops working once deleted", async () => {
    const { grant } = await grantFor("member", ["one"], ["test.read"]);
    await deleteGrant(grant.id);
    expect(await can(grant.id, "member", "one", "test.read")).toBe(false);
  });

  test("never lets an admin's grant hold a global permission through the admin bypass", async () => {
    await pool.query("DELETE FROM user_global_permissions WHERE user_id = 'admin'");
    await expect(grantFor("admin", [], ["test.global"], "first_party_cli")).rejects.toThrow("Nothing can be granted");

    await pool.query("INSERT INTO user_global_permissions (user_id, permission_id) VALUES ('admin', 'test.global')");
    const { grant } = await grantFor("admin", [], ["test.global"], "first_party_cli");
    const canGlobally = () => hasPrincipalGlobalPermission({ grantId: grant.id, type: "oauth_grant", userId: "admin" }, "test.global");
    expect(await canGlobally()).toBe(true);

    await pool.query("DELETE FROM user_global_permissions WHERE user_id = 'admin'");
    expect(await canGlobally()).toBe(false);
    expect((await pool.query("SELECT is_admin FROM users WHERE id = 'admin'")).rows).toEqual([{ is_admin: true }]);
  });

  test("gives any client a global permission, unless it's kept to the user's own credentials", async () => {
    await pool.query("INSERT INTO user_global_permissions (user_id, permission_id) VALUES ('admin', 'test.global_own')");
    const { grant, globalPermissionIds } = await grantFor("admin", ["one"], ["test.read", "test.global"]);
    expect(globalPermissionIds).toEqual(["test.global"]);
    const canGlobally = (permissionId: string) =>
      hasPrincipalGlobalPermission({ grantId: grant.id, type: "oauth_grant", userId: "admin" }, permissionId);
    expect(await canGlobally("test.global")).toBe(true);
    expect(await canGlobally("test.global_own")).toBe(false);
    await expect(grantFor("admin", ["one"], ["test.read", "test.global_own"])).rejects.toThrow("test.global_own");
  });

  test("loses a global permission its client no longer allows, or one only a first-party client can have once it isn't", async () => {
    await pool.query("INSERT INTO user_global_permissions (user_id, permission_id) VALUES ('admin', 'test.global_own')");
    await pool.query("UPDATE oauth_clients SET allowed_permissions = '{test.global_own}' WHERE id = 'first_party_cli'");
    const { grant } = await grantFor("admin", [], ["test.global_own"], "first_party_cli");
    const canGlobally = () => hasPrincipalGlobalPermission({ grantId: grant.id, type: "oauth_grant", userId: "admin" }, "test.global_own");

    await pool.query("UPDATE oauth_clients SET allowed_permissions = '{}' WHERE id = 'first_party_cli'");
    expect(await canGlobally()).toBe(false);
    expect(await listGrantGlobalPermissionIds(grant.id)).toEqual([]);

    await pool.query("UPDATE oauth_clients SET allowed_permissions = '{test.global_own}', kind = 'dynamic' WHERE id = 'first_party_cli'");
    expect(await canGlobally()).toBe(false);
    expect(await listGrantGlobalPermissionIds(grant.id)).toEqual([]);

    await pool.query("UPDATE oauth_clients SET kind = 'first_party' WHERE id = 'first_party_cli'");
    expect(await canGlobally()).toBe(true);
  });

  test("loses a team permission its first-party client no longer allows, and keeps each one while it allows any", async () => {
    await pool.query("UPDATE oauth_clients SET allowed_permissions = '{test.read,test.write}' WHERE id = 'first_party_cli'");
    const { grant } = await grantFor("member", ["one"], ["test.read", "test.write"], "first_party_cli");

    await pool.query("UPDATE oauth_clients SET allowed_permissions = '{test.read}' WHERE id = 'first_party_cli'");
    expect(await can(grant.id, "member", "one", "test.write")).toBe(false);
    expect(await can(grant.id, "member", "one", "test.read")).toBe(true);
    expect(idsByTeam(await listGrantPermissionGrants(grant.id))).toEqual(new Map([["one", ["test.read"]]]));

    await pool.query("UPDATE oauth_clients SET allowed_permissions = NULL WHERE id = 'first_party_cli'");
    expect(await can(grant.id, "member", "one", "test.write")).toBe(true);
    expect(idsByTeam(await listGrantPermissionGrants(grant.id))).toEqual(new Map([["one", ["test.read", "test.write"]]]));
  });
});

test("deleting a grant deletes its permissions", async () => {
  const { grant } = await grantFor("member", ["one"], ["test.read"]);
  expect(await deleteGrant(grant.id)).toBe(true);
  expect(await deleteGrant(grant.id)).toBe(false);
  expect(await findGrant(grant.id)).toBeNull();
  expect(idsByTeam(await listGrantPermissionGrants(grant.id))).toEqual(new Map());
});

describe("leaving or deleting a team", () => {
  test("removes the team from the leaving user's grants for good", async () => {
    const { grant } = await grantFor("member", ["one", "two"], ["test.read"]);
    await removeTeamMember("two", "member");
    await addTeamMember("two", "member");
    await pool.query("INSERT INTO user_permissions (user_id, team_id, permission_id) VALUES ('member', 'two', 'test.read')");
    expect(idsByTeam(await listGrantPermissionGrants(grant.id))).toEqual(new Map([["one", ["test.read"]]]));
  });

  test("leaves other members' grants for the team alone", async () => {
    const { grant } = await grantFor("admin", ["one"], ["test.read"]);
    await removeTeamMember("one", "member");
    expect(idsByTeam(await listGrantPermissionGrants(grant.id))).toEqual(new Map([["one", ["test.read"]]]));
  });

  test("deletes a grant once its last team is gone", async () => {
    const { grant: left } = await grantFor("member", ["two"], ["test.read"], "dcr_read");
    const { grant: deleted } = await grantFor("admin", ["one"], ["test.read"]);
    const { grant: both } = await grantFor("member", ["one", "two"], ["test.read"]);
    await removeTeamMember("two", "member");
    await deleteTeam("one");
    expect(await findGrant(left.id)).toBeNull();
    expect(await findGrant(deleted.id)).toBeNull();
    expect(await findGrant(both.id)).toBeNull();
  });

  test("keeps a grant that still has a team", async () => {
    const { grant } = await grantFor("member", ["one", "two"], ["test.read"]);
    await deleteTeam("one");
    expect(await findGrant(grant.id)).not.toBeNull();
    expect(idsByTeam(await listGrantPermissionGrants(grant.id))).toEqual(new Map([["two", ["test.read"]]]));
  });
});

describe("a grant limited to some of a team's resources", () => {
  const thing = (id: string) => ({ id, type: "test.thing" });
  const limitedGrant = async (resourceIds: string[], teamIds = ["one"]) => {
    await pool.query(`INSERT INTO user_permissions (user_id, team_id, permission_id) VALUES ('member', 'one', 'test.things'), ('member', 'two', 'test.things')`);
    const client = (await findClient("dcr_any"))!;

    return createGrant({
      client,
      permissionIds: ["test.read", "test.things"],
      resourceScopes: [{ resourceIds, resourceType: "test.thing", teamId: "one" }],
      teamIds,
      userId: "member",
    });
  };

  test("limits the permissions about those resources, in that team only", async () => {
    const { grant, permissionGrantsByTeam } = await limitedGrant(["thing_a"], ["one", "two"]);
    const expected = new Map<string, PermissionGrant[]>([
      [
        "one",
        [
          { permissionId: "test.read", resourceScope: { access: "all" } },
          { permissionId: "test.things", resourceScope: { resourceIds: ["thing_a"], resourceType: "test.thing", access: "selected" } },
        ],
      ],
      [
        "two",
        [
          { permissionId: "test.read", resourceScope: { access: "all" } },
          { permissionId: "test.things", resourceScope: { access: "all" } },
        ],
      ],
    ]);
    expect(permissionGrantsByTeam).toEqual(expected);
    const stored = await listGrantPermissionGrants(grant.id);
    expect(new Map([...stored].map(([teamId, grants]) => [teamId, grants.toSorted((a, b) => a.permissionId.localeCompare(b.permissionId))]))).toEqual(
      expected
    );
  });

  test("reaches the resources it was limited to, and nothing that names no resource", async () => {
    const { grant } = await limitedGrant(["thing_a"], ["one", "two"]);
    const principal = { grantId: grant.id, type: "oauth_grant" as const, userId: "member" };
    expect(await hasPrincipalPermission(principal, "one", "test.things", thing("thing_a"))).toBe(true);
    expect(await hasPrincipalPermission(principal, "one", "test.things", thing("thing_b"))).toBe(false);
    expect(await hasPrincipalPermission(principal, "one", "test.things")).toBe(false);
    expect(await hasPrincipalPermission(principal, "one", "test.read")).toBe(true);
    expect(await hasPrincipalPermission(principal, "two", "test.things", thing("thing_b"))).toBe(true);
    expect(await hasPrincipalPermission(principal, "two", "test.things")).toBe(true);
    // Only what it holds for the whole team
    expect(await listPrincipalTeamPermissionIds(principal, "one")).toEqual(["test.read"]);
  });

  test("ends with the user's own permission, as any other", async () => {
    const { grant } = await limitedGrant(["thing_a"]);
    await pool.query("DELETE FROM user_permissions WHERE user_id = 'member' AND team_id = 'one' AND permission_id = 'test.things'");
    expect(await hasPrincipalPermission({ grantId: grant.id, type: "oauth_grant", userId: "member" }, "one", "test.things", thing("thing_a"))).toBe(false);
  });

  test("reaches nothing once its resources are gone, rather than the whole team", async () => {
    const { grant } = await limitedGrant(["thing_a"]);
    await removeResourceFromResourceScopes(thing("thing_a"));
    const principal = { grantId: grant.id, type: "oauth_grant" as const, userId: "member" };
    expect(await hasPrincipalPermission(principal, "one", "test.things", thing("thing_a"))).toBe(false);
    expect(await hasPrincipalPermission(principal, "one", "test.things")).toBe(false);
    expect((await listGrantPermissionGrants(grant.id)).get("one")).toContainEqual({
      permissionId: "test.things",
      resourceScope: { resourceIds: [], resourceType: "test.thing", access: "selected" },
    });
  });

  test("refuses what the team doesn't have, what nothing granted is about, and a team that wasn't picked", async () => {
    await expect(limitedGrant(["thing_a", "thing_unknown"])).rejects.toThrow("doesn't have every one");
    await pool.query("DELETE FROM user_permissions WHERE permission_id = 'test.things'");
    await expect(limitedGrant([])).rejects.toThrow("at least one");
    const client = (await findClient("dcr_any"))!;
    const scoped = (teamId: string, permissionIds: string[]) =>
      createGrant({
        client,
        permissionIds,
        resourceScopes: [{ resourceIds: ["thing_a"], resourceType: "test.thing", teamId }],
        teamIds: ["one"],
        userId: "member",
      });
    await expect(scoped("one", ["test.read"])).rejects.toThrow("Nothing granted can be limited");
    await expect(scoped("two", ["test.read", "test.things"])).rejects.toThrow("Nothing granted can be limited");
    expect(Number((await pool.query("SELECT count(*) FROM oauth_grants")).rows[0].count)).toBe(0);
  });

  test("is deleted with its resources", async () => {
    const { grant } = await limitedGrant(["thing_a", "thing_b"]);
    expect(Number((await pool.query("SELECT count(*) FROM principal_permission_resource_scopes")).rows[0].count)).toBe(2);
    expect(await deleteGrant(grant.id)).toBe(true);
    expect(Number((await pool.query("SELECT count(*) FROM principal_permission_resource_scopes")).rows[0].count)).toBe(0);
  });
});

test("resetting the password ends every app's access, and only the user's", async () => {
  const { grant: own } = await grantFor("member", ["one"], ["test.read"]);
  const { grant: kept } = await grantFor("admin", ["one"], ["test.read"]);
  await pool.query("UPDATE users SET reset_token = 'reset', reset_token_expires = now() + interval '1 hour' WHERE id = 'member'");
  const response = await auth.request("/auth/reset-password", {
    body: JSON.stringify({ password: "a new password", token: "reset" }),
    headers: { "Content-Type": "application/json" },
    method: "POST",
  });
  expect(response.status).toBe(200);
  expect(await findGrant(own.id)).toBeNull();
  expect(await findGrant(kept.id)).not.toBeNull();
});
