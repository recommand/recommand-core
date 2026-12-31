import { beforeEach, expect, test } from "bun:test";
import { Hono } from "hono";
import type { AuthenticatedUserContext } from "../../lib/auth-middleware";
import { pool, useTestDatabase } from "./harness";

process.env.JWT_SECRET = "team-managers-test-only-signing-key";
const { default: apiKeys } = await import("../../api/api-keys");
const { default: permissions } = await import("../../api/permissions");
const { default: teamMembers } = await import("../../api/team-members");
const { createSession } = await import("../../lib/session");

const app = new Hono<AuthenticatedUserContext>();
app.get("/login/:userId", async (c) => {
  await createSession(c, { id: c.req.param("userId"), isAdmin: false }, "password");

  return c.json({ ok: true });
});
app.route("/", apiKeys);
app.route("/", permissions);
app.route("/", teamMembers);

useTestDatabase();
beforeEach(async () => {
  await pool.query("TRUNCATE users, teams, audit_events CASCADE");
  await pool.query(`INSERT INTO users (id, email, password_hash, is_admin, email_verified) VALUES
    ('owner', 'owner@example.com', 'unused', false, true),
    ('other', 'other@example.com', 'unused', false, true)`);
  await pool.query("INSERT INTO teams (id, name) VALUES ('one', 'One')");
  await pool.query("INSERT INTO team_members (team_id, user_id) VALUES ('one', 'owner'), ('one', 'other')");
  await pool.query(`INSERT INTO user_permissions (user_id, team_id, permission_id) VALUES
    ('owner', 'one', 'core.api_keys.write'), ('owner', 'one', 'core.team.manage')`);
});

const cookie = async (userId: string) => {
  const response = await app.request(`/login/${userId}`);

  return { Cookie: response.headers.get("set-cookie")!.split(";")[0]! };
};
const apiKey = async (userId: string) => {
  const response = await app.request("/one/api-keys", {
    body: JSON.stringify({ expiresInSeconds: 3_600, name: "Test key", permissionIds: ["core.team.manage"], type: "basic" }),
    headers: { ...(await cookie(userId)), "Content-Type": "application/json" },
    method: "POST",
  });
  const { apiKey: key } = await response.json() as { apiKey: { id: string; secret: string } };

  return { Authorization: `Basic ${btoa(`${key.id}:${key.secret}`)}` };
};
const revokeManage = (userId: string, headers: Record<string, string>) =>
  app.request(`/auth/teams/one/members/${userId}/permissions/core.team.manage`, { headers, method: "DELETE" });
const remove = (userId: string, headers: Record<string, string>) =>
  app.request(`/auth/teams/one/members/${userId}`, { headers, method: "DELETE" });
const managers = async () =>
  (await pool.query("SELECT user_id FROM user_permissions WHERE team_id = 'one' AND permission_id = 'core.team.manage' ORDER BY user_id")).rows.map((row) => row.user_id);

test.each([
  ["revoking their own Manage team", () => cookie("owner"), revokeManage, "core.permissions"],
  ["revoking it with their API key", () => apiKey("owner"), revokeManage, "core.permissions"],
  ["removing themselves from the team", () => cookie("owner"), remove, "core.team_members"],
])("the only manager is refused %s", async (_, headers, request, subsystem) => {
  const response = await request("owner", await headers());

  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ code: "last_team_manager", success: false });
  expect(await managers()).toEqual(["owner"]);
  const { rows } = await pool.query("SELECT outcome, reason_code FROM audit_events WHERE subsystem = $1", [subsystem]);
  expect(rows).toEqual([{ outcome: "denied", reason_code: "last_team_manager" }]);
});

test("a manager can lose Manage team while another manager keeps it", async () => {
  await pool.query("INSERT INTO user_permissions (user_id, team_id, permission_id) VALUES ('other', 'one', 'core.team.manage')");

  expect((await revokeManage("owner", await cookie("other"))).status).toBe(200);
  expect(await managers()).toEqual(["other"]);
});

test("members who haven't confirmed their email don't count as managers", async () => {
  await pool.query("UPDATE users SET email_verified = false WHERE id = 'other'");
  await pool.query("INSERT INTO user_permissions (user_id, team_id, permission_id) VALUES ('other', 'one', 'core.team.manage')");

  expect((await revokeManage("owner", await cookie("owner"))).status).toBe(409);
  expect((await revokeManage("other", await cookie("owner"))).status).toBe(200);
});

test("two managers removing each other at once leave one of them", async () => {
  await pool.query("INSERT INTO user_permissions (user_id, team_id, permission_id) VALUES ('other', 'one', 'core.team.manage')");
  const [owner, other] = await Promise.all([cookie("owner"), cookie("other")]);

  const responses = await Promise.all([remove("other", owner), remove("owner", other)]);

  // The one that waits is refused, either for leaving no manager or because its caller was just removed
  expect(responses.filter((response) => response.ok)).toHaveLength(1);
  expect(await managers()).toHaveLength(1);
});
