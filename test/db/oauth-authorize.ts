import { beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import type { AuthenticatedUserContext } from "../../lib/auth-middleware";
import { pool, useTestDatabase } from "./harness";

process.env.JWT_SECRET = "oauth-authorize-test-only-signing-key";
process.env.BASE_URL = "https://recommand.example.com";
const { createSession } = await import("../../lib/session");
const { default: oauthAuthorize } = await import("../../api/oauth/authorize");
const { registerPermission, registerResourceScopeType } = await import("../../lib/permissions");
const { CLI_CLIENT_ID, ensureCliOAuthClient } = await import("../../lib/oauth/cli-client");

registerPermission({ id: "test.support", name: "Support", prerequisiteActorPermissionIds: [], scope: "global" });
registerPermission({ delegation: "opt_in", id: "test.reports", name: "Reports", prerequisiteActorPermissionIds: [], scope: "global" });
// About the team's things, which a consent can limit it to
registerPermission({ delegation: "all", id: "test.things", name: "Things", prerequisiteActorPermissionIds: [], resourceScopeType: "test.thing" });
registerResourceScopeType({
  id: "test.thing",
  listResources: async (teamId) => [
    { id: `${teamId}_b`, name: "B" },
    { id: `${teamId}_a`, name: "A" },
  ],
  name: "Things",
  readPermissionId: "test.things",
});

const app = new Hono<AuthenticatedUserContext>();
app.get("/login/:userId", async (c) => {
  await createSession(c, { id: c.req.param("userId"), isAdmin: false }, "password");

  return c.json({ ok: true });
});
app.route("/", oauthAuthorize);

const request = {
  client_id: "dcr_app",
  code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
  code_challenge_method: "S256",
  redirect_uri: "https://app.example.com/callback",
  response_type: "code",
  scope: "core.rules.read core.rules.write",
  state: "xyz",
};

useTestDatabase();
beforeEach(async () => {
  await pool.query("TRUNCATE users, teams, oauth_clients, audit_events, rate_limit_buckets CASCADE");
  await pool.query(`INSERT INTO users (id, email, password_hash, is_admin) VALUES
    ('member', 'member@example.com', 'unused', false),
    ('admin', 'admin@example.com', 'unused', true)`);
  await pool.query("INSERT INTO teams (id, name) VALUES ('one', 'One'), ('two', 'Two'), ('three', 'Three')");
  await pool.query("INSERT INTO team_members (team_id, user_id) VALUES ('one', 'member'), ('three', 'member')");
  await pool.query(`INSERT INTO user_permissions (user_id, team_id, permission_id) VALUES
    ('member', 'one', 'core.rules.read'), ('member', 'one', 'core.rules.write'), ('member', 'three', 'core.rules.read')`);
  await pool.query(`INSERT INTO oauth_clients (id, kind, allowed_permissions, name, grant_types, redirect_uris, token_endpoint_auth_method) VALUES
    ('dcr_app', 'dynamic', NULL, 'Example', '{authorization_code}', '{https://app.example.com/callback}', 'none'),
    ('first_party_cli', 'first_party', '{test.support}', 'Support CLI', '{authorization_code,refresh_token}', '{http://127.0.0.1/callback}', 'none')`);
});

const cookie = async (userId = "member") => {
  const response = await app.request(`/login/${userId}`);

  return { Cookie: response.headers.get("set-cookie")!.split(";")[0]! };
};
const show = async (parameters: Record<string, string> = request, userId = "member") => {
  const response = await app.request(`/oauth/authorize?${new URLSearchParams(parameters)}`, { headers: await cookie(userId) });

  return { body: (await response.json()) as any, headers: response.headers, status: response.status };
};
const decide = async (
  teamIds: string[] | null,
  permissionIds?: string[],
  parameters: Record<string, string> = request,
  userId = "member",
  resourceScopes?: unknown
) => {
  const response = await app.request("/oauth/authorize", {
    body: JSON.stringify({ parameters, permissionIds, resourceScopes, teamIds }),
    headers: { ...(await cookie(userId)), "Content-Type": "application/json" },
    method: "POST",
  });

  return { body: (await response.json()) as any, status: response.status };
};
const codes = async () => (await pool.query("SELECT * FROM oauth_authorization_codes")).rows;

describe("showing the consent screen", () => {
  test("needs a signed-in user", async () => {
    const response = await app.request(`/oauth/authorize?${new URLSearchParams(request)}`);
    expect(response.status).toBe(401);
  });

  test("refuses an API key, since only someone signed in to the dashboard consents", async () => {
    const secretHash = await Bun.password.hash("secret", { algorithm: "bcrypt", cost: 4 });
    await pool.query(`INSERT INTO api_keys (id, name, user_id, team_id, type, secret_hash) VALUES
      ('key_member', 'Key', 'member', 'one', 'basic', $1)`, [secretHash]);
    const headers = { Authorization: `Basic ${btoa("key_member:secret")}` };
    expect((await app.request(`/oauth/authorize?${new URLSearchParams(request)}`, { headers })).status).toBe(401);
    const response = await app.request("/oauth/authorize", {
      body: JSON.stringify({ parameters: request, teamIds: ["one"] }),
      headers: { ...headers, "Content-Type": "application/json" },
      method: "POST",
    });
    expect(response.status).toBe(401);
    expect(await codes()).toEqual([]);
  });

  test("warns when this request returns to a program on the user's computer", async () => {
    await pool.query(`UPDATE oauth_clients SET redirect_uris = '{https://app.example.com/callback,http://127.0.0.1/callback}' WHERE id = 'dcr_app'`);
    expect((await show()).body.consent.isLoopbackRedirect).toBe(false);
    expect((await show({ ...request, redirect_uri: "http://127.0.0.1:4567/callback" })).body.consent.isLoopbackRedirect).toBe(true);
  });

  test("tells what the app connects to, the API when it names no resource", async () => {
    expect((await show()).body.consent.connectsTo).toEqual(["api"]);
    expect((await show({ ...request, resource: "https://recommand.example.com/mcp" })).body.consent.connectsTo).toEqual(["mcp"]);
    const both = `${new URLSearchParams(request)}&resource=${encodeURIComponent("https://recommand.example.com/api")}&resource=${encodeURIComponent("https://recommand.example.com/mcp")}`;
    const response = await app.request(`/oauth/authorize?${both}`, { headers: await cookie() });
    expect(((await response.json()) as any).consent.connectsTo).toEqual(["api", "mcp"]);
  });

  test("offers the user's own teams, also to an admin", async () => {
    const { body } = await show();
    expect(body.consent).toMatchObject({
      client: { host: null, name: "Example" },
      isLoopbackRedirect: false,
      permissions: [
        { delegation: "all", id: "core.rules.read", resource: "Rules" },
        { delegation: "opt_in", id: "core.rules.write", resource: "Rules" },
      ],
      redirectHost: "app.example.com",
    });
    expect(body.consent.teams.toSorted((a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name))).toEqual([
      { id: "one", lacksTwoFactor: false, name: "One", permissionIds: ["core.rules.read", "core.rules.write"], resourceScopeTypes: [] },
      { id: "three", lacksTwoFactor: false, name: "Three", permissionIds: ["core.rules.read"], resourceScopeTypes: [] },
    ]);
    expect((await show(request, "admin")).body.consent.teams).toEqual([]);
  });

  test("refuses a redirect URI the client didn't register, without redirecting", async () => {
    const { body, status } = await show({ ...request, redirect_uri: "https://evil.example.com/callback" });
    expect(status).toBe(400);
    expect(body.redirectTo).toBeUndefined();
  });

  test("sends other errors back to the client", async () => {
    const { body } = await show({ ...request, code_challenge_method: "plain" });
    const redirect = new URL(body.redirectTo);
    expect(redirect.origin + redirect.pathname).toBe(request.redirect_uri);
    expect(Object.fromEntries(redirect.searchParams)).toMatchObject({
      error: "invalid_request",
      iss: "https://recommand.example.com",
      state: "xyz",
    });
  });
});

describe("deciding on the request", () => {
  test("approving returns a code for the chosen teams", async () => {
    const { body } = await decide(["one"]);
    const redirect = new URL(body.redirectTo);
    const code = redirect.searchParams.get("code")!;
    expect(redirect.searchParams.get("state")).toBe("xyz");
    expect(redirect.searchParams.get("iss")).toBe("https://recommand.example.com");

    const [stored] = await codes();
    expect(stored).toMatchObject({
      client_id: "dcr_app",
      code_challenge: request.code_challenge,
      // Without a choice, what the consent screen ticks: not the opt-in permission
      permission_ids: ["core.rules.read"],
      redirect_uri: request.redirect_uri,
      team_ids: ["one"],
      user_id: "member",
    });
    expect(stored.code_hash).not.toBe(code);
    const { rows } = await pool.query("SELECT action, object_id, team_id, metadata FROM audit_events WHERE subsystem = 'core.oauth'");
    expect(rows).toEqual([
      { action: "grant_access", metadata: expect.objectContaining({ permissionIds: ["core.rules.read"] }), object_id: "dcr_app", team_id: "one" },
    ]);
  });

  test("grants an opt-in permission only when the user chose it", async () => {
    await decide(["one"], ["core.rules.read", "core.rules.write"]);
    expect((await codes())[0].permission_ids).toEqual(["core.rules.read", "core.rules.write"]);
  });

  test("grants nothing beyond what the team offered", async () => {
    // The member doesn't hold it, and the client didn't ask for it
    await decide(["one"], ["core.rules.read", "core.api_keys.read"]);
    expect((await codes())[0].permission_ids).toEqual(["core.rules.read"]);
    const { status } = await decide(["one"], ["core.api_keys.read"]);
    expect(status).toBe(400);
  });

  test("approves several teams at once, each getting the chosen permissions the user holds there", async () => {
    const { status } = await decide(["one", "three"], ["core.rules.read", "core.rules.write"]);
    expect(status).toBe(200);
    const [stored] = await codes();
    expect(stored.team_ids.toSorted()).toEqual(["one", "three"]);
    expect(stored.permission_ids).toEqual(["core.rules.read", "core.rules.write"]);
  });

  test("refuses a team that would get none of the chosen permissions", async () => {
    // The member doesn't hold `core.rules.write` in Three
    const { body, status } = await decide(["one", "three"], ["core.rules.write"]);
    expect(status).toBe(400);
    expect(body.errors.permissionIds).toEqual(["Choose a permission for Three"]);
    expect(await codes()).toEqual([]);
  });

  test("needs a team", async () => {
    expect((await decide([])).status).toBe(400);
  });

  test("refuses a team the user isn't a member of", async () => {
    const { status } = await decide(["two"]);
    expect(status).toBe(400);
    expect(await codes()).toEqual([]);
  });

  test("denying tells the client, and stores nothing", async () => {
    const { body } = await decide(null);
    expect(new URL(body.redirectTo).searchParams.get("error")).toBe("access_denied");
    expect(await codes()).toEqual([]);
    const { rows } = await pool.query("SELECT action, outcome, reason_code FROM audit_events WHERE subsystem = 'core.oauth'");
    expect(rows).toEqual([{ action: "authorize", outcome: "denied", reason_code: "user_denied" }]);
  });

  test("authorizes a first-party client for global permissions without requiring a team", async () => {
    const fpRequest = {
      ...request,
      client_id: "first_party_cli",
      redirect_uri: "http://127.0.0.1:4567/callback",
      scope: "test.support",
    };
    const memberConsent = await show(fpRequest, "member");
    expect(memberConsent.body.consent).toMatchObject({
      client: { firstParty: true, name: "Support CLI" },
      permissions: [],
      teams: [],
    });
    expect((await decide([], ["test.support"], fpRequest, "member")).status).toBe(400);

    // An admin holds every global permission, but an app only gets the ones they were given
    expect((await show(fpRequest, "admin")).body.consent).toMatchObject({ permissions: [] });
    expect((await decide([], ["test.support"], fpRequest, "admin")).status).toBe(400);

    await pool.query("INSERT INTO user_global_permissions (user_id, permission_id) VALUES ('admin', 'test.support')");
    const adminConsent = await show(fpRequest, "admin");
    expect(adminConsent.body.consent).toMatchObject({
      client: { firstParty: true, name: "Support CLI" },
      permissions: [{ delegation: "all", id: "test.support", name: "Support", scope: "global" }],
      teams: [],
    });
    const approved = await decide([], ["test.support"], fpRequest, "admin");
    expect(approved.status).toBe(200);
    expect(new URL(approved.body.redirectTo).searchParams.get("code")).toBeTruthy();
    const [stored] = await codes();
    expect(stored).toMatchObject({
      client_id: "first_party_cli",
      permission_ids: ["test.support"],
      team_ids: [],
      user_id: "admin",
    });
  });

  test("offers an app that registered itself the global permissions the user was given, unticked", async () => {
    const parameters = { ...request, scope: "core.rules.read test.reports test.support" };
    expect((await show(parameters)).body.consent.permissions).toMatchObject([{ id: "core.rules.read" }]);

    await pool.query(`INSERT INTO user_global_permissions (user_id, permission_id) VALUES
      ('member', 'test.reports'), ('member', 'test.support')`);
    expect((await show(parameters)).body.consent).toMatchObject({
      client: { firstParty: false, name: "Example" },
      permissions: [
        { delegation: "all", id: "core.rules.read", scope: "team" },
        { delegation: "opt_in", id: "test.reports", scope: "global" },
      ],
    });

    // Without a choice it gets what starts ticked, so not the global one
    expect((await decide(["one"], undefined, parameters)).status).toBe(200);
    // Nor one that isn't open to apps, however it is asked for
    expect((await decide(["one"], ["core.rules.read", "test.reports", "test.support"], parameters)).status).toBe(200);
    expect((await decide([], ["test.reports"], parameters)).status).toBe(200);
    expect((await codes()).map((code) => [code.permission_ids, code.team_ids])).toEqual([
      [["core.rules.read"], ["one"]],
      [["core.rules.read", "test.reports"], ["one"]],
      [["test.reports"], []],
    ]);
  });

  test("offers and grants a first-party client only the team permissions it allows", async () => {
    const fpRequest = { ...request, client_id: "first_party_cli", redirect_uri: "http://127.0.0.1:4567/callback" };
    await pool.query("UPDATE oauth_clients SET allowed_permissions = '{core.rules.read}' WHERE id = 'first_party_cli'");
    const { body } = await show(fpRequest);
    expect(body.consent.permissions.map((permission: { id: string }) => permission.id)).toEqual(["core.rules.read"]);
    expect(body.consent.teams.find((team: { id: string }) => team.id === "one").permissionIds).toEqual(["core.rules.read"]);
    expect((await decide(["one"], ["core.rules.read", "core.rules.write"], fpRequest)).status).toBe(200);
    expect((await codes())[0].permission_ids).toEqual(["core.rules.read"]);

    await pool.query("UPDATE oauth_clients SET allowed_permissions = NULL WHERE id = 'first_party_cli'");
    const unlimited = await show(fpRequest);
    expect(unlimited.body.consent.permissions.map((permission: { id: string }) => permission.id)).toEqual(["core.rules.read", "core.rules.write"]);
  });
});

describe("limiting the app to some of a team's resources", () => {
  const things = { ...request, scope: "core.rules.read test.things" };
  const limit = (resourceIds: string[], teamId = "one") => [{ resourceIds, resourceType: "test.thing", teamId }];
  const listResources = async (teamId: string, userId = "member", resourceType = "test.thing") => {
    const response = await app.request(`/oauth/authorize/resources?${new URLSearchParams({ resourceType, teamId })}`, {
      headers: await cookie(userId),
    });

    return { body: (await response.json()) as any, status: response.status };
  };

  beforeEach(async () => {
    await pool.query("INSERT INTO user_permissions (user_id, team_id, permission_id) VALUES ('member', 'one', 'test.things')");
  });

  test("offers it where a requested permission is about them and the user can see them", async () => {
    const { consent } = (await show(things)).body;
    expect(consent.permissions.map((permission: any) => [permission.id, permission.resourceScopeType])).toEqual([
      ["core.rules.read", null],
      ["test.things", "test.thing"],
    ]);
    expect(consent.teams.toSorted((a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name))).toEqual([
      { id: "one", lacksTwoFactor: false, name: "One", permissionIds: ["core.rules.read", "test.things"], resourceScopeTypes: [{ id: "test.thing", name: "Things" }] },
      { id: "three", lacksTwoFactor: false, name: "Three", permissionIds: ["core.rules.read"], resourceScopeTypes: [] },
    ]);
    // Not asked for, so there is nothing to limit
    expect((await show()).body.consent.teams.every((team: any) => team.resourceScopeTypes.length === 0)).toBe(true);
  });

  test("lists a team's resources to a member who can see them, and to no one else", async () => {
    expect(await listResources("one")).toEqual({
      body: { resources: [{ id: "one_a", name: "A" }, { id: "one_b", name: "B" }], success: true },
      status: 200,
    });
    expect((await listResources("three")).status).toBe(403);
    expect((await listResources("two")).status).toBe(403);
    expect((await listResources("one", "member", "test.unknown")).status).toBe(403);
    // An admin consents as a member, and is a member of no team here
    expect((await listResources("one", "admin")).status).toBe(403);
    expect((await app.request("/oauth/authorize/resources?teamId=one&resourceType=test.thing")).status).toBe(401);
  });

  test("stores the choice with the code, and records it", async () => {
    const { status } = await decide(["one", "three"], undefined, things, "member", limit(["one_a"]));
    expect(status).toBe(200);
    expect((await codes()).map((code) => code.resource_scopes)).toEqual([[{ resourceIds: ["one_a"], resourceType: "test.thing", teamId: "one" }]]);
    const events = await pool.query("SELECT team_id, metadata FROM audit_events WHERE action = 'grant_access' ORDER BY team_id");
    expect(events.rows.map((event) => [event.team_id, event.metadata.permissionIds, event.metadata.resourceScopes])).toEqual([
      ["one", ["core.rules.read", "test.things"], [{ resourceIds: ["one_a"], resourceType: "test.thing" }]],
      ["three", ["core.rules.read"], undefined],
    ]);
  });

  test("grants the whole team where nothing is chosen", async () => {
    expect((await decide(["one"], undefined, things)).status).toBe(200);
    expect((await codes()).map((code) => code.resource_scopes)).toEqual([[]]);
  });

  test("refuses a choice that can't be granted, and stores nothing", async () => {
    const refused = { body: { errors: { resourceScopes: ["Choose again what the app has access to in each team"] }, success: false }, status: 400 };
    // A resource of another team, a team that wasn't picked, one the user can't see them in, and a permission left out
    expect(await decide(["one"], undefined, things, "member", limit(["three_a"]))).toEqual(refused);
    expect(await decide(["one"], undefined, things, "member", limit(["three_a"], "three"))).toEqual(refused);
    expect(await decide(["one", "three"], undefined, things, "member", limit(["three_a"], "three"))).toEqual(refused);
    expect(await decide(["one"], ["core.rules.read"], things, "member", limit(["one_a"]))).toEqual(refused);
    expect(await decide(["one"], undefined, things, "member", [...limit(["one_a"]), ...limit(["one_b"])])).toEqual(refused);
    expect(await decide(["one"], undefined, things, "member", [{ resourceIds: ["one_a"], resourceType: "test.unknown", teamId: "one" }])).toEqual(refused);
    // Limited to none of them, the app would reach nothing
    expect((await decide(["one"], undefined, things, "member", limit([]))).status).toBe(400);
    expect(await codes()).toEqual([]);
  });
});

describe("the Recommand CLI", () => {
  const cliRequest = { ...request, client_id: CLI_CLIENT_ID, redirect_uri: "http://127.0.0.1:53817/callback" };

  beforeEach(async () => {
    await ensureCliOAuthClient();
  });

  test("is a first-party client that receives the code on any loopback port", async () => {
    const { body, status } = await show(cliRequest);
    expect(status).toBe(200);
    expect(body.consent).toMatchObject({ client: { firstParty: true, name: "Recommand CLI" }, isLoopbackRedirect: true });
    expect((await show({ ...cliRequest, redirect_uri: "http://[::1]:49152/callback" })).status).toBe(200);
  });

  test("refuses a redirect URI that isn't on a loopback address", async () => {
    const { body, status } = await show({ ...cliRequest, redirect_uri: "https://app.example.com/callback" });
    expect(status).toBe(400);
    expect(body.redirectTo).toBeUndefined();
  });

  test("can ask for the global permissions any app can, and no other", async () => {
    await pool.query("INSERT INTO user_global_permissions (user_id, permission_id) VALUES ('admin', 'test.reports'), ('admin', 'test.support')");
    expect((await show({ ...cliRequest, scope: "test.reports test.support" }, "admin")).body.consent.permissions).toMatchObject([
      { delegation: "opt_in", id: "test.reports" },
    ]);
    const { body } = await show({ ...cliRequest, scope: "test.support" }, "admin");
    expect(new URL(body.redirectTo).searchParams.get("error")).toBe("invalid_scope");
  });
});

test("authorization stops after 30 requests in 10 minutes from one user", async () => {
  const statuses = [];
  for (let attempt = 0; attempt < 30; attempt++) {
    statuses.push((await show()).status);
  }
  expect(statuses.filter((status) => status === 200)).toHaveLength(30);

  const limited = await show();
  expect(limited.status).toBe(429);
  expect(Number(limited.headers.get("Retry-After"))).toBeGreaterThan(0);
  expect(limited.body.errors).toEqual({ request: ["Too many requests, try again later"] });
  expect((await show(request, "admin")).status).toBe(200);
});
