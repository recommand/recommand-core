import { beforeEach, expect, test } from "bun:test";
import { Hono } from "hono";
import type { AuthenticatedUserContext } from "../../lib/auth-middleware";
import { pool, useTestDatabase } from "./harness";

process.env.JWT_SECRET = "team-roles-test-only-signing-key";
const { memberPermission, registerPermission, registerStartingRole, getRolePermissions } = await import("../../lib/permissions");
["documents.read", "documents.send", "documents.delete"].forEach((id) =>
  registerPermission(memberPermission({ delegation: "all", description: id, id: `test.${id}`, name: id, resource: "Documents" })),
);
registerStartingRole({ description: "Looks", id: "test.developer", name: "Developer", permissionIds: ["test.documents.read"] });
registerStartingRole({ description: "Everything", id: "test.administrator", isGivenToCreator: true, name: "Administrator", permissionIds: () => getRolePermissions().map((permission) => permission.id) });

const { default: apiKeys } = await import("../../api/api-keys");
const { default: permissions } = await import("../../api/permissions");
const { default: roles } = await import("../../api/roles");
const { default: teamMembers } = await import("../../api/team-members");
const { hasPermission, listMemberTeamPermissionIds, listOwnerTeamPermissionIds } = await import("../../data/permissions");
const { hasPrincipalPermission } = await import("../../data/principal-permissions");
const { addTeamMember } = await import("../../data/team-members");
const { createTeam } = await import("../../data/teams");
const { createSession } = await import("../../lib/session");

const app = new Hono<AuthenticatedUserContext>();
app.get("/login/:userId", async (c) => {
  await createSession(c, { id: c.req.param("userId"), isAdmin: false }, "password");

  return c.json({ ok: true });
});
app.route("/", apiKeys);
app.route("/", permissions);
app.route("/", roles);
app.route("/", teamMembers);

const everyRolePermission = () => getRolePermissions().map((permission) => permission.id).toSorted();

useTestDatabase();
beforeEach(async () => {
  await pool.query("TRUNCATE users, teams, audit_events CASCADE");
  await pool.query(`INSERT INTO users (id, email, password_hash, is_admin, email_verified) VALUES
    ('owner', 'owner@example.com', 'unused', false, true),
    ('other', 'other@example.com', 'unused', false, true)`);
  await pool.query("INSERT INTO teams (id, name) VALUES ('one', 'One'), ('two', 'Two')");
  await pool.query("INSERT INTO team_members (team_id, user_id) VALUES ('one', 'owner'), ('one', 'other'), ('two', 'owner')");
  await pool.query(`INSERT INTO user_permissions (user_id, team_id, permission_id) VALUES
    ('owner', 'one', 'core.team.manage'), ('owner', 'one', 'core.api_keys.write'), ('owner', 'one', 'core.members.read'),
    ('owner', 'two', 'core.team.manage')`);
});

const cookie = async (userId: string) => {
  const response = await app.request(`/login/${userId}`);

  return { Cookie: response.headers.get("set-cookie")!.split(";")[0]! };
};
const send = async (method: string, path: string, userId: string, body?: unknown, headers?: Record<string, string>) =>
  app.request(path, {
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: { ...(headers ?? await cookie(userId)), "Content-Type": "application/json" },
    method,
  });
const createRole = async (name: string, permissionIds: string[], teamId = "one") => {
  const response = await send("POST", `/auth/teams/${teamId}/roles`, "owner", { name, permissionIds });
  expect(response.status).toBe(200);

  return ((await response.json()) as { role: { id: string } }).role.id;
};
const setRoles = (userId: string, roleIds: string[], actor = "owner") =>
  send("PUT", `/auth/teams/one/members/${userId}/roles`, actor, { roleIds });

test("a member can do what their roles and their direct grants allow together", async () => {
  const reader = await createRole("Looks", ["test.documents.read"]);
  const sender = await createRole("Sends", ["test.documents.read", "test.documents.send"]);
  await pool.query("INSERT INTO user_permissions (user_id, team_id, permission_id) VALUES ('other', 'one', 'test.documents.delete')");

  expect((await setRoles("other", [reader, sender])).status).toBe(200);

  expect((await listMemberTeamPermissionIds("other", "one")).toSorted()).toEqual(["test.documents.delete", "test.documents.read", "test.documents.send"]);
  expect(await hasPermission("other", "one", "test.documents.send")).toBe(true);
  expect(await hasPermission("other", "two", "test.documents.send")).toBe(false);
});

