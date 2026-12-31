import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";
import type { Context } from "hono";
import { Hono } from "hono";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import bcrypt from "bcrypt";
import type { AuthenticatedUserContext } from "../../lib/auth-middleware";
import { CLIENT_ASSERTION_KEY_NAME } from "../../lib/oauth/client-assertion-key";
import { holdRequest } from "../hold-request";

const databaseUrl = process.env.CORE_TEST_DATABASE_URL;
if (!databaseUrl) {
  throw new Error("CORE_TEST_DATABASE_URL is required");
}

const url = new URL(databaseUrl);
if (!["localhost", "127.0.0.1"].includes(url.hostname) || !url.pathname.endsWith("_test")) {
  throw new Error("Use a disposable localhost database ending in _test");
}

process.env.DATABASE_URL = databaseUrl;
process.env.JWT_SECRET = "api-key-grants-test-only-signing-key";
process.env.BASE_URL ??= "https://recommand.example.com";
const pool = new Pool({ connectionString: databaseUrl });
const { db } = await import("@recommand/db");
const { default: apiKeys } = await import("../../api/api-keys");
const { default: core } = await import("../../index");
const { default: permissions } = await import("../../api/permissions");
const { createSession } = await import("../../lib/session");
const { sign } = await import("../../lib/jwt");
const { requireAdmin, requireTeamAccess } = await import("../../lib/auth-middleware");
const { requireGlobalPermission, requirePermission } = await import("../../lib/permissions/permission-middleware");
const { registerPermission, registerResourceScopeType } = await import("../../lib/permissions");
const { deleteExpiredApiKeyPermissions, getApiKeyPermissionIds, setApiKeyPermissions } = await import("../../data/api-keys");
const { hasPrincipalPermission, hasStoredPrincipalPermission, removeResourceFromResourceScopes } = await import("../../data/principal-permissions");
const { addTeamMember, removeTeamMember } = await import("../../data/team-members");
const { createTeam, deleteTeam } = await import("../../data/teams");

const CORE_MEMBER_PERMISSIONS = [
  "core.api_keys.delete",
  "core.api_keys.read",
  "core.api_keys.write",
  "core.members.read",
  "core.rules.delete",
  "core.rules.read",
  "core.rules.write",
];
const migration = fileURLToPath(new URL("../../db/drizzle/20261210130000_bitter_the_anarchist.sql", import.meta.url));
const globalMigration = fileURLToPath(new URL("../../db/drizzle/20261211113724_principal_global_permissions.sql", import.meta.url));
const adminMigration = fileURLToPath(new URL("../../db/drizzle/20261211142735_grant_core_admin_to_admin_keys.sql", import.meta.url));
const app = new Hono<AuthenticatedUserContext>();
app.get("/login/:userId", async (c) => {
  await createSession(c, { id: c.req.param("userId"), isAdmin: false }, "password");

  return c.json({ ok: true });
});
app.get("/:teamId/read", requireTeamAccess(), requirePermission("test.read"), (c) => c.json({ ok: true }));
app.get("/team", requireTeamAccess(), (c) => c.json({ team: c.get("team")?.id ?? null }));
// The three ways a route deals with a permission held for some resources only: it names the
// resource it acts on, it narrows to the resources in reach itself, or it knows of neither
const thingNotFound = (c: Context) => c.json({ errors: { root: ["Thing not found"] }, success: false }, 404);
app.get(
  "/:teamId/things/:thingId",
  requireTeamAccess(),
  requirePermission("test.scoped", { notFound: thingNotFound, resource: (c) => ({ id: c.req.param("thingId")!, type: "test.thing" }) }),
  (c) => (["thing_a", "thing_b"].includes(c.req.param("thingId")) ? c.json({ ok: true }) : thingNotFound(c))
);
app.get("/:teamId/things", requireTeamAccess(), requirePermission("test.scoped", { resource: "filtered" }), (c) =>
  c.json({ resourceScope: c.get("resourceScope") })
);
app.get("/:teamId/all-things", requireTeamAccess(), requirePermission("test.scoped"), (c) => c.json({ ok: true }));
// Either permission will do, and only the first can be limited to some resources
app.get(
  "/:teamId/either/:thingId",
  requireTeamAccess(),
  requirePermission(["test.scoped", "test.read"], { notFound: thingNotFound, resource: (c) => ({ id: c.req.param("thingId")!, type: "test.thing" }) }),
  (c) => c.json({ resourceScope: c.get("resourceScope") })
);
app.get("/:teamId/either", requireTeamAccess(), requirePermission(["test.scoped", "test.read"], { resource: "filtered" }), (c) =>
  c.json({ resourceScope: c.get("resourceScope") })
);
app.get("/:teamId/either-all", requireTeamAccess(), requirePermission(["test.scoped", "test.read"]), (c) => c.json({ ok: true }));
app.get("/:teamId/manage", requireTeamAccess(), requirePermission("core.team.manage"), (c) => c.json({ ok: true }));
app.get("/admin", requireAdmin(), (c) => c.json({ ok: true }));
app.get("/global", requireGlobalPermission("test.global"), (c) => c.json({ ok: true }));
app.route("/", apiKeys);
app.route("/", permissions);

const seed = async () => {
  await pool.query(`INSERT INTO users (id, email, password_hash, is_admin) VALUES
    ('owner', 'owner@example.com', 'unused', false),
    ('other', 'other@example.com', 'unused', false),
    ('admin', 'admin@example.com', 'unused', true)`);
  await pool.query("INSERT INTO teams (id, name) VALUES ('one', 'One'), ('two', 'Two')");
  await pool.query(`INSERT INTO team_members (team_id, user_id) VALUES
    ('one', 'owner'), ('two', 'owner'), ('one', 'other')`);
  await pool.query(`INSERT INTO user_permissions (user_id, team_id, permission_id) VALUES
    ('owner', 'one', 'core.team.manage'), ('owner', 'one', 'test.read'),
    ('owner', 'one', 'test.write'), ('owner', 'two', 'test.other')`);
  await pool.query(`INSERT INTO user_permissions (user_id, team_id, permission_id)
    SELECT members.user_id, members.team_id, permissions.id FROM team_members AS members
    CROSS JOIN (VALUES ('core.api_keys.delete'), ('core.api_keys.read'), ('core.api_keys.write')) AS permissions(id)`);
};
const cookie = async (userId = "owner") => {
  const response = await app.request(`/login/${userId}`);

  return { Cookie: response.headers.get("set-cookie")!.split(";")[0]! };
};
const create = async (type: "basic" | "jwt", permissionIds?: string[], headers?: Record<string, string>, teamId = "one") => {
  const response = await app.request(`/${teamId}/api-keys`, {
    body: JSON.stringify({ expiresInSeconds: 3_600, name: "Test key", permissionIds, type }),
    headers: { ...(headers ?? await cookie()), "Content-Type": "application/json" },
    method: "POST",
  });

  return { body: await response.json() as any, response };
};
const credentials = (key: any): Record<string, string> => key.type === "basic"
  ? { Authorization: `Basic ${btoa(`${key.id}:${key.secret}`)}` }
  : { Authorization: `Bearer ${key.jwt}` };
const update = async (keyId: string, permissionIds: string[], headers?: Record<string, string>, teamId = "one") => app.request(`/${teamId}/api-keys/${keyId}/permissions`, {
  body: JSON.stringify({ permissionIds }),
  headers: { ...(headers ?? await cookie()), "Content-Type": "application/json" },
  method: "PUT",
});
const read = async (headers: Record<string, string>, teamId = "one") => (await app.request(`/${teamId}/read`, { headers })).status;
const readGlobal = async (headers: Record<string, string>) => (await app.request("/global", { headers })).status;
const readAdmin = async (headers: Record<string, string>) => (await app.request("/admin", { headers })).status;

beforeAll(async () => {
  await pool.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
  for (const name of ["framework", "core"]) {
    const directory = new URL(`../../../${name}/db/drizzle/`, import.meta.url);
    for (const file of (await readdir(directory)).filter((file) => file.endsWith(".sql")).toSorted()) {
      await pool.query(await readFile(new URL(file, directory), "utf8"));
    }
  }
});
afterAll(async () => {
  await pool.end();
  await db.$client.end();
});

// A team as `/auth/verify` lists it for a credential whose permissions are about no kind of resource it could be limited to
const credentialTeam = (id: string, name: string, permissions: string[]) => ({
  id,
  name,
  permissions,
  resourceScopes: [],
});

