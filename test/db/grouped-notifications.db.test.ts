import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { Pool } from "pg";
import { testDatabaseUrl } from "./notification-harness";
import { APPROVAL_KIND, flakyChannel, sentEmails, setUpNotificationDatabase, TEAM_ID } from "./notification-fixtures";

const { db } = await import("@recommand/db");
const { registerNotificationKind } = await import("../../lib/notifications/registry");
const { notify, withdrawNotifications } = await import("../../data/notifications/notify");
const { processNotificationDeliveries } = await import("../../data/notifications/deliveries");
const { setNotificationPreference } = await import("../../data/notifications/preferences");

const PROBLEM_KIND = "test.problem";
const OTHER_PROBLEM_KIND = "test.other-problem";
const OTHER_TEAM_ID = "team_notify_other";

let pool: Pool;

/** Records a notification for Anna about each number. Its subject is deleted when the number is negative. */
async function problems(numbers: number[], { kind = PROBLEM_KIND, teamId = TEAM_ID, userIds = ["usr_anna"], status = "new" } = {}) {
  for (const number of numbers) {
    await notify({
      teamId,
      userIds,
      kind,
      subject: { type: "document", id: `doc_${number}` },
      key: `doc_${number}`,
      data: { number, status },
      idempotencyKey: `${kind}:${number}:${status}`,
    });
  }
}

const upTo = (count: number) => Array.from({ length: count }, (_, index) => index + 1);
const subjects = () => sentEmails.map((email) => email.subject);
const deliveries = async () =>
  (
    await pool.query(
      `SELECT n.key, d.channel, d.status, d.attempts, d.sent_at, d.last_error, d.attempt_log
       FROM notification_deliveries d JOIN notifications n ON n.id = d.notification_id ORDER BY n.created_at, n.id`
    )
  ).rows;
const statuses = async () => (await deliveries()).map((row) => row.status);
const passMinutes = (minutes: number) =>
  pool.query("UPDATE notification_deliveries SET sent_at = sent_at - make_interval(mins => $1), retry_at = retry_at - make_interval(mins => $1)", [minutes]);

