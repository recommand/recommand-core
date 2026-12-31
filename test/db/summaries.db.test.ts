import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import type { Pool } from "pg";
import { testDatabaseUrl } from "./notification-harness";
import { INFO_KIND, sentEmails, setUpNotificationDatabase, TEAM_ID } from "./notification-fixtures";

const { db } = await import("@recommand/db");
const { registerPermission } = await import("../../lib/permissions");
const { registerNotificationKind } = await import("../../lib/notifications/registry");
const { notify, withdrawNotifications } = await import("../../data/notifications/notify");
const { processNotificationDeliveries } = await import("../../data/notifications/deliveries");
const { processNotificationSummaries, sendTestSummary } = await import("../../data/notifications/summary-deliveries");
const { addSummary, changeSummary, listSummaries, removeSummary } = await import("../../data/notifications/summaries");
const { getTeamNotificationPreferences, listTeamsWithNotificationsOn, setTeamNotificationPreference } = await import(
  "../../data/notifications/preferences"
);
const { setNotificationEmailSender } = await import("../../lib/notifications/email-channel");
const { addTeamMember, removeTeamMember } = await import("../../data/team-members");
const { createSession } = await import("../../lib/session");
const { default: notificationsApi } = await import("../../api/notifications");

const app = new Hono();
app.get("/login/:userId", async (c) => {
  await createSession(c, { id: c.req.param("userId"), isAdmin: false }, "password");
  return c.json({ ok: true });
});
app.route("/", notificationsApi);

const OTHER_TEAM_ID = "team_notify_other";
const TEAM_NAME = "Noordhaven Logistics";
const PROBLEM_KIND = "test.summary.problem";
const QUOTA_KIND = "test.summary.quota";
const URGENT_KIND = "test.summary.urgent";
const QUOTA_PERMISSION = "test.summary.quota";
const t = ((value: string) => value) as never;

// A Wednesday, so the first weekly summary comes on Monday January 4 at 08:00 in Brussels
const START = new Date("2026-12-30T10:00:00Z");
const MONDAY = new Date("2027-01-04T07:00:00Z");
const NEXT_MONDAY = new Date("2027-01-11T07:00:00Z");
const WEEKLY = { frequency: "weekly", hour: 8, name: "Weekly", timeZone: "Europe/Brussels", weekday: 1 } as const;
const DAILY = { ...WEEKLY, frequency: "weekdays", hour: 17, name: "Daily" } as const;

let pool: Pool;
let sendingFails = false;

const send = (kind: string, name: string, { key = name, teamId = TEAM_ID } = {}) =>
  notify({
    data: { name },
    idempotencyKey: name,
    key,
    kind,
    subject: { id: name, type: "document" },
    teamId,
    userIds: ["usr_anna", "usr_bert"],
  });
const deliveries = async () =>
  (await pool.query("SELECT status, attempts, last_error, retry_at, period_start, period_end FROM notification_summary_deliveries ORDER BY created_at, id"))
    .rows;
const statuses = async () => (await deliveries()).map((delivery) => delivery.status);
const subjects = () => sentEmails.map(({ subject }) => subject);
/** Puts a kind in all of the user's summaries in the team. */
const chooseSummary = async (userId: string, kind = PROBLEM_KIND, teamId = TEAM_ID) =>
  setTeamNotificationPreference(userId, teamId, kind, [], (await listSummaries(userId, teamId)).map((summary) => summary.id));

async function request(method: string, path: string, body?: unknown, userId: string | null = "usr_anna") {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (userId) {
    headers.Cookie = (await app.request(`/login/${userId}`)).headers.get("set-cookie")!.split(";")[0]!;
  }
  const response = await app.request(path, { body: body ? JSON.stringify(body) : undefined, headers, method });
  return { body: (await response.json()) as any, status: response.status };
}