describe("grant migration", () => {
  test("fresh installation creates an empty grant table", async () => {
    expect((await pool.query("SELECT * FROM principal_permissions")).rows).toEqual([]);
  });
  test("existing members and keys keep what they could do, admins' keys included", async () => {
    await pool.query("DROP TABLE principal_permission_resource_scopes, principal_global_permissions, principal_permissions; DROP TYPE principal_types");
    await seed();
    const expiresAt = new Date(Date.now() + 3_600_000);
    const jwt = await sign({ jti: "legacy_jwt", sub: "owner", teamId: "one" }, expiresAt);
    await pool.query(`INSERT INTO api_keys (id, name, user_id, team_id, type, secret_hash, expires_at) VALUES
      ('legacy_basic', 'Legacy basic', 'owner', 'one', 'basic', $1, NULL),
      ('legacy_jwt', 'Legacy JWT', 'owner', 'one', 'jwt', '', $2),
      ('legacy_admin', 'Legacy admin', 'admin', 'one', 'basic', 'unused', NULL)`,
      [await bcrypt.hash("legacy-secret", 4), expiresAt]);
    await pool.query(await readFile(migration, "utf8"));
    // Later migrations' changes to the recreated enum, and the tables that use it, run again too
    const migrations = fileURLToPath(new URL("../../db/drizzle/", import.meta.url));
    const later = (await readdir(migrations)).filter((file) => file.endsWith(".sql") && file > basename(migration)).toSorted();
    for (const file of later) {
      const statements = (await readFile(`${migrations}${file}`, "utf8")).split("--> statement-breakpoint");
      // As are the resource scope of a grant and the table of the resources it lists, which were dropped with the grants
      for (const statement of statements.filter((sql) => /"principal_types"|"principal_permission_resource_scopes"|"resource_scope_access"/.test(sql))) {
        await pool.query(statement);
      }
    }
    const members = await pool.query("SELECT user_id, permission_id FROM user_permissions WHERE team_id = 'one' AND permission_id LIKE 'core.%' AND permission_id <> 'core.team.manage' ORDER BY 1, 2");
    expect(members.rows).toEqual(["other", "owner"].flatMap((user_id) => CORE_MEMBER_PERMISSIONS.map((permission_id) => ({ permission_id, user_id }))));
    await Promise.all(["legacy_basic", "legacy_jwt"].map(async (id) => {
      expect((await getApiKeyPermissionIds(id)).toSorted()).toEqual([...CORE_MEMBER_PERMISSIONS, "core.team.manage", "test.read", "test.write"]);
      // Stored in the key's own team only
      expect((await pool.query("SELECT DISTINCT team_id FROM principal_permissions WHERE principal_id = $1", [id])).rows).toEqual([{ team_id: "one" }]);
    }));
    expect(await read({ Authorization: `Basic ${btoa("legacy_basic:legacy-secret")}` })).toBe(200);
    expect(await read({ Authorization: `Bearer ${jwt}` })).toBe(200);
    expect((await getApiKeyPermissionIds("legacy_admin")).toSorted()).toEqual([...CORE_MEMBER_PERMISSIONS, "core.team.manage"]);
    expect(await hasPrincipalPermission({ apiKeyId: "legacy_admin", ownerIsAdmin: true, ownerUserId: "admin", teamId: "one", type: "api_key" }, "two", "core.team.manage")).toBe(true);
  });
  test("leaves out expired keys and keys filled before it, drops the rows of deleted keys, and runs over its own objects again", async () => {
    await pool.query("TRUNCATE users, teams, principal_permissions CASCADE");
    await seed();
    await pool.query("INSERT INTO user_permissions (user_id, team_id, permission_id) VALUES ('admin', 'one', 'test.read')");
    await pool.query(`INSERT INTO api_keys (id, name, user_id, team_id, type, secret_hash, expires_at) VALUES
      ('admin_key', 'Admin key', 'admin', 'one', 'basic', 'unused', NULL),
      ('expired_key', 'Expired key', 'owner', 'one', 'jwt', '', now() AT TIME ZONE 'UTC' - interval '1 minute'),
      ('filled_key', 'Filled key', 'owner', 'one', 'basic', 'unused', NULL),
      ('valid_key', 'Valid key', 'owner', 'one', 'jwt', '', now() AT TIME ZONE 'UTC' + interval '1 minute')`);
    // A key deleted after it was filled left its rows behind
    await pool.query(`INSERT INTO principal_permissions (principal_type, principal_id, team_id, permission_id) VALUES
      ('api_key', 'deleted_key', 'one', 'test.read'), ('api_key', 'filled_key', 'one', 'test.read')`);
    await pool.query(await readFile(migration, "utf8"));

    const { rows } = await pool.query(`SELECT principal_id, array_agg(permission_id ORDER BY permission_id COLLATE "C") AS permission_ids
      FROM principal_permissions GROUP BY principal_id ORDER BY principal_id`);
    expect(rows).toEqual([
      // The owner's rows don't hide what an admin's key gets
      { permission_ids: [...CORE_MEMBER_PERMISSIONS, "core.team.manage", "test.read"], principal_id: "admin_key" },
      { permission_ids: ["test.read"], principal_id: "filled_key" },
      { permission_ids: [...CORE_MEMBER_PERMISSIONS, "core.team.manage", "test.read", "test.write"], principal_id: "valid_key" },
    ]);
  });
});

["test.read", "test.write", "test.other"].forEach((id) => {
  registerPermission({ hasAdminPrerequisite: false, id, name: id, prerequisiteActorPermissionIds: ["core.team.manage"], scope: "team" });
});
registerPermission({ hasAdminPrerequisite: true, id: "test.global", name: "Global", prerequisiteActorPermissionIds: [], scope: "global" });