describe.skipIf(!testDatabaseUrl)("grouped notifications", () => {
  beforeAll(async () => {
    pool = await setUpNotificationDatabase();
    await pool.query("INSERT INTO teams (id, name) VALUES ($1, 'Havenlijn')", [OTHER_TEAM_ID]);
    await pool.query("INSERT INTO team_members (team_id, user_id) VALUES ($1, 'usr_anna')", [OTHER_TEAM_ID]);
    for (const kind of [PROBLEM_KIND, OTHER_PROBLEM_KIND]) {
      registerNotificationKind<{ number: number; status: string }>({
        kind,
        ui: { label: "Problems", group: "Team" },
        defaultChannels: ["email"],
        render: async (_, { data }) => {
          if (data.number < 0) throw new Error("The document no longer exists");
          return { title: `Problem ${data.number} ${data.status}`, link: { label: "Open", url: `/documents/${data.number}` } };
        },
        renderGroup: async ({ team }, notifications) => ({ title: `${notifications.length} problems in ${team.name}` }),
      });
    }
  });
  beforeEach(async () => {
    await pool.query("TRUNCATE notifications, notification_preferences CASCADE");
    sentEmails.length = 0;
    flakyChannel.failures = 0;
    flakyChannel.sent = 0;
  });
  afterAll(async () => {
    await pool.end();
    await db.$client.end();
  });

  test("the first one goes out at once as its own message, what follows goes together after 15 minutes", async () => {
    await problems([1]);
    await processNotificationDeliveries();
    expect(subjects()).toEqual(["Problem 1 new"]);

    await problems([2, 3]);
    await passMinutes(14);
    expect(await processNotificationDeliveries()).toBe(0);
    await problems([4]);
    await passMinutes(2);
    expect(await processNotificationDeliveries()).toBe(3);
    expect(subjects()).toEqual(["Problem 1 new", "3 problems in Noordhaven Logistics"]);

    await passMinutes(60);
    expect(await processNotificationDeliveries()).toBe(0);
  });

  test("a burst of 200 gives one message that counts them all and names the newest five", async () => {
    await problems(upTo(200));
    await processNotificationDeliveries();
    expect(subjects()).toEqual(["200 problems in Noordhaven Logistics"]);
    const { html } = sentEmails[0]!;
    const named = upTo(200).filter((number) => html.includes(`Problem ${number} new`));
    expect(named).toEqual([196, 197, 198, 199, 200]);
    expect(html).toContain("/documents/200");
    expect(html).toContain("195 more");
    const rows = await deliveries();
    expect(new Set(rows.map((row) => row.status))).toEqual(new Set(["sent"]));
    expect(new Set(rows.map((row) => row.sent_at.getTime())).size).toBe(1);
    expect(rows[0].attempts).toBe(1);
    expect(rows[0].attempt_log).toEqual([{ at: rows[0].sent_at.toISOString(), status: "sent", error: null }]);
  });

  test("users, teams and kinds each have their own messages", async () => {
    await problems([1, 2], { userIds: ["usr_anna", "usr_bert"] });
    await problems([3, 4], { teamId: OTHER_TEAM_ID });
    await problems([5, 6], { kind: OTHER_PROBLEM_KIND });
    await processNotificationDeliveries();
    expect(sentEmails.map((email) => [email.to, email.subject]).toSorted()).toEqual([
      ["anna@example.com", "2 problems in Havenlijn"],
      ["anna@example.com", "2 problems in Noordhaven Logistics"],
      ["anna@example.com", "2 problems in Noordhaven Logistics"],
      ["bert@example.com", "2 problems in Noordhaven Logistics"],
    ]);
  });

  test("a kind without grouping is sent one by one and at once", async () => {
    for (const number of upTo(3)) {
      await notify({
        teamId: TEAM_ID,
        userIds: ["usr_anna"],
        kind: APPROVAL_KIND,
        subject: { type: "invoice", id: `inv_${number}` },
        key: `inv_${number}`,
        data: { supplier: `Supplier ${number}` },
        actions: { enabled: true, requireLogin: false },
        idempotencyKey: `inv_${number}`,
      });
      await processNotificationDeliveries();
    }
    expect(subjects()).toEqual(upTo(3).map((number) => `Your sign-off for Supplier ${number}`));
  });

  test("two notifications about the same thing count once, as the newest says it", async () => {
    await problems([1]);
    await problems([1], { status: "worse" });
    await processNotificationDeliveries();
    expect(subjects()).toEqual(["Problem 1 worse"]);
    expect(await statuses()).toEqual(["sent", "sent"]);
  });

  test("a failed message is retried as a whole, and nothing is sent twice", async () => {
    await setNotificationPreference("usr_anna", PROBLEM_KIND, ["email", "flaky"]);
    flakyChannel.failures = 1;
    await problems([1, 2, 3]);
    await processNotificationDeliveries();
    const byChannel = async () => Map.groupBy(await deliveries(), (row) => row.channel);
    expect((await byChannel()).get("flaky")!.map((row) => [row.status, row.last_error])).toEqual(
      upTo(3).map(() => ["failed", "The channel did not answer"])
    );
    expect(await processNotificationDeliveries()).toBe(0);

    await passMinutes(1);
    expect(await processNotificationDeliveries()).toBe(3);
    const flaky = (await byChannel()).get("flaky")!;
    expect(flaky.map((row) => [row.status, row.attempts, row.attempt_log.length])).toEqual(upTo(3).map(() => ["sent", 2, 2]));
    expect(flakyChannel.sent).toBe(1);
    expect(subjects()).toEqual(["3 problems in Noordhaven Logistics"]);
  });

  test("two workers at the same time send one message", async () => {
    await problems(upTo(20));
    await Promise.all(upTo(4).map(() => processNotificationDeliveries()));
    expect(subjects()).toEqual(["20 problems in Noordhaven Logistics"]);
  });

  test("a message that is being sent holds back the next one, until its lease runs out", async () => {
    await problems([1]);
    await pool.query("UPDATE notification_deliveries SET status = 'in_flight', locked_until = now() + interval '5 minutes'");
    await problems([2]);
    expect(await processNotificationDeliveries()).toBe(0);
    await pool.query("UPDATE notification_deliveries SET locked_until = now() - interval '1 second' WHERE status = 'in_flight'");
    await processNotificationDeliveries();
    expect(await statuses()).toEqual(["failed", "sent"]);
    await passMinutes(16);
    await processNotificationDeliveries();
    expect(subjects()).toEqual(["Problem 2 new", "Problem 1 new"]);
  });

  test("one that can't be rendered fails on its own", async () => {
    await problems([1, 2, -3]);
    await processNotificationDeliveries();
    expect(subjects()).toEqual(["2 problems in Noordhaven Logistics"]);
    expect(await statuses()).toEqual(["sent", "sent", "failed"]);
    expect((await deliveries())[2].last_error).toBe("The document no longer exists");
  });

  test("what is withdrawn while it waits is left out", async () => {
    await problems([1]);
    await processNotificationDeliveries();
    await problems([2, 3, 4]);
    await withdrawNotifications({ teamId: TEAM_ID, key: "doc_3" });
    await passMinutes(16);
    await processNotificationDeliveries();
    expect(subjects()).toEqual(["Problem 1 new", "2 problems in Noordhaven Logistics"]);
    expect(await statuses()).toEqual(["sent", "sent", "skipped", "sent"]);
  });

  test("turning the kind off also stops what is waiting", async () => {
    await problems([1]);
    await processNotificationDeliveries();
    await problems([2, 3]);
    await setNotificationPreference("usr_anna", PROBLEM_KIND, []);
    await passMinutes(16);
    await processNotificationDeliveries();
    expect(subjects()).toEqual(["Problem 1 new"]);
    expect(await statuses()).toEqual(["sent", "skipped", "skipped"]);
  });
});
