import {
  boolean,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { ulid } from "ulid";
import { autoUpdateTimestamp } from "@recommand/db/custom-types";
import { teamMembers, teams, users } from "./schema";

// ---------------------------------------------------------------------------
// Notifications: messages to one user about one subject, their deliveries per
// channel, the users' choices, their summaries and the action links. See
// docs/notifications.md.
// ---------------------------------------------------------------------------

export const notificationStatusEnum = pgEnum("notification_status", ["active", "withdrawn"]);

export const notifications = pgTable(
  "notifications",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => "ntf_" + ulid()),
    teamId: text("team_id")
      .references(() => teams.id, { onDelete: "cascade" })
      .notNull(),
    userId: text("user_id")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),
    kind: text("kind").notNull(),
    subjectType: text("subject_type").notNull(),
    subjectId: text("subject_id").notNull(),
    key: text("key").notNull(),
    data: jsonb("data"),
    actionsEnabled: boolean("actions_enabled").notNull().default(false),
    requireLogin: boolean("require_login").notNull().default(true),
    idempotencyKey: text("idempotency_key").notNull(),
    status: notificationStatusEnum("status").notNull().default("active"),
    withdrawnAt: timestamp("withdrawn_at", { withTimezone: true }),
    // The action the user took from the message, if any.
    actedAt: timestamp("acted_at", { withTimezone: true }),
    actedAction: text("acted_action"),
    actedChannel: text("acted_channel"),
    actionResult: text("action_result"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: autoUpdateTimestamp(),
  },
  (table) => [
    uniqueIndex("notifications_idempotency_idx").on(table.teamId, table.idempotencyKey, table.userId),
    index("notifications_team_key_idx").on(table.teamId, table.key),
    index("notifications_user_idx").on(table.userId, table.createdAt),
  ]
);

export const notificationDeliveryStatusEnum = pgEnum("notification_delivery_status", [
  "pending",
  "in_flight",
  "sent",
  "failed",
  "giving_up",
  "skipped",
]);

type NotificationAttempt = { at: string; status: "sent" | "failed"; error: string | null };

export const notificationDeliveries = pgTable(
  "notification_deliveries",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => "ntd_" + ulid()),
    notificationId: text("notification_id")
      .references(() => notifications.id, { onDelete: "cascade" })
      .notNull(),
    channel: text("channel").notNull(),
    status: notificationDeliveryStatusEnum("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    // Every attempt: when it ran, how it ended and the error, oldest first.
    attemptLog: jsonb("attempt_log")
      .$type<NotificationAttempt[]>()
      .notNull()
      .default([]),
    retryAt: timestamp("retry_at", { withTimezone: true }).notNull().defaultNow(),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    lastError: text("last_error"),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: autoUpdateTimestamp(),
  },
  (table) => [
    uniqueIndex("notification_deliveries_channel_idx").on(table.notificationId, table.channel),
    index("notification_deliveries_ready_idx").on(table.status, table.retryAt),
    index("notification_deliveries_sent_idx").on(table.sentAt),
  ]
);

// Choices for kinds that are set for the whole account.
export const notificationPreferences = pgTable(
  "notification_preferences",
  {
    userId: text("user_id")
      .references(() => users.id, { onDelete: "cascade" })
      .notNull(),
    kind: text("kind").notNull(),
    channels: jsonb("channels").$type<string[]>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: autoUpdateTimestamp(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.kind] })]
);

// Choices for kinds that are set per team. They belong to the membership, so
// they are deleted when the user leaves the team.
export const notificationTeamPreferences = pgTable(
  "notification_team_preferences",
  {
    teamId: text("team_id").notNull(),
    userId: text("user_id").notNull(),
    kind: text("kind").notNull(),
    // Where the user hears about it right away.
    channels: jsonb("channels").$type<string[]>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: autoUpdateTimestamp(),
  },
  (table) => [
    primaryKey({ columns: [table.teamId, table.userId, table.kind] }),
    foreignKey({
      name: "notification_team_preferences_member_fk",
      columns: [table.teamId, table.userId],
      foreignColumns: [teamMembers.teamId, teamMembers.userId],
    }).onDelete("cascade"),
  ]
);

export const notificationSummaryFrequencyEnum = pgEnum("notification_summary_frequency", ["weekdays", "weekly"]);

