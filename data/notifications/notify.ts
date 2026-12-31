import { listMembersWithPermission } from "@core/data/permissions";
import {
  notificationActionTokens,
  notificationDeliveries,
  notificationPreferences,
  notificationSummaries,
  notificationSummaryItems,
  notificationTeamPreferences,
  notifications,
} from "@core/db/notification-schema";
import { teamMembers } from "@core/db/schema";
import { chooseChannels } from "@core/lib/notifications/channel-choice";
import { getNotificationKind, listNotificationChannels, preferenceScopeOf } from "@core/lib/notifications/registry";
import type { NotificationKind } from "@core/lib/notifications/types";
import { db } from "@recommand/db";
import { and, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import type { Tx } from "../rules/db";
import { listChosenSummaries } from "./summaries";

type Executor = Tx | typeof db;

export type NotifyInput = {
  teamId: string;
  userIds: string[];
  kind: string;
  /** What the notification is about, for example `{ type: "invoice", id }`. */
  subject: { type: string; id: string };
  /** Groups all notifications about the same thing, across kinds. */
  key: string;
  /** Input for the kind's `render` and `onAction`. */
  data?: unknown;
  /** Action links. Off unless enabled; a login is required unless turned off. */
  actions?: { enabled: boolean; requireLogin: boolean };
  /** Per team: the same key never notifies the same user twice. */
  idempotencyKey: string;
  /** Write in the caller's transaction. */
  tx?: Tx;
};

/**
 * Records a notification for each user who gets the kind: with a pending
 * delivery per channel, waiting for their summaries, or both. It sends nothing:
 * the workers do.
 * Users who are not members of the team, or lack the permission the kind
 * needs, are left out. Returns the new notifications; a repeated idempotency
 * key creates none.
 */
export async function notify(input: NotifyInput): Promise<Array<{ id: string; userId: string }>> {
  const kind = getNotificationKind(input.kind);
  if (!kind) {
    throw new Error(`Unknown notification kind: ${input.kind}`);
  }
  if (kind.appliesTo && !(await kind.appliesTo(input.teamId))) {
    return [];
  }
  const executor = input.tx ?? db;
  const userIds = [...new Set(input.userIds)];
  if (userIds.length === 0) {
    return [];
  }

  const allowedIds = new Set(await listAllowedMembers(kind, input.teamId, userIds, executor));
  const channelsOf = await getChosenChannels(kind, input.teamId, userIds, executor);
  const summariesOf = await listChosenSummaries(kind, input.teamId, userIds, executor);
  const actionsEnabled = Boolean(input.actions?.enabled && kind.actions?.length);

  const created: Array<{ id: string; userId: string }> = [];
  for (const userId of userIds.filter((id) => allowedIds.has(id))) {
    const channels = channelsOf(userId);
    const summaryIds = summariesOf.get(userId) ?? [];
    if (channels.length === 0 && summaryIds.length === 0) {
      continue;
    }
    const [row] = await executor
      .insert(notifications)
      .values({
        teamId: input.teamId,
        userId,
        kind: input.kind,
        subjectType: input.subject.type,
        subjectId: input.subject.id,
        key: input.key,
        data: input.data ?? null,
        actionsEnabled,
        requireLogin: input.actions?.requireLogin ?? true,
        idempotencyKey: input.idempotencyKey,
      })
      .onConflictDoNothing()
      .returning({ id: notifications.id });
    if (!row) {
      continue;
    }
    if (channels.length > 0) {
      await executor
        .insert(notificationDeliveries)
        .values(channels.map((channel) => ({ notificationId: row.id, channel })));
    }
    if (summaryIds.length > 0) {
      await addToSummaries(row.id, summaryIds, executor);
    }
    created.push({ id: row.id, userId });
  }
  return created;
}

/** Makes a notification wait for the summaries. One that the user removes in the meantime is left out. */
async function addToSummaries(notificationId: string, summaryIds: string[], executor: Executor) {
  await executor.execute(sql`
    insert into ${notificationSummaryItems} (notification_id, summary_id)
    select ${notificationId}, ${notificationSummaries.id}
    from ${notificationSummaries}
    where ${inArray(notificationSummaries.id, summaryIds)}
    for key share`);
}

/** Notifies the members of the team who get the kind there. For kinds about the state of a team. */
export async function notifyTeam(input: Omit<NotifyInput, "userIds">) {
  const members = await (input.tx ?? db)
    .select({ userId: teamMembers.userId })
    .from(teamMembers)
    .where(eq(teamMembers.teamId, input.teamId));
  return notify({ ...input, userIds: members.flatMap(({ userId }) => userId ?? []) });
}

/** The users who are members of the team and hold the permission the kind needs, if any. */
async function listAllowedMembers(kind: NotificationKind, teamId: string, userIds: string[], executor: Executor) {
  if (kind.permission) {
    return listMembersWithPermission(teamId, userIds, kind.permission, executor);
  }
  const members = await executor
    .select({ userId: teamMembers.userId })
    .from(teamMembers)
    .where(and(eq(teamMembers.teamId, teamId), inArray(teamMembers.userId, userIds)));
  return members.map((member) => member.userId);
}

/** Looks up the channels each of the users gets the kind through in this team. */
export async function getChosenChannels(kind: NotificationKind, teamId: string, userIds: string[], executor: Executor = db) {
  const choices = await listChoices(kind, teamId, userIds, executor);
  const chosen = new Map(choices.map((row) => [row.userId, row.channels]));
  const registered = listNotificationChannels().map((channel) => channel.channel);
  return (userId: string) => chooseChannels(chosen.get(userId), kind.defaultChannels, registered);
}

/** What the users chose for the kind: in this team, or for their account. */
async function listChoices(kind: NotificationKind, teamId: string, userIds: string[], executor: Executor) {
  if (preferenceScopeOf(kind) === "team") {
    return executor
      .select({ userId: notificationTeamPreferences.userId, channels: notificationTeamPreferences.channels })
      .from(notificationTeamPreferences)
      .where(
        and(
          eq(notificationTeamPreferences.teamId, teamId),
          eq(notificationTeamPreferences.kind, kind.kind),
          inArray(notificationTeamPreferences.userId, userIds)
        )
      );
  }
  return executor
    .select({ userId: notificationPreferences.userId, channels: notificationPreferences.channels })
    .from(notificationPreferences)
    .where(and(eq(notificationPreferences.kind, kind.kind), inArray(notificationPreferences.userId, userIds)));
}

/**
 * Says that the thing behind `key` no longer needs the users, for example
 * because someone else handled it. Pending deliveries are skipped, summaries
 * leave it out and the action links stop working. It sends no message. Returns the notifications
 * it withdrew. `acted` is true when the user acted from a link of the
 * notification, also while that action is still running. Core does not know
 * who acted in the app: the caller leaves those users out itself.
 */
export async function withdrawNotifications(input: {
  teamId: string;
  key: string;
  /** Only these users. All users when left out. */
  userIds?: string[];
  tx?: Tx;
}): Promise<Array<{ id: string; userId: string; kind: string; acted: boolean }>> {
  if (input.userIds?.length === 0) {
    return [];
  }
  const executor = input.tx ?? db;
  const withdrawn = await executor
    .update(notifications)
    .set({ status: "withdrawn", withdrawnAt: new Date() })
    .where(
      and(
        eq(notifications.teamId, input.teamId),
        eq(notifications.key, input.key),
        eq(notifications.status, "active"),
        input.userIds ? inArray(notifications.userId, input.userIds) : undefined
      )
    )
    .returning({
      id: notifications.id,
      userId: notifications.userId,
      kind: notifications.kind,
      acted: sql<boolean>`${or(
        isNotNull(notifications.actedAt),
        sql`exists (select 1 from ${notificationActionTokens} where ${notificationActionTokens.notificationId} = ${notifications.id} and ${notificationActionTokens.usedAt} is not null)`
      )}`,
    });
  if (withdrawn.length > 0) {
    await executor
      .update(notificationDeliveries)
      .set({ status: "skipped", lastError: "The notification was withdrawn", lockedUntil: null })
      .where(
        and(
          inArray(notificationDeliveries.notificationId, withdrawn.map((row) => row.id)),
          inArray(notificationDeliveries.status, ["pending", "failed"])
        )
      );
  }
  return withdrawn;
}
