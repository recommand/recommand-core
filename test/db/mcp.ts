import { beforeEach, describe, expect, test } from "bun:test";
import bcrypt from "bcrypt";
import { Hono } from "hono";
import { z } from "zod";
import type { AuthenticatedUserContext } from "../../lib/auth-middleware";
import { pool, useTestDatabase } from "./harness";

process.env.JWT_SECRET = "mcp-test-only-signing-key";
process.env.BASE_URL = "https://recommand.example.com";
const { default: mcp } = await import("../../api/mcp");
const { findClient } = await import("../../data/oauth-clients");
const { createGrant } = await import("../../data/oauth-grants");
const { issueTokens } = await import("../../data/oauth-tokens");
const { requireAuth } = await import("../../lib/auth-middleware");
const { registry } = await import("../../lib/metrics");
const { registerPermission, registerResourceScopeType } = await import("../../lib/permissions");
const { McpToolError, registerTool } = await import("../../lib/mcp/tools");
const { createSession } = await import("../../lib/session");

registerPermission({ delegation: "all", id: "test.read", name: "Read", prerequisiteActorPermissionIds: [] });
registerPermission({ delegation: "all", id: "test.write", name: "Write", prerequisiteActorPermissionIds: [] });
// About the team's things, which a consent can limit it to
registerPermission({ delegation: "all", id: "test.things", name: "Things", prerequisiteActorPermissionIds: [], resourceScopeType: "test.thing" });
registerPermission({ delegation: "all", id: "test.things_edit", name: "Edit things", prerequisiteActorPermissionIds: [], resourceScopeType: "test.thing" });
registerResourceScopeType({
  id: "test.thing",
  listResources: async () => [
    { id: "thing_a", name: "A" },
    { id: "thing_b", name: "B" },
  ],
  name: "Things",
  readPermissionId: "test.things",
});

registerTool({
  annotations: { openWorldHint: false, readOnlyHint: true },
  description: "Count the team's things, without looking at which of them the credential reaches.",
  handler: async () => ({ counted: 2 }),
  input: z.object({}),
  name: "count_things",
  permissions: ["test.things"],
  title: "Count things",
});
registerTool({
  annotations: { openWorldHint: false, readOnlyHint: true },
  description: "List the things the credential reaches.",
  handler: async ({ resourceScopes }) => ({ reach: resourceScopes["test.things"] }),
  input: z.object({}),
  name: "list_things",
  permissions: ["test.things"],
  resourceScoped: true,
  title: "List things",
});

registerTool({
  annotations: { openWorldHint: false, readOnlyHint: true },
  description: "Echo the team and the input.",
  handler: async ({ team }, input) => {
    if (input.text === "missing") {
      throw new McpToolError("Nothing found", "not_found");
    }

    if (input.text === "uncoded") {
      throw new McpToolError("Something went wrong");
    }

    if (input.text === "large") {
      return { text: "x".repeat(60_000) };
    }

    return { input, team: team.id };
  },
  input: z.object({
    count: z.number().int().optional(),
    loud: z.boolean().optional(),
    note: z.string().optional(),
    text: z.string(),
  }),
  name: "echo",
  permissions: ["test.read"],
  title: "Echo",
});
registerTool({
  annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false, readOnlyHint: false },
  description: "Change something, and return a result too large to hand back.",
  handler: async () => ({ text: "x".repeat(60_000) }),
  input: z.object({}),
  name: "large_result",
  permissions: ["test.write"],
  title: "Large",
});
registerTool({
  annotations: { destructiveHint: false, idempotentHint: false, openWorldHint: false, readOnlyHint: false },
  description: "Read something and write it back.",
  handler: async () => ({ copied: true }),
  input: z.object({}),
  name: "copy",
  permissions: ["test.read", "test.write"],
  title: "Copy",
});
registerTool({
  annotations: { openWorldHint: false, readOnlyHint: true },
  description: "Read what every member may read.",
  handler: async () => ({ open: true }),
  input: z.object({}),
  name: "open",
  permissions: [],
  title: "Open",
});
registerTool({
  annotations: { openWorldHint: false, readOnlyHint: true },
  description: "Say who the call came from.",
  handler: async ({ request }) => ({
    apiKey: request.get("apiKey")?.id ?? null,
    user: request.get("user")?.id ?? null,
  }),
  input: z.object({}),
  name: "whoami",
  permissions: ["test.write"],
  title: "Who am I",
});