test("taking a role leaves what another role or a direct grant still gives", async () => {
  const reader = await createRole("Looks", ["test.documents.read"]);
  const sender = await createRole("Sends", ["test.documents.read", "test.documents.send"]);
  await setRoles("other", [reader, sender]);

  await setRoles("other", [reader]);

  expect(await listMemberTeamPermissionIds("other", "one")).toEqual(["test.documents.read"]);
});

test("changing a role changes what everyone who holds it can do, and their API keys with them", async () => {
  const sender = await createRole("Sends", ["test.documents.send", "core.api_keys.write"]);
  await setRoles("other", [sender]);
  const created = await send("POST", "/one/api-keys", "other", { expiresInSeconds: 3_600, name: "Key", permissionIds: ["test.documents.send"], type: "basic" });
  const { apiKey } = (await created.json()) as { apiKey: { id: string } };
  const key = { apiKeyId: apiKey.id, ownerIsAdmin: false, ownerUserId: "other", teamId: "one", type: "api_key" as const };
  expect(await hasPrincipalPermission(key, "one", "test.documents.send")).toBe(true);

  const response = await send("PUT", `/auth/teams/one/roles/${sender}`, "owner", { permissionIds: ["core.api_keys.write"] });

  expect(response.status).toBe(200);
  expect(await hasPermission("other", "one", "test.documents.send")).toBe(false);
  expect(await hasPrincipalPermission(key, "one", "test.documents.send")).toBe(false);
  expect(await listOwnerTeamPermissionIds("other", "one")).toEqual(["core.api_keys.write"]);
});

test("a role can't hold Manage team, when made or when changed", async () => {
  const made = await send("POST", "/auth/teams/one/roles", "owner", { name: "Managers", permissionIds: ["core.team.manage"] });
  const role = await createRole("Looks", ["test.documents.read"]);
  const changed = await send("PUT", `/auth/teams/one/roles/${role}`, "owner", { permissionIds: ["core.team.manage"] });

  expect(made.status).toBe(400);
  expect(await made.json()).toMatchObject({ code: "individual_only_permission", success: false });
  expect(changed.status).toBe(400);
  expect((await pool.query("SELECT 1 FROM team_role_permissions WHERE permission_id = 'core.team.manage'")).rowCount).toBe(0);
});

test("Manage team in a role's rows, however it got there, gives nothing", async () => {
  const role = await createRole("Looks", ["test.documents.read"]);
  await setRoles("other", [role]);
  await pool.query("INSERT INTO team_role_permissions (role_id, permission_id) VALUES ($1, 'core.team.manage')", [role]);

  expect(await hasPermission("other", "one", "core.team.manage")).toBe(false);
  expect(await listMemberTeamPermissionIds("other", "one")).toEqual(["test.documents.read"]);
  expect((await send("GET", "/auth/teams/one/roles", "other")).status).toBe(403);
});

test("whoever manages the team sees its members without Read members, also after taking away their own last role", async () => {
  await pool.query("DELETE FROM user_permissions WHERE permission_id = 'core.members.read'");
  const reader = await createRole("Reads members", ["core.members.read"]);
  await setRoles("owner", [reader]);
  expect((await setRoles("owner", [])).status).toBe(200);

  const listed = await send("GET", "/auth/teams/one/members", "owner");

  expect(listed.status).toBe(200);
  const { members } = (await listed.json()) as { members: { roles: unknown[]; userId: string }[] };
  expect(members.map((member) => member.userId).toSorted()).toEqual(["other", "owner"]);
  expect(members.find((member) => member.userId === "owner")?.roles).toEqual([]);
});

test("without Read members or Manage team, the member list is refused and names both", async () => {
  const refused = await send("GET", "/auth/teams/one/members", "other");
  expect(refused.status).toBe(403);
  expect(await refused.json()).toMatchObject({
    code: "insufficient_permission",
    errors: { root: ["This operation needs the core.members.read or core.team.manage permission."] },
  });

  await setRoles("other", [await createRole("Reads members", ["core.members.read"])]);
  expect((await send("GET", "/auth/teams/one/members", "other")).status).toBe(200);
});

test("only a manager lists, makes, changes and deletes roles and sets a member's roles", async () => {
  const role = await createRole("Everything", everyRolePermission());
  await setRoles("other", [role]);

  const responses = await Promise.all([
    send("GET", "/auth/teams/one/roles", "other"),
    send("POST", "/auth/teams/one/roles", "other", { name: "Mine", permissionIds: [] }),
    send("PUT", `/auth/teams/one/roles/${role}`, "other", { name: "Renamed" }),
    send("DELETE", `/auth/teams/one/roles/${role}`, "other"),
    setRoles("other", [], "other"),
  ]);

  expect(responses.map((response) => response.status)).toEqual([403, 403, 403, 403, 403]);
});

