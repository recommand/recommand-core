import { hasPermission } from "@core/data/permissions";
import { notifications } from "@core/db/notification-schema";
import { teamMembers, teams, users } from "@core/db/schema";
import { baseUrl } from "@core/emails/components/shared";
import { getNotificationKind, preferenceScopeOf } from "@core/lib/notifications/registry";
import { TEAM_PARAM, teamNotificationSettingsPath } from "@core/lib/notifications/settings-path";
import type {
  NotificationContent,
  NotificationKind,
  NotificationRecord,
  NotificationRenderContext,
} from "@core/lib/notifications/types";
import { createServerT } from "@core/lib/translations-server";
import { db } from "@recommand/db";
import { and, eq } from "drizzle-orm";

export type NotificationRow = typeof notifications.$inferSelect;

/** The page where a user chooses the channels of a kind: per team, or once for their account. */
export function notificationSettingsUrl(kind: NotificationKind, teamId: string) {
  return preferenceScopeOf(kind) === "team" ? teamNotificationSettingsUrl(teamId) : `${baseUrl}/account`;
}

/** The page where a member sets up their own notifications and summaries in the team. */
export const teamNotificationSettingsUrl = (teamId: string) => `${baseUrl}${teamNotificationSettingsPath(teamId)}`;

/** Makes a link to a page of the app open in this team. A link to another site stays as it is. */
export function linkInTeam(url: string, teamId: string) {
  const app = new URL(baseUrl);
  const link = new URL(url, app);
  if (link.origin !== app.origin) return url;
  link.searchParams.set(TEAM_PARAM, teamId);
  return link.href;
}

export function actionLinkUrl(token: string, action: string) {
  return `${baseUrl}/notification-action/${encodeURIComponent(token)}?action=${encodeURIComponent(action)}`;
}

export function toNotificationRecord(row: NotificationRow): NotificationRecord {
  return {
    id: row.id,
    teamId: row.teamId,
    userId: row.userId,
    kind: row.kind,
    subject: { type: row.subjectType, id: row.subjectId },
    key: row.key,
    data: row.data,
    createdAt: row.createdAt,
  };
}

/**
 * The recipient and their team, or null when the user is no longer a member or
 * lost the permission the kind needs.
 */
export async function getRecipient(notification: NotificationRow) {
  const [row] = await db
    .select({ id: users.id, email: users.email, language: users.language, teamName: teams.name })
    .from(teamMembers)
    .innerJoin(users, eq(users.id, teamMembers.userId))
    .innerJoin(teams, eq(teams.id, teamMembers.teamId))
    .where(and(eq(teamMembers.teamId, notification.teamId), eq(teamMembers.userId, notification.userId)))
    .limit(1);
  if (!row) {
    return null;
  }
  const permission = getNotificationKind(notification.kind)?.permission;
  if (permission && !(await hasPermission(notification.userId, notification.teamId, permission))) {
    return null;
  }
  return {
    user: { id: row.id, email: row.email, language: row.language },
    team: { id: notification.teamId, name: row.teamName },
  };
}

/** The kind of a notification. It throws when the kind is no longer registered. */
export function kindOf(notification: NotificationRow) {
  const kind = getNotificationKind(notification.kind);
  if (!kind) {
    throw new Error(`Unknown notification kind: ${notification.kind}`);
  }
  return kind;
}

export type Recipient = NonNullable<Awaited<ReturnType<typeof getRecipient>>>;

/** What a kind gets to write a message to the recipient, in their language. */
export async function createRenderContext({ user, team }: Recipient): Promise<NotificationRenderContext> {
  return { t: await createServerT(user.language), language: user.language, user, team };
}

/** Renders a notification in the recipient's language, with its kind's actions. */
export async function renderNotification(notification: NotificationRow, recipient: Recipient) {
  const kind = kindOf(notification);
  const context = await createRenderContext(recipient);
  const { t } = context;
  const content: NotificationContent = await kind.render(context, toNotificationRecord(notification));
  const actions = notification.actionsEnabled
    ? (kind.actions ?? []).map((action) => ({
        ...action,
        label: t(action.label),
        confirmTitle: action.confirmTitle && t(action.confirmTitle),
        confirmLabel: action.confirmLabel && t(action.confirmLabel),
        reasonPlaceholder: action.reasonPlaceholder && t(action.reasonPlaceholder),
      }))
    : [];
  return { kind, t, content, actions };
}

/** A request the caller must correct, such as an unknown kind or a missing reason. */
export class NotificationInputError extends Error {}
