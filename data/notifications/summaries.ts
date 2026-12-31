import { notificationSummaries, notificationSummaryKinds } from "@core/db/notification-schema";
import { teamMembers } from "@core/db/schema";
import { MAX_SUMMARIES, nextSummaryAt, type SummarySettings } from "@core/lib/notifications/summary-schedule";
import type { NotificationKind } from "@core/lib/notifications/types";
import { db } from "@recommand/db";
import { and, asc, count, eq, inArray } from "drizzle-orm";
import type { Tx } from "../rules/db";
import { NotificationInputError } from "./shared";

const settingsColumns = {
  id: notificationSummaries.id,
  name: notificationSummaries.name,
  frequency: notificationSummaries.frequency,
  weekday: notificationSummaries.weekday,
  hour: notificationSummaries.hour,
  timeZone: notificationSummaries.timeZone,
  nextAt: notificationSummaries.nextAt,
};

const isOfMember = (userId: string, teamId: string) =>
  and(eq(notificationSummaries.teamId, teamId), eq(notificationSummaries.userId, userId));
const isOwn = (userId: string, teamId: string, summaryId: string) =>
  and(eq(notificationSummaries.id, summaryId), isOfMember(userId, teamId));

/** The summaries a member set up in the team, oldest first. */
export async function listSummaries(userId: string, teamId: string) {
  return db
    .select(settingsColumns)
    .from(notificationSummaries)
    .where(isOfMember(userId, teamId))
    .orderBy(asc(notificationSummaries.createdAt), asc(notificationSummaries.id));
}

/** Adds a summary for a member of the team, without any kinds in it yet. */
export async function addSummary(userId: string, teamId: string, settings: SummarySettings, now = new Date()) {
  return db.transaction(async (tx) => {
    // One at a time per member, so two requests can't both take the last place
    await tx
      .select({ userId: teamMembers.userId })
      .from(teamMembers)
      .where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.userId, userId)))
      .for("no key update");
    const [existing] = await tx
      .select({ total: count() })
      .from(notificationSummaries)
      .where(isOfMember(userId, teamId));
    if (existing!.total >= MAX_SUMMARIES) {
      throw new NotificationInputError("You have the maximum number of summaries in this team");
    }
    const [summary] = await tx
      .insert(notificationSummaries)
      .values({ ...settings, nextAt: nextSummaryAt(settings, now), summarizedUntil: now, teamId, userId })
      .returning(settingsColumns);
    return summary!;
  });
}

/**
 * Changes the name and schedule of a member's summary. At another time it still
 * covers everything since the previous one. Null when they have no such summary in the team.
 */
export async function changeSummary(
  userId: string,
  teamId: string,
  summaryId: string,
  settings: SummarySettings,
  now = new Date()
) {
  return db.transaction(async (tx) => {
    const [previous] = await tx
      .select()
      .from(notificationSummaries)
      .where(isOwn(userId, teamId, summaryId))
      .for("no key update");
    if (!previous) {
      return null;
    }
    const isSameSchedule = (["frequency", "weekday", "hour", "timeZone"] as const).every(
      (field) => previous[field] === settings[field]
    );
    const [summary] = await tx
      .update(notificationSummaries)
      // Another name does not move one that is due now
      .set({ ...settings, nextAt: isSameSchedule ? previous.nextAt : nextSummaryAt(settings, now) })
      .where(eq(notificationSummaries.id, summaryId))
      .returning(settingsColumns);
    return summary!;
  });
}

/**
 * Removes a member's summary, with the choice of kinds in it and what waits for
 * it. False when they have no such summary in the team.
 */
export async function removeSummary(userId: string, teamId: string, summaryId: string) {
  const removed = await db
    .delete(notificationSummaries)
    .where(isOwn(userId, teamId, summaryId))
    .returning({ id: notificationSummaries.id });
  return removed.length > 0;
}

/** The summaries in which each of the users gets the kind of this team. A user without any is left out. */
export async function listChosenSummaries(
  kind: NotificationKind,
  teamId: string,
  userIds: string[],
  executor: Tx | typeof db = db
): Promise<Map<string, string[]>> {
  if (!kind.supportsSummary) {
    return new Map();
  }
  const rows = await executor
    .select({ summaryId: notificationSummaryKinds.summaryId, userId: notificationSummaryKinds.userId })
    .from(notificationSummaryKinds)
    .where(
      and(
        eq(notificationSummaryKinds.teamId, teamId),
        eq(notificationSummaryKinds.kind, kind.kind),
        inArray(notificationSummaryKinds.userId, userIds)
      )
    );
  return new Map([...Map.groupBy(rows, (row) => row.userId)].map(([userId, own]) => [userId, own.map((row) => row.summaryId)]));
}