const app = new Hono<AuthenticatedUserContext>();
app.route("/", mcp);
app.get("/api/me", requireAuth(), (c) => c.body(null));
app.get("/sign-in", async (c) => {
  await createSession(c, { id: "member", isAdmin: false }, "password");

  return c.body(null);
});

useTestDatabase();
beforeEach(async () => {
  await pool.query("TRUNCATE users, teams, oauth_clients, principal_permissions, audit_events CASCADE");
  await pool.query("INSERT INTO users (id, email, password_hash, is_admin) VALUES ('member', 'member@example.com', 'unused', false)");
  await pool.query("INSERT INTO teams (id, name) VALUES ('one', 'One'), ('two', 'Two'), ('three', 'Three')");
  await pool.query("INSERT INTO team_members (team_id, user_id) VALUES ('one', 'member'), ('two', 'member')");
  await pool.query(`INSERT INTO user_permissions (user_id, team_id, permission_id) VALUES
    ('member', 'one', 'test.read'), ('member', 'one', 'test.write'), ('member', 'two', 'test.read')`);
  await pool.query(`INSERT INTO oauth_clients (id, kind, grant_types, redirect_uris, token_endpoint_auth_method) VALUES
    ('dcr_app', 'dynamic', '{authorization_code}', '{https://app.example.com/callback}', 'none')`);
});

const mcpResource = "https://recommand.example.com/mcp";

const bearer = async (teamIds: string[], permissionIds: string[], resources = [mcpResource]) => {
  const { grant } = await createGrant({ client: (await findClient("dcr_app"))!, permissionIds, teamIds, userId: "member" });
  const { accessToken } = (await issueTokens({ grantId: grant.id, resources, withRefreshToken: false }))!;

  return `Bearer ${accessToken}`;
};

const basic = async (permissionIds: string[]) => {
  await pool.query(
    `INSERT INTO api_keys (id, name, user_id, team_id, type, secret_hash) VALUES ('key', 'Key', 'member', 'one', 'basic', $1)`,
    [await bcrypt.hash("secret", 4)]
  );
  for (const permissionId of permissionIds) {
    await pool.query(
      `INSERT INTO principal_permissions (principal_type, principal_id, team_id, permission_id) VALUES ('api_key', 'key', 'one', $1)`,
      [permissionId]
    );
  }

  return `Basic ${btoa("key:secret")}`;
};

const post = (authorization: string | null, method: string, params: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
  app.request("/mcp", {
    body: JSON.stringify({ id: 1, jsonrpc: "2.0", method, params }),
    headers: {
      Accept: "application/json, text/event-stream",
      "Content-Type": "application/json",
      "MCP-Protocol-Version": "2025-06-18",
      ...(authorization ? { Authorization: authorization } : {}),
      ...headers,
    },
    method: "POST",
  });

/** A request in the 2026-07-28 protocol, which carries its envelope on every request. */
const postModern = (authorization: string, method: string, params: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
  app.request("/mcp", {
    body: JSON.stringify({
      id: 1,
      jsonrpc: "2.0",
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": { name: "test", version: "1.0.0" },
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        },
      },
    }),
    headers: {
      Accept: "application/json, text/event-stream",
      Authorization: authorization,
      "Content-Type": "application/json",
      "Mcp-Method": method,
      "MCP-Protocol-Version": "2026-07-28",
      ...headers,
    },
    method: "POST",
  });

const message = async (authorization: string, method: string, params?: Record<string, unknown>) => {
  const response = await post(authorization, method, params);
  expect(response.status).toBe(200);
  const text = await response.text();
  // A response streamed as server-sent events carries its message on a `data:` line
  const body = text.startsWith("{") ? text : text.split("\n").find((line) => line.startsWith("data: "))!.slice(6);

  return JSON.parse(body) as { error?: { code: number; message: string }; result?: any };
};

const rpc = async (authorization: string, method: string, params?: Record<string, unknown>) =>
  (await message(authorization, method, params)).result;

const listedTools = async (authorization: string) =>
  ((await rpc(authorization, "tools/list")).tools as { name: string }[]).map((tool) => tool.name);

const callTool = async (authorization: string, name: string, args: Record<string, unknown> = {}) =>
  (await rpc(authorization, "tools/call", { arguments: args, name })) as {
    isError?: boolean;
    structuredContent: Record<string, unknown>;
  };