describe("API-key grants", () => {
  beforeEach(async () => {
    await pool.query("TRUNCATE users, teams, principal_global_permissions, principal_permissions CASCADE");
    await seed();
  });
  test("creating and listing keys answer without the hash of their secret", async () => {
    const created = await Promise.all((["basic", "jwt"] as const).map((type) => create(type, ["test.read"])));
    const listed = (await (await app.request("/one/api-keys", { headers: await cookie() })).json()) as {
      apiKeys: Record<string, unknown>[];
    };
    const keys: Record<string, unknown>[] = [...created.map(({ body }) => body.apiKey), ...listed.apiKeys];
    expect(keys).toHaveLength(4);
    keys.forEach((key) => {
      expect(key).toHaveProperty("id");
      expect(key).not.toHaveProperty("secretHash");
    });
  });
  (["basic", "jwt"] as const).forEach((type) => {
    test(`${type}: requires both a key grant and the owner's current permission`, async () => {
      const { response, body } = await create(type, ["test.read"]);
      expect(response.status).toBe(200);
      const headers = credentials(body.apiKey);
      expect(await read(headers)).toBe(200);
      expect((await app.request("/one/manage", { headers })).status).toBe(403);
      await pool.query("DELETE FROM user_permissions WHERE user_id = 'owner' AND team_id = 'one' AND permission_id = 'test.read'");
      expect(await read(headers)).toBe(403);
      expect(await getApiKeyPermissionIds(body.apiKey.id)).toEqual(["test.read"]);
    });
    test(`${type}: may name only its own team with the Recommand-Team header`, async () => {
      const { body } = await create(type, ["test.read"]);
      const headers = credentials(body.apiKey);
      const own = await app.request("/team", { headers: { ...headers, "Recommand-Team": "one" } });
      expect(await own.json()).toEqual({ team: "one" });
      const statuses = await Promise.all(["two", "unknown"].map(async (team) => (await app.request("/team", { headers: { ...headers, "Recommand-Team": team } })).status));
      expect(statuses).toEqual([404, 404]);
    });
    test(`${type}: empty grants deny permissions and updates take effect immediately`, async () => {
      const { body } = await create(type, []);
      const headers = credentials(body.apiKey);
      expect(await read(headers)).toBe(403);
      expect((await update(body.apiKey.id, ["test.read", "test.read"])).status).toBe(200);
      expect(await read(headers)).toBe(200);
      expect(await getApiKeyPermissionIds(body.apiKey.id)).toEqual(["test.read"]);
      expect((await update(body.apiKey.id, [])).status).toBe(200);
      expect(await read(headers)).toBe(403);
    });
    test(`${type}: grants are isolated by team`, async () => {
      const { body } = await create(type, ["test.read"]);
      expect(await read(credentials(body.apiKey), "two")).toBe(401);
      expect((await update(body.apiKey.id, [], undefined, "two")).status).toBe(404);
      expect(await getApiKeyPermissionIds(body.apiKey.id)).toEqual(["test.read"]);
    });
    test(`${type}: a key's permissions don't count in another team of its owner`, async () => {
      const { body } = await create(type, ["test.read"]);
      await pool.query("INSERT INTO user_permissions (user_id, team_id, permission_id) VALUES ('owner', 'two', 'test.read')");
      const principal = { apiKeyId: body.apiKey.id, ownerIsAdmin: false, ownerUserId: "owner", teamId: "one", type: "api_key" as const };
      expect(await hasPrincipalPermission(principal, "one", "test.read")).toBe(true);
      expect(await hasPrincipalPermission(principal, "two", "test.read")).toBe(false);
    });
    test(`${type}: missing owner membership and deleted keys deny access`, async () => {
      const { body } = await create(type, ["test.read"]);
      const headers = credentials(body.apiKey);
      await pool.query("DELETE FROM team_members WHERE user_id = 'owner' AND team_id = 'one'");
      expect(await read(headers)).toBe(401);
      await pool.query("INSERT INTO team_members (user_id, team_id) VALUES ('owner', 'one')");
      expect(await read(headers)).toBe(200);
      await pool.query("DELETE FROM api_keys WHERE id = $1", [body.apiKey.id]);
      expect(await read(headers)).toBe(401);
    });
    test(`${type}: restricted callers cannot elevate themselves or create a stronger key`, async () => {
      const { body } = await create(type, ["core.api_keys.write", "test.read"]);
      const headers = credentials(body.apiKey);
      expect((await update(body.apiKey.id, ["core.api_keys.write", "core.team.manage", "test.read"], headers)).status).toBe(403);
      const attempted = await create(type, ["core.team.manage"], headers);
      expect(attempted.response.status).toBe(403);
      expect(attempted.body.code).toBe("insufficient_permission");
      expect((await pool.query("SELECT id FROM api_keys")).rows).toHaveLength(1);
      const inherited = await create(type, undefined, headers);
      expect(inherited.response.status).toBe(200);
      expect(inherited.body.apiKey.permissionIds.toSorted()).toEqual(["core.api_keys.write", "test.read"]);
    });
    test(`${type}: omitted grants default to the owner's permissions`, async () => {
      const { response, body } = await create(type);
      expect(response.status).toBe(200);
      expect(body.apiKey.permissionIds.toSorted()).toEqual(["core.api_keys.delete", "core.api_keys.read", "core.api_keys.write", "core.team.manage", "test.read", "test.write"]);
    });
    test(`${type}: unknown grants and global ones the owner lacks do not leave an orphaned key`, async () => {
      expect((await create(type, ["unknown"])).response.status).toBe(400);
      expect((await create(type, ["test.global"])).response.status).toBe(403);
      expect((await pool.query("SELECT id FROM api_keys")).rows).toEqual([]);
      expect((await pool.query("SELECT * FROM principal_permissions")).rows).toEqual([]);
      expect((await pool.query("SELECT * FROM principal_global_permissions")).rows).toEqual([]);
    });
    test(`${type}: an admin-owned key still needs an explicit grant`, async () => {
      const { body } = await create(type, [], await cookie("admin"));
      const headers = credentials(body.apiKey);
      expect(await read(headers)).toBe(403);
      expect((await update(body.apiKey.id, ["test.read"], await cookie("admin"))).status).toBe(200);
      expect(await read(headers)).toBe(200);
    });

    test(`${type}: an admin's key carries its grants to the other teams it can reach`, async () => {
      const { body } = await create(type, ["test.read"], await cookie("admin"));
      const headers = credentials(body.apiKey);
      expect(await read(headers, "two")).toBe(200);
      expect((await app.request("/two/manage", { headers })).status).toBe(403);
    });
  });
  test("the owner cannot give their key permissions they lack", async () => {
    const { body } = await create("basic", []);
    await pool.query("DELETE FROM user_permissions WHERE user_id = 'owner' AND team_id = 'one' AND permission_id = 'test.write'");
    expect((await update(body.apiKey.id, ["test.write"])).status).toBe(403);
  });
  test("only the key's owner can change its permissions, as only they can list and delete it", async () => {
    const { body } = await create("basic", ["test.read"]);
    await pool.query("INSERT INTO user_permissions (user_id, team_id, permission_id) VALUES ('other', 'one', 'core.team.manage')");
    expect((await update(body.apiKey.id, [], await cookie("other"))).status).toBe(404);
    expect((await update(body.apiKey.id, [], await cookie("admin"))).status).toBe(404);
    expect(await getApiKeyPermissionIds(body.apiKey.id)).toEqual(["test.read"]);
  });
  (["basic", "jwt"] as const).forEach((type) => {
    test(`${type}: a team manager's key cannot change another member's key`, async () => {
      const { body: target } = await create(type, ["test.read"]);
      await pool.query("INSERT INTO user_permissions (user_id, team_id, permission_id) VALUES ('other', 'one', 'core.team.manage')");
      const { body: caller } = await create(type, ["core.api_keys.write", "core.team.manage"], await cookie("other"));
      expect((await update(target.apiKey.id, [], credentials(caller.apiKey))).status).toBe(404);
      expect(await getApiKeyPermissionIds(target.apiKey.id)).toEqual(["test.read"]);
    });
    test(`${type}: an owner can revoke their own key's grants using that key`, async () => {
      const { body } = await create(type, ["core.api_keys.write", "test.read"]);
      expect((await update(body.apiKey.id, [], credentials(body.apiKey))).status).toBe(200);
      expect(await getApiKeyPermissionIds(body.apiKey.id)).toEqual([]);
    });
  });
  test("simultaneous updates leave one of the lists, not both", async () => {
    const { body } = await create("basic", []);
    const responses = await Promise.all([update(body.apiKey.id, ["test.read"]), update(body.apiKey.id, ["test.write"])]);
    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    expect([["test.read"], ["test.write"]]).toContainEqual(await getApiKeyPermissionIds(body.apiKey.id));
  });
  test("an update racing a deletion leaves no grants", async () => {
    const { body } = await create("basic", ["test.read"]);
    await Promise.all([update(body.apiKey.id, ["test.write"]), app.request(`/one/api-keys/${body.apiKey.id}`, { headers: await cookie(), method: "DELETE" })]);
    expect((await pool.query("SELECT * FROM principal_permissions WHERE principal_id = $1", [body.apiKey.id])).rows).toEqual([]);
  });
  test("an update racing the owner's removal from the team leaves no grants", async () => {
    const { body } = await create("basic", ["test.read"]);
    const headers = await cookie();
    await Promise.all([update(body.apiKey.id, ["test.write"], headers), removeTeamMember("one", "owner")]);
    expect((await pool.query("SELECT * FROM principal_permissions WHERE principal_id = $1", [body.apiKey.id])).rows).toEqual([]);
  });
  test("more simultaneous key creations than the database has connections all finish", async () => {
    const headers = await cookie();
    const created = await Promise.all(Array.from({ length: 20 }, () => create("jwt", undefined, headers)));
    expect(created.map(({ response }) => response.status)).toEqual(Array.from({ length: 20 }, () => 200));
  }, 15_000);
  test("a key gives and takes members only the permissions it holds itself", async () => {
    const { body } = await create("basic", ["core.team.manage", "test.read"]);
    const headers = { ...credentials(body.apiKey), "Content-Type": "application/json" };
    const grant = async (permissionId: string) => (await app.request("/auth/teams/one/members/other/permissions", { body: JSON.stringify({ permissionId }), headers, method: "POST" })).status;
    const revoke = async (permissionId: string) => (await app.request(`/auth/teams/one/members/other/permissions/${permissionId}`, { headers, method: "DELETE" })).status;
    expect(await grant("test.write")).toBe(403);
    expect(await grant("test.read")).toBe(200);
    await pool.query("INSERT INTO user_permissions (user_id, team_id, permission_id) VALUES ('other', 'one', 'test.write')");
    expect(await revoke("test.write")).toBe(403);
    expect(await revoke("test.read")).toBe(200);
  });
  test("a key refused a member permission it lacks answers with insufficient_permission", async () => {
    const { body } = await create("basic", ["core.team.manage"]);
    const headers = { ...credentials(body.apiKey), "Content-Type": "application/json" };
    await pool.query("INSERT INTO user_permissions (user_id, team_id, permission_id) VALUES ('other', 'one', 'test.write')");
    const refusals = await Promise.all([
      app.request("/auth/teams/one/members/other/permissions", { body: JSON.stringify({ permissionId: "test.read" }), headers, method: "POST" }),
      app.request("/auth/teams/one/members/other/permissions/test.write", { headers, method: "DELETE" }),
    ]);
    expect(await Promise.all(refusals.map(async (response) => [response.status, ((await response.json()) as any).code]))).toEqual([
      [403, "insufficient_permission"],
      [403, "insufficient_permission"],
    ]);
  });
  test("the audit log records a key's permissions when it's created and changed", async () => {
    const { body } = await create("basic", ["test.read"]);
    await update(body.apiKey.id, ["test.write"]);
    const { rows } = await pool.query("SELECT action, before, after FROM audit_events WHERE object_id = $1 ORDER BY occurred_at", [body.apiKey.id]);
    expect(rows.map(({ action, after, before }) => ({ action, after: after.permissionIds, before: before?.permissionIds }))).toEqual([
      { action: "create", after: ["test.read"], before: undefined },
      { action: "update", after: ["test.write"], before: ["test.read"] },
    ]);
  });
  test("the permissions of expired keys are deleted, the keys stay", async () => {
    const expired = await create("jwt", ["test.read"]);
    const live = await create("jwt", ["test.read"]);
    await pool.query("UPDATE api_keys SET expires_at = now() - interval '1 second' WHERE id = $1", [expired.body.apiKey.id]);
    expect(await deleteExpiredApiKeyPermissions()).toBe(1);
    expect(await getApiKeyPermissionIds(expired.body.apiKey.id)).toEqual([]);
    expect(await getApiKeyPermissionIds(live.body.apiKey.id)).toEqual(["test.read"]);
    expect((await pool.query("SELECT id FROM api_keys")).rows).toHaveLength(2);
  });
  test("invalid updates leave existing grants intact", async () => {
    const { body } = await create("basic", ["test.read"]);
    expect((await update(body.apiKey.id, ["test.global"])).status).toBe(403);
    expect((await update(body.apiKey.id, ["unknown"])).status).toBe(400);
    expect(await getApiKeyPermissionIds(body.apiKey.id)).toEqual(["test.read"]);
  });
  test("failed grant insertion rolls back the key and grant deletion", async () => {
    const { body } = await create("basic", ["test.read"]);
    await pool.query(`CREATE FUNCTION reject_test_grants() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected grant failure'; END $$;
      CREATE TRIGGER reject_test_grants BEFORE INSERT ON principal_permissions FOR EACH ROW EXECUTE FUNCTION reject_test_grants()`);
    try {
      await expect(setApiKeyPermissions({ actorUserId: "owner", apiKeyId: body.apiKey.id, permissionIds: ["test.write"], teamId: "one" })).rejects.toThrow();
      expect(await getApiKeyPermissionIds(body.apiKey.id)).toEqual(["test.read"]);
      expect((await create("basic", ["test.read"])).response.status).toBe(500);
      expect((await pool.query("SELECT id FROM api_keys")).rows).toHaveLength(1);
    } finally {
      await pool.query("DROP TRIGGER reject_test_grants ON principal_permissions; DROP FUNCTION reject_test_grants()");
    }
  });
  test("listing keys includes their grants and preserves browser authorization", async () => {
    const { body } = await create("basic", ["test.read"]);
    const headers = await cookie();
    expect(await read(headers)).toBe(200);
    const response = await app.request("/one/api-keys", { headers });
    const json = await response.json() as any;
    expect(json.apiKeys.map((key: any) => [key.id, key.permissionIds])).toEqual([[body.apiKey.id, ["test.read"]]]);
  });
  test("a missing permission answers 403 with insufficient_permission", async () => {
    const { body } = await create("basic", []);
    const response = await app.request("/one/read", { headers: credentials(body.apiKey) });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      code: "insufficient_permission",
      errors: { root: ["This operation needs the test.read permission."] },
      success: false,
    });
  });
  test("a member who can't manage the team puts their own permissions on their key", async () => {
    const headers = await cookie("other");
    const { response, body } = await create("basic", ["core.api_keys.read"], headers);
    expect(response.status).toBe(200);
    expect(body.apiKey.permissionIds).toEqual(["core.api_keys.read"]);
    expect((await create("basic", ["test.read"], headers)).response.status).toBe(403);
    const inherited = await create("basic", undefined, headers);
    expect(inherited.body.apiKey.permissionIds.toSorted()).toEqual(["core.api_keys.delete", "core.api_keys.read", "core.api_keys.write"]);
  });
  test("available permissions are the caller's own, and no more than the key used", async () => {
    const available = async (headers: Record<string, string>) => {
      const response = await app.request("/one/api-keys/available-permissions", { headers });

      return ((await response.json()) as any).permissions.map((permission: any) => permission.id);
    };
    expect(await available(await cookie("other"))).toEqual(["core.api_keys.delete", "core.api_keys.read", "core.api_keys.write"]);
    const { body } = await create("basic", ["core.api_keys.write", "test.read"]);
    expect(await available(credentials(body.apiKey))).toEqual(["core.api_keys.write", "test.read"]);
  });
  test("deleting a key deletes its grants", async () => {
    const { body } = await create("basic", ["test.read"]);
    const response = await app.request(`/one/api-keys/${body.apiKey.id}`, { headers: await cookie(), method: "DELETE" });
    expect(response.status).toBe(200);
    expect((await pool.query("SELECT * FROM principal_permissions")).rows).toEqual([]);
  });
  test("removing a member deletes their keys' grants", async () => {
    await create("basic", ["test.read"]);
    await create("basic", ["test.other"], undefined, "two");
    await removeTeamMember("one", "owner");
    expect((await pool.query("SELECT team_id, permission_id FROM principal_permissions")).rows).toEqual([{ permission_id: "test.other", team_id: "two" }]);
  });
  test("a member who joins gets the permissions members had before they existed", async () => {
    await pool.query("INSERT INTO users (id, email, password_hash) VALUES ('joiner', 'joiner@example.com', 'unused')");
    await addTeamMember("one", "joiner");
    const rows = await pool.query("SELECT permission_id FROM user_permissions WHERE user_id = 'joiner' AND team_id = 'one' ORDER BY 1");
    expect(rows.rows.map((row) => row.permission_id)).toEqual(CORE_MEMBER_PERMISSIONS);
  });
});

