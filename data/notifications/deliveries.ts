import { notificationDeliveries, notifications } from "@core/db/notification-schema";
import { getNotificationChannel, getNotificationKind, listNotificationKinds } from "@core/lib/notifications/registry";
import type { NotificationContent } from "@core/lib/notifications/types";
import { db } from "@recommand/db";
import { desc, eq, sql } from "drizzle-orm";
import { issueActionToken } from "./actions";
import { getChosenChannels } from "./notify";
import {
  createRenderContext,
  getRecipient,
  kindOf,
  notificationSettingsUrl,
  renderNotification,
  toNotificationRecord,
  type NotificationRow,
  type Recipient,
} from "./shared";

// The waits after each failed attempt, as for event rule deliveries. The
// attempt after the last wait is the last one.
const RETRY_WAITS_SECONDS = [30, 60, 5 * 60, 30 * 60, 2 * 60 * 60];
const GROUP_INTERVAL_MINUTES = 15;
/** How many notifications a grouped message names. It counts the others. */
const LISTED_IN_GROUP = 5;

type DeliveryRow = typeof notificationDeliveries.$inferSelect;
type Row = { delivery: DeliveryRow; notification: NotificationRow };

const textArray = (values: string[]) => sql`${sql.param(values)}::text[]`;
const idsOf = (rows: Row[]) => rows.map((row) => row.delivery.id);
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Takes due deliveries that go out one by one, with a five minute lease, so two
 * workers never send the same one. `reclaimed` is true when an earlier lease
 * ran out before its send finished, which includes those of grouped kinds.
 */
async function claimDueDeliveries(limit: number, groupedKinds: string[]) {
  const result = await db.execute(sql`
    with due as (
      select delivery.id, delivery.status
      from notification_deliveries delivery
      join notifications on notifications.id = delivery.notification_id
      where (delivery.status in ('pending', 'failed') and delivery.retry_at <= now()
             and notifications.kind <> all(${textArray(groupedKinds)}))
         or (delivery.status = 'in_flight' and delivery.locked_until < now())
      order by delivery.retry_at
      limit ${limit}
      for update of delivery skip locked
    )
    update notification_deliveries
    set status = 'in_flight',
        locked_until = now() + interval '5 minutes',
        updated_at = now()
    from due
    where notification_deliveries.id = due.id
    returning notification_deliveries.id, due.status = 'in_flight' as reclaimed`);
  return result.rows as Array<{ id: string; reclaimed: boolean }>;
}

/**
 * Takes the due deliveries of grouped kinds, with the same lease. Each result
 * is one message: everything that is due for a user, team, kind and channel.
 * A group waits while its previous message is less than 15 minutes old, or is
 * being sent.
 */
