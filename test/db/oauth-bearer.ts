import { beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { decodeJwt, generateKeyPair, SignJWT } from "jose";
import { createHash } from "node:crypto";
import type { AuthenticatedUserContext } from "../../lib/auth-middleware";
import { pool, useTestDatabase } from "./harness";

process.env.JWT_SECRET = "oauth-bearer-test-only-signing-key";
process.env.BASE_URL = "https://recommand.example.com";
const { default: apiKeys } = await import("../../api/api-keys");
const { default: rules } = await import("../../api/rules");
const { default: core } = await import("../../index");
const { findClient } = await import("../../data/oauth-clients");
const { createGrant, deleteGrant } = await import("../../data/oauth-grants");
const { issueTokens } = await import("../../data/oauth-tokens");
const { requireAdmin, requireAuth, requireTeamAccess } = await import("../../lib/auth-middleware");
const { registerPermission, registerResourceScopeType } = await import("../../lib/permissions");
const { requireGlobalPermission, requirePermission } = await import("../../lib/permissions/permission-middleware");

registerPermission({ delegation: "all", id: "test.read", name: "Read", prerequisiteActorPermissionIds: [] });
registerPermission({ delegation: "all", id: "test.write", name: "Write", prerequisiteActorPermissionIds: [] });
registerPermission({ id: "test.global", name: "Global", prerequisiteActorPermissionIds: [], scope: "global" });
registerPermission({ id: "test.global_other", name: "Global other", prerequisiteActorPermissionIds: [], scope: "global" });
registerPermission({ delegation: "opt_in", id: "test.open_global", name: "Open global", prerequisiteActorPermissionIds: [], scope: "global" });
registerPermission({ delegation: "opt_in", id: "test.open_global_other", name: "Open global other", prerequisiteActorPermissionIds: [], scope: "global" });
registerPermission({ delegation: "never", id: "test.never", name: "Never", prerequisiteActorPermissionIds: [] });
// About the team's widgets, which a consent can limit it to
registerPermission({ delegation: "all", id: "test.widgets", name: "Widgets", prerequisiteActorPermissionIds: [], resourceScopeType: "test.widget" });
registerPermission({ delegation: "all", id: "test.widgets_edit", name: "Edit widgets", prerequisiteActorPermissionIds: [], resourceScopeType: "test.widget" });
registerResourceScopeType({
  id: "test.widget",
  listResources: async () => [
    { id: "widget_a", name: "A" },
    { id: "widget_b", name: "B" },
  ],
  name: "Widgets",
  readPermissionId: "test.widgets",
});

const app = new Hono<AuthenticatedUserContext>();
const ok = (c: any) => c.json({ team: c.get("team")?.id ?? null });
app.get("/me", requireAuth(), ok);
app.get("/admin", requireAdmin(), ok);
app.get("/global", requireGlobalPermission("test.global"), ok);
app.get("/global-other", requireGlobalPermission("test.global_other"), ok);
app.get("/open-global", requireGlobalPermission("test.open_global"), ok);
app.get("/open-global-other", requireGlobalPermission("test.open_global_other"), ok);
app.get("/team", requireTeamAccess(), ok);
// A path that names something of a team rather than the team, like a company
const things: Record<string, string> = { "thing-one": "one", "thing-two": "two" };
app.get("/things/:thingId", requireTeamAccess({ findTeamId: async (c) => things[c.req.param("thingId") ?? ""] ?? null }), ok);
app.get("/:teamId/access", requireTeamAccess(), ok);
app.get("/:teamId/read", requireTeamAccess(), requirePermission("test.read"), ok);
app.get("/:teamId/write", requireTeamAccess(), requirePermission("test.write"), ok);
app.get("/:teamId/never", requireTeamAccess(), requirePermission("test.never"), ok);
app.get("/:teamId/either", requireTeamAccess(), requirePermission(["test.never", "test.write", "test.read"]), ok);
// One names the widget it acts on, one narrows what it returns to what the credential reaches, and one was never taught about either
app.get(
  "/:teamId/widgets/:widgetId",
  requireTeamAccess(),
  requirePermission("test.widgets", {
    notFound: (c) => c.json({ errors: { root: ["Widget not found"] }, success: false }, 404),
    resource: (c) => ({ id: c.req.param("widgetId")!, type: "test.widget" }),
  }),
  ok
);
app.get("/:teamId/widgets", requireTeamAccess(), requirePermission("test.widgets", { resource: "filtered" }), (c) =>
  c.json({ reach: (c as any).get("resourceScope") })
);
app.get("/:teamId/all-widgets", requireTeamAccess(), requirePermission("test.widgets"), ok);
app.route("/", apiKeys);
app.route("/", rules);

const metadata = 'resource_metadata="https://recommand.example.com/.well-known/oauth-protected-resource/api"';

useTestDatabase();
beforeEach(async () => {
  await pool.query("TRUNCATE users, teams, oauth_clients, principal_permissions, principal_global_permissions, audit_events CASCADE");
  await pool.query(`INSERT INTO users (id, email, password_hash, is_admin) VALUES
    ('member', 'member@example.com', 'unused', false),
    ('admin', 'admin@example.com', 'unused', true)`);
  await pool.query("INSERT INTO teams (id, name) VALUES ('one', 'One'), ('two', 'Two')");
  await pool.query("INSERT INTO team_members (team_id, user_id) VALUES ('one', 'member'), ('two', 'member'), ('one', 'admin')");
  await pool.query(`INSERT INTO user_permissions (user_id, team_id, permission_id) VALUES
    ('member', 'one', 'test.read'), ('member', 'one', 'test.write'), ('member', 'two', 'test.read'),
    ('member', 'one', 'core.rules.read'), ('member', 'one', 'core.rules.write'), ('member', 'one', 'core.api_keys.read'),
    ('admin', 'one', 'test.read')`);
  await pool.query(`INSERT INTO user_global_permissions (user_id, permission_id) VALUES ('admin', 'test.global')`);
  await pool.query(`INSERT INTO oauth_clients (id, kind, allowed_permissions, grant_types, redirect_uris, token_endpoint_auth_method) VALUES
    ('dcr_app', 'dynamic', NULL, '{authorization_code}', '{https://app.example.com/callback}', 'none'),
    ('first_party_cli', 'first_party', '{test.global,test.global_other}', '{authorization_code,refresh_token}', '{http://127.0.0.1/callback}', 'none')`);
});

const tokenFor = async (userId: string, teamIds: string[], permissionIds: string[], resources: string[] = [], clientId = "dcr_app") => {
  const { grant } = await createGrant({
    client: (await findClient(clientId))!,
    permissionIds,
    teamIds,
    userId,
  });
  const { accessToken } = (await issueTokens({ grantId: grant.id, resources, withRefreshToken: false }))!;

  return { accessToken, grant };
};
const call = (path: string, token?: string, team?: string) =>
  app.request(path, { headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(team ? { "Recommand-Team": team } : {}) } });