registerPermission({
  hasAdminPrerequisite: false,
  id: "test.scoped",
  name: "Scoped",
  prerequisiteActorPermissionIds: ["core.team.manage"],
  resourceScopeType: "test.thing",
  scope: "team",
});
registerPermission({
  hasAdminPrerequisite: false,
  id: "test.scoped_write",
  name: "Scoped write",
  prerequisiteActorPermissionIds: ["core.team.manage"],
  resourceScopeType: "test.thing",
  scope: "team",
});
registerResourceScopeType({
  id: "test.thing",
  listResources: async (teamId) => (teamId === "one" ? [{ id: "thing_a", name: "A" }, { id: "thing_b", name: "B" }] : [{ id: "thing_c", name: "C" }]),
  name: "Things",
  readPermissionId: "test.scoped",
});

describe("API-key resource scopes", () => {
  const unlimited = { access: "all" };
  const things = (...resourceIds: string[]) => ({ resourceIds, resourceType: "test.thing", access: "selected" });
  const allThings = { resourceType: "test.thing", access: "all" };
  const createWith = async (body: Record<string, unknown>, headers?: Record<string, string>) => {
    const response = await app.request("/one/api-keys", {
      body: JSON.stringify({ name: "Test key", type: "basic", ...body }),
      headers: { ...(headers ?? await cookie()), "Content-Type": "application/json" },
      method: "POST",
    });

    return { body: await response.json() as any, response };
  };
  const limitedTo = async (...resourceIds: string[]) =>
    (await createWith({ permissionIds: ["core.api_keys.read", "core.api_keys.write", "test.scoped"], resourceScopes: [things(...resourceIds)] })).body.apiKey;
  const get = async (path: string, headers: Record<string, string>) => {
    const response = await app.request(path, { headers });

    return { body: await response.json() as any, status: response.status };
  };
  const put = async (keyId: string, body: unknown, headers?: Record<string, string>) => {
    const response = await app.request(`/one/api-keys/${keyId}/permissions`, {
      body: JSON.stringify(body),
      headers: { ...(headers ?? await cookie()), "Content-Type": "application/json" },
      method: "PUT",
    });

    return { body: await response.json() as any, status: response.status };
  };
  const stored = async (keyId: string) =>
    (await pool.query(
      `SELECT p.permission_id, p.resource_scope_access, array_remove(array_agg(r.resource_id ORDER BY r.resource_id), NULL) AS resource_ids
       FROM principal_permissions p LEFT JOIN principal_permission_resource_scopes r
         ON r.principal_type = p.principal_type AND r.principal_id = p.principal_id AND r.team_id = p.team_id AND r.permission_id = p.permission_id
       WHERE p.principal_id = $1 GROUP BY 1, 2 ORDER BY 1`,
      [keyId]
    )).rows.map((row) => [row.permission_id, row.resource_scope_access, row.resource_ids]);
  const notFound = { body: { errors: { root: ["Thing not found"] }, success: false }, status: 404 };
  // Only for a request that names no resource: for one that does, the refusal would say the resource exists
  const outside = {
    body: { code: "outside_resource_scope", errors: { root: ["This credential holds the test.scoped permission for some resources only, and this request needs more than those."] }, success: false },
    status: 403,
  };

  beforeEach(async () => {
    await pool.query("TRUNCATE users, teams, principal_global_permissions, principal_permissions CASCADE");
    await seed();
    await pool.query("INSERT INTO user_permissions (user_id, team_id, permission_id) VALUES ('owner', 'one', 'test.scoped'), ('owner', 'one', 'test.scoped_write')");
  });

  test("a key limited to a resource reaches that resource and no other", async () => {
    const key = await limitedTo("thing_a");
    expect(await get("/one/things/thing_a", credentials(key))).toEqual({ body: { ok: true }, status: 200 });
    // A resource out of reach answers as one that doesn't exist does, to this key and to one that reaches them all
    expect(await get("/one/things/thing_b", credentials(key))).toEqual(notFound);
    expect(await get("/one/things/thing_x", credentials(key))).toEqual(notFound);
    const whole = (await createWith({ permissionIds: ["test.scoped"] })).body.apiKey;
    expect(await get("/one/things/thing_x", credentials(whole))).toEqual(notFound);
    // The team's audit log still says what was refused
    const { rows } = await pool.query("SELECT reason_code FROM audit_events WHERE outcome = 'denied' AND object_id = 'test.scoped'");
    expect(rows).toEqual([{ reason_code: "outside_resource_scope" }, { reason_code: "outside_resource_scope" }]);
  });
  test("a route that names no resource refuses a key limited to some", async () => {
    const key = await limitedTo("thing_a", "thing_b");
    expect(await get("/one/all-things", credentials(key))).toEqual(outside);
    expect(await hasStoredPrincipalPermission("api_key", key.id, "test.scoped")).toBe(false);
  });
  test("a route that filters gets the resources in reach", async () => {
    const key = await limitedTo("thing_b", "thing_a");
    expect(await get("/one/things", credentials(key))).toEqual({ body: { resourceScope: things("thing_a", "thing_b") }, status: 200 });
    const whole = (await createWith({ permissionIds: ["test.scoped"] })).body.apiKey;
    expect(await get("/one/things", credentials(whole))).toEqual({ body: { resourceScope: unlimited }, status: 200 });
    expect((await get("/one/things/thing_b", credentials(whole))).status).toBe(200);
    expect((await get("/one/all-things", credentials(whole))).status).toBe(200);
    expect((await get("/one/things", await cookie())).body).toEqual({ resourceScope: unlimited });
  });
  test("a route that takes either of two permissions gives a key the widest reach it holds with them", async () => {
    // Limited, and without the other permission: no more than what it is limited to
    const limited = await limitedTo("thing_a");
    expect(await get("/one/either/thing_a", credentials(limited))).toEqual({ body: { resourceScope: things("thing_a") }, status: 200 });
    expect(await get("/one/either/thing_b", credentials(limited))).toEqual(notFound);
    expect((await get("/one/either", credentials(limited))).body).toEqual({ resourceScope: things("thing_a") });
    expect(await get("/one/either-all", credentials(limited))).toEqual(outside);

    // The other permission, held for the whole team, alone or next to the limited one
    const alone = (await createWith({ permissionIds: ["test.read"] })).body.apiKey;
    const both = (await createWith({ permissionIds: ["test.read", "test.scoped"], resourceScopes: [things("thing_a")] })).body.apiKey;
    for (const key of [alone, both]) {
      expect(await get("/one/either/thing_b", credentials(key))).toEqual({ body: { resourceScope: unlimited }, status: 200 });
      expect((await get("/one/either", credentials(key))).body).toEqual({ resourceScope: unlimited });
      expect((await get("/one/either-all", credentials(key))).status).toBe(200);
    }
  });
  test("a route that takes either of two permissions refuses a key without them, naming both", async () => {
    const key = (await createWith({ permissionIds: ["core.api_keys.read"] })).body.apiKey;
    expect(await get("/one/either", credentials(key))).toEqual({
      body: { code: "insufficient_permission", errors: { root: ["This operation needs the test.scoped or test.read permission."] }, success: false },
      status: 403,
    });
    const { rows } = await pool.query("SELECT object_id, metadata->'anyOf' AS any_of, reason_code FROM audit_events WHERE outcome = 'denied' AND actor_api_key_id = $1", [key.id]);
    expect(rows).toEqual([{ any_of: ["test.scoped", "test.read"], object_id: "test.scoped", reason_code: "missing_permission" }]);
  });
  test("a resource scope is the key's: every permission about that kind of resource gets it, and no other", async () => {
    const { body } = await createWith({ permissionIds: ["test.read", "test.scoped", "test.scoped_write"], resourceScopes: [things("thing_b", "thing_a")] });
    const expected = { permissionIds: ["test.read", "test.scoped", "test.scoped_write"], resourceScopes: [things("thing_a", "thing_b")] };
    const held = (key: any) => ({ permissionIds: key.permissionIds.toSorted(), resourceScopes: key.resourceScopes });
    expect(held(body.apiKey)).toEqual(expected);
    expect((await get("/one/api-keys", await cookie())).body.apiKeys.map(held)).toEqual([expected]);
    expect((await getApiKeyPermissionIds(body.apiKey.id)).toSorted()).toEqual(expected.permissionIds);
    expect(await stored(body.apiKey.id)).toEqual([
      ["test.read", "all", []],
      ["test.scoped", "selected", ["thing_a", "thing_b"]],
      ["test.scoped_write", "selected", ["thing_a", "thing_b"]],
    ]);
    const verified = await (await core.request("/auth/verify", { headers: credentials(body.apiKey) })).json() as any;
    expect(verified.teams).toEqual([{ id: "one", name: "One", permissions: expected.permissionIds, resourceScopes: expected.resourceScopes }]);
  });
  test("a key that isn't limited says so for each kind of resource its permissions are about", async () => {
    const whole = (await createWith({ permissionIds: ["test.read", "test.scoped"] })).body.apiKey;
    expect(whole.resourceScopes).toEqual([allThings]);
    const stated = (await createWith({ permissionIds: ["test.scoped"], resourceScopes: [allThings] })).body.apiKey;
    expect(stated.resourceScopes).toEqual([allThings]);
    expect(await stored(stated.id)).toEqual([["test.scoped", "all", []]]);
    // Nothing to say about a kind none of its permissions is about
    expect((await createWith({ permissionIds: ["test.read"] })).body.apiKey.resourceScopes).toEqual([]);
    const verified = await (await core.request("/auth/verify", { headers: credentials(whole) })).json() as any;
    expect(verified.teams).toEqual([{ id: "one", name: "One", permissions: ["test.read", "test.scoped"], resourceScopes: [allThings] }]);
  });
  test("a resource scope is refused for an unknown kind, twice for one kind, without resources, for unknown ones and when no permission is about it", async () => {
    const refused = async (resourceScopes: unknown[], permissionIds = ["test.scoped"]) => {
      const { body, response } = await createWith({ permissionIds, resourceScopes });

      return [response.status, body.errors?.root?.[0]];
    };
    expect(await refused([{ resourceIds: ["thing_a"], resourceType: "test.other", access: "selected" }])).toEqual([400, 'A key can\'t be limited to "test.other" resources']);
    expect(await refused([things("thing_a"), things("thing_b")])).toEqual([400, '"test.thing" resources are listed more than once']);
    expect(await refused([things()])).toEqual([400, 'The key is limited to "test.thing" resources but lists none']);
    // Another team's resource is as unknown as one that doesn't exist
    expect(await refused([things("thing_c")])).toEqual([400, '"thing_c" is not one of the team\'s "test.thing" resources']);
    expect(await refused([things("thing_a")], ["test.read"])).toEqual([400, 'None of the key\'s permissions is about "test.thing" resources']);
    expect((await refused([things("thing_a")], ["unknown"]))[0]).toBe(400);
    expect((await pool.query("SELECT id FROM api_keys")).rows).toEqual([]);
  });
  test("a grant whose resources are gone reaches nothing, not the whole team", async () => {
    const key = await limitedTo("thing_a");
    await removeResourceFromResourceScopes({ id: "thing_a", type: "test.thing" });
    expect(await get("/one/things/thing_a", credentials(key))).toEqual(notFound);
    expect(await get("/one/all-things", credentials(key))).toEqual(outside);
    expect((await get("/one/things", credentials(key))).body).toEqual({ resourceScope: things() });
    expect((await pool.query("SELECT resource_scope_access FROM principal_permissions WHERE principal_id = $1 AND permission_id = 'test.scoped'", [key.id])).rows)
      .toEqual([{ resource_scope_access: "selected" }]);
    const [listed] = (await get("/one/api-keys", await cookie())).body.apiKeys;
    expect(listed.resourceScopes).toEqual([things()]);
  });
  test("a limited key passes on what it reaches at most", async () => {
    const key = await limitedTo("thing_a");
    const grant = (resourceScope: unknown) => createWith({ permissionIds: ["test.scoped"], resourceScopes: [resourceScope] }, credentials(key));
    expect((await grant(allThings)).response.status).toBe(403);
    expect((await grant(things("thing_b"))).response.status).toBe(403);
    expect((await grant(things("thing_a", "thing_b"))).response.status).toBe(403);
    expect((await grant(things("thing_a"))).body.apiKey.resourceScopes).toEqual([things("thing_a")]);
    // Without a resource scope, the new key gets the most the key that makes it can give
    const unstated = (await createWith({ permissionIds: ["test.scoped"] }, credentials(key))).body.apiKey;
    expect(unstated.resourceScopes).toEqual([things("thing_a")]);
    // A key created without naming permissions gets what the key that made it holds, as limited as it is
    const inherited = (await createWith({}, credentials(key))).body.apiKey;
    expect(inherited.permissionIds.toSorted()).toEqual(["core.api_keys.read", "core.api_keys.write", "test.scoped"]);
    expect(inherited.resourceScopes).toEqual([things("thing_a")]);
    const available = await get("/one/api-keys/available-permissions", credentials(key));
    expect(available.body.permissions.map((permission: any) => [permission.id, permission.resourceScopeType])).toEqual([
      ["core.api_keys.read", undefined],
      ["core.api_keys.write", undefined],
      ["test.scoped", "test.thing"],
    ]);
  });
  test("changing a key's permissions without resource scopes keeps the ones it had", async () => {
    const key = await limitedTo("thing_a");
    const [listed] = (await get("/one/api-keys", await cookie())).body.apiKeys;
    // Sending back what a key holds changes nothing, and a permission added about the same kind is as limited
    expect((await put(key.id, { permissionIds: listed.permissionIds })).body.apiKey.resourceScopes).toEqual([things("thing_a")]);
    const added = await put(key.id, { permissionIds: ["test.scoped", "test.scoped_write"] });
    expect(added).toEqual({ body: { apiKey: { id: key.id, permissionIds: ["test.scoped", "test.scoped_write"], resourceScopes: [things("thing_a")] }, success: true }, status: 200 });
    expect(await stored(key.id)).toEqual([["test.scoped", "selected", ["thing_a"]], ["test.scoped_write", "selected", ["thing_a"]]]);
    expect((await get("/one/things/thing_b", credentials(key))).status).toBe(404);
    // A limit goes with the last permission about its kind, and doesn't come back with the next
    expect((await put(key.id, { permissionIds: ["test.read"] })).body.apiKey.resourceScopes).toEqual([]);
    expect((await put(key.id, { permissionIds: ["test.scoped"] })).body.apiKey.resourceScopes).toEqual([allThings]);
  });
  test("changing a key's permissions with resource scopes replaces the ones it had", async () => {
    const key = await limitedTo("thing_a");
    expect((await put(key.id, {})).status).toBe(400);
    expect((await put(key.id, { resourceScopes: [things("thing_b")] })).status).toBe(400);
    const moved = await put(key.id, { permissionIds: ["test.scoped"], resourceScopes: [things("thing_b")] });
    expect(moved.body.apiKey).toEqual({ id: key.id, permissionIds: ["test.scoped"], resourceScopes: [things("thing_b")] });
    expect((await get("/one/things/thing_a", credentials(key))).status).toBe(404);
    expect((await get("/one/things/thing_b", credentials(key))).status).toBe(200);
    expect((await pool.query("SELECT resource_id FROM principal_permission_resource_scopes")).rows).toEqual([{ resource_id: "thing_b" }]);
    // Only saying so lifts the limit
    const lifted = await put(key.id, { permissionIds: ["test.scoped"], resourceScopes: [allThings] });
    expect(lifted.body.apiKey.resourceScopes).toEqual([allThings]);
    expect((await get("/one/all-things", credentials(key))).status).toBe(200);
    const { rows } = await pool.query("SELECT before, after FROM audit_events WHERE action = 'update' AND object_id = $1 ORDER BY occurred_at DESC LIMIT 1", [key.id]);
    expect(rows).toEqual([{
      after: { permissionIds: ["test.scoped"], resourceScopes: [allThings] },
      before: { permissionIds: ["test.scoped"], resourceScopes: [things("thing_b")] },
    }]);
  });
  describe("grants of one kind of resource that were stored apart", () => {
    // As an update leaves a key when a permission only then becomes about a kind of resource: stored for the whole team
    const storeForWholeTeam = async (keyId: string, permissionId: string) => {
      await pool.query("UPDATE principal_permissions SET resource_scope_access = 'all' WHERE principal_id = $1 AND permission_id = $2", [keyId, permissionId]);
      await pool.query("DELETE FROM principal_permission_resource_scopes WHERE principal_id = $1 AND permission_id = $2", [keyId, permissionId]);
    };
    const bothFor = async (...resourceIds: string[]) =>
      (await createWith({ permissionIds: ["test.scoped", "test.scoped_write"], resourceScopes: [things(...resourceIds)] })).body.apiKey;
    const reported = async (key: { id: string; secret: string }) => {
      const [listed] = (await get("/one/api-keys", await cookie())).body.apiKeys;
      const verified = await (await core.request("/auth/verify", { headers: credentials(key) })).json() as any;

      return { listed: listed.resourceScopes, verified: verified.teams[0].resourceScopes };
    };

    test("one stored for the whole team is as limited as the key's other grants of that kind", async () => {
      const key = await bothFor("thing_a");
      await storeForWholeTeam(key.id, "test.scoped");
      expect(await stored(key.id)).toEqual([["test.scoped", "all", []], ["test.scoped_write", "selected", ["thing_a"]]]);

      // The routes check `test.scoped`, the one stored for the whole team
      expect((await get("/one/things/thing_a", credentials(key))).status).toBe(200);
      expect(await get("/one/things/thing_b", credentials(key))).toEqual(notFound);
      expect(await get("/one/all-things", credentials(key))).toEqual(outside);
      expect((await get("/one/things", credentials(key))).body).toEqual({ resourceScope: things("thing_a") });
      expect(await hasStoredPrincipalPermission("api_key", key.id, "test.scoped")).toBe(false);
      // And it is reported as it is enforced
      expect(await reported(key)).toEqual({ listed: [things("thing_a")], verified: [things("thing_a")] });
    });
    test("lists that differ reach only what every one of them lists", async () => {
      const key = await bothFor("thing_a", "thing_b");
      await pool.query("DELETE FROM principal_permission_resource_scopes WHERE principal_id = $1 AND permission_id = 'test.scoped_write' AND resource_id = 'thing_b'", [key.id]);
      expect((await get("/one/things/thing_a", credentials(key))).status).toBe(200);
      expect(await get("/one/things/thing_b", credentials(key))).toEqual(notFound);
      expect(await reported(key)).toEqual({ listed: [things("thing_a")], verified: [things("thing_a")] });
    });
    test("a key without a limited grant of the kind stays unrestricted", async () => {
      const key = await bothFor("thing_a");
      await storeForWholeTeam(key.id, "test.scoped");
      await storeForWholeTeam(key.id, "test.scoped_write");
      expect((await get("/one/things/thing_b", credentials(key))).status).toBe(200);
      expect((await get("/one/all-things", credentials(key))).status).toBe(200);
      expect(await reported(key)).toEqual({ listed: [allThings], verified: [allThings] });
    });
    test("a key passes on a grant stored for the whole team only as limited as it is", async () => {
      const key = (await createWith({ permissionIds: ["core.api_keys.write", "test.scoped", "test.scoped_write"], resourceScopes: [things("thing_a")] })).body.apiKey;
      await storeForWholeTeam(key.id, "test.scoped");
      expect((await createWith({ permissionIds: ["test.scoped"], resourceScopes: [allThings] }, credentials(key))).response.status).toBe(403);
      expect((await createWith({ permissionIds: ["test.scoped"] }, credentials(key))).body.apiKey.resourceScopes).toEqual([things("thing_a")]);
    });
  });
  test("a limited key can't change another key beyond what it reaches itself", async () => {
    const actor = await limitedTo("thing_a");
    const other = await limitedTo("thing_a", "thing_b");
    // Keeping the other key's limits would give it a permission for a resource the acting key doesn't reach
    expect((await put(other.id, { permissionIds: ["test.scoped"] }, credentials(actor))).status).toBe(403);
    expect((await put(other.id, { permissionIds: ["test.scoped"], resourceScopes: [allThings] }, credentials(actor))).status).toBe(403);
    expect((await put(other.id, { permissionIds: ["test.scoped"], resourceScopes: [things("thing_a")] }, credentials(actor))).status).toBe(200);
  });
  test("a limited key sees the limits of the user's other keys only for the resources it reaches", async () => {
    const actor = await limitedTo("thing_a");
    const both = await limitedTo("thing_a", "thing_b");
    const other = await limitedTo("thing_b");
    const listed = async (headers: Record<string, string>) =>
      Object.fromEntries((await get("/one/api-keys", headers)).body.apiKeys.map((key: any) => [key.id, key.resourceScopes]));

    expect(await listed(credentials(actor))).toEqual({ [actor.id]: [things("thing_a")], [both.id]: [things("thing_a")], [other.id]: [things()] });
    // The user sees every limit as it is
    expect(await listed(await cookie())).toEqual({ [actor.id]: [things("thing_a")], [both.id]: [things("thing_a", "thing_b")], [other.id]: [things("thing_b")] });
  });
  test("deleting a key removes the resources its grants listed", async () => {
    const key = await limitedTo("thing_a");
    await app.request(`/one/api-keys/${key.id}`, { headers: await cookie(), method: "DELETE" });
    expect((await pool.query("SELECT resource_id FROM principal_permission_resource_scopes")).rows).toEqual([]);
  });
  test("the resources to pick from are the ones the credential reaches itself", async () => {
    const types = async (headers: Record<string, string>) => (await get("/one/api-keys/resource-scope-types", headers)).body.resourceScopeTypes;
    expect(await types(await cookie())).toEqual([{ id: "test.thing", name: "Things", resources: [{ id: "thing_a", name: "A" }, { id: "thing_b", name: "B" }] }]);
    expect(await types(credentials(await limitedTo("thing_b")))).toEqual([{ id: "test.thing", name: "Things", resources: [{ id: "thing_b", name: "B" }] }]);
    const without = (await createWith({ permissionIds: ["core.api_keys.write"] })).body.apiKey;
    expect(await types(credentials(without))).toEqual([{ id: "test.thing", name: "Things", resources: [] }]);
  });
});

