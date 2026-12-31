import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import type { Pool } from "pg";
import { testDatabaseUrl } from "./notification-harness";
import { APPROVAL_KIND, sentEmails, setUpNotificationDatabase, TEAM_ID } from "./notification-fixtures";

const { db } = await import("@recommand/db");
const { registerPermission } = await import("../../lib/permissions");
const { registerNotificationKind } = await import("../../lib/notifications/registry");
const { notify } = await import("../../data/notifications/notify");
const { processNotificationDeliveries } = await import("../../data/notifications/deliveries");
const { removeTeamMember, addTeamMember } = await import("../../data/team-members");
const {
  getNotificationPreferences,
  getTeamNotificationPreferences,
  listTeamsWithNotificationsOn,
  setNotificationPreference,
  setTeamNotificationPreference,
} = await import("../../data/notifications/preferences");

const { createSession } = await import("../../lib/session");
const { default: notificationsApi } = await import("../../api/notifications");

const app = new Hono();
app.get("/login/:userId", async (c) => {
  await createSession(c, { id: c.req.param("userId"), isAdmin: false }, "password");
  return c.json({ ok: true });
});
app.route("/", notificationsApi);

async function request(userId: string | null, teamId: string, kind?: string, channels?: string[]) {
  const login = userId ? await app.request(`/login/${userId}`) : null;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (login) {
    headers.Cookie = login.headers.get("set-cookie")!.split(";")[0]!;
  }
  const response = await app.request(
    `/account/teams/${teamId}/notification-preferences${kind ? `/${kind}` : ""}`,
    kind ? { method: "PUT", headers, body: JSON.stringify({ channels, summaryIds: [] }) } : { headers }
  );
  return { status: response.status, body: (await response.json()) as any };
}

const OTHER_TEAM_ID = "team_notify_other";
const DELIVERY_KIND = "test.team.delivery";
const QUOTA_KIND = "test.team.quota";
const BILLED_KIND = "test.team.billed";
const QUOTA_PERMISSION = "test.notifications.quota";
const t = ((value: string) => value) as never;

let pool: Pool;

const send = (kind: string, teamId = TEAM_ID, idempotencyKey = "problem") =>
  notify({
    teamId,
    userIds: ["usr_anna", "usr_bert", "usr_carl"],
    kind,
    subject: { type: "document", id: "doc_1" },
    key: "doc_1",
    data: { supplier: "Staalbouw Lemmens" },
    idempotencyKey,
  }).then((created) => created.map((row) => row.userId).sort());

const grantQuota = (userId: string) =>
  pool.query("INSERT INTO user_permissions (user_id, team_id, permission_id) VALUES ($1, $2, $3)", [
    userId,
    TEAM_ID,
    QUOTA_PERMISSION,
  ]);
const revokeQuota = () => pool.query("DELETE FROM user_permissions WHERE permission_id = $1", [QUOTA_PERMISSION]);

const kindsOf = (preferences: Awaited<ReturnType<typeof getNotificationPreferences>>) =>
  preferences.groups.flatMap((group) => group.kinds.map((kind) => kind.kind));