// A team as `/auth/verify` lists it, with what the credential reaches for each kind of resource its permissions are about
const credentialTeam = (id: string, name: string, permissions: string[], resourceScopes: unknown[] = []) => ({
  id,
  name,
  permissions,
  resourceScopes,
});

describe("an OAuth access token", () => {
  test("reaches the teams of its grant, with the permissions it was granted", async () => {
    const { accessToken } = await tokenFor("member", ["one"], ["test.read"]);
    expect((await call("/one/access", accessToken)).status).toBe(200);
    expect((await call("/one/read", accessToken)).status).toBe(200);
  });

  test("addresses the team of what the path names, or needs one when the grant covers several", async () => {
    const { accessToken } = await tokenFor("member", ["one", "two"], ["test.read"]);
    expect(await (await call("/things/thing-two", accessToken)).json()).toEqual({ team: "two" });
    const response = await call("/team", accessToken);
    expect(response.status).toBe(400);
    expect((await response.json()).code).toBe("team_required");
    expect((await call("/things/unknown", accessToken)).status).toBe(400);
  });

  test("names its team with the Recommand-Team header when the grant covers several", async () => {
    const { accessToken } = await tokenFor("member", ["one", "two"], ["test.read"]);
    const response = await call("/team", accessToken, "two");
    expect(await response.json()).toEqual({ team: "two" });
    expect(response.headers.get("Vary")).toContain("Recommand-Team");
  });

  test("answers a team outside its grant like one that doesn't exist", async () => {
    const { accessToken } = await tokenFor("member", ["one", "two"], ["test.read"]);
    await pool.query("INSERT INTO teams (id, name) VALUES ('three', 'Three')");
    const statuses = await Promise.all(["three", "unknown"].map(async (team) => (await call("/team", accessToken, team)).status));
    expect(statuses).toEqual([404, 404]);
  });

  test("refuses a header that names another team than the path, never applying it", async () => {
    const { accessToken } = await tokenFor("member", ["one", "two"], ["test.read"]);
    const [byTeam, byThing] = await Promise.all([call("/one/access", accessToken, "two"), call("/things/thing-one", accessToken, "two")]);
    expect([byTeam.status, (await byTeam.json()).code, byThing.status, (await byThing.json()).code]).toEqual([400, "team_mismatch", 400, "team_mismatch"]);
    expect(await (await call("/one/access", accessToken, "one")).json()).toEqual({ team: "one" });
  });

  test("is refused a team outside its grant before a header is compared, so it can't learn which team holds what", async () => {
    const { accessToken } = await tokenFor("member", ["one"], ["test.read"]);
    const response = await call("/things/thing-two", accessToken, "one");
    expect(response.status).toBe(403);
    expect((await response.json()).code).not.toBe("team_mismatch");
  });

  test("with a grant for one team, may only name that team", async () => {
    const { accessToken } = await tokenFor("member", ["one"], ["test.read"]);
    expect(await (await call("/team", accessToken, "one")).json()).toEqual({ team: "one" });
    expect((await call("/team", accessToken, "two")).status).toBe(404);
  });

  test("asks for a permission it wasn't granted", async () => {
    const { accessToken } = await tokenFor("member", ["one"], ["test.read"]);
    const response = await call("/one/write", accessToken);
    expect(response.status).toBe(403);
    expect(response.headers.get("WWW-Authenticate")).toBe(`Bearer ${metadata}, error="insufficient_scope", scope="test.write"`);
  });

  test("is audited with the app it acts for", async () => {
    const { accessToken, grant } = await tokenFor("member", ["one"], ["test.read"]);
    await call("/one/write", accessToken);
    const { rows } = await pool.query("SELECT actor_user_id, metadata FROM audit_events WHERE reason_code = 'missing_permission'");
    expect(rows).toEqual([{ actor_user_id: "member", metadata: expect.objectContaining({ oauthClientId: "dcr_app", oauthGrantId: grant.id }) }]);
  });

  test("doesn't ask for a permission no app can be granted", async () => {
    const { accessToken } = await tokenFor("member", ["one"], ["test.read"]);
    const response = await call("/one/never", accessToken);
    expect(response.status).toBe(403);
    expect(response.headers.get("WWW-Authenticate")).toBe(`Bearer ${metadata}`);
  });

  test("doesn't reach a team outside its grant, or one its user left", async () => {
    const { accessToken } = await tokenFor("member", ["one"], ["test.read"]);
    const other = await call("/two/access", accessToken);
    expect(other.status).toBe(403);
    expect(other.headers.get("WWW-Authenticate")).toBe(`Bearer ${metadata}, error="insufficient_scope"`);

    await pool.query("DELETE FROM team_members WHERE user_id = 'member' AND team_id = 'one'");
    const left = await call("/one/access", accessToken);
    expect(left.status).toBe(403);
    // Consent can't grant a team the user isn't a member of
    expect(left.headers.get("WWW-Authenticate")).toBe(`Bearer ${metadata}`);
  });

  test("isn't audited into a team outside its grant", async () => {
    const { accessToken } = await tokenFor("member", ["one"], ["test.read"]);
    await call("/two/access", accessToken);
    const { rows } = await pool.query("SELECT object_id, team_id FROM audit_events WHERE reason_code = 'not_in_grant'");
    expect(rows).toEqual([{ object_id: "two", team_id: null }]);
  });

  test("never holds more than its user does now", async () => {
    const { accessToken } = await tokenFor("member", ["one"], ["test.read", "test.write"]);
    expect((await call("/one/write", accessToken)).status).toBe(200);
    await pool.query("DELETE FROM user_permissions WHERE user_id = 'member' AND team_id = 'one' AND permission_id = 'test.write'");
    expect((await call("/one/write", accessToken)).status).toBe(403);
    expect((await call("/one/read", accessToken)).status).toBe(200);
  });

  test("addresses its grant's only team when the route names none", async () => {
    const { accessToken } = await tokenFor("member", ["two"], ["test.read"]);
    expect(await (await call("/team", accessToken)).json()).toEqual({ team: "two" });
    // Unless what the route names belongs to another team
    expect((await call("/things/thing-one", accessToken)).status).toBe(403);
  });

  test("sets up rules only with the permission the user grants deliberately", async () => {
    const send = (accessToken: string, method: string, path: string) =>
      app.request(path, {
        body: "{}",
        headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
        method,
      });
    const reader = await tokenFor("member", ["one"], ["core.rules.read"]);
    expect((await call("/one/rules", reader.accessToken)).status).toBe(200);
    const refused = await send(reader.accessToken, "POST", "/one/rules");
    expect(refused.status).toBe(403);
    expect(refused.headers.get("WWW-Authenticate")).toBe(`Bearer ${metadata}, error="insufficient_scope", scope="core.rules.write"`);
    expect((await send(reader.accessToken, "PATCH", "/one/rules/rule_unknown")).status).toBe(403);

    // Past the permission check, the empty body is what's wrong
    const writer = await tokenFor("member", ["one"], ["core.rules.read", "core.rules.write"]);
    expect((await send(writer.accessToken, "POST", "/one/rules")).status).toBe(400);
  });

  test("without any of the permissions a route takes, is told to ask for the first one it can be granted", async () => {
    await pool.query("INSERT INTO user_permissions (user_id, team_id, permission_id) VALUES ('member', 'one', 'test.widgets')");
    const { accessToken } = await tokenFor("member", ["one"], ["test.widgets"]);
    const refused = await call("/one/either", accessToken);
    expect(refused.status).toBe(403);
    expect(refused.headers.get("WWW-Authenticate")).toContain('error="insufficient_scope", scope="test.write"');

    const { accessToken: reader } = await tokenFor("member", ["one"], ["test.read"]);
    expect((await call("/one/either", reader)).status).toBe(200);
  });

  test("never carries admin access", async () => {
    const { accessToken } = await tokenFor("admin", ["one"], ["test.read"]);
    expect((await call("/admin", accessToken)).status).toBe(403);
    expect((await call("/global", accessToken)).status).toBe(403);
    expect((await call("/two/access", accessToken)).status).toBe(403);
    expect((await call("/one/read", accessToken)).status).toBe(200);
  });

  test("from a first-party client reaches only its granted global permissions, and still never admin or user routes", async () => {
    const { accessToken, grant } = await tokenFor("admin", [], ["test.global"], [], "first_party_cli");
    expect((await call("/global", accessToken)).status).toBe(200);
    const missing = await call("/global-other", accessToken);
    expect(missing.status).toBe(403);
    expect((await missing.json()).code).toBe("insufficient_permission");
    expect((await call("/admin", accessToken)).status).toBe(403);
    expect((await call("/me", accessToken)).status).toBe(403);
    expect((await call("/one/access", accessToken)).status).toBe(403);

    // Stops working if the user loses the global permission, even while still an admin, or the grant is deleted
    await pool.query("DELETE FROM user_global_permissions WHERE user_id = 'admin'");
    expect((await call("/global", accessToken)).status).toBe(403);

    await pool.query("INSERT INTO user_global_permissions (user_id, permission_id) VALUES ('admin', 'test.global')");
    expect((await call("/global", accessToken)).status).toBe(200);
    await deleteGrant(grant.id);
    const revoked = await call("/global", accessToken);
    expect(revoked.status).toBe(401);
    expect(revoked.headers.get("WWW-Authenticate")).toContain('error="invalid_token"');
  });

  test("from an app that registered itself reaches only the global permissions it was granted, and says which one it lacks", async () => {
    await pool.query("INSERT INTO user_global_permissions (user_id, permission_id) VALUES ('admin', 'test.open_global')");
    const { accessToken } = await tokenFor("admin", ["one"], ["test.read", "test.open_global"]);
    expect((await call("/open-global", accessToken)).status).toBe(200);
    expect((await call("/global", accessToken)).status).toBe(403);
    expect((await call("/admin", accessToken)).status).toBe(403);
    expect((await call("/me", accessToken)).status).toBe(403);
    const missing = await call("/open-global-other", accessToken);
    expect(missing.status).toBe(403);
    expect(missing.headers.get("WWW-Authenticate")).toContain('error="insufficient_scope", scope="test.open_global_other"');

    // Also without any global permission yet, except for one that isn't open to apps
    const { accessToken: teamOnly } = await tokenFor("admin", ["one"], ["test.read"]);
    const challenged = await call("/open-global", teamOnly);
    expect(challenged.status).toBe(403);
    expect(challenged.headers.get("WWW-Authenticate")).toContain('scope="test.open_global"');
    const refused = await call("/global", teamOnly);
    expect(refused.status).toBe(403);
    expect(refused.headers.get("WWW-Authenticate")).toBeNull();
  });

  test("from a first-party client loses a team permission the client no longer allows", async () => {
    await pool.query("UPDATE oauth_clients SET allowed_permissions = '{test.read,test.write}' WHERE id = 'first_party_cli'");
    const { accessToken } = await tokenFor("member", ["one"], ["test.read", "test.write"], [], "first_party_cli");
    expect((await call("/one/write", accessToken)).status).toBe(200);

    await pool.query("UPDATE oauth_clients SET allowed_permissions = '{test.read}' WHERE id = 'first_party_cli'");
    const refused = await call("/one/write", accessToken);
    expect(refused.status).toBe(403);
    expect((await refused.json()).code).toBe("insufficient_permission");
    expect((await call("/one/read", accessToken)).status).toBe(200);

    await pool.query("UPDATE oauth_clients SET allowed_permissions = NULL WHERE id = 'first_party_cli'");
    expect((await call("/one/write", accessToken)).status).toBe(200);
  });

  test("is refused where it would act for the user instead of a team, and can't get at API keys", async () => {
    const { accessToken } = await tokenFor("member", ["one"], ["test.read"]);
    expect((await call("/me", accessToken)).status).toBe(403);
    expect((await call("/one/api-keys", accessToken)).status).toBe(403);
    // The member holds it, but a key would outlive the grant
    await expect(tokenFor("member", ["one"], ["core.api_keys.read"])).rejects.toThrow();
  });

  test("reads the event types without a team or a permission, as they're the same for every team", async () => {
    const { accessToken } = await tokenFor("member", ["one", "two"], ["test.read"]);
    expect((await call("/event-types", accessToken)).status).toBe(200);
    expect((await call("/event-types/unknown", accessToken)).status).toBe(404);

    const withoutCredentials = await call("/event-types");
    expect(withoutCredentials.status).toBe(401);
    expect(withoutCredentials.headers.get("WWW-Authenticate")).toBe(`Bearer ${metadata}`);
    const withInvalidToken = await call("/event-types", "not-a-token");
    expect(withInvalidToken.status).toBe(401);
    expect(withInvalidToken.headers.get("WWW-Authenticate")).toBe(`Bearer ${metadata}, error="invalid_token"`);
  });

  test("is only accepted when meant for this API", async () => {
    const forApi = await tokenFor("member", ["one"], ["test.read"], ["https://recommand.example.com/api"]);
    expect((await call("/one/access", forApi.accessToken)).status).toBe(200);

    const forOther = await tokenFor("member", ["one"], ["test.read"], ["https://other.example.com/"]);
    const response = await call("/one/access", forOther.accessToken);
    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toBe(`Bearer ${metadata}, error="invalid_token"`);
  });

  test("is refused when another key signed it", async () => {
    const { accessToken, grant } = await tokenFor("member", ["one"], ["test.read"]);
    const { privateKey } = await generateKeyPair("RS256");
    const forged = await new SignJWT(decodeJwt(accessToken)).setProtectedHeader({ alg: "RS256", typ: "at+jwt" }).sign(privateKey);
    // Even with a record for it, as if one had been stored
    await pool.query("INSERT INTO oauth_access_tokens (token_hash, expires_at, resources, grant_id) VALUES ($1, now() + interval '1 hour', '{}', $2)", [
      createHash("sha256").update(forged).digest("base64url"),
      grant.id,
    ]);
    expect((await call("/one/access", forged)).status).toBe(401);
  });

  test("stops working once expired, or once its grant is deleted", async () => {
    const expired = await tokenFor("member", ["one"], ["test.read"]);
    await pool.query("UPDATE oauth_access_tokens SET expires_at = now() - interval '1 second'");
    const response = await call("/one/access", expired.accessToken);
    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toBe(`Bearer ${metadata}, error="invalid_token"`);

    const revoked = await tokenFor("member", ["one"], ["test.read"]);
    await deleteGrant(revoked.grant.id);
    expect((await call("/one/access", revoked.accessToken)).status).toBe(401);
  });

  test("stops working once its client is disabled", async () => {
    const { accessToken } = await tokenFor("member", ["one"], ["test.read"]);
    expect((await call("/one/access", accessToken)).status).toBe(200);
    await pool.query("UPDATE oauth_clients SET disabled_at = now() WHERE id = 'dcr_app'");
    expect((await call("/one/access", accessToken)).status).toBe(401);
  });

  test("is told it's invalid when it's malformed or not one of this server's", async () => {
    for (const token of ["not-a-token", "a.b.c"]) {
      const response = await call("/one/access", token);
      expect(response.status).toBe(401);
      expect(response.headers.get("WWW-Authenticate")).toContain('error="invalid_token"');
    }
  });

  test("is read whatever the case of the scheme", async () => {
    const { accessToken } = await tokenFor("member", ["one"], ["test.read"]);
    const response = await app.request("/one/access", { headers: { Authorization: `bearer ${accessToken}` } });
    expect(response.status).toBe(200);
  });
});