test("a role that a member holds can't be deleted, and one nobody holds can", async () => {
  const role = await createRole("Looks", ["test.documents.read"]);
  await pool.query("UPDATE users SET email_verified = false WHERE id = 'other'");
  await setRoles("other", [role]);

  const held = await send("DELETE", `/auth/teams/one/roles/${role}`, "owner");
  await setRoles("other", []);
  const free = await send("DELETE", `/auth/teams/one/roles/${role}`, "owner");

  expect(held.status).toBe(409);
  expect(await held.json()).toMatchObject({ code: "role_in_use", memberIds: ["other"], success: false });
  expect(free.status).toBe(200);
  expect((await pool.query("SELECT 1 FROM team_roles WHERE id = $1", [role])).rowCount).toBe(0);
});

test("a team can delete every role it has", async () => {
  const role = await createRole("Looks", ["test.documents.read"]);

  expect((await send("DELETE", `/auth/teams/one/roles/${role}`, "owner")).status).toBe(200);
  expect(((await (await send("GET", "/auth/teams/one/roles", "owner")).json()) as { roles: unknown[] }).roles).toEqual([]);
  expect(await hasPermission("owner", "one", "core.team.manage")).toBe(true);
});

test("role names are unique within a team, whatever their case, and free in another team", async () => {
  await createRole("Looks", []);

  expect((await send("POST", "/auth/teams/one/roles", "owner", { name: "looks", permissionIds: [] })).status).toBe(409);
  expect((await send("POST", "/auth/teams/two/roles", "owner", { name: "Looks", permissionIds: [] })).status).toBe(200);
});

test("a role of another team isn't found, to change, delete or give", async () => {
  const foreign = await createRole("Theirs", ["test.documents.read"], "two");

  expect((await send("PUT", `/auth/teams/one/roles/${foreign}`, "owner", { name: "Mine" })).status).toBe(404);
  expect((await send("DELETE", `/auth/teams/one/roles/${foreign}`, "owner")).status).toBe(404);
  expect((await setRoles("other", [foreign])).status).toBe(404);
  expect((await pool.query("SELECT 1 FROM team_member_roles")).rowCount).toBe(0);
});

test("an API key only gives roles whose permissions the key holds itself", async () => {
  const sender = await createRole("Sends", ["test.documents.send"]);
  const empty = await createRole("Nothing", []);
  const created = await send("POST", "/one/api-keys", "owner", { expiresInSeconds: 3_600, name: "Key", permissionIds: ["core.team.manage"], type: "basic" });
  const { apiKey } = (await created.json()) as { apiKey: { id: string; secret: string } };
  const headers = { Authorization: `Basic ${btoa(`${apiKey.id}:${apiKey.secret}`)}` };

  expect((await send("PUT", "/auth/teams/one/members/other/roles", "owner", { roleIds: [sender] }, headers)).status).toBe(403);
  expect((await send("PUT", "/auth/teams/one/members/other/roles", "owner", { roleIds: [empty] }, headers)).status).toBe(200);
  expect((await send("POST", "/auth/teams/one/roles", "owner", { name: "More", permissionIds: ["test.documents.send"] }, headers)).status).toBe(403);
});

test("taking every role from the only manager leaves them managing the team", async () => {
  const role = await createRole("Everything", everyRolePermission());
  await setRoles("owner", [role]);

  expect((await setRoles("owner", [])).status).toBe(200);
  expect(await hasPermission("owner", "one", "core.team.manage")).toBe(true);
  expect((await send("GET", "/auth/teams/one/roles", "owner")).status).toBe(200);
});

test("removing a member takes their roles with them, so the role can be deleted", async () => {
  const role = await createRole("Looks", ["test.documents.read"]);
  await setRoles("other", [role]);

  expect((await send("DELETE", "/auth/teams/one/members/other", "owner")).status).toBe(200);
  expect((await send("DELETE", `/auth/teams/one/roles/${role}`, "owner")).status).toBe(200);
});

