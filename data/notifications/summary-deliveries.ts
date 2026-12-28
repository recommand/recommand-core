import {
  notifications,
  notificationSummaries,
  notificationSummaryDeliveries,
  notificationSummaryItems,
} from "@core/db/notification-schema";
import { teams, users } from "@core/db/schema";
import { getEmailTemplate } from "@core/emails";
import { baseUrl } from "@core/emails/components/shared";
import type { NotificationSummaryEmailProps } from "@core/emails/notification-summary-email";
import { sendNotificationEmail } from "@core/lib/notifications/email-channel";
import { listNotificationKinds } from "@core/lib/notifications/registry";
import { nextSummaryAt } from "@core/lib/notifications/summary-schedule";
import type { NotificationKind } from "@core/lib/notifications/types";
import { createServerT } from "@core/lib/translations-server";
import { db } from "@recommand/db";
import { and, desc, eq, inArray, isNull, lte, sql } from "drizzle-orm";
import { RETRY_WAITS_SECONDS } from "./retry-waits";
import {
  createRenderContext,
  getRecipient,
  linkInTeam,
  renderNotification,
  teamNotificationSettingsUrl,
  toNotificationRecord,
  type NotificationRow,
} from "./shared";
import { listChosenSummaries } from "./summaries";

/** How many notifications of a kind a summary names. It counts the others. */
const LISTED_PER_KIND = 3;

type DeliveryRow = typeof notificationSummaryDeliveries.$inferSelect;
type SummaryKind = NotificationSummaryEmailProps["kinds"][number];

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
/** The notifications that wait for the next time a summary comes. */
const isWaitingFor = (summaryId: string) =>
  and(eq(notificationSummaryItems.summaryId, summaryId), isNull(notificationSummaryItems.deliveryId));

/**
 * Starts the summaries that are due, each with everything that waits for it, and
 * sets when it comes next. How sending goes has no effect on that. With nothing
 * waiting there is nothing to send.
 */
async function startDueSummaries(limit: number, now: Date) {
  await db.transaction(async (tx) => {
    const due = await tx
      .select()
      .from(notificationSummaries)
      .where(lte(notificationSummaries.nextAt, now))
      .orderBy(notificationSummaries.nextAt)
      .limit(limit)
      // Lets notifications be added to it in the meantime
      .for("no key update", { skipLocked: true });
    for (const summary of due) {
      const waiting = await tx
        .select({ id: notificationSummaryItems.notificationId })
        .from(notificationSummaryItems)
        .where(isWaitingFor(summary.id))
        .for("update");
      if (waiting.length > 0) {
        const [delivery] = await tx
          .insert(notificationSummaryDeliveries)
          .values({ periodEnd: now, periodStart: summary.summarizedUntil, summaryId: summary.id })
          .returning({ id: notificationSummaryDeliveries.id });
        // Only those read above. One recorded in the meantime waits for the next time.
        await tx
          .update(notificationSummaryItems)
          .set({ deliveryId: delivery!.id })
          .where(
            and(
              eq(notificationSummaryItems.summaryId, summary.id),
              inArray(notificationSummaryItems.notificationId, waiting.map((notification) => notification.id))
            )
          );
      }
      await tx
        .update(notificationSummaries)
        .set({ nextAt: nextSummaryAt(summary, now), summarizedUntil: now })
        .where(eq(notificationSummaries.id, summary.id));
    }
  });
}

/** Takes the summaries to send, with a five minute lease, as for other deliveries. */
async function claimDueDeliveries(limit: number) {
  const result = await db.execute(sql`
    with due as (
      select id, status
      from notification_summary_deliveries
      where (status in ('pending', 'failed') and retry_at <= now())
         or (status = 'in_flight' and locked_until < now())
      order by retry_at
      limit ${limit}
      for update skip locked
    )
    update notification_summary_deliveries
    set status = 'in_flight',
        locked_until = now() + interval '5 minutes',
        updated_at = now()
    from due
    where notification_summary_deliveries.id = due.id
    returning notification_summary_deliveries.id, due.status = 'in_flight' as reclaimed`);
  return result.rows as Array<{ id: string; reclaimed: boolean }>;
}

/** What a summary says about one kind, or null when the user no longer gets it in this summary. */
async function describeKind(summaryId: string, kind: NotificationKind, rows: NotificationRow[]) {
  const { teamId, userId } = rows[0]!;
  const recipient = await getRecipient(rows[0]!);
  const chosen = await listChosenSummaries(kind, teamId, [userId]);
  if (!recipient || !chosen.get(userId)?.includes(summaryId)) {
    return null;
  }
  // The newest notification of each key says how things are now
  const newest = [...Map.groupBy(rows, (row) => row.key).values()].map(([row]) => row!);
  const left = new Set(newest);
  const items: SummaryKind["items"] = [];
  const errors: string[] = [];
  for (const row of newest) {
    if (items.length === LISTED_PER_KIND) {
      break;
    }
    try {
      const { content } = await renderNotification(row, recipient);
      items.push({ title: content.title, url: content.link && linkInTeam(content.link.url, teamId) });
    } catch (error) {
      // For example because its subject was deleted. It does not stop the others.
      errors.push(messageOf(error));
      left.delete(row);
    }
  }
  const context = await createRenderContext(recipient);
  const group = left.size > items.length ? await kind.renderGroup?.(context, [...left].map(toNotificationRecord)) : null;
  return {
    errors,
    kind: {
      items,
      label: context.t(kind.ui.label),
      link: group?.link && { label: group.link.label, url: linkInTeam(group.link.url, teamId) },
      total: left.size,
    } satisfies SummaryKind,
  };
}