describe.skipIf(!testDatabaseUrl)("preferences per team", () => {
  beforeAll(async () => {
    pool = await setUpNotificationDatabase();
    await pool.query("INSERT INTO teams (id, name) VALUES ($1, 'Noordhaven Playground')", [OTHER_TEAM_ID]);
    await pool.query("INSERT INTO team_members (team_id, user_id) VALUES ($1, 'usr_anna'), ($1, 'usr_bert')", [
      OTHER_TEAM_ID,
    ]);
    registerPermission({ id: QUOTA_PERMISSION, name: "Read quota", prerequisiteActorPermissionIds: [] });
    registerNotificationKind({
      kind: DELIVERY_KIND,
      ui: { label: "Delivery problems", group: "Team" },
      defaultChannels: [],
      preferenceScope: "team",
      render: async () => ({ title: "A document was not delivered" }),
    });
    registerNotificationKind({
      kind: QUOTA_KIND,
      ui: { label: "Document quota", group: "Team" },
      defaultChannels: [],
      preferenceScope: "team",
      permission: QUOTA_PERMISSION,
      render: async () => ({ title: "Your team used 80% of its documents" }),
    });
  });
  beforeEach(async () => {
    await pool.query("TRUNCATE notifications, notification_preferences, notification_team_preferences CASCADE");
    await pool.query("TRUNCATE team_roles CASCADE");
    await revokeQuota();
    await pool.query("UPDATE users SET is_admin = false");
    sentEmails.length = 0;
  });
  afterAll(async () => {
    await pool.end();
    await db.$client.end();
  });

  test("a kind is off until the member turns it on, and only in that team", async () => {
    expect(await send(DELIVERY_KIND)).toEqual([]);
    await setTeamNotificationPreference("usr_anna", TEAM_ID, DELIVERY_KIND, ["email"]);
    expect(await send(DELIVERY_KIND)).toEqual(["usr_anna"]);
    expect(await send(DELIVERY_KIND, OTHER_TEAM_ID)).toEqual([]);
    await setTeamNotificationPreference("usr_anna", TEAM_ID, DELIVERY_KIND, []);
    expect(await send(DELIVERY_KIND, TEAM_ID, "next problem")).toEqual([]);
  });

  test("the choices of a team are the member's own", async () => {
    await setTeamNotificationPreference("usr_anna", TEAM_ID, DELIVERY_KIND, ["email"]);
    const channelsOf = async (userId: string, teamId: string) =>
      (await getTeamNotificationPreferences(userId, teamId, t)).groups[0]!.kinds.map((kind) => [kind.channels, kind.isDefault]);
    expect(await channelsOf("usr_anna", TEAM_ID)).toEqual([[["email"], false]]);
    expect(await channelsOf("usr_anna", OTHER_TEAM_ID)).toEqual([[[], true]]);
    expect(await channelsOf("usr_bert", TEAM_ID)).toEqual([[[], true]]);
  });

  test("account-wide and per-team kinds are listed and set apart", async () => {
    expect(kindsOf(await getNotificationPreferences("usr_anna", t))).toContain(APPROVAL_KIND);
    expect(kindsOf(await getNotificationPreferences("usr_anna", t))).not.toContain(DELIVERY_KIND);
    expect(kindsOf(await getTeamNotificationPreferences("usr_anna", TEAM_ID, t))).toEqual([DELIVERY_KIND]);
    await expect(setNotificationPreference("usr_anna", DELIVERY_KIND, ["email"])).rejects.toThrow("Unknown notification kind");
    await expect(setTeamNotificationPreference("usr_anna", TEAM_ID, APPROVAL_KIND, [])).rejects.toThrow("Unknown notification kind");
    await expect(setTeamNotificationPreference("usr_anna", TEAM_ID, DELIVERY_KIND, ["pigeon"])).rejects.toThrow("Unknown channel");
  });

  test("an account-wide choice still counts in every team", async () => {
    await setNotificationPreference("usr_bert", APPROVAL_KIND, []);
    expect(await send(APPROVAL_KIND)).toEqual(["usr_anna"]);
    expect(await send(APPROVAL_KIND, OTHER_TEAM_ID)).toEqual(["usr_anna"]);
  });

  test("a member without the permission does not see, set or get the kind", async () => {
    expect(kindsOf(await getTeamNotificationPreferences("usr_anna", TEAM_ID, t))).not.toContain(QUOTA_KIND);
    await expect(setTeamNotificationPreference("usr_anna", TEAM_ID, QUOTA_KIND, ["email"])).rejects.toThrow("Unknown notification kind");
    await grantQuota("usr_anna");
    expect(kindsOf(await getTeamNotificationPreferences("usr_anna", TEAM_ID, t))).toContain(QUOTA_KIND);
    // The permission is held in one team, so the kind is not in the other.
    expect(kindsOf(await getTeamNotificationPreferences("usr_anna", OTHER_TEAM_ID, t))).not.toContain(QUOTA_KIND);
    await setTeamNotificationPreference("usr_anna", TEAM_ID, QUOTA_KIND, ["email"]);
    expect(await send(QUOTA_KIND)).toEqual(["usr_anna"]);
    await revokeQuota();
    expect(await send(QUOTA_KIND, TEAM_ID, "100%")).toEqual([]);
  });

  test("losing the permission stops a notification that is waiting to be sent", async () => {
    await grantQuota("usr_anna");
    await setTeamNotificationPreference("usr_anna", TEAM_ID, QUOTA_KIND, ["email"]);
    await send(QUOTA_KIND);
    await revokeQuota();
    await processNotificationDeliveries();
    expect(sentEmails).toHaveLength(0);
    const { rows } = await pool.query("SELECT status, last_error FROM notification_deliveries");
    expect(rows).toEqual([
      { status: "skipped", last_error: "The user left the team or lost the permission this kind needs" },
    ]);
  });

  test("a permission a role gives counts in its team only, until the role is taken away", async () => {
    await pool.query("INSERT INTO team_roles (id, team_id, name) VALUES ('role_quota', $1, 'Quota'), ('role_quota_other', $2, 'Quota')", [TEAM_ID, OTHER_TEAM_ID]);
    await pool.query("INSERT INTO team_role_permissions (role_id, permission_id) VALUES ('role_quota', $1), ('role_quota_other', $1)", [QUOTA_PERMISSION]);
    await pool.query("INSERT INTO team_member_roles (team_id, user_id, role_id) VALUES ($1, 'usr_anna', 'role_quota'), ($2, 'usr_bert', 'role_quota_other')", [TEAM_ID, OTHER_TEAM_ID]);
    // Held twice, it still leads to one notification
    await grantQuota("usr_anna");
    await setTeamNotificationPreference("usr_anna", TEAM_ID, QUOTA_KIND, ["email"]);
    await pool.query("INSERT INTO notification_team_preferences (user_id, team_id, kind, channels) VALUES ('usr_bert', $1, $2, $3)", [TEAM_ID, QUOTA_KIND, JSON.stringify(["email"])]);
    expect(await send(QUOTA_KIND)).toEqual(["usr_anna"]);
    await revokeQuota();
    expect(await send(QUOTA_KIND, TEAM_ID, "100%")).toEqual(["usr_anna"]);
    await processNotificationDeliveries();
    expect(sentEmails).toHaveLength(2);
    await pool.query("DELETE FROM team_member_roles");
    expect(await send(QUOTA_KIND, TEAM_ID, "next month")).toEqual([]);
  });

  test("a kind that does not apply to a team is not shown, set or sent there", async () => {
    let billedTeam = TEAM_ID;
    // Registered here, as it would show up in the lists of the other tests
    const kind = {
      kind: BILLED_KIND,
      ui: { label: "Billing", group: "Team" },
      appliesTo: async (teamId: string) => teamId === billedTeam,
      defaultChannels: [],
      preferenceScope: "team" as const,
      render: async () => ({ title: "Billing" }),
    };
    registerNotificationKind(kind);
    try {
      expect(kindsOf(await getTeamNotificationPreferences("usr_anna", TEAM_ID, t))).toContain(BILLED_KIND);
      expect(kindsOf(await getTeamNotificationPreferences("usr_anna", OTHER_TEAM_ID, t))).not.toContain(BILLED_KIND);
      await expect(setTeamNotificationPreference("usr_anna", OTHER_TEAM_ID, BILLED_KIND, ["email"])).rejects.toThrow("Unknown notification kind");
      await setTeamNotificationPreference("usr_anna", TEAM_ID, BILLED_KIND, ["email"]);
      expect(await listTeamsWithNotificationsOn("usr_anna")).toEqual([TEAM_ID]);
      expect(await send(BILLED_KIND)).toEqual(["usr_anna"]);
    } finally {
      billedTeam = "none";
    }
    expect(await listTeamsWithNotificationsOn("usr_anna")).toEqual([]);
    expect(await send(BILLED_KIND, TEAM_ID, "next problem")).toEqual([]);
  });

  test("an admin holds every permission, but only gets notifications of their own teams", async () => {
    await pool.query("UPDATE users SET is_admin = true WHERE id IN ('usr_bert', 'usr_carl')");
    await setTeamNotificationPreference("usr_bert", TEAM_ID, QUOTA_KIND, ["email"]);
    expect(await send(QUOTA_KIND)).toEqual(["usr_bert"]);
  });

  test("leaving the team removes the choices there, and keeps those of other teams", async () => {
    await setTeamNotificationPreference("usr_anna", TEAM_ID, DELIVERY_KIND, ["email"]);
    await setTeamNotificationPreference("usr_anna", OTHER_TEAM_ID, DELIVERY_KIND, ["email"]);
    await removeTeamMember(TEAM_ID, "usr_anna");
    await addTeamMember(TEAM_ID, "usr_anna");
    expect(await send(DELIVERY_KIND)).toEqual([]);
    expect(await send(DELIVERY_KIND, OTHER_TEAM_ID)).toEqual(["usr_anna"]);
  });

  test("the API reads and changes the signed-in member's own choices in one team", async () => {
    expect((await request("usr_anna", TEAM_ID, DELIVERY_KIND, ["email"])).status).toBe(200);
    const channels = async (userId: string, teamId: string) =>
      (await request(userId, teamId)).body.groups[0].kinds.map((kind: { channels: string[] }) => kind.channels);
    expect(await channels("usr_anna", TEAM_ID)).toEqual([["email"]]);
    expect(await channels("usr_anna", OTHER_TEAM_ID)).toEqual([[]]);
    expect(await channels("usr_bert", TEAM_ID)).toEqual([[]]);
    expect((await request("usr_anna", TEAM_ID, QUOTA_KIND, ["email"])).status).toBe(400);
    expect((await request("usr_anna", TEAM_ID, APPROVAL_KIND, [])).status).toBe(400);
  });

  test("the teams with a notification on are those where the member gets one", async () => {
    expect(await listTeamsWithNotificationsOn("usr_anna")).toEqual([]);
    await setTeamNotificationPreference("usr_anna", TEAM_ID, DELIVERY_KIND, ["email"]);
    expect(await listTeamsWithNotificationsOn("usr_anna")).toEqual([TEAM_ID]);
    expect(await listTeamsWithNotificationsOn("usr_bert")).toEqual([]);
    await setTeamNotificationPreference("usr_anna", TEAM_ID, DELIVERY_KIND, []);
    expect(await listTeamsWithNotificationsOn("usr_anna")).toEqual([]);

    await grantQuota("usr_anna");
    await setTeamNotificationPreference("usr_anna", TEAM_ID, QUOTA_KIND, ["email"]);
    expect(await listTeamsWithNotificationsOn("usr_anna")).toEqual([TEAM_ID]);
    await revokeQuota();
    expect(await listTeamsWithNotificationsOn("usr_anna")).toEqual([]);
  });

  test("the API lists the teams with a notification on, for the signed-in user", async () => {
    await setTeamNotificationPreference("usr_anna", TEAM_ID, DELIVERY_KIND, ["email"]);
    expect((await app.request("/account/teams/notification-preferences")).status).toBe(401);
    const login = await app.request("/login/usr_anna");
    const response = await app.request("/account/teams/notification-preferences", {
      headers: { Cookie: login.headers.get("set-cookie")!.split(";")[0]! },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, teamIds: [TEAM_ID] });
  });

  test("the email links to where its kind is set", async () => {
    await setTeamNotificationPreference("usr_anna", TEAM_ID, DELIVERY_KIND, ["email"]);
    await send(DELIVERY_KIND);
    await processNotificationDeliveries();
    expect(sentEmails.findLast((email) => email.to === "anna@example.com")!.html).toContain(
      `/settings/notifications?team=${TEAM_ID}"`
    );
    await send(APPROVAL_KIND, TEAM_ID, "approval");
    await processNotificationDeliveries();
    const approval = sentEmails.findLast((email) => email.to === "anna@example.com")!.html;
    expect(approval).toContain('/account"');
    expect(approval).not.toContain("/settings/notifications");
  });

  test("the API refuses anyone who is not a member of the team, also an admin", async () => {
    expect((await request(null, TEAM_ID)).status).toBe(401);
    expect((await request("usr_carl", TEAM_ID)).status).toBe(401);
    await pool.query("UPDATE users SET is_admin = true WHERE id = 'usr_carl'");
    expect((await request("usr_carl", TEAM_ID)).status).toBe(403);
    expect((await request("usr_carl", TEAM_ID, DELIVERY_KIND, ["email"])).status).toBe(403);
  });
});
