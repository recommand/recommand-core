import { beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import type { AuthenticatedUserContext } from "../../lib/auth-middleware";
import { pool, useTestDatabase } from "./harness";

process.env.JWT_SECRET = "oauth-connected-apps-test-only-signing-key";
process.env.BASE_URL = "https://recommand.example.com";
const { createSession } = await import("../../lib/session");
const { default: connectedApps } = await import("../../api/oauth/connected-apps");
const { findClient } = await import("../../data/oauth-clients");
const { createGrant } = await import("../../data/oauth-grants");
const { issueTokens, rotateRefreshToken } = await import("../../data/oauth-tokens");
const { requireTeamAccess } = await import("../../lib/auth-middleware");
const { registerPermission, registerResourceScopeType } = await import("../../lib/permissions");

registerPermission({ delegation: "all", id: "test.read", name: "Read", prerequisiteActorPermissionIds: [] });
registerPermission({ delegation: "all", id: "test.write", name: "Write", prerequisiteActorPermissionIds: [] });
registerPermission({ id: "test.global", name: "Global", prerequisiteActorPermissionIds: [], scope: "global" });
// About the team's things, which a consent can limit it to. Only two of them still have a name
registerPermission({ delegation: "all", id: "test.things", name: "Things", prerequisiteActorPermissionIds: [], resourceScopeType: "test.thing" });
registerPermission({ delegation: "all", id: "test.things_write", name: "Things write", prerequisiteActorPermissionIds: [], resourceScopeType: "test.thing" });
let things = ["thing_a", "thing_b", "thing_c"];
registerResourceScopeType({
  id: "test.thing",
  listResources: async () => things.map((id) => ({ id, name: id.replace("thing_", "Thing ").toUpperCase() })),
  name: "Things",
  readPermissionId: "test.things",
});

const app = new Hono<AuthenticatedUserContext>();
app.get("/login/:userId", async (c) => {
  await createSession(c, { id: c.req.param("userId"), isAdmin: false }, "password");

  return c.json({ ok: true });
});
app.get("/:teamId/access", requireTeamAccess(), (c) => c.json({ ok: true }));
app.route("/", connectedApps);

useTestDatabase();
beforeEach(async () => {
  await pool.query("TRUNCATE users, teams, oauth_clients, principal_permissions, principal_global_permissions, audit_events CASCADE");
  await pool.query(`INSERT INTO users (id, email, password_hash, is_admin) VALUES
    ('member', 'member@example.com', 'unused', false),
    ('other', 'other@example.com', 'unused', false),
    ('admin', 'admin@example.com', 'unused', true)`);
  await pool.query("INSERT INTO teams (id, name) VALUES ('one', 'One'), ('two', 'Two')");
  await pool.query(`INSERT INTO team_members (team_id, user_id) VALUES
    ('one', 'member'), ('two', 'member'), ('one', 'other')`);
  await pool.query(`INSERT INTO user_permissions (user_id, team_id, permission_id) VALUES
    ('member', 'one', 'test.read'), ('member', 'one', 'test.write'), ('member', 'two', 'test.read'), ('other', 'one', 'test.read')`);
  await pool.query("INSERT INTO user_global_permissions (user_id, permission_id) VALUES ('admin', 'test.global')");
  await pool.query(`INSERT INTO oauth_clients (id, kind, allowed_permissions, name, grant_types, redirect_uris, token_endpoint_auth_method, metadata_fetched_at) VALUES
    ('dcr_app', 'dynamic', NULL, 'Example', '{authorization_code}', '{https://app.example.com/callback}', 'none', NULL),
    ('https://cli.example.com/client.json', 'dynamic', NULL, NULL, '{authorization_code}', '{http://127.0.0.1/callback}', 'none', now()),
    ('first_party_cli', 'first_party', '{test.global}', 'Support CLI', '{authorization_code,refresh_token}', '{http://127.0.0.1/callback}', 'none', NULL),
    ('first_party_app', 'first_party', NULL, 'Desktop', '{authorization_code,refresh_token}', '{http://127.0.0.1/callback}', 'none', NULL)`);
});

const grantFor = async (userId: string, teamIds: string[], permissionIds: string[], clientId = "dcr_app") => {
  const client = (await findClient(clientId))!;
  const { grant } = await createGrant({ client, permissionIds, teamIds, userId });

  return grant;
};
const cookie = async (userId = "member") => {
  const response = await app.request(`/login/${userId}`);

  return { Cookie: response.headers.get("set-cookie")!.split(";")[0]! };
};
const list = async (headers: Record<string, string>) => {
  const response = await app.request("/oauth/connected-apps", { headers });

  return { body: (await response.json()) as any, status: response.status };
};
const disconnect = async (clientId: string, userId = "member") => {
  const response = await app.request(`/oauth/connected-apps?clientId=${encodeURIComponent(clientId)}`, {
    headers: await cookie(userId),
    method: "DELETE",
  });

  return response.status;
};
const activeGrantIds = async (userId = "member") => {
  const { rows } = await pool.query("SELECT id FROM oauth_grants WHERE user_id = $1", [userId]);

  return rows.map((row) => row.id);
};

describe("listing connected apps", () => {
  test("shows the user's apps, newest first, with what each reaches per team", async () => {
    const older = await grantFor("member", ["one", "two"], ["test.read", "test.write"]);
    await pool.query("UPDATE oauth_grants SET created_at = now() - interval '1 day' WHERE id = $1", [older.id]);
    await grantFor("member", ["two"], ["test.read"], "https://cli.example.com/client.json");
    await grantFor("other", ["one"], ["test.read"]);

    const { body } = await list(await cookie());
    expect(body.apps).toMatchObject([
      {
        client: { host: "cli.example.com", id: "https://cli.example.com/client.json", name: null },
        teams: [{ id: "two", name: "Two", permissions: [{ delegation: "all", id: "test.read", name: "Read", resource: null }] }],
      },
      {
        client: { host: null, id: "dcr_app", name: "Example" },
        teams: [
          {
            id: "one",
            permissions: [
              { delegation: "all", id: "test.read", name: "Read", resource: null },
              { delegation: "all", id: "test.write", name: "Write", resource: null },
            ],
          },
          { id: "two", permissions: [{ delegation: "all", id: "test.read", name: "Read", resource: null }] },
        ],
      },
    ]);
  });

  test("shows an app connected more than once as one app, with what it holds altogether", async () => {
    // Connected on two devices: a first-party app keeps the grant of each
    const first = await grantFor("member", ["one"], ["test.read", "test.write"], "first_party_app");
    await pool.query("UPDATE oauth_grants SET created_at = now() - interval '1 day', last_used_at = now() - interval '1 hour' WHERE id = $1", [
      first.id,
    ]);
    await grantFor("member", ["one", "two"], ["test.read"], "first_party_app");

    const { body } = await list(await cookie());
    const { rows } = await pool.query("SELECT created_at, last_used_at FROM oauth_grants WHERE id = $1", [first.id]);
    expect(body.apps).toEqual([
      {
        client: { firstParty: true, host: null, id: "first_party_app", name: "Desktop", uri: null },
        connectedAt: rows[0].created_at.toISOString(),
        globalPermissions: [],
        lastUsedAt: rows[0].last_used_at.toISOString(),
        teams: [
          {
            id: "one",
            name: "One",
            permissions: [
              { delegation: "all", id: "test.read", name: "Read", resource: null },
              { delegation: "all", id: "test.write", name: "Write", resource: null },
            ],
            resourceScopeTypes: [],
          },
          {
            id: "two",
            name: "Two",
            permissions: [{ delegation: "all", id: "test.read", name: "Read", resource: null }],
            resourceScopeTypes: [],
          },
        ],
      },
    ]);
  });

  test("shows which of a team's resources an app was limited to, by name", async () => {
    await pool.query("INSERT INTO user_permissions (user_id, team_id, permission_id) VALUES ('member', 'one', 'test.things'), ('member', 'two', 'test.things')");
    const client = (await findClient("first_party_app"))!;
    const connect = (resourceIds: string[], teamIds = ["one"]) =>
      createGrant({
        client,
        permissionIds: ["test.read", "test.things"],
        resourceScopes: [{ resourceIds, resourceType: "test.thing", teamId: "one" }],
        teamIds,
        userId: "member",
      });
    await connect(["thing_b"]);
    // Connected again for another of them, and for the whole of another team
    await connect(["thing_c", "thing_a"], ["one", "two"]);
    things = ["thing_a", "thing_b"];

    const { body } = await list(await cookie());
    expect(body.apps).toHaveLength(1);
    expect(body.apps[0].teams).toEqual([
      {
        id: "one",
        name: "One",
        permissions: [
          { delegation: "all", id: "test.read", name: "Read", resource: null },
          { delegation: "all", id: "test.things", name: "Things", resource: null },
        ],
        resourceScopeTypes: [
          {
            id: "test.thing",
            name: "Things",
            resources: [
              { id: "thing_a", name: "THING A" },
              { id: "thing_b", name: "THING B" },
              { id: "thing_c", name: "thing_c" },
            ],
          },
        ],
      },
      {
        id: "two",
        name: "Two",
        permissions: [
          { delegation: "all", id: "test.read", name: "Read", resource: null },
          { delegation: "all", id: "test.things", name: "Things", resource: null },
        ],
        resourceScopeTypes: [],
      },
    ]);
    things = ["thing_a", "thing_b", "thing_c"];

    // Connected once more for the whole team, the app reaches all of them
    await createGrant({ client, permissionIds: ["test.things"], teamIds: ["one"], userId: "member" });
    const whole = (await list(await cookie())).body.apps[0].teams[0];
    expect(whole.resourceScopeTypes).toEqual([]);
  });

  test("doesn't call an app limited when one of its grants reaches the whole team with another permission", async () => {
    await pool.query("INSERT INTO user_permissions (user_id, team_id, permission_id) VALUES ('member', 'one', 'test.things'), ('member', 'one', 'test.things_write')");
    const client = (await findClient("first_party_app"))!;
    await createGrant({
      client,
      permissionIds: ["test.things"],
      resourceScopes: [{ resourceIds: ["thing_a"], resourceType: "test.thing", teamId: "one" }],
      teamIds: ["one"],
      userId: "member",
    });
    expect((await list(await cookie())).body.apps[0].teams[0].resourceScopeTypes).toEqual([
      { id: "test.thing", name: "Things", resources: [{ id: "thing_a", name: "THING A" }] },
    ]);

    await createGrant({ client, permissionIds: ["test.things_write"], teamIds: ["one"], userId: "member" });
    const [team] = (await list(await cookie())).body.apps[0].teams;
    expect(team.permissions.map((permission: { id: string }) => permission.id).toSorted()).toEqual(["test.things", "test.things_write"]);
    expect(team.resourceScopeTypes).toEqual([]);
  });

  test("shows a grant as limited when one of its permissions about those resources was stored for the whole team", async () => {
    await pool.query("INSERT INTO user_permissions (user_id, team_id, permission_id) VALUES ('member', 'one', 'test.things'), ('member', 'one', 'test.things_write')");
    const { grant } = await createGrant({
      client: (await findClient("dcr_app"))!,
      permissionIds: ["test.things", "test.things_write"],
      resourceScopes: [{ resourceIds: ["thing_a"], resourceType: "test.thing", teamId: "one" }],
      teamIds: ["one"],
      userId: "member",
    });
    // As an update leaves a grant when a permission only then becomes about a kind of resource
    await pool.query("UPDATE principal_permissions SET resource_scope_access = 'all' WHERE principal_id = $1 AND permission_id = 'test.things_write'", [grant.id]);
    await pool.query("DELETE FROM principal_permission_resource_scopes WHERE principal_id = $1 AND permission_id = 'test.things_write'", [grant.id]);

    expect((await list(await cookie())).body.apps[0].teams[0].resourceScopeTypes).toEqual([
      { id: "test.thing", name: "Things", resources: [{ id: "thing_a", name: "THING A" }] },
    ]);
  });

  test("shows a registered app with what it was granted last, and an app named by its metadata document with what it holds altogether", async () => {
    await grantFor("member", ["one"], ["test.read", "test.write"]);
    await grantFor("member", ["one"], ["test.read"]);
    await grantFor("member", ["one"], ["test.read", "test.write"], "https://cli.example.com/client.json");
    await grantFor("member", ["one"], ["test.read"], "https://cli.example.com/client.json");

    const { body } = await list(await cookie());
    const held = Object.fromEntries(
      body.apps.map((app: any) => [app.client.id, app.teams.map((team: any) => team.permissions.map((permission: { id: string }) => permission.id))])
    );
    expect(held).toEqual({ dcr_app: [["test.read"]], "https://cli.example.com/client.json": [["test.read", "test.write"]] });
  });

  test("shows and disconnects a first-party app with global permissions", async () => {
    await grantFor("admin", [], ["test.global"], "first_party_cli");
    const { body } = await list(await cookie("admin"));
    expect(body.apps).toMatchObject([
      {
        client: { firstParty: true, host: null, id: "first_party_cli", name: "Support CLI", uri: null },
        globalPermissions: [{ delegation: "all", id: "test.global", name: "Global", resource: null }],
        teams: [],
      },
    ]);
    expect(await disconnect("first_party_cli", "admin")).toBe(200);
    expect((await list(await cookie("admin"))).body.apps).toEqual([]);
  });

  test("leaves out a global permission the first-party app no longer allows", async () => {
    await grantFor("admin", [], ["test.global"], "first_party_cli");
    await pool.query("UPDATE oauth_clients SET allowed_permissions = '{}' WHERE id = 'first_party_cli'");
    const { body } = await list(await cookie("admin"));
    expect(body.apps).toMatchObject([{ client: { id: "first_party_cli" }, globalPermissions: [], teams: [] }]);
  });

  test("leaves out a team permission the first-party app no longer allows", async () => {
    await pool.query("UPDATE oauth_clients SET allowed_permissions = '{test.read,test.write}' WHERE id = 'first_party_cli'");
    await grantFor("member", ["one"], ["test.read", "test.write"], "first_party_cli");
    await pool.query("UPDATE oauth_clients SET allowed_permissions = '{test.read}' WHERE id = 'first_party_cli'");
    const { body } = await list(await cookie());
    expect(body.apps).toMatchObject([{ client: { id: "first_party_cli" }, teams: [{ id: "one", permissions: [{ id: "test.read" }] }] }]);
    expect(body.apps[0].teams[0].permissions).toHaveLength(1);
  });

  test("shows when each app last used its access", async () => {
    const grant = await grantFor("member", ["one"], ["test.read"]);
    const { accessToken, refreshToken } = (await issueTokens({ grantId: grant.id, resources: [], withRefreshToken: true }))!;
    const lastUsedAt = async () => (await list(await cookie())).body.apps[0].lastUsedAt;
    expect(await lastUsedAt()).toBeNull();

    const response = await app.request("/one/access", { headers: { Authorization: `Bearer ${accessToken}` } });
    expect(response.status).toBe(200);
    expect(Date.now() - Date.parse(await lastUsedAt())).toBeLessThan(60_000);

    await pool.query("UPDATE oauth_grants SET last_used_at = now() - interval '1 day'");
    expect((await rotateRefreshToken(refreshToken!, "dcr_app")).type).toBe("rotated");
    expect(Date.now() - Date.parse(await lastUsedAt())).toBeLessThan(60_000);
  });

  test("leaves out disconnected apps", async () => {
    await grantFor("member", ["one"], ["test.read"]);
    expect(await disconnect("dcr_app")).toBe(200);
    expect((await list(await cookie())).body.apps).toEqual([]);
  });

  test("isn't open to the user's API keys", async () => {
    const secretHash = await Bun.password.hash("secret_key", { algorithm: "bcrypt", cost: 4 });
    await pool.query("INSERT INTO api_keys (id, name, user_id, team_id, type, secret_hash) VALUES ('key', 'key', 'member', 'one', 'basic', $1)", [secretHash]);
    expect((await list({ Authorization: `Basic ${btoa("key:secret_key")}` })).status).toBe(403);
  });

  test("isn't open to the apps themselves", async () => {
    const grant = await grantFor("member", ["one"], ["test.read"]);
    const { accessToken } = (await issueTokens({ grantId: grant.id, resources: [], withRefreshToken: false }))!;
    expect((await list({ Authorization: `Bearer ${accessToken}` })).status).toBe(403);
  });
});

describe("disconnecting an app", () => {
  test("ends the access of every time it was connected, at once", async () => {
    const first = await grantFor("member", ["one"], ["test.read"]);
    const second = await grantFor("member", ["two"], ["test.read"]);
    await issueTokens({ grantId: first.id, resources: [], withRefreshToken: true });
    await issueTokens({ grantId: second.id, resources: [], withRefreshToken: true });
    const other = await grantFor("member", ["one"], ["test.read"], "https://cli.example.com/client.json");
    expect(await disconnect("dcr_app")).toBe(200);

    expect(await activeGrantIds()).toEqual([other.id]);
    expect((await pool.query("SELECT * FROM oauth_access_tokens")).rows).toEqual([]);
    expect((await pool.query("SELECT * FROM oauth_refresh_tokens")).rows).toEqual([]);
    const { rows: audits } = await pool.query(
      "SELECT action, object_id, reason_code FROM audit_events WHERE object_type = 'core.oauth_grant' ORDER BY object_id"
    );
    expect(audits).toEqual(
      [first.id, second.id].toSorted().map((grantId) => ({ action: "revoke_access", object_id: grantId, reason_code: "user_revoked" }))
    );
  });

  test("takes an app identified by its metadata document's URL", async () => {
    await grantFor("member", ["one"], ["test.read"], "https://cli.example.com/client.json");
    expect(await disconnect("https://cli.example.com/client.json")).toBe(200);
    expect(await activeGrantIds()).toEqual([]);
  });

  test("can't touch another user's app", async () => {
    const grant = await grantFor("other", ["one"], ["test.read"]);
    expect(await disconnect("dcr_app")).toBe(404);
    expect(await disconnect("unknown_app")).toBe(404);
    expect(await activeGrantIds("other")).toEqual([grant.id]);
  });
});