/** What a summary says about its notifications, newest first, per kind in the order of registration. */
async function describeNotifications(summaryId: string, rows: NotificationRow[]) {
  const kinds: SummaryKind[] = [];
  const errors: string[] = [];
  for (const kind of listNotificationKinds()) {
    const ofKind = rows.filter((row) => row.kind === kind.kind);
    const described = ofKind.length > 0 ? await describeKind(summaryId, kind, ofKind) : null;
    if (!described) continue;
    errors.push(...described.errors);
    if (described.kind.total > 0) kinds.push(described.kind);
  }
  return { errors, kinds };
}

/** The notifications in a summary, without those that were withdrawn. */
async function listActiveNotifications(items: ReturnType<typeof and>) {
  const rows = await db
    .select({ notification: notifications })
    .from(notificationSummaryItems)
    .innerJoin(notifications, eq(notifications.id, notificationSummaryItems.notificationId))
    .where(and(items, eq(notifications.status, "active")))
    .orderBy(desc(notifications.createdAt), desc(notifications.id));
  return rows.map((row) => row.notification);
}

const selectSummaries = () =>
  db
    .select({
      summary: notificationSummaries,
      teamName: teams.name,
      user: { email: users.email, language: users.language },
    })
    .from(notificationSummaries)
    .innerJoin(teams, eq(teams.id, notificationSummaries.teamId))
    .innerJoin(users, eq(users.id, notificationSummaries.userId));

async function sendSummaryEmail(
  { summary, teamName, user }: Awaited<ReturnType<typeof selectSummaries>>[number],
  props: Pick<NotificationSummaryEmailProps, "isTest" | "kinds" | "period">,
  metadata: Record<string, string>
) {
  // A deployment can override the layout with its own `notification-summary-email` template
  const template = await getEmailTemplate<NotificationSummaryEmailProps>("notification-summary-email");
  const all = {
    ...props,
    appUrl: linkInTeam(baseUrl, summary.teamId),
    language: user.language,
    settingsUrl: teamNotificationSettingsUrl(summary.teamId),
    summary,
    t: await createServerT(user.language),
    teamName,
  };
  await sendNotificationEmail({ email: template.render(all), metadata, subject: template.subject(all), to: user.email });
}

async function finish(delivery: DeliveryRow, status: "sent" | "failed", error: string | null, at: Date) {
  const wait = status === "failed" ? RETRY_WAITS_SECONDS[delivery.attempts] : undefined;
  await db
    .update(notificationSummaryDeliveries)
    .set({
      attemptLog: [...delivery.attemptLog, { at: at.toISOString(), error, status }],
      attempts: delivery.attempts + 1,
      lastError: error,
      lockedUntil: null,
      status: status === "failed" && wait === undefined ? "giving_up" : status,
      ...(wait === undefined ? {} : { retryAt: new Date(at.getTime() + wait * 1000) }),
      ...(status === "sent" ? { sentAt: at } : {}),
    })
    .where(eq(notificationSummaryDeliveries.id, delivery.id));
}

async function sendSummary({ id, reclaimed }: { id: string; reclaimed: boolean }) {
  const [delivery] = await db.select().from(notificationSummaryDeliveries).where(eq(notificationSummaryDeliveries.id, id));
  // Gone when the user removed the summary
  if (!delivery) {
    return;
  }
  const at = new Date();
  // A worker that stops during a send counts as a failed attempt
  if (reclaimed) {
    return finish(delivery, "failed", "The delivery did not finish", at);
  }
  try {
    const [row] = await selectSummaries().where(eq(notificationSummaries.id, delivery.summaryId));
    if (!row) return;
    const rows = await listActiveNotifications(eq(notificationSummaryItems.deliveryId, id));
    const { errors, kinds } = await describeNotifications(delivery.summaryId, rows);
    if (kinds.length === 0) {
      // When nothing could be rendered the cause can be temporary, so that is tried again
      if (errors.length > 0) throw new Error(errors[0]);
      await db
        .update(notificationSummaryDeliveries)
        .set({ lastError: "Nothing is left to report", lockedUntil: null, status: "skipped" })
        .where(eq(notificationSummaryDeliveries.id, id));
      return;
    }
    const period = { end: delivery.periodEnd, start: delivery.periodStart };
    await sendSummaryEmail(row, { kinds, period }, { summaryDeliveryId: id });
    await finish(delivery, "sent", errors.length > 0 ? `Left out ${errors.length}: ${errors[0]}` : null, at);
  } catch (error) {
    await finish(delivery, "failed", messageOf(error), at);
  }
}

/** Starts and sends the summaries that are due, at most `limit` of each. Returns how many it took to send. */
export async function processNotificationSummaries({ limit = 50, now = new Date() } = {}) {
  await startDueSummaries(limit, now);
  const claimed = await claimDueDeliveries(limit);
  for (const delivery of claimed) {
    await sendSummary(delivery);
  }
  return claimed.length;
}

/**
 * Sends a member what waits for the next time one of their summaries comes, as a
 * test. It changes nothing: that time still has all of it. False when they have
 * no such summary in the team.
 */
export async function sendTestSummary(userId: string, teamId: string, summaryId: string, now = new Date()) {
  const [row] = await selectSummaries().where(
    and(
      eq(notificationSummaries.id, summaryId),
      eq(notificationSummaries.teamId, teamId),
      eq(notificationSummaries.userId, userId)
    )
  );
  if (!row) {
    return false;
  }
  const { kinds } = await describeNotifications(summaryId, await listActiveNotifications(isWaitingFor(summaryId)));
  const period = { end: now, start: row.summary.summarizedUntil };
  await sendSummaryEmail(row, { isTest: true, kinds, period }, {});
  return true;
}