async function claimDueGroups(limit: number, groupedKinds: string[]): Promise<string[][]> {
  if (groupedKinds.length === 0) {
    return [];
  }
  const rows = await db.transaction(async (tx) => {
    // One worker at a time, or two could each take a part of the same group
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('notifications.claim_groups'))`);
    const result = await tx.execute(sql`
      with unsent as (
        select delivery.id, delivery.status, delivery.retry_at, delivery.channel, n.team_id, n.user_id, n.kind
        from notification_deliveries delivery
        join notifications n on n.id = delivery.notification_id
        where delivery.status in ('pending', 'failed', 'in_flight') and n.kind = any(${textArray(groupedKinds)})
      ), waiting as (
        select team_id, user_id, kind, channel from unsent where status = 'in_flight'
        union
        select n.team_id, n.user_id, n.kind, delivery.channel
        from notification_deliveries delivery
        join notifications n on n.id = delivery.notification_id
        where delivery.sent_at > now() - make_interval(mins => ${GROUP_INTERVAL_MINUTES})
      ), due as (
        select team_id, user_id, kind, channel, row_number() over (order by min(retry_at)) as number
        from unsent
        where status <> 'in_flight' and retry_at <= now()
          and (team_id, user_id, kind, channel) not in (select team_id, user_id, kind, channel from waiting)
        group by team_id, user_id, kind, channel
        order by min(retry_at)
        limit ${limit}
      )
      update notification_deliveries
      set status = 'in_flight',
          locked_until = now() + interval '5 minutes',
          updated_at = now()
      from unsent join due using (team_id, user_id, kind, channel)
      where notification_deliveries.id = unsent.id and unsent.retry_at <= now()
      returning notification_deliveries.id, due.number::int as number`);
    return result.rows as Array<{ id: string; number: number }>;
  });
  return [...Map.groupBy(rows, (row) => row.number).values()].map((group) => group.map((row) => row.id));
}

const anyOf = (ids: string[]) => sql`${notificationDeliveries.id} = any(${textArray(ids)})`;

async function skip(ids: string[], reason: string) {
  await db
    .update(notificationDeliveries)
    .set({ status: "skipped", lastError: reason, lockedUntil: null })
    .where(anyOf(ids));
}

const loggedAttempt = (at: Date, status: "sent" | "failed", error: string | null) =>
  sql`${notificationDeliveries.attemptLog} || ${JSON.stringify([{ at: at.toISOString(), status, error }])}::jsonb`;

/** Records that a message went out, for all its deliveries at once. */
async function succeed(ids: string[], at: Date) {
  await db
    .update(notificationDeliveries)
    .set({
      status: "sent",
      attempts: sql`${notificationDeliveries.attempts} + 1`,
      attemptLog: loggedAttempt(at, "sent", null),
      lastError: null,
      lockedUntil: null,
      sentAt: at,
    })
    .where(anyOf(ids));
}

/** Records a failed attempt. The backoff sets the next one; the last one gives up. */
async function fail(ids: string[], error: string) {
  const at = new Date();
  const { attempts } = notificationDeliveries;
  const waits = sql.raw(`array[${RETRY_WAITS_SECONDS.join(", ")}]`);
  await db
    .update(notificationDeliveries)
    .set({
      status: sql`case when ${attempts} >= ${RETRY_WAITS_SECONDS.length} then 'giving_up' else 'failed' end::notification_delivery_status`,
      attempts: sql`${attempts} + 1`,
      attemptLog: loggedAttempt(at, "failed", error),
      lastError: error,
      lockedUntil: null,
      retryAt: sql`${at.toISOString()}::timestamptz + make_interval(secs => (${waits})[least(${attempts} + 1, ${RETRY_WAITS_SECONDS.length})])`,
    })
    .where(anyOf(ids));
}

/**
 * Writes the message of a grouped kind. A notification that can't be rendered,
 * for example because its subject was deleted, fails on its own and does not
 * stop the others. Returns null when nothing is left to send.
 */
async function renderGroup(rows: Row[], recipient: Recipient) {
  // The newest notification of each key says how things are now
  const subjects = [...Map.groupBy(rows, (row) => row.notification.key).values()];
  const contents: NotificationContent[] = [];
  const left = new Set(subjects);
  for (const subject of subjects) {
    if (contents.length === LISTED_IN_GROUP) {
      break;
    }
    try {
      contents.push((await renderNotification(subject[0]!.notification, recipient)).content);
    } catch (error) {
      await fail(idsOf(subject), messageOf(error));
      left.delete(subject);
    }
  }
  const [first] = left;
  if (!first) {
    return null;
  }
  const kind = kindOf(first[0]!.notification);
  const context = await createRenderContext(recipient);
  const content: NotificationContent =
    left.size === 1
      ? contents[0]!
      : {
          ...(await kind.renderGroup!(
            context,
            [...left].map((subject) => toNotificationRecord(subject[0]!.notification))
          )),
          list: { items: contents.map(({ title, link }) => ({ title, url: link?.url })), total: left.size },
        };
  return { rows: [...left].flat(), kind, content, actions: [], t: context.t };
}

/** Sends one message about the deliveries: one, or several of the same user, team, kind and channel. */
async function deliver(ids: string[]) {
  const claimed = await db
    .select({ delivery: notificationDeliveries, notification: notifications })
    .from(notificationDeliveries)
    .innerJoin(notifications, eq(notifications.id, notificationDeliveries.notificationId))
    .where(anyOf(ids))
    .orderBy(desc(notifications.createdAt), desc(notifications.id));
  const withdrawn = claimed.filter((row) => row.notification.status === "withdrawn");
  if (withdrawn.length > 0) {
    await skip(idsOf(withdrawn), "The notification was withdrawn");
  }
  let rows = claimed.filter((row) => row.notification.status !== "withdrawn");
  const newest = rows[0];
  if (!newest) {
    return;
  }
  const { delivery, notification } = newest;
  const channel = getNotificationChannel(delivery.channel);
  if (!channel) {
    await db
      .update(notificationDeliveries)
      .set({ status: "giving_up", lastError: `Unknown channel: ${delivery.channel}`, lockedUntil: null })
      .where(anyOf(idsOf(rows)));
    return;
  }
  const recipient = await getRecipient(notification);
  if (!recipient) {
    return skip(idsOf(rows), "The user left the team or lost the permission this kind needs");
  }
  const isGrouped = Boolean(getNotificationKind(notification.kind)?.renderGroup);
  // A grouped message can wait for minutes, in which the user can turn the kind off
  if (isGrouped) {
    const channelsOf = await getChosenChannels(kindOf(notification), notification.teamId, [notification.userId]);
    if (!channelsOf(notification.userId).includes(channel.channel)) {
      return skip(idsOf(rows), "The user turned this kind off");
    }
  }

  const at = new Date();
  try {
    const message = isGrouped
      ? await renderGroup(rows, recipient)
      : { ...(await renderNotification(notification, recipient)), rows };
    if (!message) {
      return;
    }
    rows = message.rows;
    const { actions, content, kind, t } = message;
    const about = rows[0]!.notification;
    const links = channel.supportsActions && actions.length > 0 ? await issueActionToken(about.id, channel.channel) : null;
    await channel.send({
      notification: toNotificationRecord(about),
      content,
      user: recipient.user,
      team: recipient.team,
      t,
      actions: links ? actions.map((action) => ({ ...action, url: links(action.action) })) : [],
      settingsUrl: notificationSettingsUrl(kind, recipient.team.id),
    });
    await succeed(idsOf(rows), at);
  } catch (error) {
    await fail(idsOf(rows), messageOf(error));
  }
}

/** Sends the due deliveries, at most `limit` messages of each sort. Returns how many deliveries it took. */
export async function processNotificationDeliveries(limit = 50) {
  const groupedKinds = listNotificationKinds()
    .filter((kind) => kind.renderGroup)
    .map((kind) => kind.kind);
  const claimed = await claimDueDeliveries(limit, groupedKinds);
  // A worker that stops during a send counts as a failed attempt, so a send
  // that never finishes still gives up.
  const unfinished = claimed.filter((delivery) => delivery.reclaimed).map((delivery) => delivery.id);
  if (unfinished.length > 0) {
    await fail(unfinished, "The delivery did not finish");
  }
  for (const { id, reclaimed } of claimed) {
    if (!reclaimed) {
      await deliver([id]);
    }
  }
  const groups = await claimDueGroups(limit, groupedKinds);
  for (const ids of groups) {
    await deliver(ids);
  }
  return claimed.length + groups.flat().length;
}