test("giving and taking roles and changing a role are written to the audit log", async () => {
  const role = await createRole("Looks", ["test.documents.read"]);
  await setRoles("other", [role]);
  await send("PUT", `/auth/teams/one/roles/${role}`, "owner", { permissionIds: [] });
  await setRoles("other", []);
  await send("DELETE", `/auth/teams/one/roles/${role}`, "owner");

  const { rows } = await pool.query("SELECT action, object_type FROM audit_events WHERE subsystem = 'core.roles' ORDER BY occurred_at, id");
  expect(rows).toEqual([
    { action: "create", object_type: "core.role" },
    { action: "grant_access", object_type: "core.member_roles" },
    { action: "update", object_type: "core.role" },
    { action: "revoke_access", object_type: "core.member_roles" },
    { action: "delete", object_type: "core.role" },
  ]);
});

test("an invite with roles gives those roles and nothing directly", async () => {
  const role = await createRole("Looks", ["test.documents.read"]);
  await pool.query("INSERT INTO users (id, email, password_hash, is_admin, email_verified) VALUES ('new', 'new@example.com', 'unused', false, true)");

  const response = await send("POST", "/auth/teams/one/members", "owner", { email: "new@example.com", roleIds: [role] });

  expect(response.status).toBe(200);
  expect(await listMemberTeamPermissionIds("new", "one")).toEqual(["test.documents.read"]);
  expect((await pool.query("SELECT 1 FROM user_permissions WHERE user_id = 'new'")).rowCount).toBe(0);
  const members = (await (await send("GET", "/auth/teams/one/members", "owner")).json()) as { members: { isManager: boolean; roles: { name: string }[]; userId: string }[] };
  expect(members.members.find((member) => member.userId === "new")).toMatchObject({ isManager: false, roles: [{ name: "Looks" }] });
  expect(members.members.find((member) => member.userId === "owner")).toMatchObject({ isManager: true, roles: [] });
});

test("someone invited again gets nothing back from their earlier time in the team", async () => {
  const [looks, sends] = [await createRole("Looks", ["test.documents.read"]), await createRole("Sends", ["test.documents.send"])];
  await pool.query("INSERT INTO users (id, email, password_hash, is_admin, email_verified) VALUES ('new', 'new@example.com', 'unused', false, true)");
  // As a removal left them before it also deleted what the member could do. In the other team they still count
  await pool.query("INSERT INTO team_members (team_id, user_id) VALUES ('two', 'new')");
  await pool.query("INSERT INTO user_permissions (user_id, team_id, permission_id) VALUES ('new', 'one', 'core.team.manage'), ('new', 'two', 'core.team.manage')");
  await pool.query("INSERT INTO team_member_roles (team_id, user_id, role_id) VALUES ('one', 'new', $1)", [sends]);

  expect((await send("POST", "/auth/teams/one/members", "owner", { email: "new@example.com", roleIds: [looks] })).status).toBe(200);

  expect(await listMemberTeamPermissionIds("new", "one")).toEqual(["test.documents.read"]);
  expect(await listMemberTeamPermissionIds("new", "two")).toEqual(["core.team.manage"]);
});

test("inviting someone who is already a member leaves what they can do as it is", async () => {
  const before = await listMemberTeamPermissionIds("owner", "one");
  const role = await createRole("Looks", ["test.documents.read"]);

  expect((await send("POST", "/auth/teams/one/members", "owner", { email: "owner@example.com", roleIds: [role] })).status).toBe(400);
  await expect(addTeamMember("one", "owner", { roleIds: [role] })).rejects.toThrow();

  expect(await listMemberTeamPermissionIds("owner", "one")).toEqual(before);
});

test("taking a permission that only a role gives is refused with the role's name", async () => {
  await setRoles("other", [await createRole("Looks", ["test.documents.read"])]);
  const revoke = async (permissionId: string) => {
    const response = await send("DELETE", `/auth/teams/one/members/other/permissions/${permissionId}`, "owner");

    return { status: response.status, text: await response.text() };
  };

  const refused = await revoke("test.documents.read");
  expect(refused.status).toBe(404);
  expect(refused.text).toContain("through a role: Looks");
  expect((await revoke("test.documents.send")).text).toContain("Permission not found");
  expect(await hasPermission("other", "one", "test.documents.read")).toBe(true);
});

test("an invite with a role of another team adds nobody", async () => {
  const foreign = await createRole("Theirs", [], "two");
  await pool.query("INSERT INTO users (id, email, password_hash, is_admin, email_verified) VALUES ('new', 'new@example.com', 'unused', false, true)");

  const response = await send("POST", "/auth/teams/one/members", "owner", { email: "new@example.com", roleIds: [foreign] });

  expect(response.status).toBe(400);
  expect((await pool.query("SELECT 1 FROM team_members WHERE user_id = 'new'")).rowCount).toBe(0);
});

