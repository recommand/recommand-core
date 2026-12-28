import { describe, expect, test } from "bun:test";
import { render } from "@react-email/render";
import { createActionToken, verifyActionToken } from "../lib/notifications/action-tokens";
import { chooseChannels } from "../lib/notifications/channel-choice";
import { registerNotificationKind } from "../lib/notifications/registry";
import { nextSummaryAt, type SummarySchedule } from "../lib/notifications/summary-schedule";
import { defaultSummaryName, defaultSummarySettings, renameForFrequency } from "../lib/notifications/summary-text";
import { fallbackT } from "../lib/translations";
import { usersWhoDidNotAct } from "../lib/notifications/withdrawn";
import { NotificationEmail } from "../emails/notification-email";

process.env.JWT_SECRET = "notification-unit-tests-only";

describe("chooseChannels", () => {
  const registered = ["email", "slack"];

  test("the user's choice wins over the kind's defaults", () => {
    expect(chooseChannels(["slack"], ["email"], registered)).toEqual(["slack"]);
  });

  test("an empty choice turns the kind off", () => {
    expect(chooseChannels([], ["email"], registered)).toEqual([]);
  });

  test("without a choice the defaults apply", () => {
    expect(chooseChannels(undefined, ["email"], registered)).toEqual(["email"]);
    expect(chooseChannels(null, [], registered)).toEqual([]);
  });

  test("channels that are not registered are left out, and none is used twice", () => {
    expect(chooseChannels(["email", "sms", "email"], [], registered)).toEqual(["email"]);
  });
});

describe("registerNotificationKind", () => {
  test("a kind with actions can't be grouped", () => {
    expect(() =>
      registerNotificationKind({
        kind: "test.grouped-actions",
        ui: { label: "Approvals", group: "Team" },
        defaultChannels: [],
        render: async () => ({ title: "Approve" }),
        renderGroup: async () => ({ title: "Approve all" }),
        actions: [{ action: "approve", label: "Approve", reason: "none" }],
        onAction: async () => ({ status: "done" }),
      })
    ).toThrow("can't be grouped");
  });

  test("a kind that only applies to some teams needs a choice per team", () => {
    expect(() =>
      registerNotificationKind({
        kind: "test.applies",
        ui: { label: "Quota", group: "Team" },
        appliesTo: async () => true,
        defaultChannels: [],
        render: async () => ({ title: "Quota" }),
      })
    ).toThrow("preferenceScope must be team");
  });

  test("a kind that supports the summary needs a choice per team", () => {
    expect(() =>
      registerNotificationKind({
        kind: "test.summary",
        ui: { label: "Quota", group: "Team" },
        defaultChannels: [],
        render: async () => ({ title: "Quota" }),
        supportsSummary: true,
      })
    ).toThrow("preferenceScope must be team");
  });

  test("a permission needs a choice per team", () => {
    const kind = {
      kind: "test.permission",
      ui: { label: "Quota", group: "Team" },
      defaultChannels: [],
      permission: "test.read",
      render: async () => ({ title: "Quota" }),
    };
    expect(() => registerNotificationKind(kind)).toThrow("preferenceScope must be team");
    expect(() => registerNotificationKind({ ...kind, preferenceScope: "account" })).toThrow("preferenceScope must be team");
  });
});

describe("nextSummaryAt", () => {
  const weekly = { frequency: "weekly", hour: 8, timeZone: "Europe/Brussels", weekday: 1 } as const;
  const next = (schedule: SummarySchedule, after: string) => nextSummaryAt(schedule, new Date(after)).toISOString();

  test("a weekly summary comes on its day, at its hour in the time zone", () => {
    expect(next(weekly, "2026-12-30T10:00:00Z")).toBe("2027-01-04T07:00:00.000Z");
    expect(next({ ...weekly, timeZone: "America/New_York", weekday: 7 }, "2026-12-30T10:00:00Z")).toBe("2027-01-03T13:00:00.000Z");
    // Right after a summary, the next one is a week later
    expect(next(weekly, "2027-01-04T07:00:00Z")).toBe("2027-01-11T07:00:00.000Z");
  });

  test("an automatic name follows the frequency and is never one that is in use", () => {
    const weekly = { frequency: "weekly" as const, name: "Weekly" };
    expect(defaultSummaryName("weekly", [], fallbackT)).toBe("Weekly");
    expect(defaultSummaryName("weekly", [weekly], fallbackT)).toBe("Summary 2");
    expect(renameForFrequency(weekly, "weekdays", [], fallbackT)).toBe("Daily");
    expect(renameForFrequency(weekly, "weekdays", [{ name: "Daily" }], fallbackT)).toBe("Summary 2");
    expect(renameForFrequency({ ...weekly, name: "Finance" }, "weekdays", [], fallbackT)).toBe("Finance");
  });

  test("a second summary starts with the other kind of schedule", () => {
    const first = defaultSummarySettings([], fallbackT);
    expect(first).toMatchObject({ frequency: "weekly", hour: 8, name: "Weekly", weekday: 1 });
    expect(defaultSummarySettings([first], fallbackT)).toMatchObject({ frequency: "weekdays", name: "Daily" });
  });

  test("a weekday summary leaves out the weekend", () => {
    expect(next({ ...weekly, frequency: "weekdays" }, "2027-01-01T07:00:00Z")).toBe("2027-01-04T07:00:00.000Z");
  });

  test("it keeps its hour when the clock changes, and comes once in the hour that is repeated or skipped", () => {
    expect(next(weekly, "2026-03-23T07:00:00Z")).toBe("2026-03-30T06:00:00.000Z");
    expect(next(weekly, "2026-10-19T06:00:00Z")).toBe("2026-10-26T07:00:00.000Z");
    const atNight = { ...weekly, hour: 2, weekday: 7 };
    expect(next(atNight, "2026-03-28T12:00:00Z")).toBe("2026-03-29T01:00:00.000Z");
    expect(next(atNight, "2026-10-24T12:00:00Z")).toBe("2026-10-25T01:00:00.000Z");
    expect(next(atNight, "2026-10-25T01:00:00Z")).toBe("2026-11-01T01:00:00.000Z");
  });
});