describe("an OAuth access token limited to some of a team's resources", () => {
  const limitedTo = async (...resourceIds: string[]) => {
    await pool.query("INSERT INTO user_permissions (user_id, team_id, permission_id) VALUES ('member', 'one', 'test.widgets'), ('member', 'two', 'test.widgets')");
    const { grant } = await createGrant({
      client: (await findClient("dcr_app"))!,
      permissionIds: ["test.read", "test.widgets"],
      resourceScopes: [{ resourceIds, resourceType: "test.widget", teamId: "one" }],
      teamIds: ["one", "two"],
      userId: "member",
    });
    const { accessToken } = (await issueTokens({ grantId: grant.id, resources: [], withRefreshToken: false }))!;

    return accessToken;
  };

  test("reaches those resources, and no route that acts on another or on the whole team", async () => {
    const accessToken = await limitedTo("widget_a");
    expect((await call("/one/widgets/widget_a", accessToken)).status).toBe(200);
    expect(await (await call("/one/widgets", accessToken)).json()).toEqual({
      reach: { resourceIds: ["widget_a"], resourceType: "test.widget", access: "selected" },
    });
    expect((await call("/one/read", accessToken)).status).toBe(200);

    // A widget out of reach answers as one that doesn't exist, so the token can't tell that it does
    const unreachable = await call("/one/widgets/widget_b", accessToken);
    expect(unreachable.status).toBe(404);
    expect(await unreachable.json()).toEqual({ errors: { root: ["Widget not found"] }, success: false });
    const wholeTeam = await call("/one/all-widgets", accessToken);
    expect(wholeTeam.status).toBe(403);
    expect((await wholeTeam.json()).code).toBe("outside_resource_scope");
    // The token is good and holds the permission, so there is nothing to sign in again for
    expect(unreachable.headers.get("WWW-Authenticate")).toBeNull();
    expect(wholeTeam.headers.get("WWW-Authenticate")).toBeNull();

    const { rows } = await pool.query("SELECT reason_code, team_id FROM audit_events WHERE outcome = 'denied'");
    expect(rows).toEqual([
      { reason_code: "outside_resource_scope", team_id: "one" },
      { reason_code: "outside_resource_scope", team_id: "one" },
    ]);
  });

  test("reaches the whole of a team it wasn't limited in", async () => {
    const accessToken = await limitedTo("widget_a");
    expect((await call("/two/widgets/widget_b", accessToken)).status).toBe(200);
    expect((await call("/two/all-widgets", accessToken)).status).toBe(200);
    expect(await (await call("/two/widgets", accessToken)).json()).toEqual({ reach: { access: "all" } });
  });

  describe("with grants of one kind of resource that were stored apart", () => {
    // As an update leaves a grant when a permission only then becomes about a kind of resource: stored for the whole team
    const mixed = async (storeBothForWholeTeam = false) => {
      await pool.query("INSERT INTO user_permissions (user_id, team_id, permission_id) VALUES ('member', 'one', 'test.widgets'), ('member', 'one', 'test.widgets_edit')");
      const { grant } = await createGrant({
        client: (await findClient("dcr_app"))!,
        permissionIds: ["test.widgets", "test.widgets_edit"],
        resourceScopes: [{ resourceIds: ["widget_a"], resourceType: "test.widget", teamId: "one" }],
        teamIds: ["one"],
        userId: "member",
      });
      for (const permissionId of storeBothForWholeTeam ? ["test.widgets", "test.widgets_edit"] : ["test.widgets"]) {
        await pool.query("UPDATE principal_permissions SET resource_scope_access = 'all' WHERE principal_id = $1 AND permission_id = $2", [grant.id, permissionId]);
        await pool.query("DELETE FROM principal_permission_resource_scopes WHERE principal_id = $1 AND permission_id = $2", [grant.id, permissionId]);
      }
      const { accessToken } = (await issueTokens({ grantId: grant.id, resources: [], withRefreshToken: false }))!;

      return accessToken;
    };
    const verified = async (accessToken: string) =>
      (await (await core.request("/auth/verify", { headers: { Authorization: `Bearer ${accessToken}` } })).json()).teams;

    test("one stored for the whole team is as limited as the grant's other permissions of that kind", async () => {
      const accessToken = await mixed();
      const { rows } = await pool.query("SELECT permission_id, resource_scope_access FROM principal_permissions WHERE principal_type = 'oauth_grant' ORDER BY 1");
      expect(rows).toEqual([
        { permission_id: "test.widgets", resource_scope_access: "all" },
        { permission_id: "test.widgets_edit", resource_scope_access: "selected" },
      ]);

      // The routes check `test.widgets`, the one stored for the whole team
      expect((await call("/one/widgets/widget_a", accessToken)).status).toBe(200);
      expect((await call("/one/widgets/widget_b", accessToken)).status).toBe(404);
      const wholeTeam = await call("/one/all-widgets", accessToken);
      expect([wholeTeam.status, (await wholeTeam.json()).code]).toEqual([403, "outside_resource_scope"]);
      expect(await (await call("/one/widgets", accessToken)).json()).toEqual({
        reach: { access: "selected", resourceIds: ["widget_a"], resourceType: "test.widget" },
      });
      // And it is reported as it is enforced
      expect(await verified(accessToken)).toEqual([
        credentialTeam("one", "One", ["test.widgets", "test.widgets_edit"], [{ access: "selected", resourceIds: ["widget_a"], resourceType: "test.widget" }]),
      ]);
    });
    test("a grant without a limited permission of the kind stays unrestricted", async () => {
      const accessToken = await mixed(true);
      expect((await call("/one/widgets/widget_b", accessToken)).status).toBe(200);
      expect((await call("/one/all-widgets", accessToken)).status).toBe(200);
      expect(await verified(accessToken)).toEqual([
        credentialTeam("one", "One", ["test.widgets", "test.widgets_edit"], [{ access: "all", resourceType: "test.widget" }]),
      ]);
    });
  });

  test("shows what it reaches on /auth/verify, also where it isn't limited", async () => {
    const accessToken = await limitedTo("widget_b", "widget_a");
    const response = await core.request("/auth/verify", { headers: { Authorization: `Bearer ${accessToken}` } });
    const teams = (await response.json()).teams.toSorted((a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id));
    expect(teams).toEqual([
      credentialTeam("one", "One", ["test.read", "test.widgets"], [{ resourceIds: ["widget_a", "widget_b"], resourceType: "test.widget", access: "selected" }]),
      credentialTeam("two", "Two", ["test.read", "test.widgets"], [{ resourceType: "test.widget", access: "all" }]),
    ]);
  });
});