test("an invite without roles gives what every member got before roles existed", async () => {
  await pool.query("INSERT INTO users (id, email, password_hash, is_admin, email_verified) VALUES ('new', 'new@example.com', 'unused', false, true)");

  expect((await send("POST", "/auth/teams/one/members", "owner", { email: "new@example.com" })).status).toBe(200);
  expect((await listMemberTeamPermissionIds("new", "one")).toSorted()).toEqual(everyRolePermission());
});

test("a new team starts with the starting roles, and its creator with the creator's role and Manage team", async () => {
  const team = await createTeam("owner", { name: "Fresh" });

  const { rows } = await pool.query("SELECT name FROM team_roles WHERE team_id = $1 ORDER BY name", [team.id]);
  expect(rows.map((row) => row.name)).toEqual(["Administrator", "Developer"]);
  const direct = await pool.query("SELECT permission_id FROM user_permissions WHERE team_id = $1", [team.id]);
  expect(direct.rows).toEqual([{ permission_id: "core.team.manage" }]);
  expect((await listMemberTeamPermissionIds("owner", team.id)).toSorted()).toEqual([...everyRolePermission(), "core.team.manage"].toSorted());
});

test("a new team's roles are written in the language of its creator, or the one given for the team", async () => {
  await pool.query("UPDATE users SET language = 'fr' WHERE id = 'owner'");
  const names = async (teamId: string) =>
    (await pool.query("SELECT name FROM team_roles WHERE team_id = $1 ORDER BY name", [teamId])).rows.map((row) => row.name);

  expect(await names((await createTeam("owner", { name: "Fresh" })).id)).toContain("Développeur");
  expect(await names((await createTeam("owner", { language: "de", name: "Fresh" })).id)).toContain("Entwickler");
});

test("deleting a role and giving it to a member at once never leaves the member with a role that is gone", async () => {
  const role = await createRole("Looks", ["test.documents.read"]);

  const [deleted, given] = await Promise.all([send("DELETE", `/auth/teams/one/roles/${role}`, "owner"), setRoles("other", [role])]);

  expect([deleted.status, given.status].toSorted()).toEqual(deleted.ok ? [200, 404] : [200, 409]);
  const exists = (await pool.query("SELECT 1 FROM team_roles WHERE id = $1", [role])).rowCount;
  expect((await pool.query("SELECT 1 FROM team_member_roles WHERE role_id = $1", [role])).rowCount).toBe(exists);
});

test("more simultaneous role changes than the database has connections all finish", async () => {
  const members = Array.from({ length: 20 }, (_, index) => `member-${index}`);
  await pool.query("INSERT INTO users (id, email, password_hash, is_admin, email_verified) SELECT id, id || '@example.com', 'unused', false, true FROM unnest($1::text[]) AS id", [members]);
  await pool.query("INSERT INTO team_members (team_id, user_id) SELECT 'one', unnest($1::text[])", [members]);
  const roleIds = await Promise.all(members.map((name) => createRole(name, ["test.documents.read"])));
  const headers = await cookie("owner");

  const given = await Promise.all(
    members.map((userId, index) => send("PUT", `/auth/teams/one/members/${userId}/roles`, "owner", { roleIds: [roleIds[index]] }, headers)),
  );
  const changed = await Promise.all(
    roleIds.map((roleId) => send("PUT", `/auth/teams/one/roles/${roleId}`, "owner", { permissionIds: ["test.documents.send"] }, headers)),
  );

  expect([...given, ...changed].map((response) => response.status)).toEqual(Array.from({ length: 40 }, () => 200));
  expect(await listMemberTeamPermissionIds("member-19", "one")).toEqual(["test.documents.send"]);
}, 15_000);

test("roles are listed by name, whatever their case and the order they were made in", async () => {
  const roles = [await createRole("sales", []), await createRole("Warehouse", []), await createRole("Accounting", [])];
  await setRoles("other", roles);
  const headers = await cookie("owner");
  const list = async (path: string) => (await send("GET", path, "owner", undefined, headers)).json();

  const expected = ["Accounting", "sales", "Warehouse"];
  const names = (listed: { name: string }[]) => listed.map((role) => role.name);
  expect(names(((await list("/auth/teams/one/roles")) as { roles: { name: string }[] }).roles)).toEqual(expected);
  const { members } = (await list("/auth/teams/one/members")) as { members: { roles: { name: string }[]; userId: string }[] };
  expect(names(members.find((member) => member.userId === "other")!.roles)).toEqual(expected);
});