describe.skipIf(!testDatabaseUrl)("summaries", () => {
  beforeAll(async () => {
    pool = await setUpNotificationDatabase();
    const { render } = await import("@react-email/render");
    setNotificationEmailSender(async (email) => {
      if (sendingFails) throw new Error("The mail server did not answer");
      sentEmails.push({ html: await render(email.email as never), subject: email.subject, to: email.to });
    });
    await pool.query("INSERT INTO teams (id, name) VALUES ($1, 'Vermeulen Consulting')", [OTHER_TEAM_ID]);
    await pool.query("INSERT INTO team_members (team_id, user_id) VALUES ($1, 'usr_anna')", [OTHER_TEAM_ID]);
    registerPermission({ id: QUOTA_PERMISSION, name: "Read quota", prerequisiteActorPermissionIds: [] });
    registerNotificationKind<{ name: string }>({
      defaultChannels: [],
      kind: PROBLEM_KIND,
      preferenceScope: "team",
      render: async (_, { data }) => {
        if (data.name.startsWith("deleted")) throw new Error("The document no longer exists");
        return { link: { label: "Open", url: `/documents/${data.name}` }, title: `${data.name} was not delivered` };
      },
      renderGroup: async (_, problems) => ({
        link: { label: "Open the full list", url: "/documents?view=failed" },
        title: `${problems.length} deliveries failed`,
      }),
      supportsSummary: true,
      ui: { group: "Problems", label: "Delivery problems" },
    });
    registerNotificationKind({
      defaultChannels: [],
      kind: QUOTA_KIND,
      permission: QUOTA_PERMISSION,
      preferenceScope: "team",
      render: async () => ({ title: "80% used" }),
      supportsSummary: true,
      ui: { group: "Problems", label: "Document quota" },
    });
    registerNotificationKind({
      defaultChannels: [],
      kind: URGENT_KIND,
      preferenceScope: "team",
      render: async () => ({ title: "Please approve" }),
      ui: { group: "Problems", label: "Approvals" },
    });
  });
  beforeEach(async () => {
    await pool.query(
      "TRUNCATE notifications, notification_summaries, notification_team_preferences, rate_limit_buckets CASCADE"
    );
    await pool.query("DELETE FROM user_permissions WHERE permission_id = $1", [QUOTA_PERMISSION]);
    sentEmails.length = 0;
    sendingFails = false;
  });
  afterAll(async () => {
    await pool.end();
    await db.$client.end();
  });

  test("a summary comes once, at the scheduled time, and is about its own team", async () => {
    await addSummary("usr_anna", TEAM_ID, WEEKLY, START);
    await addSummary("usr_anna", OTHER_TEAM_ID, { ...WEEKLY, name: "Clients" }, START);
    await chooseSummary("usr_anna");
    await chooseSummary("usr_anna", PROBLEM_KIND, OTHER_TEAM_ID);
    for (const name of ["inv1", "inv2", "inv3", "inv4", "inv5"]) await send(PROBLEM_KIND, name);
    await send(PROBLEM_KIND, "other1", { teamId: OTHER_TEAM_ID });

    await processNotificationSummaries({ now: new Date(MONDAY.getTime() - 1) });
    expect(sentEmails).toEqual([]);
    await processNotificationSummaries({ now: MONDAY });
    await processNotificationSummaries({ now: new Date(MONDAY.getTime() + 60_000) });

    expect(sentEmails.map(({ subject, to }) => [to, subject]).sort()).toEqual([
      ["anna@example.com", "Clients: 1 notification last week in Vermeulen Consulting"],
      ["anna@example.com", `Weekly: 5 notifications last week in ${TEAM_NAME}`],
    ]);
    const htmlOf = (name: string) => sentEmails.find(({ subject }) => subject.startsWith(name))!.html;
    const html = htmlOf("Weekly");
    // The newest three are named
    expect(html).toContain("inv5 was not delivered");
    expect(html).toContain("inv3 was not delivered");
    expect(html).not.toContain("inv2 was not delivered");
    expect(html).toContain(`/documents/inv5?team=${TEAM_ID}"`);
    expect(html).toContain(`/documents?view=failed&amp;team=${TEAM_ID}"`);
    expect(html).toContain(`/settings/notifications?team=${TEAM_ID}"`);
    expect(html).toContain("Dec 30, 2026");
    // Nothing of the other team, and the other way around
    expect(html).not.toContain("other1");
    expect(html).not.toContain(OTHER_TEAM_ID);
    expect(html).not.toContain("Vermeulen Consulting");
    expect(htmlOf("Clients")).toContain(`/documents/other1?team=${OTHER_TEAM_ID}"`);
    expect(htmlOf("Clients")).not.toContain(TEAM_NAME);
    expect((await deliveries())[0]).toMatchObject({ attempts: 1, period_end: MONDAY, period_start: START, status: "sent" });
    expect((await listSummaries("usr_anna", TEAM_ID))[0]!.nextAt).toEqual(NEXT_MONDAY);
  });

  test("nothing is sent when there is nothing to report, and the next summary starts from there", async () => {
    await addSummary("usr_anna", TEAM_ID, WEEKLY, START);
    await chooseSummary("usr_anna");
    await processNotificationSummaries({ now: MONDAY });
    expect(await deliveries()).toEqual([]);
    await send(PROBLEM_KIND, "inv1");
    await processNotificationSummaries({ now: NEXT_MONDAY });
    expect(subjects()).toEqual([`Weekly: 1 notification last week in ${TEAM_NAME}`]);
    expect((await deliveries())[0].period_start).toEqual(MONDAY);
  });

  test("a kind can be told right away, in the summary, both or not at all", async () => {
    const { id } = await addSummary("usr_anna", TEAM_ID, WEEKLY, START);
    const outcome = async (channels: string[], summaryIds: string[], name: string) => {
      sentEmails.length = 0;
      await setTeamNotificationPreference("usr_anna", TEAM_ID, PROBLEM_KIND, channels, summaryIds);
      await send(PROBLEM_KIND, name);
      // A grouped kind waits after an earlier message
      await pool.query("UPDATE notification_deliveries SET sent_at = now() - interval '1 hour'");
      await processNotificationDeliveries();
      const { rows } = await pool.query(
        "SELECT summary_id FROM notifications n JOIN notification_summary_items ON notification_id = n.id WHERE key = $1",
        [name]
      );
      return [sentEmails.length, rows.map((row) => row.summary_id)];
    };
    expect(await outcome([], [], "none")).toEqual([0, []]);
    expect(await outcome(["email"], [], "now")).toEqual([1, []]);
    expect(await outcome([], [id], "summary")).toEqual([0, [id]]);
    expect(await outcome(["email"], [id], "both")).toEqual([1, [id]]);
  });

  test("a user can have several summaries, each with its own schedule and kinds", async () => {
    await pool.query("INSERT INTO user_permissions (user_id, team_id, permission_id) VALUES ('usr_anna', $1, $2)", [TEAM_ID, QUOTA_PERMISSION]);
    const weekly = await addSummary("usr_anna", TEAM_ID, WEEKLY, START);
    const daily = await addSummary("usr_anna", TEAM_ID, DAILY, START);
    await setTeamNotificationPreference("usr_anna", TEAM_ID, PROBLEM_KIND, [], [weekly.id, daily.id]);
    await setTeamNotificationPreference("usr_anna", TEAM_ID, QUOTA_KIND, [], [weekly.id]);
    await send(PROBLEM_KIND, "inv1");
    await send(QUOTA_KIND, "80%");

    await processNotificationSummaries({ now: daily.nextAt });
    expect(subjects()).toEqual([`Daily: 1 new notification in ${TEAM_NAME}`]);
    // What the daily one told is still in the weekly one, and not again in the next daily one
    await processNotificationSummaries({ now: MONDAY });
    expect(subjects().slice(1)).toEqual([`Weekly: 2 notifications last week in ${TEAM_NAME}`]);
    await processNotificationSummaries({ now: new Date("2027-01-04T16:00:00Z") });
    expect(sentEmails).toHaveLength(2);
    expect(sentEmails[1]!.html).toContain("Weekly");
    expect(sentEmails[1]!.html).toContain("inv1 was not delivered");
  });

  test("a kind taken out of one summary is still in the other", async () => {
    const weekly = await addSummary("usr_anna", TEAM_ID, WEEKLY, START);
    await addSummary("usr_anna", TEAM_ID, { ...WEEKLY, name: "Other" }, START);
    await chooseSummary("usr_anna");
    await send(PROBLEM_KIND, "inv1");
    await setTeamNotificationPreference("usr_anna", TEAM_ID, PROBLEM_KIND, [], [weekly.id]);
    await processNotificationSummaries({ now: MONDAY });
    expect(subjects()).toEqual([`Weekly: 1 notification last week in ${TEAM_NAME}`]);
    expect((await statuses()).sort()).toEqual(["sent", "skipped"]);
  });

  test("without a summary nothing waits, and removing one drops what did", async () => {
    await chooseSummary("usr_anna");
    expect(await send(PROBLEM_KIND, "before")).toEqual([]);
    expect(await listTeamsWithNotificationsOn("usr_anna")).toEqual([]);

    const { id } = await addSummary("usr_anna", TEAM_ID, WEEKLY, START);
    await chooseSummary("usr_anna");
    expect(await listTeamsWithNotificationsOn("usr_anna")).toEqual([TEAM_ID]);
    expect(await send(PROBLEM_KIND, "waiting")).toHaveLength(1);
    expect(await removeSummary("usr_bert", TEAM_ID, id)).toBe(false);
    expect(await removeSummary("usr_anna", TEAM_ID, id)).toBe(true);
    const [group] = (await getTeamNotificationPreferences("usr_anna", TEAM_ID, t)).groups;
    expect(group!.kinds.find((kind) => kind.kind === PROBLEM_KIND)).toMatchObject({ summaryIds: [], supportsSummary: true });
    expect(await listTeamsWithNotificationsOn("usr_anna")).toEqual([]);

    // A new one starts empty
    await addSummary("usr_anna", TEAM_ID, WEEKLY, START);
    await processNotificationSummaries({ now: MONDAY });
    expect(sentEmails).toEqual([]);
  });

  test("another time keeps what waits and where the summary starts", async () => {
    const { id } = await addSummary("usr_anna", TEAM_ID, WEEKLY, START);
    await chooseSummary("usr_anna");
    await send(PROBLEM_KIND, "inv1");
    const changed = await changeSummary("usr_anna", TEAM_ID, id, DAILY, new Date("2026-12-31T10:00:00Z"));
    expect(changed!.nextAt).toEqual(new Date("2026-12-31T16:00:00Z"));
    await processNotificationSummaries({ now: changed!.nextAt });
    expect(subjects()).toEqual([`Daily: 1 new notification in ${TEAM_NAME}`]);
    expect((await deliveries())[0].period_start).toEqual(START);
  });

  test("another name does not move a summary that is due", async () => {
    const { id } = await addSummary("usr_anna", TEAM_ID, WEEKLY, START);
    const changed = await changeSummary("usr_anna", TEAM_ID, id, { ...WEEKLY, name: "Mondays" }, new Date(MONDAY.getTime() + 1));
    expect(changed).toMatchObject({ name: "Mondays", nextAt: MONDAY });
    expect(await changeSummary("usr_bert", TEAM_ID, id, DAILY)).toBeNull();
  });

  test("a member can have ten summaries per team, also with requests at the same time", async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 12 }, (_, index) => addSummary("usr_anna", TEAM_ID, { ...WEEKLY, name: `Summary ${index}` }, START))
    );
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(10);
    expect(await listSummaries("usr_anna", TEAM_ID)).toHaveLength(10);
    // Those of another team or member don't count
    await addSummary("usr_anna", OTHER_TEAM_ID, WEEKLY, START);
    await addSummary("usr_bert", TEAM_ID, WEEKLY, START);
  });

  test("a failed summary is tried again, and does not move the next one", async () => {
    await addSummary("usr_anna", TEAM_ID, WEEKLY, START);
    await chooseSummary("usr_anna");
    await send(PROBLEM_KIND, "inv1");
    sendingFails = true;
    const before = Date.now();
    await processNotificationSummaries({ now: MONDAY });
    const [failed] = await deliveries();
    expect(failed).toMatchObject({ attempts: 1, last_error: "The mail server did not answer", status: "failed" });
    expect(failed.retry_at.getTime() - before).toBeGreaterThanOrEqual(30_000);
    expect((await listSummaries("usr_anna", TEAM_ID))[0]!.nextAt).toEqual(NEXT_MONDAY);

    // What comes up in the meantime is for the next summary
    await send(PROBLEM_KIND, "inv2");
    sendingFails = false;
    await processNotificationSummaries({ now: MONDAY });
    expect(sentEmails).toEqual([]);
    await pool.query("UPDATE notification_summary_deliveries SET retry_at = now()");
    await processNotificationSummaries({ now: MONDAY });
    expect(sentEmails).toHaveLength(1);
    expect(sentEmails[0]!.html).not.toContain("inv2");
    await processNotificationSummaries({ now: NEXT_MONDAY });
    expect(sentEmails[1]!.html).toContain("inv2");
    expect(await statuses()).toEqual(["sent", "sent"]);
  });

  test("it gives up after the last attempt, and a send that never finished counts as one", async () => {
    await addSummary("usr_anna", TEAM_ID, WEEKLY, START);
    await chooseSummary("usr_anna");
    await send(PROBLEM_KIND, "inv1");
    sendingFails = true;
    await processNotificationSummaries({ now: MONDAY });
    await pool.query("UPDATE notification_summary_deliveries SET status = 'in_flight', locked_until = now() - interval '1 second'");
    await processNotificationSummaries({ now: MONDAY });
    expect((await deliveries())[0]).toMatchObject({ attempts: 2, last_error: "The delivery did not finish", status: "failed" });
    await pool.query("UPDATE notification_summary_deliveries SET attempts = 5, retry_at = now()");
    await processNotificationSummaries({ now: MONDAY });
    expect(await statuses()).toEqual(["giving_up"]);
  });

  test("workers at the same time send one summary", async () => {
    await addSummary("usr_anna", TEAM_ID, WEEKLY, START);
    await chooseSummary("usr_anna");
    await send(PROBLEM_KIND, "inv1");
    await Promise.all(Array.from({ length: 4 }, () => processNotificationSummaries({ now: MONDAY })));
    expect(sentEmails).toHaveLength(1);
    expect(await statuses()).toEqual(["sent"]);
  });

  test("it leaves out what was withdrawn, and counts a key once", async () => {
    await addSummary("usr_anna", TEAM_ID, WEEKLY, START);
    await chooseSummary("usr_anna");
    await send(PROBLEM_KIND, "solved");
    await send(PROBLEM_KIND, "first", { key: "same" });
    await send(PROBLEM_KIND, "second", { key: "same" });
    await withdrawNotifications({ key: "solved", teamId: TEAM_ID });
    await processNotificationSummaries({ now: MONDAY });
    expect(subjects()).toEqual([`Weekly: 1 notification last week in ${TEAM_NAME}`]);
    expect(sentEmails[0]!.html).toContain("second was not delivered");
  });

  test("a notification that can't be rendered does not stop the others", async () => {
    await addSummary("usr_anna", TEAM_ID, WEEKLY, START);
    await chooseSummary("usr_anna");
    await send(PROBLEM_KIND, "inv1");
    await send(PROBLEM_KIND, "deleted1");
    await processNotificationSummaries({ now: MONDAY });
    expect(subjects()).toEqual([`Weekly: 1 notification last week in ${TEAM_NAME}`]);
    expect((await deliveries())[0].last_error).toContain("The document no longer exists");

    // When none can be, the cause can be temporary
    await send(PROBLEM_KIND, "deleted2");
    await processNotificationSummaries({ now: NEXT_MONDAY });
    expect(await statuses()).toEqual(["sent", "failed"]);
  });

  test("nobody gets what they can no longer see or no longer want", async () => {
    await pool.query("INSERT INTO user_permissions (user_id, team_id, permission_id) VALUES ('usr_anna', $1, $2)", [TEAM_ID, QUOTA_PERMISSION]);
    await addSummary("usr_anna", TEAM_ID, WEEKLY, START);
    await chooseSummary("usr_anna");
    await chooseSummary("usr_anna", QUOTA_KIND);
    await send(PROBLEM_KIND, "inv1");
    await send(QUOTA_KIND, "80%");
    await pool.query("DELETE FROM user_permissions WHERE permission_id = $1", [QUOTA_PERMISSION]);
    await setTeamNotificationPreference("usr_anna", TEAM_ID, PROBLEM_KIND, [], []);
    await processNotificationSummaries({ now: MONDAY });
    expect(sentEmails).toEqual([]);
    expect((await deliveries())[0]).toMatchObject({ last_error: "Nothing is left to report", status: "skipped" });
  });

  test("removing a summary stops one that is still being retried", async () => {
    const { id } = await addSummary("usr_anna", TEAM_ID, WEEKLY, START);
    await chooseSummary("usr_anna");
    await send(PROBLEM_KIND, "inv1");
    sendingFails = true;
    await processNotificationSummaries({ now: MONDAY });
    sendingFails = false;
    await pool.query("UPDATE notification_summary_deliveries SET retry_at = now()");
    await removeSummary("usr_anna", TEAM_ID, id);
    await processNotificationSummaries({ now: MONDAY });
    expect(sentEmails).toEqual([]);
    expect(await statuses()).toEqual([]);
  });

  test("each user has their own schedule and language", async () => {
    await addSummary("usr_anna", TEAM_ID, WEEKLY, START);
    await addSummary("usr_bert", TEAM_ID, { ...WEEKLY, name: "Wekelijks", weekday: 5 }, START);
    await chooseSummary("usr_anna");
    await chooseSummary("usr_bert");
    await send(PROBLEM_KIND, "inv1");
    await processNotificationSummaries({ now: new Date("2027-01-01T07:00:00Z") });
    expect(sentEmails.map(({ subject, to }) => [to, subject])).toEqual([
      ["bert@example.com", `Wekelijks: 1 melding vorige week in ${TEAM_NAME}`],
    ]);
    expect(sentEmails[0]!.html).toContain("elke vrijdag");
  });

  test("a test shows what waits and changes nothing", async () => {
    const { id } = await addSummary("usr_anna", TEAM_ID, WEEKLY, START);
    expect(await sendTestSummary("usr_bert", TEAM_ID, id)).toBe(false);
    expect(await sendTestSummary("usr_anna", TEAM_ID, id)).toBe(true);
    expect(subjects()).toEqual(["Test: Your notifications arrive at this address"]);
    await chooseSummary("usr_anna");
    await send(PROBLEM_KIND, "inv1");
    await sendTestSummary("usr_anna", TEAM_ID, id, MONDAY);
    expect(sentEmails[1]!.subject).toBe(`Test: 1 notification last week in ${TEAM_NAME}`);
    expect(await deliveries()).toEqual([]);
    await processNotificationSummaries({ now: MONDAY });
    expect(sentEmails[2]!.subject).toBe(`Weekly: 1 notification last week in ${TEAM_NAME}`);
  });

  test("only a kind that supports the summary can be chosen for it", async () => {
    await addSummary("usr_anna", TEAM_ID, WEEKLY, START);
    await expect(chooseSummary("usr_anna", URGENT_KIND)).rejects.toThrow("can't be in a summary");
    await expect(chooseSummary("usr_anna", INFO_KIND)).rejects.toThrow("Unknown notification kind");
  });

  test("nobody can put a kind in the summary of someone else, or of another team", async () => {
    const ofBert = await addSummary("usr_bert", TEAM_ID, WEEKLY, START);
    const ofOtherTeam = await addSummary("usr_anna", OTHER_TEAM_ID, WEEKLY, START);
    for (const { id } of [ofBert, ofOtherTeam]) {
      await expect(setTeamNotificationPreference("usr_anna", TEAM_ID, PROBLEM_KIND, ["email"], [id])).rejects.toThrow("Unknown summary");
    }
    // Nothing of it was saved
    const [group] = (await getTeamNotificationPreferences("usr_anna", TEAM_ID, t)).groups;
    expect(group!.kinds.find((kind) => kind.kind === PROBLEM_KIND)).toMatchObject({ channels: [], isDefault: true });
  });

  test("a summary of one team can't be changed, removed or tested through another", async () => {
    const { id } = await addSummary("usr_anna", TEAM_ID, WEEKLY, START);
    expect(await changeSummary("usr_anna", OTHER_TEAM_ID, id, DAILY)).toBeNull();
    expect(await removeSummary("usr_anna", OTHER_TEAM_ID, id)).toBe(false);
    expect(await sendTestSummary("usr_anna", OTHER_TEAM_ID, id)).toBe(false);
    expect(await listSummaries("usr_anna", OTHER_TEAM_ID)).toEqual([]);
    expect(await listSummaries("usr_anna", TEAM_ID)).toMatchObject([{ id, name: "Weekly" }]);
  });

  test("leaving a team removes the summaries there, and only those", async () => {
    await addSummary("usr_anna", TEAM_ID, WEEKLY, START);
    await addSummary("usr_anna", OTHER_TEAM_ID, WEEKLY, START);
    await chooseSummary("usr_anna");
    await chooseSummary("usr_anna", PROBLEM_KIND, OTHER_TEAM_ID);
    await send(PROBLEM_KIND, "inv1");
    await send(PROBLEM_KIND, "other1", { teamId: OTHER_TEAM_ID });
    await removeTeamMember(OTHER_TEAM_ID, "usr_anna");
    await processNotificationSummaries({ now: MONDAY });
    expect(subjects()).toEqual([`Weekly: 1 notification last week in ${TEAM_NAME}`]);
    // Coming back starts without them
    await addTeamMember(OTHER_TEAM_ID, "usr_anna");
    expect(await listSummaries("usr_anna", OTHER_TEAM_ID)).toEqual([]);
  });

  test("the API manages the signed-in user's own summaries", async () => {
    const path = `/account/teams/${TEAM_ID}/notification-summaries`;
    expect((await request("GET", path, undefined, null)).status).toBe(401);
    expect((await request("GET", path)).body.summaries).toEqual([]);
    const added = await request("POST", path, { ...WEEKLY, name: " Weekly " });
    expect(added.status).toBe(200);
    const { summary } = added.body;
    expect(summary).toEqual({ ...WEEKLY, id: expect.any(String), nextAt: expect.any(String) });
    expect(new Date(summary.nextAt).getTime()).toBeGreaterThan(Date.now());
    const changed = await request("PUT", `${path}/${summary.id}`, DAILY);
    expect(changed.body.summary).toMatchObject({ ...DAILY, id: summary.id });
    expect((await request("GET", path)).body.summaries).toEqual([changed.body.summary]);
    for (const wrong of [{ timeZone: "Mars/Base" }, { hour: 24 }, { weekday: 0 }, { frequency: "never" }, { name: " " }, { name: "a\nb" }, { name: "a".repeat(41) }]) {
      expect((await request("POST", path, { ...WEEKLY, ...wrong })).status).toBe(400);
      expect((await request("PUT", `${path}/${summary.id}`, { ...WEEKLY, ...wrong })).status).toBe(400);
    }

    const preference = `/account/teams/${TEAM_ID}/notification-preferences`;
    const summaryIds = [summary.id];
    expect((await request("PUT", `${preference}/${PROBLEM_KIND}`, { channels: ["email"], summaryIds })).status).toBe(200);
    expect((await request("PUT", `${preference}/${URGENT_KIND}`, { channels: [], summaryIds })).status).toBe(400);
    expect((await request("PUT", `${preference}/${PROBLEM_KIND}`, { channels: [], summaryIds: ["other"] })).status).toBe(400);
    expect((await request("GET", preference)).body.groups[0].kinds[0]).toMatchObject({ channels: ["email"], summaryIds });

    // Someone outside the team can't use its routes, and another team doesn't have it
    const other = `/account/teams/${OTHER_TEAM_ID}/notification-summaries`;
    for (const [method, route, body] of [
      ["GET", other],
      ["POST", other, WEEKLY],
      ["PUT", `${other}/${summary.id}`, WEEKLY],
      ["DELETE", `${other}/${summary.id}`],
      ["POST", `${other}/${summary.id}/test`],
    ] as const) {
      expect([401, 403]).toContain((await request(method, route, body, "usr_bert")).status);
    }
    expect((await request("GET", other)).body.summaries).toEqual([]);
    expect((await request("PUT", `${other}/${summary.id}`, WEEKLY)).status).toBe(404);
    expect((await request("DELETE", `${other}/${summary.id}`)).status).toBe(404);

    // Another member has no access to it
    expect((await request("GET", path, undefined, "usr_bert")).body.summaries).toEqual([]);
    expect((await request("PUT", `${path}/${summary.id}`, WEEKLY, "usr_bert")).status).toBe(404);
    expect((await request("POST", `${path}/${summary.id}/test`, undefined, "usr_bert")).status).toBe(404);
    expect((await request("DELETE", `${path}/${summary.id}`, undefined, "usr_bert")).status).toBe(404);

    for (let index = 1; index < 10; index++) await addSummary("usr_anna", TEAM_ID, WEEKLY, START);
    expect((await request("POST", path, WEEKLY)).status).toBe(400);
    expect((await request("DELETE", `${path}/${summary.id}`)).status).toBe(200);
    expect((await request("DELETE", `${path}/${summary.id}`)).status).toBe(404);
    // What the user gets right away stays
    expect((await request("GET", preference)).body.groups[0].kinds[0]).toMatchObject({ channels: ["email"], summaryIds: [] });
  });

  test("the API sends a limited number of tests", async () => {
    const { id } = await addSummary("usr_anna", TEAM_ID, WEEKLY, START);
    const results = [];
    for (let index = 0; index < 6; index++) {
      results.push((await request("POST", `/account/teams/${TEAM_ID}/notification-summaries/${id}/test`)).status);
    }
    expect(results).toEqual([200, 200, 200, 200, 200, 429]);
    expect(sentEmails).toHaveLength(5);
  });
});