describe("GET /auth/verify with an OAuth access token", () => {
  const verify = async (token: string) => {
    const response = await core.request("/auth/verify", { headers: { Authorization: `Bearer ${token}` } });

    return { body: await response.json(), status: response.status };
  };

  test("lists the team of a grant for one team, with the permissions the token holds there", async () => {
    const { accessToken } = await tokenFor("member", ["one"], ["test.read", "test.write"]);
    expect(await verify(accessToken)).toEqual({
      body: { success: true, teams: [credentialTeam("one", "One", ["test.read", "test.write"])] },
      status: 200,
    });
  });

  test("lists every team of a grant for several, each with only what its user holds there", async () => {
    const { accessToken } = await tokenFor("member", ["one", "two"], ["test.read", "test.write"]);
    const { body, status } = await verify(accessToken);
    expect(status).toBe(200);
    expect(body.teams.toSorted((a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id))).toEqual([
      credentialTeam("one", "One", ["test.read", "test.write"]),
      credentialTeam("two", "Two", ["test.read"]),
    ]);
    expect((await call("/two/write", accessToken)).status).toBe(403);
  });

  test("leaves out a permission the user lost, as the team routes refuse it", async () => {
    const { accessToken } = await tokenFor("member", ["one"], ["test.read", "test.write"]);
    await pool.query("DELETE FROM user_permissions WHERE user_id = 'member' AND team_id = 'one' AND permission_id = 'test.read'");
    expect((await verify(accessToken)).body.teams).toEqual([credentialTeam("one", "One", ["test.write"])]);
    expect((await call("/one/read", accessToken)).status).toBe(403);
  });

  test("leaves out a team its user left", async () => {
    const { accessToken } = await tokenFor("member", ["one", "two"], ["test.read"]);
    await pool.query("DELETE FROM team_members WHERE user_id = 'member' AND team_id = 'two'");
    expect((await verify(accessToken)).body.teams).toEqual([credentialTeam("one", "One", ["test.read"])]);
  });

  test("never lists a global permission", async () => {
    await pool.query(`INSERT INTO oauth_clients (id, kind, allowed_permissions, grant_types, redirect_uris, token_endpoint_auth_method) VALUES
      ('first_party_both', 'first_party', '{test.read,test.global}', '{authorization_code}', '{http://127.0.0.1/callback}', 'none')`);
    const { accessToken } = await tokenFor("admin", ["one"], ["test.read", "test.global"], [], "first_party_both");
    expect((await call("/global", accessToken)).status).toBe(200);
    expect((await verify(accessToken)).body.teams).toEqual([credentialTeam("one", "One", ["test.read"])]);

    const { accessToken: globalOnly } = await tokenFor("admin", [], ["test.global"], [], "first_party_cli");
    expect(await verify(globalOnly)).toEqual({ body: { success: true, teams: [] }, status: 200 });
  });

  test("lists for an admin's token only what the admin holds in the team", async () => {
    const { accessToken } = await tokenFor("admin", ["one"], ["test.read", "test.write"]);
    expect((await verify(accessToken)).body.teams).toEqual([credentialTeam("one", "One", ["test.read"])]);
    expect((await call("/one/write", accessToken)).status).toBe(403);
  });

  test("leaves out a permission no app can be granted, even when the grant holds it", async () => {
    await pool.query("INSERT INTO user_permissions (user_id, team_id, permission_id) VALUES ('member', 'one', 'test.never')");
    const { accessToken, grant } = await tokenFor("member", ["one"], ["test.read"]);
    await pool.query(
      "INSERT INTO principal_permissions (principal_type, principal_id, team_id, permission_id) VALUES ('oauth_grant', $1, 'one', 'test.never')",
      [grant.id]
    );
    expect((await verify(accessToken)).body.teams).toEqual([credentialTeam("one", "One", ["test.read"])]);
    expect((await call("/one/never", accessToken)).status).toBe(403);
  });

  test("still keeps admin and user routes closed to the token", async () => {
    const { accessToken } = await tokenFor("admin", ["one"], ["test.read"]);
    expect((await verify(accessToken)).status).toBe(200);
    expect((await call("/admin", accessToken)).status).toBe(403);
    expect((await call("/me", accessToken)).status).toBe(403);
  });
});

test("a request without credentials learns where to find the API's metadata", async () => {
  const response = await call("/one/access");
  expect(response.status).toBe(401);
  expect(response.headers.get("WWW-Authenticate")).toBe(`Bearer ${metadata}`);
});

test("every Core team route refuses an OAuth token without its permission", async () => {
  const { accessToken } = await tokenFor("member", ["one"], ["test.read"]);
  const routes = [...new Set(core.routes.filter((route) => route.method !== "ALL" && route.path.includes(":teamId")).map((route) => `${route.method} ${route.path}`))];
  const answers = await Promise.all(routes.map(async (route) => {
    const [method, path] = route.split(" ") as [string, string];
    const response = await core.request(path.replace(":teamId", "one").replace(/:\w+/g, "unknown"), {
      body: ["DELETE", "GET"].includes(method) ? undefined : "{}",
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
      method,
    });

    return [route, response.status, ((await response.json()) as { code?: string }).code];
  }));
  expect(answers).toEqual(routes.map((route) => [route, 403, "insufficient_permission"]));
});