describe("API-key global grants", () => {
  beforeEach(async () => {
    await pool.query("TRUNCATE users, teams, principal_global_permissions, principal_permissions CASCADE");
    await seed();
  });
  const holdGlobal = async (userId = "owner") => {
    await pool.query("INSERT INTO user_global_permissions (user_id, permission_id) VALUES ($1, 'test.global')", [userId]);
  };
  (["basic", "jwt"] as const).forEach((type) => {
    test(`${type}: a key without the global grant is refused, though its owner holds the permission`, async () => {
      await holdGlobal();
      const { body } = await create(type, ["test.read"]);
      expect(await readGlobal(credentials(body.apiKey))).toBe(403);
      expect(await readGlobal(await cookie())).toBe(200);
    });
    test(`${type}: a key needs both the global grant and its owner's current permission`, async () => {
      await holdGlobal();
      const { body } = await create(type, ["test.global"]);
      const headers = credentials(body.apiKey);
      expect(await readGlobal(headers)).toBe(200);
      await pool.query("DELETE FROM user_global_permissions WHERE user_id = 'owner'");
      expect(await readGlobal(headers)).toBe(403);
      expect(await getApiKeyPermissionIds(body.apiKey.id)).toEqual(["test.global"]);
    });
    test(`${type}: an admin's key needs the global grant too`, async () => {
      const { body: withoutGrant } = await create(type, [], await cookie("admin"));
      expect(await readGlobal(credentials(withoutGrant.apiKey))).toBe(403);
      const { body: withGrant } = await create(type, ["test.global"], await cookie("admin"));
      expect(await readGlobal(credentials(withGrant.apiKey))).toBe(200);
    });
    test(`${type}: an admin's key uses admin-only routes only when it holds core.admin`, async () => {
      const { body: withoutGrant } = await create(type, ["test.global"], await cookie("admin"));
      const refused = await app.request("/admin", { headers: credentials(withoutGrant.apiKey) });
      expect(refused.status).toBe(403);
      expect(await refused.json()).toMatchObject({ code: "insufficient_permission" });
      const { body: withGrant } = await create(type, ["core.admin"], await cookie("admin"));
      expect(await readAdmin(credentials(withGrant.apiKey))).toBe(200);
      expect(await readAdmin(await cookie("admin"))).toBe(200);
    });
    test(`${type}: a key of a user who isn't an admin can't use admin-only routes, even holding core.admin`, async () => {
      await pool.query("INSERT INTO user_global_permissions (user_id, permission_id) VALUES ('owner', 'core.admin')");
      const { body } = await create(type, ["core.admin"]);
      expect(body.apiKey.permissionIds).toEqual(["core.admin"]);
      expect(await readAdmin(credentials(body.apiKey))).toBe(403);
      expect(await readAdmin(await cookie())).toBe(403);
    });
  });
  test("updates give and take a key's global grants with its team grants", async () => {
    await holdGlobal();
    const { body } = await create("basic", []);
    const headers = credentials(body.apiKey);
    expect((await update(body.apiKey.id, ["test.global", "test.read"])).status).toBe(200);
    expect([await readGlobal(headers), await read(headers)]).toEqual([200, 200]);
    const listed = (await (await app.request("/one/api-keys", { headers: await cookie() })).json()) as any;
    expect(listed.apiKeys[0].permissionIds.toSorted()).toEqual(["test.global", "test.read"]);
    expect((await update(body.apiKey.id, ["test.read"])).status).toBe(200);
    expect([await readGlobal(headers), await read(headers)]).toEqual([403, 200]);
  });
  test("a missing global permission answers 403 with insufficient_permission, to a key and to a browser session", async () => {
    const { body } = await create("basic", []);
    for (const headers of [credentials(body.apiKey), await cookie()]) {
      const response = await app.request("/global", { headers });
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({
        code: "insufficient_permission",
        errors: { root: ["This operation needs the test.global permission."] },
        success: false,
      });
    }
  });
  test("omitted grants leave out the owner's global permissions, which only a key asking for them gets", async () => {
    await holdGlobal();
    const { body: omitted } = await create("basic");
    expect(omitted.apiKey.permissionIds).not.toContain("test.global");
    expect(await readGlobal(credentials(omitted.apiKey))).toBe(403);
    const { body: asked } = await create("basic", ["test.global"]);
    expect(asked.apiKey.permissionIds).toEqual(["test.global"]);
    expect(await readGlobal(credentials(asked.apiKey))).toBe(200);
  });
  test("an admin's key without permissionIds gets no global permission", async () => {
    const { body } = await create("basic", undefined, await cookie("admin"));
    expect(body.apiKey.permissionIds).not.toContain("test.global");
    expect(await readGlobal(credentials(body.apiKey))).toBe(403);
  });
  test("a key gives a new key no global permission it lacks itself", async () => {
    await holdGlobal();
    const { body } = await create("basic", ["core.api_keys.write"]);
    const headers = credentials(body.apiKey);
    expect((await create("basic", ["test.global"], headers)).response.status).toBe(403);
    expect((await create("basic", undefined, headers)).body.apiKey.permissionIds).toEqual(["core.api_keys.write"]);
  });
  test("available permissions include the global ones the caller holds, marked as global", async () => {
    const available = async () => {
      const response = await app.request("/one/api-keys/available-permissions", { headers: await cookie() });

      return ((await response.json()) as any).permissions.filter((permission: any) => permission.scope === "global").map((permission: any) => permission.id);
    };
    expect(await available()).toEqual([]);
    await holdGlobal();
    expect(await available()).toEqual(["test.global"]);
  });
  test("deleting a key, removing its owner or its expiry deletes its global grants", async () => {
    await holdGlobal();
    const deleted = await create("basic", ["test.global"]);
    const removed = await create("basic", ["test.global"]);
    const expired = await create("jwt", ["test.global"]);
    await app.request(`/one/api-keys/${deleted.body.apiKey.id}`, { headers: await cookie(), method: "DELETE" });
    await pool.query("UPDATE api_keys SET expires_at = now() - interval '1 second' WHERE id = $1", [expired.body.apiKey.id]);
    expect(await deleteExpiredApiKeyPermissions()).toBe(1);
    expect((await pool.query("SELECT principal_id FROM principal_global_permissions")).rows).toEqual([{ principal_id: removed.body.apiKey.id }]);
    await removeTeamMember("one", "owner");
    expect((await pool.query("SELECT * FROM principal_global_permissions")).rows).toEqual([]);
  });
  test("deleting a team deletes its keys' global grants, not those of its members' keys in other teams", async () => {
    await holdGlobal();
    await create("basic", ["test.global"]);
    const other = await create("basic", ["test.global"], undefined, "two");
    await deleteTeam("one");
    expect((await pool.query("SELECT principal_id FROM principal_global_permissions")).rows).toEqual([{ principal_id: other.body.apiKey.id }]);
  });
  describe("a key issued for a team's signed assertion", () => {
    const TEAM_PERMISSIONS = ["core.team.manage", "test.read"];
    const issue = async (userId: string, teamId = "one") => {
      const { privateKey, publicKey } = await generateKeyPair("RS256");
      await pool.query("UPDATE teams SET client_assertion_jwks = $1 WHERE id = $2", [
        JSON.stringify({ keys: [{ ...(await exportJWK(publicKey)), alg: "RS256" }] }),
        teamId,
      ]);
      const assertion = await new SignJWT({ team_id: teamId, user_id: userId })
        .setProtectedHeader({ alg: "RS256" })
        .setAudience(`${process.env.BASE_URL}/api/core/oauth2/token`)
        .setExpirationTime("10m")
        .setIssuer(teamId)
        .setSubject(teamId)
        .sign(privateKey);
      const response = await core.request("/oauth2/token", {
        body: new URLSearchParams({ assertion, grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer" }),
        method: "POST",
      });

      return { body: (await response.json()) as any, status: response.status };
    };
    const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
    const status = async (path: string, headers: Record<string, string>) => (await app.request(path, { headers })).status;
    // As it was signed for an admin before these tokens stopped carrying admin access
    const olderToken = async ({ id }: { id: string }) =>
      bearer(await sign({ isAdmin: true, jti: id, sub: "admin", teamId: "one" }, new Date(Date.now() + 600_000)));

    // What the admin holds as a member of the team, which is all such a key acts with
    const ADMIN_MEMBER_PERMISSIONS = [...TEAM_PERMISSIONS, "core.api_keys.delete", "core.api_keys.read", "core.api_keys.write", "test.scoped"];

    beforeEach(async () => {
      await pool.query("INSERT INTO team_members (team_id, user_id) VALUES ('one', 'admin')");
      await pool.query("INSERT INTO user_permissions (user_id, team_id, permission_id) SELECT 'admin', 'one', unnest($1::text[])", [ADMIN_MEMBER_PERMISSIONS]);
    });

    test("never reaches another team, for an admin either", async () => {
      const { body } = await issue("admin");
      for (const headers of [bearer(body.access_token), await olderToken(body)]) {
        // As any key of another team is answered
        expect(await read(headers, "two")).toBe(401);
        expect(await status("/two/manage", headers)).toBe(401);
        expect(await status("/two/api-keys", headers)).toBe(401);
        expect(await readAdmin(headers)).toBe(403);
        expect(await readGlobal(headers)).toBe(403);
      }
    });

    test("keeps working in its own team, for a member and for an admin who is one", async () => {
      for (const userId of ["owner", "admin"]) {
        const { body, status: issued } = await issue(userId);
        expect(issued).toBe(200);
        expect(body).toMatchObject({ expires_in: expect.any(Number), id: expect.any(String), token_type: "Bearer" });
        expect(await getApiKeyPermissionIds(body.id)).toEqual(expect.arrayContaining(TEAM_PERMISSIONS));
        const headers = userId === "admin" ? [bearer(body.access_token), await olderToken(body)] : [bearer(body.access_token)];
        for (const header of headers) {
          expect(await read(header)).toBe(200);
          expect(await status("/one/manage", header)).toBe(200);
          expect(await status("/one/api-keys", header)).toBe(200);
          // Where the path names no team, the key's own is meant
          expect(await (await app.request("/team", { headers: header })).json()).toEqual({ team: "one" });
        }
      }
    });

    test("holds what its user holds as a member, for an admin too, also when more was stored on it", async () => {
      await pool.query("DELETE FROM user_permissions WHERE user_id = 'admin' AND permission_id <> 'test.read'");
      const { body } = await issue("admin");
      expect(await getApiKeyPermissionIds(body.id)).toEqual(["test.read"]);
      // As a key issued while it got every team permission of an admin
      await pool.query(
        "INSERT INTO principal_permissions (principal_type, principal_id, team_id, permission_id) SELECT 'api_key', $1, 'one', unnest($2::text[])",
        [body.id, ["core.api_keys.read", "core.team.manage"]]
      );
      for (const headers of [bearer(body.access_token), await olderToken(body)]) {
        expect(await read(headers)).toBe(200);
        expect(await status("/one/manage", headers)).toBe(403);
        expect(await status("/one/api-keys", headers)).toBe(403);
      }
    });

    test("ends when its user leaves the team, an admin too, and isn't issued for someone outside it", async () => {
      const { body } = await issue("admin");
      const older = await olderToken(body);
      await pool.query("DELETE FROM team_members WHERE user_id = 'admin'");
      expect(await read(bearer(body.access_token))).toBe(401);
      expect(await read(older)).toBe(401);
      expect((await issue("admin")).status).toBe(400);
    });

    test("holds no global permission, also when a migration stored them for its user", async () => {
      await pool.query("INSERT INTO user_global_permissions (user_id, permission_id) VALUES ('admin', 'test.global')");
      const own = await create("jwt", ["core.admin", "test.global"], await cookie("admin"));
      const { body } = await issue("admin");
      await pool.query(await readFile(adminMigration, "utf8"));
      await pool.query(
        "INSERT INTO principal_global_permissions (principal_type, principal_id, permission_id) VALUES ('api_key', $1, 'test.global') ON CONFLICT DO NOTHING",
        [body.id]
      );
      const { rows } = await pool.query("SELECT permission_id FROM principal_global_permissions WHERE principal_id = $1 ORDER BY 1", [body.id]);
      expect(rows.map((row) => row.permission_id)).toEqual(["core.admin", "test.global"]);
      for (const headers of [bearer(body.access_token), await olderToken(body)]) {
        expect(await readGlobal(headers)).toBe(403);
        expect(await read(headers)).toBe(200);
      }
      expect(await getApiKeyPermissionIds(body.id)).not.toContain("test.global");
      expect(await readGlobal(credentials(own.body.apiKey))).toBe(200);
    });

    test("can't create a key once the team stopped using assertions, nor give another one global permissions", async () => {
      const existing = await create("basic", ["test.read"], await cookie("admin"));
      const { body } = await issue("admin");
      await pool.query("UPDATE teams SET client_assertion_jwks = NULL");
      for (const headers of [bearer(body.access_token), await olderToken(body)]) {
        for (const type of ["basic", "jwt"] as const) {
          const refused = await create(type, undefined, headers);
          expect(refused.response.status).toBe(403);
          expect(refused.body.success).toBe(false);
        }
        expect((await update(existing.body.apiKey.id, ["core.admin"], headers)).status).toBe(403);
        expect(await read(headers)).toBe(200);
      }
      // Everyone else can create keys again
      expect((await create("basic")).response.status).toBe(200);
    });

    test("can't create a key either when its own is deleted while the request is on its way", async () => {
      const [first, second] = [(await issue("admin")).body, (await issue("admin")).body];
      await pool.query("UPDATE teams SET client_assertion_jwks = NULL");
      const finish = await holdRequest(app, "POST", "/one/api-keys", bearer(first.access_token));
      expect((await app.request(`/one/api-keys/${first.id}`, { headers: bearer(second.access_token), method: "DELETE" })).status).toBe(200);
      expect((await finish({ name: "Mine", type: "basic" })).status).toBe(403);
      expect((await pool.query("SELECT id FROM api_keys")).rows).toEqual([{ id: second.id }]);
    });

    test("can't give an admin's own key more, only less, and changes a member's own key as before", async () => {
      const change = async (keyId: string, body: unknown, headers: Record<string, string>) =>
        (await app.request(`/one/api-keys/${keyId}/permissions`, {
          body: JSON.stringify(body),
          headers: { ...headers, "Content-Type": "application/json" },
          method: "PUT",
        })).status;
      const limited = [{ access: "selected", resourceIds: ["thing_a"], resourceType: "test.thing" }];
      const own = (await create("basic", ["test.read"], await cookie("admin"))).body.apiKey;
      const scoped = (await create("basic", ["test.scoped", "test.read"], await cookie("admin"))).body.apiKey;
      expect(await change(scoped.id, { permissionIds: ["test.scoped", "test.read"], resourceScopes: limited }, await cookie("admin"))).toBe(200);
      const memberKey = (await create("basic", ["test.read"])).body.apiKey;

      const { body } = await issue("admin");
      for (const headers of [bearer(body.access_token), await olderToken(body)]) {
        expect(await change(own.id, { permissionIds: ["core.team.manage", "test.read"] }, headers)).toBe(403);
        expect(await change(scoped.id, { permissionIds: ["test.scoped", "test.read"], resourceScopes: [{ access: "all", resourceType: "test.thing" }] }, headers)).toBe(403);
        expect(await status("/two/manage", credentials(own))).toBe(403);
        expect(await getApiKeyPermissionIds(own.id)).toEqual(["test.read"]);
        expect(await change(own.id, { permissionIds: ["test.read"] }, headers)).toBe(200);
        expect(await change(scoped.id, { permissionIds: ["test.scoped"] }, headers)).toBe(200);
      }
      expect(await change(own.id, { permissionIds: [] }, bearer(body.access_token))).toBe(200);

      const member = bearer((await issue("owner")).body.access_token);
      expect(await change(memberKey.id, { permissionIds: ["core.team.manage", "test.read"] }, member)).toBe(200);
      expect(await status("/one/manage", credentials(memberKey))).toBe(200);
    });

    test("isn't mistaken for a Basic key of the same name", async () => {
      const own = (await create("basic", ["core.admin"], await cookie("admin"))).body.apiKey;
      await pool.query("UPDATE api_keys SET name = $1 WHERE id = $2", [CLIENT_ASSERTION_KEY_NAME, own.id]);
      expect(await readAdmin(credentials(own))).toBe(200);
    });

    test("says nothing about its user's other teams", async () => {
      await pool.query("INSERT INTO user_global_permissions (user_id, permission_id) VALUES ('admin', 'test.global'), ('owner', 'test.global')");
      await pool.query(`INSERT INTO completed_onboarding_steps (user_id, team_id, step_id) VALUES
        ('owner', 'one', 'here'), ('owner', 'two', 'elsewhere')`);
      const ask = async (path: string, headers: Record<string, string>) => (await (await core.request(path, { headers })).json()) as any;
      const ids = (teams: { id: string }[]) => teams.map(({ id }) => id).toSorted();
      const admin = (await issue("admin")).body;
      for (const headers of [bearer(admin.access_token), await olderToken(admin)]) {
        const { data } = await ask("/auth/me", headers);
        expect(data).toMatchObject({ email: "admin@example.com", globalPermissions: [], id: "admin", isAdmin: false });
        expect(ids(data.teams)).toEqual(["one"]);
        expect(ids((await ask("/auth/teams", headers)).data)).toEqual(["one"]);
      }
      const member = bearer((await issue("owner")).body.access_token);
      const { data } = await ask("/auth/me", member);
      expect(ids(data.teams)).toEqual(["one"]);
      expect(Object.keys(data.teamPermissions)).toEqual(["one"]);
      expect(data.globalPermissions).toEqual([]);
      expect(new Set(data.completedOnboardingSteps.map((step: { stepId: string }) => step.stepId))).toEqual(new Set(["here"]));
      expect(ids((await ask("/auth/teams", member)).data)).toEqual(["one"]);
      // A browser session still sees all of it
      expect(ids((await ask("/auth/me", await cookie())).data.teams)).toEqual(["one", "two"]);
      const asAdmin = (await ask("/auth/me", await cookie("admin"))).data;
      expect(asAdmin).toMatchObject({ globalPermissions: ["test.global"], isAdmin: true });
      expect(ids(asAdmin.teams)).toEqual(["one", "two"]);
    });

    test("leaves an admin's own keys as they are", async () => {
      const own = await create("jwt", undefined, await cookie("admin"));
      expect(await read(credentials(own.body.apiKey), "two")).toBe(200);
    });
  });
  test("a key issued for a team's signed assertion gets no global permission", async () => {
    await holdGlobal();
    const { privateKey, publicKey } = await generateKeyPair("RS256");
    await pool.query("UPDATE teams SET client_assertion_jwks = $1 WHERE id = 'one'", [
      JSON.stringify({ keys: [{ ...(await exportJWK(publicKey)), alg: "RS256" }] }),
    ]);
    const assertion = await new SignJWT({ team_id: "one", user_id: "owner" })
      .setProtectedHeader({ alg: "RS256" })
      .setAudience(`${process.env.BASE_URL}/api/core/oauth2/token`)
      .setExpirationTime("10m")
      .setIssuer("one")
      .setSubject("one")
      .sign(privateKey);
    const response = await core.request("/oauth2/token", {
      body: new URLSearchParams({ assertion, grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer" }),
      method: "POST",
    });
    expect(response.status).toBe(200);
    const headers = { Authorization: `Bearer ${((await response.json()) as any).access_token}` };
    expect(await read(headers)).toBe(200);
    expect(await readGlobal(headers)).toBe(403);
  });
  test("the migration gives existing keys their owner's global permissions, expired keys none", async () => {
    await pool.query("DROP TABLE principal_global_permissions");
    await holdGlobal();
    // No package registers it any more, so the key doesn't list it
    await pool.query("INSERT INTO user_global_permissions (user_id, permission_id) VALUES ('owner', 'test.retired')");
    await pool.query(`INSERT INTO api_keys (id, name, user_id, team_id, type, secret_hash, expires_at) VALUES
      ('legacy_basic', 'Legacy basic', 'owner', 'one', 'basic', $1, NULL),
      ('legacy_jwt', 'Legacy JWT', 'owner', 'one', 'jwt', '', now() AT TIME ZONE 'UTC' + interval '1 hour'),
      ('legacy_expired', 'Legacy expired', 'owner', 'one', 'jwt', '', now() AT TIME ZONE 'UTC' - interval '1 hour'),
      ('legacy_other', 'Legacy other', 'other', 'one', 'basic', 'unused', NULL)`,
      [await bcrypt.hash("legacy-secret", 4)]);
    await pool.query(await readFile(globalMigration, "utf8"));
    const { rows } = await pool.query("SELECT principal_id, permission_id FROM principal_global_permissions ORDER BY principal_id, permission_id");
    expect(rows).toEqual([
      { permission_id: "test.global", principal_id: "legacy_basic" },
      { permission_id: "test.retired", principal_id: "legacy_basic" },
      { permission_id: "test.global", principal_id: "legacy_jwt" },
      { permission_id: "test.retired", principal_id: "legacy_jwt" },
    ]);
    expect(await readGlobal({ Authorization: `Basic ${btoa("legacy_basic:legacy-secret")}` })).toBe(200);
    expect(await getApiKeyPermissionIds("legacy_basic")).toEqual(["test.global"]);
  });
  test("the core.admin migration gives existing admin keys core.admin, not expired ones or other users' keys", async () => {
    await pool.query(`INSERT INTO api_keys (id, name, user_id, team_id, type, secret_hash, expires_at) VALUES
      ('admin_basic', 'Admin basic', 'admin', 'one', 'basic', $1, NULL),
      ('admin_jwt', 'Admin JWT', 'admin', 'one', 'jwt', '', now() AT TIME ZONE 'UTC' + interval '1 hour'),
      ('admin_expired', 'Admin expired', 'admin', 'one', 'jwt', '', now() AT TIME ZONE 'UTC' - interval '1 hour'),
      ('owner_basic', 'Owner basic', 'owner', 'one', 'basic', 'unused', NULL)`,
      [await bcrypt.hash("admin-secret", 4)]);
    await pool.query(await readFile(adminMigration, "utf8"));
    const { rows } = await pool.query("SELECT granted_by_user_id, permission_id, principal_id FROM principal_global_permissions ORDER BY principal_id");
    expect(rows).toEqual([
      { granted_by_user_id: "admin", permission_id: "core.admin", principal_id: "admin_basic" },
      { granted_by_user_id: "admin", permission_id: "core.admin", principal_id: "admin_jwt" },
    ]);
    expect(await readAdmin({ Authorization: `Basic ${btoa("admin_basic:admin-secret")}` })).toBe(200);
  });
});

describe("verify-auth", () => {
  const verify = async (headers: Record<string, string>) => {
    const response = await core.request("/auth/verify", { headers });

    return { body: await response.json() as any, status: response.status };
  };

  beforeEach(async () => {
    await pool.query("TRUNCATE users, teams, principal_permissions CASCADE");
    await seed();
  });
  (["basic", "jwt"] as const).forEach((type) => {
    test(`${type}: returns the key's team with the permissions put on the key`, async () => {
      const { body } = await create(type, ["test.write", "test.read"]);
      expect(await verify(credentials(body.apiKey))).toEqual({
        body: { success: true, teams: [credentialTeam("one", "One", ["test.read", "test.write"])] },
        status: 200,
      });
    });
    test(`${type}: returns the owner's permissions for a key created without any`, async () => {
      const { body } = await create(type);
      expect((await verify(credentials(body.apiKey))).body.teams[0].permissions).toEqual([
        "core.api_keys.delete",
        "core.api_keys.read",
        "core.api_keys.write",
        "core.team.manage",
        "test.read",
        "test.write",
      ]);
    });
    test(`${type}: returns an empty list for a key without permissions`, async () => {
      const { body } = await create(type, []);
      expect((await verify(credentials(body.apiKey))).body.teams[0].permissions).toEqual([]);
    });
    test(`${type}: leaves out a permission the owner lost, as the operations refuse it`, async () => {
      const { body } = await create(type, ["test.read", "test.write"]);
      const headers = credentials(body.apiKey);
      await pool.query("DELETE FROM user_permissions WHERE user_id = 'owner' AND team_id = 'one' AND permission_id = 'test.read'");
      expect((await verify(headers)).body.teams[0].permissions).toEqual(["test.write"]);
      expect(await read(headers)).toBe(403);
    });
  });
  test("an admin's key returns the permissions put on it", async () => {
    const { body } = await create("basic", ["core.team.manage", "test.other"], await cookie("admin"));
    expect((await verify(credentials(body.apiKey))).body.teams[0].permissions).toEqual(["core.team.manage", "test.other"]);
  });
  test("a signed-in session answers without teams", async () => {
    expect(await verify(await cookie())).toEqual({ body: { success: true }, status: 200 });
  });
});

// Every team route Core mounts, with the permission it requires
const TEAM_ROUTE_PERMISSIONS: Record<string, string> = {
  "DELETE /:teamId/api-keys/:apiKeyId": "core.api_keys.delete",
  "DELETE /:teamId/rules/:id": "core.rules.delete",
  "DELETE /auth/teams/:teamId": "core.team.manage",
  "DELETE /auth/teams/:teamId/logo": "core.team.manage",
  "DELETE /auth/teams/:teamId/members/:userId": "core.team.manage",
  "DELETE /auth/teams/:teamId/members/:userId/permissions/:permissionId": "core.team.manage",
  "DELETE /auth/teams/:teamId/roles/:roleId": "core.team.manage",
  "GET /:teamId/api-keys": "core.api_keys.read",
  "GET /:teamId/api-keys/available-permissions": "core.api_keys.write",
  "GET /:teamId/api-keys/is-creation-permitted": "core.api_keys.read",
  "GET /:teamId/api-keys/resource-scope-types": "core.api_keys.write",
  "GET /:teamId/rules": "core.rules.read",
  "GET /:teamId/rules/:id": "core.rules.read",
  "GET /:teamId/rules/:id/deliveries": "core.rules.read",
  "GET /:teamId/rules/webhook-health": "core.rules.read",
  "GET /auth/teams/:teamId/members": "core.members.read",
  "GET /auth/teams/:teamId/members/:userId/permissions": "core.team.manage",
  "GET /auth/teams/:teamId/members/:userId/permissions/:permissionId": "core.team.manage",
  "GET /auth/teams/:teamId/members/:userId/roles": "core.team.manage",
  "GET /auth/teams/:teamId/permissions": "core.team.manage",
  "GET /auth/teams/:teamId/roles": "core.team.manage",
  "GET /auth/teams/:teamId/roles/:roleId": "core.team.manage",
  "PATCH /:teamId/rules/:id": "core.rules.write",
  "POST /:teamId/api-keys": "core.api_keys.write",
  "POST /:teamId/rules": "core.rules.write",
  "POST /:teamId/rules/:id/deliveries/:ruleActionDeliveryId/retry": "core.rules.write",
  "POST /auth/teams/:teamId/logo": "core.team.manage",
  "POST /auth/teams/:teamId/members": "core.team.manage",
  "POST /auth/teams/:teamId/members/:userId/permissions": "core.team.manage",
  "POST /auth/teams/:teamId/roles": "core.team.manage",
  "PUT /:teamId/api-keys/:apiKeyId/permissions": "core.api_keys.write",
  "PUT /auth/teams/:teamId": "core.team.manage",
  "PUT /auth/teams/:teamId/members/:userId/roles": "core.team.manage",
  "PUT /auth/teams/:teamId/roles/:roleId": "core.team.manage",
};

describe("Core team routes", () => {
  beforeEach(async () => {
    await pool.query("TRUNCATE users, teams, principal_global_permissions, principal_permissions CASCADE");
    await seed();
  });
  test("only a browser session creates a team, not a key", async () => {
    const { body } = await create("basic", []);
    const postTeam = async (headers: Record<string, string>) => core.request("/auth/teams", {
      body: JSON.stringify({ name: "Pet sitters" }),
      headers: { ...headers, "Content-Type": "application/json" },
      method: "POST",
    });

    expect((await postTeam(credentials(body.apiKey))).status).toBe(403);
    expect((await postTeam(await cookie())).status).toBe(200);
  });
  test("the table lists every team route Core mounts", () => {
    const mounted = new Set(core.routes.filter((route) => route.method !== "ALL" && route.path.includes(":teamId")).map((route) => `${route.method} ${route.path}`));
    expect([...mounted].toSorted()).toEqual(Object.keys(TEAM_ROUTE_PERMISSIONS).toSorted());
  });
  test("each team route refuses a key without its permission, naming it", async () => {
    const { body } = await create("basic", []);
    const headers = { ...credentials(body.apiKey), "Content-Type": "application/json" };
    const refusals = await Promise.all(Object.keys(TEAM_ROUTE_PERMISSIONS).map(async (route) => {
      const [method, path] = route.split(" ") as [string, string];
      const response = await core.request(path.replace(":teamId", "one").replace(/:\w+/g, "unknown"), {
        body: ["GET", "DELETE"].includes(method) ? undefined : "{}",
        headers,
        method,
      });
      const json = (await response.json()) as any;

      return [route, response.status, json.code, JSON.stringify(json.errors).includes(TEAM_ROUTE_PERMISSIONS[route]!)];
    }));
    expect(refusals).toEqual(Object.keys(TEAM_ROUTE_PERMISSIONS).map((route) => [route, 403, "insufficient_permission", true]));
  });
  (["basic", "jwt"] as const).forEach((type) => {
    test(`${type}: a key without permissions reads the event types, which are the same for every team`, async () => {
      const { body } = await create(type, []);
      const headers = credentials(body.apiKey);
      expect((await core.request("/event-types", { headers })).status).toBe(200);
      expect((await core.request("/event-types/unknown", { headers })).status).toBe(404);
    });
  });
  test("the creator of a team gets the member permissions and can manage it", async () => {
    const team = await createTeam("owner", { name: "Three" });
    const { rows } = await pool.query("SELECT permission_id FROM user_permissions WHERE team_id = $1 ORDER BY permission_id", [team.id]);
    expect(rows.map((row) => row.permission_id)).toEqual([...CORE_MEMBER_PERMISSIONS, "core.team.manage"].toSorted());
  });
  test("an admin can put every team and global permission on a key", async () => {
    const response = await app.request("/one/api-keys/available-permissions", { headers: await cookie("admin") });
    const ids = ((await response.json()) as any).permissions.map((permission: any) => permission.id);
    expect(ids).toEqual([...CORE_MEMBER_PERMISSIONS, "core.admin", "core.team.manage", "test.global", "test.other", "test.read", "test.scoped", "test.scoped_write", "test.write"].toSorted());
  });
});