// The summaries a user set up in a team, each with its own schedule. They belong
// to the membership, so they are deleted when the user leaves the team.
export const notificationSummaries = pgTable(
  "notification_summaries",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => "nts_" + ulid()),
    teamId: text("team_id").notNull(),
    userId: text("user_id").notNull(),
    name: text("name").notNull(),
    frequency: notificationSummaryFrequencyEnum("frequency").notNull(),
    // 1 is Monday and 7 is Sunday. Only used when the frequency is weekly.
    weekday: integer("weekday").notNull(),
    hour: integer("hour").notNull(),
    // An IANA time zone, such as Europe/Brussels.
    timeZone: text("time_zone").notNull(),
    nextAt: timestamp("next_at", { withTimezone: true }).notNull(),
    // Where the next one starts: the end of the previous one, or when the user added the summary.
    summarizedUntil: timestamp("summarized_until", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: autoUpdateTimestamp(),
  },
  (table) => [
    index("notification_summaries_next_idx").on(table.nextAt),
    index("notification_summaries_member_idx").on(table.teamId, table.userId, table.createdAt),
    foreignKey({
      name: "notification_summaries_member_fk",
      columns: [table.teamId, table.userId],
      foreignColumns: [teamMembers.teamId, teamMembers.userId],
    }).onDelete("cascade"),
  ]
);

// The kinds a user gets in each of their summaries. Both are of the same team.
export const notificationSummaryKinds = pgTable(
  "notification_summary_kinds",
  {
    summaryId: text("summary_id")
      .references(() => notificationSummaries.id, { onDelete: "cascade" })
      .notNull(),
    teamId: text("team_id").notNull(),
    userId: text("user_id").notNull(),
    kind: text("kind").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.teamId, table.userId, table.kind, table.summaryId] }),
    index("notification_summary_kinds_summary_idx").on(table.summaryId),
    foreignKey({
      name: "notification_summary_kinds_preference_fk",
      columns: [table.teamId, table.userId, table.kind],
      foreignColumns: [
        notificationTeamPreferences.teamId,
        notificationTeamPreferences.userId,
        notificationTeamPreferences.kind,
      ],
    }).onDelete("cascade"),
  ]
);

// Every time a summary had something to report, and how sending it went.
export const notificationSummaryDeliveries = pgTable(
  "notification_summary_deliveries",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => "nsd_" + ulid()),
    summaryId: text("summary_id")
      .references(() => notificationSummaries.id, { onDelete: "cascade" })
      .notNull(),
    periodStart: timestamp("period_start", { withTimezone: true }).notNull(),
    periodEnd: timestamp("period_end", { withTimezone: true }).notNull(),
    status: notificationDeliveryStatusEnum("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    attemptLog: jsonb("attempt_log").$type<NotificationAttempt[]>().notNull().default([]),
    retryAt: timestamp("retry_at", { withTimezone: true }).notNull().defaultNow(),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    lastError: text("last_error"),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: autoUpdateTimestamp(),
  },
  (table) => [
    index("notification_summary_deliveries_ready_idx").on(table.status, table.retryAt),
    index("notification_summary_deliveries_summary_idx").on(table.summaryId, table.createdAt),
  ]
);

// The notifications in each summary. Without a delivery yet, they wait for the next one.
export const notificationSummaryItems = pgTable(
  "notification_summary_items",
  {
    notificationId: text("notification_id")
      .references(() => notifications.id, { onDelete: "cascade" })
      .notNull(),
    summaryId: text("summary_id")
      .references(() => notificationSummaries.id, { onDelete: "cascade" })
      .notNull(),
    deliveryId: text("delivery_id").references(() => notificationSummaryDeliveries.id, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({ columns: [table.notificationId, table.summaryId] }),
    index("notification_summary_items_summary_idx").on(table.summaryId, table.deliveryId),
    index("notification_summary_items_delivery_idx").on(table.deliveryId),
  ]
);

export const notificationActionTokens = pgTable("notification_action_tokens", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => "nat_" + ulid()),
  notificationId: text("notification_id")
    .references(() => notifications.id, { onDelete: "cascade" })
    .notNull()
    .unique(),
  // The channel whose message carries the link.
  channel: text("channel").notNull(),
  // A hash of the token's random part; the token itself is only in the message.
  tokenHash: text("token_hash").notNull().unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: autoUpdateTimestamp(),
});