describe("the MCP endpoint", () => {
  test("tells a client without credentials where to sign in", async () => {
    const response = await post(null, "tools/list");
    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toBe(
      'Bearer resource_metadata="https://recommand.example.com/.well-known/oauth-protected-resource/mcp"'
    );
  });

  test("refuses a token meant for the API", async () => {
    const response = await post(await bearer(["one"], ["test.read"], ["https://recommand.example.com/api"]), "tools/list");
    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toContain('error="invalid_token"');
  });

  test("refuses a token issued without a resource, which is meant for the API", async () => {
    const response = await post(await bearer(["one"], ["test.read"], []), "tools/list");
    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toContain('error="invalid_token"');
  });

  test("issues tokens that work on the MCP server only, not on the API", async () => {
    const response = await app.request("/api/me", { headers: { Authorization: await bearer(["one"], ["test.read"]) } });
    expect(response.status).toBe(401);
  });

  test("refuses a browser session, which a page on another site could make calls with", async () => {
    const cookie = (await app.request("/sign-in")).headers.get("set-cookie")!.split(";")[0]!;
    const response = await post(null, "tools/list", {}, { Cookie: cookie });
    expect(response.status).toBe(401);
    const { rows } = await pool.query("SELECT reason_code FROM audit_events WHERE object_type = 'core.route'");
    expect(rows).toEqual([{ reason_code: "session_refused" }]);
  });

  test("refuses a browser request from another site, and takes one from its own", async () => {
    const authorization = await basic(["test.read"]);
    expect((await post(authorization, "tools/list", {}, { Origin: "https://attacker.example" })).status).toBe(403);
    expect((await post(authorization, "tools/list", {}, { Origin: "https://recommand.example.com" })).status).toBe(200);
  });

  test("lists the tools whose permissions the credential holds in one of its teams", async () => {
    expect(await listedTools(await bearer(["one", "two"], ["test.read"]))).toEqual(["list_teams", "echo", "open"]);
    expect(await listedTools(await bearer(["two"], ["test.read", "test.write"]))).toEqual(["list_teams", "echo", "open"]);
    expect(await listedTools(await basic(["test.read", "test.write"]))).toEqual([
      "list_teams",
      "echo",
      "large_result",
      "copy",
      "open",
      "whoami",
    ]);
  });

  test("serves the 2026-07-28 protocol too", async () => {
    const response = await postModern(await basic(["test.read"]), "tools/list");
    expect(response.status).toBe(200);
    expect(((await response.json()).result.tools as { name: string }[]).map((tool) => tool.name)).toEqual([
      "list_teams",
      "echo",
      "open",
    ]);
  });

  test("opens no streams, since it sends nothing of its own", async () => {
    const authorization = await basic(["test.read"]);
    const listen = await postModern(authorization, "subscriptions/listen", { notifications: { toolsListChanged: true } });
    expect(listen.headers.get("Content-Type")).not.toContain("text/event-stream");
    expect((await listen.json()).error).toEqual({ code: -32_601, message: "Method not found" });
    const get = await app.request("/mcp", { headers: { Accept: "text/event-stream", Authorization: authorization } });
    expect(get.status).toBe(405);
  });

  test("lists the teams the credential reaches", async () => {
    const authorization = await bearer(["one", "two"], ["test.read"]);
    expect((await callTool(authorization, "list_teams")).structuredContent).toEqual({
      teams: [
        { id: "one", name: "One", twoFactorRequired: false },
        { id: "two", name: "Two", twoFactorRequired: false },
      ],
    });
  });

  describe("for a team that requires two-factor authentication, which the user hasn't set up", () => {
    beforeEach(async () => {
      await pool.query("UPDATE teams SET require_two_factor = true WHERE id = 'one'");
    });

    test("lists the team as one that requires it", async () => {
      const authorization = await bearer(["one", "two"], ["test.read"]);
      expect((await callTool(authorization, "list_teams")).structuredContent).toEqual({
        teams: [
          { id: "one", name: "One", twoFactorRequired: true },
          { id: "two", name: "Two", twoFactorRequired: false },
        ],
      });
    });

    test("says so when it's the only team, named or not", async () => {
      const authorization = await bearer(["one"], ["test.read"]);
      const expected = {
        code: "two_factor_required",
        message: "Team one requires two-factor authentication, which the user who connected this app hasn't set up in their account yet.",
      };
      expect((await callTool(authorization, "echo", { text: "hi" })).structuredContent).toEqual(expected);
      expect((await callTool(authorization, "echo", { teamId: "one", text: "hi" })).structuredContent).toEqual(expected);
    });

    test("says so when every team the connection holds requires it", async () => {
      await pool.query("UPDATE teams SET require_two_factor = true WHERE id = 'two'");
      expect((await callTool(await bearer(["one", "two"], ["test.read"]), "echo", { text: "hi" })).structuredContent).toEqual({
        code: "two_factor_required",
        message: "Teams one and two require two-factor authentication, which the user who connected this app hasn't set up in their account yet.",
      });
    });

    test("acts in the other team when that's the only one left", async () => {
      expect((await callTool(await bearer(["one", "two"], ["test.read"]), "echo", { text: "hi" })).structuredContent.team).toBe("two");
    });
  });

  test("acts in the only team, or the one named, and needs one when there are several", async () => {
    expect((await callTool(await basic(["test.read"]), "echo", { text: "hi" })).structuredContent).toEqual({
      input: { text: "hi" },
      team: "one",
    });
    const authorization = await bearer(["one", "two"], ["test.read"]);
    expect((await callTool(authorization, "echo", { teamId: "two", text: "hi" })).structuredContent.team).toBe("two");
    const unnamed = await callTool(authorization, "echo", { text: "hi" });
    expect(unnamed.isError).toBe(true);
    expect(unnamed.structuredContent.code).toBe("team_required");
  });

  test("says so when the credential reaches no team", async () => {
    const authorization = await bearer(["one"], ["test.read"]);
    await pool.query("DELETE FROM team_members WHERE team_id = 'one'");
    expect((await callTool(authorization, "echo", { text: "hi" })).structuredContent).toEqual({
      code: "team_not_reachable",
      message: "This connection doesn't reach any team, so there's none to act in.",
    });
  });

  test("checks the team and the permission on every call", async () => {
    const authorization = await bearer(["one", "two"], ["test.read"]);
    expect((await callTool(authorization, "echo", { teamId: "three", text: "hi" })).structuredContent.code).toBe(
      "team_not_reachable"
    );
    expect((await callTool(authorization, "large_result", { teamId: "one" })).structuredContent.code).toBe(
      "insufficient_permission"
    );
  });

  test("needs every permission a tool lists, and says which are missing", async () => {
    expect((await callTool(await bearer(["one"], ["test.read"]), "copy")).structuredContent).toEqual({
      code: "insufficient_permission",
      message: "This connection lacks the test.write permission in team one.",
    });
    expect((await callTool(await basic([]), "copy")).structuredContent).toEqual({
      code: "insufficient_permission",
      message: "This connection lacks the test.read and test.write permissions in team one.",
    });
    expect((await callTool(await bearer(["one"], ["test.read", "test.write"]), "copy")).structuredContent).toEqual({ copied: true });
  });

  describe("for a credential limited to some of a team's resources", () => {
    const limited = async () => {
      await pool.query("INSERT INTO user_permissions (user_id, team_id, permission_id) VALUES ('member', 'one', 'test.things')");
      const { grant } = await createGrant({
        client: (await findClient("dcr_app"))!,
        permissionIds: ["test.read", "test.things"],
        resourceScopes: [{ resourceIds: ["thing_a"], resourceType: "test.thing", teamId: "one" }],
        teamIds: ["one"],
        userId: "member",
      });
      const { accessToken } = (await issueTokens({ grantId: grant.id, resources: [mcpResource], withRefreshToken: false }))!;

      return `Bearer ${accessToken}`;
    };

    test("lists and runs only the tools that narrow themselves to them", async () => {
      const authorization = await limited();
      expect(await listedTools(authorization)).toEqual(["list_teams", "list_things", "echo", "open"]);
      expect((await callTool(authorization, "list_things")).structuredContent).toEqual({
        reach: { resourceIds: ["thing_a"], resourceType: "test.thing", access: "selected" },
      });
      expect((await callTool(authorization, "echo", { text: "hi" })).structuredContent).toMatchObject({ team: "one" });
    });

    test("refuses a tool that would reach the whole team, and audits it", async () => {
      const result = await callTool(await limited(), "count_things");
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toEqual({
        code: "outside_resource_scope",
        message: "This connection holds the test.things permission for some of team one's resources only, and count_things needs it for the whole team.",
      });
      const { rows } = await pool.query("SELECT object_id, reason_code, team_id FROM audit_events WHERE object_type = 'core.mcp_tool'");
      expect(rows).toEqual([{ object_id: "count_things", reason_code: "outside_resource_scope", team_id: "one" }]);
    });

    describe("with `test.things` stored for the whole team next to a limited permission about things", () => {
      // As an update leaves a credential when a permission only then becomes about a kind of resource
      const limitedThing = { reach: { access: "selected", resourceIds: ["thing_a"], resourceType: "test.thing" } };
      const refused = {
        code: "outside_resource_scope",
        message: "This connection holds the test.things permission for some of team one's resources only, and count_things needs it for the whole team.",
      };
      const mixedGrant = async () => {
        await pool.query("INSERT INTO user_permissions (user_id, team_id, permission_id) VALUES ('member', 'one', 'test.things'), ('member', 'one', 'test.things_edit')");
        const { grant } = await createGrant({
          client: (await findClient("dcr_app"))!,
          permissionIds: ["test.things", "test.things_edit"],
          resourceScopes: [{ resourceIds: ["thing_a"], resourceType: "test.thing", teamId: "one" }],
          teamIds: ["one"],
          userId: "member",
        });
        await pool.query("UPDATE principal_permissions SET resource_scope_access = 'all' WHERE principal_id = $1 AND permission_id = 'test.things'", [grant.id]);
        await pool.query("DELETE FROM principal_permission_resource_scopes WHERE principal_id = $1 AND permission_id = 'test.things'", [grant.id]);
        const { accessToken } = (await issueTokens({ grantId: grant.id, resources: [mcpResource], withRefreshToken: false }))!;

        return `Bearer ${accessToken}`;
      };
      const mixedKey = async () => {
        await pool.query("INSERT INTO user_permissions (user_id, team_id, permission_id) VALUES ('member', 'one', 'test.things'), ('member', 'one', 'test.things_edit')");
        const authorization = await basic(["test.things", "test.things_edit"]);
        await pool.query("UPDATE principal_permissions SET resource_scope_access = 'selected' WHERE principal_id = 'key' AND permission_id = 'test.things_edit'");
        await pool.query(`INSERT INTO principal_permission_resource_scopes (principal_type, principal_id, team_id, permission_id, resource_type, resource_id)
          VALUES ('api_key', 'key', 'one', 'test.things_edit', 'test.thing', 'thing_a')`);

        return authorization;
      };

      test("an OAuth grant gets the tools as limited as its other permission", async () => {
        const authorization = await mixedGrant();
        expect((await callTool(authorization, "list_things")).structuredContent).toEqual(limitedThing);
        expect((await callTool(authorization, "count_things")).structuredContent).toEqual(refused);
        expect(await listedTools(authorization)).not.toContain("count_things");
      });
      test("an API key gets the tools as limited as its other permission", async () => {
        const authorization = await mixedKey();
        expect((await callTool(authorization, "list_things")).structuredContent).toEqual(limitedThing);
        expect((await callTool(authorization, "count_things")).structuredContent).toEqual(refused);
        expect(await listedTools(authorization)).not.toContain("count_things");
      });
    });

    test("hands a tool the whole team for a credential that isn't limited", async () => {
      await pool.query("INSERT INTO user_permissions (user_id, team_id, permission_id) VALUES ('member', 'one', 'test.things')");
      const authorization = await bearer(["one"], ["test.things"]);
      expect((await callTool(authorization, "list_things")).structuredContent).toEqual({ reach: { access: "all" } });
      expect((await callTool(authorization, "count_things")).structuredContent).toEqual({ counted: 2 });
    });
  });

  test("audits a call to a team the credential doesn't reach outside that team", async () => {
    await callTool(await bearer(["one"], ["test.read"]), "echo", { teamId: "three", text: "hi" });
    await callTool(await basic(["test.read"]), "echo", { teamId: "three", text: "hi" });
    const { rows } = await pool.query(
      "SELECT reason_code, team_id FROM audit_events WHERE object_type = 'core.mcp_tool' ORDER BY reason_code"
    );
    expect(rows).toEqual([
      { reason_code: "not_team_member", team_id: null },
      { reason_code: "team_id_mismatch", team_id: "one" },
    ]);
  });

  test("answers a call to a tool that doesn't exist with a protocol error", async () => {
    const { error } = await message(await basic(["test.read"]), "tools/call", { arguments: {}, name: "missing" });
    expect(error).toEqual({ code: -32_602, message: "Unknown tool: missing" });
  });

  test("lists and runs a tool that needs no permission for any credential that reaches a team", async () => {
    const authorization = await basic([]);
    expect(await listedTools(authorization)).toEqual(["list_teams", "open"]);
    expect((await callTool(authorization, "open")).structuredContent).toEqual({ open: true });
  });

  test("hands a tool the request it's called in", async () => {
    expect((await callTool(await basic(["test.read", "test.write"]), "whoami")).structuredContent).toEqual({ apiKey: "key", user: "member" });
  });

  test("measures every tool call by tool, protocol version and how it ended", async () => {
    const count = (tool: string, errorType = "", errorCode = "", protocolVersion = "2025-06-18") =>
      Number(
        registry
          .render()
          .split("\n")
          .find((line) =>
            line.startsWith(
              `mcp_server_operation_duration_seconds_count{error_code="${errorCode}",error_type="${errorType}",gen_ai_operation_name="execute_tool",gen_ai_tool_name="${tool}",mcp_method_name="tools/call",mcp_protocol_version="${protocolVersion}",network_transport="tcp",rpc_status_code="${/^-\d+$/.test(errorType) ? errorType : ""}"}`
            )
          )
          ?.split(" ")
          .at(-1) ?? 0
      );
    const counts = () => [
      count("list_teams"),
      count("echo"),
      count("echo", "", "", "2026-07-28"),
      count("echo", "tool_error", "invalid_input"),
      count("echo", "tool_error", "not_found"),
      count("echo", "tool_error"),
      count("echo", "-32603"),
    ];
    const before = counts();
    const authorization = await basic(["test.read", "test.write"]);
    await callTool(authorization, "list_teams", {});
    await callTool(authorization, "echo", { text: "hi" });
    await postModern(authorization, "tools/call", { arguments: { text: "hi" }, name: "echo" }, { "Mcp-Name": "echo" });
    await callTool(authorization, "echo", {});
    await callTool(authorization, "echo", { text: "missing" });
    await callTool(authorization, "echo", { text: "uncoded" });
    await pool.query("UPDATE users SET is_admin = true WHERE id = 'member'");
    // PostgreSQL can't store a NUL character, so the permission check fails and the call fails outright
    await message(authorization, "tools/call", { arguments: { teamId: "one\u0000", text: "hi" }, name: "echo" });
    await message(authorization, "tools/call", { arguments: {}, name: "missing" });

    expect(counts()).toEqual(before.map((value) => value + 1));
    // A name no tool has never becomes a label
    expect(registry.render()).not.toContain('gen_ai_tool_name="missing"');
  });

  test("treats empty strings as not given", async () => {
    const result = await callTool(await basic(["test.read"]), "echo", { note: "", teamId: "", text: "hi" });
    expect(result.structuredContent).toEqual({ input: { text: "hi" }, team: "one" });
  });

  test("answers an unexpected failure with a generic error, without its message", async () => {
    await pool.query("UPDATE users SET is_admin = true WHERE id = 'member'");
    // PostgreSQL can't store a NUL character, so the permission check fails
    const { error } = await message(await basic(["test.read"]), "tools/call", {
      arguments: { teamId: "one\u0000", text: "hi" },
      name: "echo",
    });
    expect(error).toEqual({ code: -32_603, message: "Internal error" });
  });

  test("takes a number or a boolean sent as a string", async () => {
    const authorization = await basic(["test.read"]);
    expect((await callTool(authorization, "echo", { count: "5", loud: "false", text: "hi" })).structuredContent.input).toEqual({
      count: 5,
      loud: false,
      text: "hi",
    });
    expect((await callTool(authorization, "echo", { count: "five", text: "hi" })).structuredContent.code).toBe("invalid_input");
    expect((await callTool(authorization, "echo", { loud: "yes", text: "hi" })).structuredContent.code).toBe("invalid_input");
  });

  test("hands back invalid input, a tool's own failure and a result too large to read as errors the model can act on", async () => {
    const authorization = await basic(["test.read", "test.write"]);
    const invalid = await callTool(authorization, "echo", {});
    expect(invalid).toMatchObject({ isError: true, structuredContent: { code: "invalid_input" } });
    expect(await callTool(authorization, "echo", { text: "missing" })).toMatchObject({
      isError: true,
      structuredContent: { code: "not_found", message: "Nothing found" },
    });
    expect(await callTool(authorization, "echo", { text: "large" })).toMatchObject({
      isError: true,
      structuredContent: { code: "result_too_large" },
    });
  });

  test("tells the model a tool that changes something did it when its result is too large to show", async () => {
    const result = await callTool(await basic(["test.read", "test.write"]), "large_result");
    expect(result.isError).toBeUndefined();
    expect(result.structuredContent).toEqual({
      done: true,
      message: "Done. The result is 60011 characters, more than the 50000 a tool hands back, so it isn't shown.",
    });
  });
});