describe("usersWhoDidNotAct", () => {
  test("a user who acted from one kind under the key is left out, the others appear once", () => {
    expect(
      usersWhoDidNotAct([
        { userId: "usr_anna", acted: false },
        { userId: "usr_anna", acted: true },
        { userId: "usr_bert", acted: false },
        { userId: "usr_bert", acted: false },
      ])
    ).toEqual(["usr_bert"]);
  });

  test("no rows give no users", () => {
    expect(usersWhoDidNotAct([])).toEqual([]);
  });
});

describe("action tokens", () => {
  test("a token verifies to the hash the database stores", () => {
    const { token, hash } = createActionToken();
    expect(verifyActionToken(token)).toBe(hash);
    expect(token).not.toContain(hash);
  });

  test("every token is different", () => {
    expect(createActionToken().token).not.toBe(createActionToken().token);
  });

  test("a changed or malformed token is refused", () => {
    const { token } = createActionToken();
    const [id, signature] = token.split(".");
    expect(verifyActionToken(`${id}x.${signature}`)).toBeNull();
    expect(verifyActionToken(`${id}.${signature}x`)).toBeNull();
    expect(verifyActionToken(id!)).toBeNull();
    expect(verifyActionToken(`${token}.more`)).toBeNull();
    expect(verifyActionToken("")).toBeNull();
  });

  test("a token signed with another secret is refused", () => {
    const { token } = createActionToken();
    process.env.JWT_SECRET = "another-secret";
    try {
      expect(verifyActionToken(token)).toBeNull();
    } finally {
      process.env.JWT_SECRET = "notification-unit-tests-only";
    }
  });
});

describe("notification email", () => {
  const content = {
    eyebrow: "Approval needed",
    title: "Your sign-off for Staalbouw Lemmens",
    summary: "Please approve this invoice.",
    fields: [
      { label: "Due", value: "11 Nov 2026" },
      { label: "Lines", value: ["Steel beams · 14.760,00", "Cutting to size · 520,00"] },
    ],
    note: { title: "Already approved by Sofie", text: "Price agreed." },
    explanation: "You receive this email because the workflow asks you to approve.",
  };

  test("shows the content, the action links and why the user gets it", async () => {
    const html = await render(
      NotificationEmail({
        content,
        actions: [
          { action: "approve", label: "Approve", reason: "optional", url: "https://app.test/notification-action/tok?action=approve" },
          { action: "reject", label: "Reject", reason: "required", url: "https://app.test/notification-action/tok?action=reject" },
        ],
        settingsUrl: "https://app.test/account",
      })
    );
    for (const text of [
      "Approval needed",
      "Your sign-off for Staalbouw Lemmens",
      "11 Nov 2026",
      "Cutting to size · 520,00",
      "Already approved by Sofie",
      "Approve",
      "Reject",
      "https://app.test/notification-action/tok?action=approve",
      "https://app.test/notification-action/tok?action=reject",
      "They work once, only for you.",
      "You receive this email because the workflow asks you to approve.",
      "https://app.test/account",
    ]) {
      expect(html).toContain(text);
    }
  });

  test("a grouped message lists what it is about and how many more there are", async () => {
    const list = { items: [{ title: "Invoice 2", url: "/documents/2" }, { title: "Invoice 1" }], total: 12 };
    const html = await render(NotificationEmail({ content: { title: "12 problems", list }, actions: [], settingsUrl: "/account" }));
    expect(html).toContain("Invoice 1");
    expect(html).toMatch(/href="https?:[^"]+\/documents\/2"/);
    expect(html).toContain("10 more");
    const complete = { ...list, total: 2 };
    expect(await render(NotificationEmail({ content: { title: "2 problems", list: complete }, actions: [], settingsUrl: "/account" }))).not.toContain(" more");
  });

  test("without actions it has no buttons", async () => {
    const html = await render(NotificationEmail({ content, actions: [], settingsUrl: "https://app.test/account" }));
    expect(html).not.toContain("notification-action");
    expect(html).not.toContain("only for you");
  });
});
