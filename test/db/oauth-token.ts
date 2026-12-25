import { beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { createLocalJWKSet, decodeJwt, decodeProtectedHeader, jwtVerify } from "jose";
import { pool, useTestDatabase } from "./harness";

const { default: oauthToken } = await import("../../api/oauth/token");
const { default: jwks } = await import("../../api/jwks");
const { default: oauthRevoke } = await import("../../api/oauth/revoke");
const { createAuthorizationCode } = await import("../../data/oauth-authorization-codes");
const { findGrant } = await import("../../data/oauth-grants");
const { issueTokens } = await import("../../data/oauth-tokens");
const { CLI_CLIENT_ID, ensureCliOAuthClient } = await import("../../lib/oauth/cli-client");
const { registerPermission, registerResourceScopeType } = await import("../../lib/permissions");

registerPermission({ delegation: "all", id: "test.global", name: "Global", prerequisiteActorPermissionIds: [], scope: "global" });
// About the team's things, which a consent can limit it to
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

const app = new Hono();
app.route("/", oauthToken);
app.route("/", jwks);
app.route("/", oauthRevoke);

// RFC 7636, appendix B
const codeVerifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const codeChallenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
const redirectUri = "https://app.example.com/callback";

useTestDatabase();
beforeEach(async () => {
  await pool.query("TRUNCATE users, teams, oauth_clients, principal_permissions, rate_limit_buckets, audit_events CASCADE");
  await pool.query("INSERT INTO users (id, email, password_hash, is_admin) VALUES ('member', 'member@example.com', 'unused', false)");
  await pool.query("INSERT INTO teams (id, name) VALUES ('one', 'One')");
  await pool.query("INSERT INTO team_members (team_id, user_id) VALUES ('one', 'member')");
  await pool.query("INSERT INTO user_permissions (user_id, team_id, permission_id) VALUES ('member', 'one', 'core.rules.read')");
  await pool.query(`INSERT INTO oauth_clients (id, kind, grant_types, redirect_uris, token_endpoint_auth_method) VALUES
    ('dcr_app', 'dynamic', '{authorization_code,refresh_token}', '{${redirectUri}}', 'none'),
    ('dcr_other', 'dynamic', '{authorization_code}', '{${redirectUri}}', 'none')`);
});

const authorize = (clientId = "dcr_app", resources: string[] = []) =>
  createAuthorizationCode({
    clientId,
    codeChallenge,
    permissionIds: ["core.rules.read"],
    redirectUri,
    resources,
    teamIds: ["one"],
    userId: "member",
  });

const token = async (fields: Record<string, string | string[]>) => {
  const body = new URLSearchParams();
  Object.entries(fields).forEach(([name, value]) => [value].flat().forEach((item) => body.append(name, item)));
  const response = await app.request("/oauth/token", { body, method: "POST" });

  return { body: (await response.json()) as any, headers: response.headers, status: response.status };
};
const exchange = async (code: string, fields: Record<string, string | string[]> = {}) =>
  token({ client_id: "dcr_app", code, code_verifier: codeVerifier, grant_type: "authorization_code", redirect_uri: redirectUri, ...fields });
const refresh = (refreshToken: string, clientId = "dcr_app", fields: Record<string, string | string[]> = {}) =>
  token({ client_id: clientId, grant_type: "refresh_token", refresh_token: refreshToken, ...fields });
const count = async (table: string) => Number((await pool.query(`SELECT count(*) FROM ${table}`)).rows[0].count);

describe("exchanging a code", () => {
  test("returns an access token as a JWT that the published keys verify", async () => {
    const { body } = await exchange(await authorize());
    expect(decodeJwt(body.access_token)).toMatchObject({
      aud: "https://recommand.example.com/api",
      client_id: "dcr_app",
      iss: "https://recommand.example.com",
      scope: "core.rules.read",
      sub: "member",
    });
    const keys = await (await app.request("/.well-known/jwks.json")).json();
    expect((await jwtVerify(body.access_token, createLocalJWKSet(keys), { typ: "at+jwt" })).protectedHeader.kid).toBe(keys.keys[0].kid);
  });

  test("creates the grant and returns tokens for its team", async () => {
    const { body, headers, status } = await exchange(await authorize());
    expect(status).toBe(200);
    expect(headers.get("Cache-Control")).toBe("no-store");
    expect(body).toMatchObject({
      expires_in: 3_600,
      scope: "core.rules.read",
      teams: [{ id: "one", name: "One", scope: "core.rules.read" }],
      token_type: "Bearer",
    });
    expect(decodeProtectedHeader(body.access_token).typ).toBe("at+jwt");
    expect(body.refresh_token).toStartWith("ort_");

    const { rows } = await pool.query("SELECT token_hash FROM oauth_access_tokens");
    expect(rows).toHaveLength(1);
    expect(rows[0].token_hash).not.toBe(body.access_token);
    expect(await count("oauth_grants")).toBe(1);
  });

  test("limits the grant to the resources chosen at consent, and still names the permission in the scope", async () => {
    await pool.query("INSERT INTO user_permissions (user_id, team_id, permission_id) VALUES ('member', 'one', 'test.things')");
    const limited = (resourceIds: string[]) =>
      createAuthorizationCode({
        clientId: "dcr_app",
        codeChallenge,
        permissionIds: ["core.rules.read", "test.things"],
        redirectUri,
        resourceScopes: [{ resourceIds, resourceType: "test.thing", teamId: "one" }],
        resources: [],
        teamIds: ["one"],
        userId: "member",
      });
    const { body, status } = await exchange(await limited(["thing_b"]));
    expect(status).toBe(200);
    // The scope says what was granted, not which resources it reaches
    expect(body).toMatchObject({ scope: "core.rules.read test.things", teams: [{ id: "one", scope: "core.rules.read test.things" }] });
    expect(decodeJwt(body.access_token).scope).toBe("core.rules.read test.things");
    const stored = await pool.query(
      `SELECT p.permission_id, p.resource_scope_access, r.resource_id FROM principal_permissions p
       LEFT JOIN principal_permission_resource_scopes r ON r.principal_type = p.principal_type AND r.principal_id = p.principal_id
         AND r.team_id = p.team_id AND r.permission_id = p.permission_id
       ORDER BY p.permission_id`
    );
    expect(stored.rows).toEqual([
      { permission_id: "core.rules.read", resource_id: null, resource_scope_access: "all" },
      { permission_id: "test.things", resource_id: "thing_b", resource_scope_access: "selected" },
    ]);

    // A resource the team lost since consenting grants nothing, rather than the rest or the whole team
    expect(await exchange(await limited(["thing_gone"]))).toMatchObject({ body: { error: "invalid_grant" }, status: 400 });
    expect(await count("oauth_grants")).toBe(1);
  });

  test("works only once, even when the first attempt fails", async () => {
    const code = await authorize();
    expect((await exchange(code, { code_verifier: "x".repeat(43) })).body.error).toBe("invalid_grant");
    expect((await exchange(code)).body.error).toBe("invalid_grant");

    const used = await authorize();
    expect((await exchange(used)).status).toBe(200);
    expect((await exchange(used)).body.error).toBe("invalid_grant");
  });

  test("deletes the grant it gave when it comes back", async () => {
    const code = await authorize();
    const first = (await exchange(code)).body;
    const [{ id }] = (await pool.query("SELECT id FROM oauth_grants")).rows;
    expect((await exchange(code)).body.error).toBe("invalid_grant");

    expect(await findGrant(id)).toBeNull();
    expect(await count("oauth_grants")).toBe(0);
    expect((await refresh(first.refresh_token)).body.error).toBe("invalid_grant");
    expect(await count("oauth_access_tokens")).toBe(0);
    const { rows } = await pool.query("SELECT action, object_id, reason_code FROM audit_events WHERE reason_code = 'authorization_code_reused'");
    expect(rows).toEqual([{ action: "revoke_access", object_id: id, reason_code: "authorization_code_reused" }]);
  });

  test("leaves the grant when it comes back without what the exchange needed", async () => {
    const code = await authorize();
    expect((await exchange(code)).status).toBe(200);
    const invalid: Record<string, string>[] = [{ code_verifier: "x".repeat(43) }, { client_id: "dcr_other" }, { redirect_uri: "https://app.example.com/other" }];
    const replays = await Promise.all(invalid.map((fields) => exchange(code, fields)));
    expect(replays.map((replay) => replay.body.error)).toEqual(["invalid_grant", "invalid_grant", "invalid_grant"]);
    expect(await count("oauth_grants")).toBe(1);
    expect((await exchange(code)).body.error).toBe("invalid_grant");
    expect(await count("oauth_grants")).toBe(0);
  });

  test("needs the same client and redirect URI", async () => {
    expect((await exchange(await authorize(), { client_id: "dcr_other" })).body.error).toBe("invalid_grant");
    expect((await exchange(await authorize(), { redirect_uri: "https://app.example.com/other" })).body.error).toBe("invalid_grant");
    expect((await exchange(await authorize(), { client_id: "dcr_unknown" })).body.error).toBe("invalid_client");
  });

  test("refuses an expired code", async () => {
    const code = await authorize();
    await pool.query("UPDATE oauth_authorization_codes SET expires_at = now() - interval '1 second'");
    expect((await exchange(code)).body.error).toBe("invalid_grant");
  });

  test("refuses when the user left the team since consenting", async () => {
    const code = await authorize();
    await pool.query("DELETE FROM team_members");
    expect((await exchange(code)).body.error).toBe("invalid_grant");
    expect(await count("oauth_grants")).toBe(0);
  });

  test("narrows to the authorized resources, never widens", async () => {
    const resources = ["https://api.example.com/", "https://mcp.example.com/"];
    expect((await exchange(await authorize("dcr_app", resources), { resource: "https://evil.example.com/" })).body.error).toBe("invalid_target");
    expect((await exchange(await authorize("dcr_app", resources), { resource: "https://mcp.example.com/" })).status).toBe(200);
    expect((await pool.query("SELECT resources FROM oauth_access_tokens")).rows).toEqual([{ resources: ["https://mcp.example.com/"] }]);
  });

  test("gives no refresh token to a client that didn't register for one", async () => {
    const { body } = await exchange(await authorize("dcr_other"), { client_id: "dcr_other" });
    expect(body.refresh_token).toBeUndefined();
    expect((await refresh("ort_anything", "dcr_other")).body.error).toBe("unauthorized_client");
  });

  test("refuses other grant types", async () => {
    expect((await token({ client_id: "dcr_app", grant_type: "password" })).body.error).toBe("unsupported_grant_type");
  });
});

describe("refreshing", () => {
  test("replaces the refresh token", async () => {
    const first = (await exchange(await authorize())).body;
    const second = await refresh(first.refresh_token);
    expect(second.status).toBe(200);
    expect(second.body.refresh_token).not.toBe(first.refresh_token);
    expect(second.body.access_token).not.toBe(first.access_token);
    expect(second.body.teams).toEqual([{ id: "one", name: "One", scope: "core.rules.read" }]);
  });

  test("deletes the grant when a replaced token comes back", async () => {
    const first = (await exchange(await authorize())).body;
    const second = (await refresh(first.refresh_token)).body;
    const [{ id }] = (await pool.query("SELECT id FROM oauth_grants")).rows;
    await pool.query("UPDATE oauth_refresh_tokens SET used_at = used_at - interval '11 seconds' WHERE used_at IS NOT NULL");
    expect((await refresh(first.refresh_token)).body.error).toBe("invalid_grant");

    expect(await findGrant(id)).toBeNull();
    expect((await refresh(second.refresh_token)).body.error).toBe("invalid_grant");
    expect(await count("oauth_access_tokens")).toBe(0);
    expect(await count("oauth_refresh_tokens")).toBe(0);
    const { rows } = await pool.query("SELECT object_id, object_type, metadata FROM audit_events WHERE reason_code = 'refresh_token_reused'");
    expect(rows).toEqual([
      { metadata: expect.objectContaining({ clientId: "dcr_app", teamIds: ["one"], userId: "member" }), object_id: id, object_type: "core.oauth_grant" },
    ]);
  });

  test("keeps the grant when a replaced token comes back within seconds", async () => {
    const first = (await exchange(await authorize())).body;
    const second = (await refresh(first.refresh_token)).body;
    expect((await refresh(first.refresh_token)).body.error).toBe("invalid_grant");
    expect(await count("oauth_grants")).toBe(1);
    expect((await refresh(second.refresh_token)).status).toBe(200);
  });

  test("refuses an expired refresh token", async () => {
    const first = (await exchange(await authorize())).body;
    await pool.query("UPDATE oauth_refresh_tokens SET expires_at = now() - interval '1 second'");
    expect((await refresh(first.refresh_token)).body.error).toBe("invalid_grant");
  });

  test("ends once the user left the grant's only team", async () => {
    const first = (await exchange(await authorize())).body;
    const { removeTeamMember } = await import("../../data/team-members");
    await removeTeamMember("one", "member");
    expect((await refresh(first.refresh_token)).body.error).toBe("invalid_grant");
  });

  test("is never cached", async () => {
    const first = await exchange(await authorize());
    expect(first.headers.get("Cache-Control")).toBe("no-store");
    expect((await refresh(first.body.refresh_token)).headers.get("Cache-Control")).toBe("no-store");
  });

  test("narrows the access token to the refresh token's resources, never widens", async () => {
    const resources = ["https://api.example.com/", "https://mcp.example.com/"];
    const first = (await exchange(await authorize("dcr_app", resources), { resource: "https://mcp.example.com/" })).body;
    expect((await refresh(first.refresh_token, "dcr_app", { resource: "https://evil.example.com/" })).body.error).toBe("invalid_target");

    const second = (await refresh(first.refresh_token, "dcr_app", { resource: "https://api.example.com/" })).body;
    await refresh(second.refresh_token);

    const { rows } = await pool.query("SELECT resources FROM oauth_access_tokens");
    // The code's token, the narrowed refresh and the one that asked for nothing
    expect(rows.map((row) => row.resources).toSorted()).toEqual([[resources[0]], resources, [resources[1]]]);
  });

  test("leaves out a global permission the client no longer allows", async () => {
    await pool.query("INSERT INTO users (id, email, password_hash, is_admin) VALUES ('admin', 'admin@example.com', 'unused', true)");
    await pool.query("INSERT INTO user_global_permissions (user_id, permission_id) VALUES ('admin', 'test.global')");
    await pool.query(`INSERT INTO oauth_clients (id, kind, allowed_permissions, grant_types, redirect_uris, token_endpoint_auth_method) VALUES
      ('first_party_cli', 'first_party', '{test.global}', '{authorization_code,refresh_token}', '{${redirectUri}}', 'none')`);
    const code = await createAuthorizationCode({
      clientId: "first_party_cli",
      codeChallenge,
      permissionIds: ["test.global"],
      redirectUri,
      resources: [],
      teamIds: [],
      userId: "admin",
    });
    const first = (await exchange(code, { client_id: "first_party_cli" })).body;
    expect(first.scope).toBe("test.global");

    await pool.query("UPDATE oauth_clients SET allowed_permissions = '{}' WHERE id = 'first_party_cli'");
    const second = (await refresh(first.refresh_token, "first_party_cli")).body;
    expect(second.scope).toBe("");
    expect(decodeJwt(second.access_token).scope).toBe("");
  });

  test("leaves out a team permission the client no longer allows", async () => {
    await pool.query("INSERT INTO user_permissions (user_id, team_id, permission_id) VALUES ('member', 'one', 'core.rules.write')");
    await pool.query(`INSERT INTO oauth_clients (id, kind, allowed_permissions, grant_types, redirect_uris, token_endpoint_auth_method) VALUES
      ('first_party_cli', 'first_party', '{core.rules.read,core.rules.write}', '{authorization_code,refresh_token}', '{${redirectUri}}', 'none')`);
    const code = await createAuthorizationCode({
      clientId: "first_party_cli",
      codeChallenge,
      permissionIds: ["core.rules.read", "core.rules.write"],
      redirectUri,
      resources: [],
      teamIds: ["one"],
      userId: "member",
    });
    const first = (await exchange(code, { client_id: "first_party_cli" })).body;
    expect(first.scope).toBe("core.rules.read core.rules.write");

    await pool.query("UPDATE oauth_clients SET allowed_permissions = '{core.rules.read}' WHERE id = 'first_party_cli'");
    const second = (await refresh(first.refresh_token, "first_party_cli")).body;
    expect(second).toMatchObject({ scope: "core.rules.read", teams: [{ id: "one", scope: "core.rules.read" }] });
    expect(decodeJwt(second.access_token).scope).toBe("core.rules.read");
  });

  test("only works for the client it was issued to", async () => {
    await pool.query("UPDATE oauth_clients SET grant_types = '{authorization_code,refresh_token}' WHERE id = 'dcr_other'");
    const first = (await exchange(await authorize())).body;
    expect((await refresh(first.refresh_token, "dcr_other")).body.error).toBe("invalid_grant");
    expect((await refresh(first.refresh_token)).status).toBe(200);
  });
});

test("without a key to sign with, answers 503 and leaves the code to redeem later", async () => {
  const code = await authorize();
  const settings = { SIGNING_KEYS: process.env.SIGNING_KEYS };
  delete process.env.SIGNING_KEYS;
  const refused = await exchange(code);
  Object.assign(process.env, settings);
  expect([refused.status, refused.body.error]).toEqual([503, "temporarily_unavailable"]);
  expect(await count("oauth_grants")).toBe(0);
  expect((await exchange(code)).status).toBe(200);
});

test("refreshing one token twice at once keeps one of the two, and the grant", async () => {
  const first = (await exchange(await authorize())).body;
  const statuses = (await Promise.all([refresh(first.refresh_token), refresh(first.refresh_token)])).map((result) => result.status);
  expect(statuses.toSorted()).toEqual([200, 400]);
  expect(await count("oauth_grants")).toBe(1);
});

test("only stored, enabled clients reach the token endpoint, and none is stored there", async () => {
  await pool.query("UPDATE oauth_clients SET disabled_at = now() WHERE id = 'dcr_other'");
  const urlClient = "https://client.example.com/metadata.json";
  const answers = await Promise.all([urlClient, "dcr_other"].map(async (clientId) => (await token({ client_id: clientId, grant_type: "refresh_token", refresh_token: "ort_x" })).body.error));
  expect(answers).toEqual(["invalid_client", "invalid_client"]);
  expect((await pool.query("SELECT id FROM oauth_clients WHERE id = $1", [urlClient])).rows).toEqual([]);
});

test("no tokens are issued for a grant that was deleted meanwhile", async () => {
  expect(await issueTokens({ grantId: "grt_deleted", resources: [], withRefreshToken: true })).toBeNull();
  expect(await count("oauth_access_tokens")).toBe(0);
});

describe("revoking", () => {
  const revoke = async (fields: Record<string, string>) => {
    const response = await app.request("/oauth/revoke", { body: new URLSearchParams(fields), method: "POST" });

    return { body: await response.text(), status: response.status };
  };

  test("a refresh token ends the whole grant", async () => {
    const tokens = (await exchange(await authorize())).body;
    expect(await revoke({ client_id: "dcr_app", token: tokens.refresh_token })).toEqual({ body: "", status: 200 });
    expect((await refresh(tokens.refresh_token)).body.error).toBe("invalid_grant");
    expect(await count("oauth_access_tokens")).toBe(0);
  });

  test("an access token ends only itself", async () => {
    const tokens = (await exchange(await authorize())).body;
    expect((await revoke({ client_id: "dcr_app", token: tokens.access_token })).status).toBe(200);
    expect(await count("oauth_access_tokens")).toBe(0);
    expect((await refresh(tokens.refresh_token)).status).toBe(200);
  });

  test("answers the same for another client's or an unknown token", async () => {
    const tokens = (await exchange(await authorize())).body;
    expect(await revoke({ client_id: "dcr_other", token: tokens.refresh_token })).toEqual({ body: "", status: 200 });
    expect(await revoke({ client_id: "dcr_app", token: "ort_unknown" })).toEqual({ body: "", status: 200 });
    expect((await refresh(tokens.refresh_token)).status).toBe(200);
  });

  test("needs a known client and a token", async () => {
    expect((await revoke({ client_id: "dcr_unknown", token: "ort_x" })).status).toBe(400);
    expect(JSON.parse((await revoke({ client_id: "dcr_app" })).body).error).toBe("invalid_request");
  });
});

describe("consenting again", () => {
  beforeEach(async () => {
    await pool.query("INSERT INTO teams (id, name) VALUES ('two', 'Two')");
    await pool.query("INSERT INTO team_members (team_id, user_id) VALUES ('two', 'member')");
    await pool.query(`INSERT INTO user_permissions (user_id, team_id, permission_id) VALUES
      ('member', 'one', 'test.things'), ('member', 'two', 'core.rules.read')`);
  });
  const consent = (input: { clientId?: string; permissionIds: string[]; redirect?: string; resourceIds?: string[]; teamIds: string[] }) =>
    createAuthorizationCode({
      clientId: input.clientId ?? "dcr_app",
      codeChallenge,
      permissionIds: input.permissionIds,
      redirectUri: input.redirect ?? redirectUri,
      resourceScopes: input.resourceIds ? [{ resourceIds: input.resourceIds, resourceType: "test.thing", teamId: "one" }] : [],
      resources: [],
      teamIds: input.teamIds,
      userId: "member",
    });
  const stored = async () =>
    (
      await pool.query(
        `SELECT p.team_id, p.permission_id, p.resource_scope_access, array_remove(array_agg(r.resource_id), NULL) AS resource_ids
         FROM principal_permissions p LEFT JOIN principal_permission_resource_scopes r ON r.principal_type = p.principal_type
           AND r.principal_id = p.principal_id AND r.team_id = p.team_id AND r.permission_id = p.permission_id
         GROUP BY 1, 2, 3 ORDER BY 1, 2`
      )
    ).rows;

  test("narrows a registered app to the resources or permissions chosen last, and ends the earlier tokens", async () => {
    const wide = (await exchange(await consent({ permissionIds: ["core.rules.read", "test.things"], teamIds: ["one"] }))).body;
    const narrow = (await exchange(await consent({ permissionIds: ["core.rules.read", "test.things"], resourceIds: ["thing_b"], teamIds: ["one"] }))).body;

    expect(await count("oauth_grants")).toBe(1);
    expect(await stored()).toEqual([
      { permission_id: "core.rules.read", resource_ids: [], resource_scope_access: "all", team_id: "one" },
      { permission_id: "test.things", resource_ids: ["thing_b"], resource_scope_access: "selected", team_id: "one" },
    ]);
    expect(await refresh(wide.refresh_token)).toMatchObject({ body: { error: "invalid_grant" }, status: 400 });
    const { body } = await refresh(narrow.refresh_token);
    expect(body.scope).toBe("core.rules.read test.things");

    // Fewer permissions narrow it as well
    const fewer = (await exchange(await consent({ permissionIds: ["core.rules.read"], teamIds: ["one"] }))).body;
    expect(await refresh(body.refresh_token)).toMatchObject({ body: { error: "invalid_grant" }, status: 400 });
    expect((await refresh(fewer.refresh_token)).body.scope).toBe("core.rules.read");
    expect(await stored()).toEqual([{ permission_id: "core.rules.read", resource_ids: [], resource_scope_access: "all", team_id: "one" }]);

    const { rows } = await pool.query("SELECT count(*)::int AS count FROM audit_events WHERE reason_code = 'replaced_by_consent'");
    expect(rows).toEqual([{ count: 2 }]);
  });

  test("keeps what a registered app was granted in the teams the new consent doesn't name", async () => {
    const both = (await exchange(await consent({ permissionIds: ["core.rules.read"], teamIds: ["one", "two"] }))).body;
    await exchange(await consent({ permissionIds: ["core.rules.read"], teamIds: ["one"] }));

    expect(await count("oauth_grants")).toBe(2);
    expect((await refresh(both.refresh_token)).body.teams).toEqual([{ id: "two", name: "Two", scope: "core.rules.read" }]);
  });

  test("leaves another app's grants alone", async () => {
    await pool.query("UPDATE oauth_clients SET grant_types = '{authorization_code,refresh_token}' WHERE id = 'dcr_other'");
    const other = (await exchange(await consent({ clientId: "dcr_other", permissionIds: ["core.rules.read"], teamIds: ["one"] }), { client_id: "dcr_other" })).body;
    await exchange(await consent({ permissionIds: ["core.rules.read"], teamIds: ["one"] }));

    expect((await refresh(other.refresh_token, "dcr_other")).status).toBe(200);
  });

  test("keeps the Recommand CLI logged in on every device it logged in on", async () => {
    await ensureCliOAuthClient();
    const login = async (port: number) => {
      const cliRedirectUri = `http://127.0.0.1:${port}/callback`;
      const code = await consent({ clientId: CLI_CLIENT_ID, permissionIds: ["core.rules.read"], redirect: cliRedirectUri, teamIds: ["one"] });

      return (
        await token({ client_id: CLI_CLIENT_ID, code, code_verifier: codeVerifier, grant_type: "authorization_code", redirect_uri: cliRedirectUri })
      ).body;
    };
    const laptop = await login(53_817);
    const desktop = await login(53_818);

    expect(await count("oauth_grants")).toBe(2);
    expect((await refresh(laptop.refresh_token, CLI_CLIENT_ID)).status).toBe(200);
    expect((await refresh(desktop.refresh_token, CLI_CLIENT_ID)).status).toBe(200);
  });
});

describe("the Recommand CLI", () => {
  test("stays logged in with a refresh token", async () => {
    await ensureCliOAuthClient();
    const cliRedirectUri = "http://127.0.0.1:53817/callback";
    const code = await createAuthorizationCode({
      clientId: CLI_CLIENT_ID,
      codeChallenge,
      permissionIds: ["core.rules.read"],
      redirectUri: cliRedirectUri,
      resources: [],
      teamIds: ["one"],
      userId: "member",
    });
    const { body } = await token({
      client_id: CLI_CLIENT_ID,
      code,
      code_verifier: codeVerifier,
      grant_type: "authorization_code",
      redirect_uri: cliRedirectUri,
    });
    expect(body.refresh_token).toStartWith("ort_");

    const refreshed = await refresh(body.refresh_token, CLI_CLIENT_ID);
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.teams).toEqual([{ id: "one", name: "One", scope: "core.rules.read" }]);
  });
});
