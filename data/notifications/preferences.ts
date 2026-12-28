import { hasPermission, listOwnerTeamPermissionIds } from "@core/data/permissions";
import { notificationPreferences, notificationTeamPreferences } from "@core/db/notification-schema";
import { chooseChannels } from "@core/lib/notifications/channel-choice";
import {
  getNotificationKind,
  isTeamKind,
  listNotificationChannels,
  listNotificationKinds,
  preferenceScopeOf,
} from "@core/lib/notifications/registry";
import type { NotificationKind } from "@core/lib/notifications/types";
import type { TranslationFunction } from "@core/lib/translations";
import { NotificationInputError } from "./shared";
import { db } from "@recommand/db";
import { and, eq } from "drizzle-orm";

/** The kinds a user chooses channels for once, for their account, grouped as the preferences screen shows them. */
export async function getNotificationPreferences(userId: string, t: TranslationFunction) {
  const rows = await db
    .select({ kind: notificationPreferences.kind, channels: notificationPreferences.channels })
    .from(notificationPreferences)
    .where(eq(notificationPreferences.userId, userId));
  const kinds = listNotificationKinds().filter((kind) => preferenceScopeOf(kind) === "account");
  return groupPreferences(kinds, rows, t);
}

/**
 * The kinds a member chooses channels for in this team, with their own choices.
 * Kinds that need a permission the member does not have, or that do not apply
 * to the team, are left out.
 */
export async function getTeamNotificationPreferences(userId: string, teamId: string, t: TranslationFunction) {
  const rows = await db
    .select({ kind: notificationTeamPreferences.kind, channels: notificationTeamPreferences.channels })
    .from(notificationTeamPreferences)
    .where(and(eq(notificationTeamPreferences.teamId, teamId), eq(notificationTeamPreferences.userId, userId)));
  const permissionIds = new Set(await listOwnerTeamPermissionIds(userId, teamId));
  const permitted = listNotificationKinds().filter((kind) => !kind.permission || permissionIds.has(kind.permission));
  const isAvailable = await Promise.all(permitted.map((kind) => isTeamKind(kind, teamId)));
  return groupPreferences(permitted.filter((_, index) => isAvailable[index]), rows, t);
}

/** The teams where a member gets at least one of the kinds they can choose there. */
export async function listTeamsWithNotificationsOn(userId: string) {
  const rows = await db
    .select({
      teamId: notificationTeamPreferences.teamId,
      kind: notificationTeamPreferences.kind,
      channels: notificationTeamPreferences.channels,
    })
    .from(notificationTeamPreferences)
    .where(eq(notificationTeamPreferences.userId, userId));
  const registered = listNotificationChannels().map((channel) => channel.channel);
  const teams = Map.groupBy(
    rows.filter((row) => row.channels.some((channel) => registered.includes(channel))),
    (row) => row.teamId
  );
  const teamIds = await Promise.all(
    [...teams].map(async ([teamId, choices]) => {
      const permissionIds = new Set(await listOwnerTeamPermissionIds(userId, teamId));
      const isOn = await Promise.all(
        choices.map(async (choice) => {
          const kind = getNotificationKind(choice.kind);
          return kind && (!kind.permission || permissionIds.has(kind.permission)) && (await isTeamKind(kind, teamId));
        })
      );
      return isOn.some(Boolean) ? teamId : null;
    })
  );
  return teamIds.filter((teamId) => teamId !== null);
}

function groupPreferences(
  kinds: NotificationKind[],
  choices: Array<{ kind: string; channels: string[] }>,
  t: TranslationFunction
) {
  const chosen = new Map(choices.map((choice) => [choice.kind, choice.channels]));
  const channels = listNotificationChannels().map((channel) => ({ channel: channel.channel, label: t(channel.ui.label) }));
  const registered = channels.map((channel) => channel.channel);

  const groups = new Map<string, Array<{ kind: string; label: string; description: string | null; channels: string[]; isDefault: boolean }>>();
  for (const kind of kinds) {
    const group = groups.get(kind.ui.group) ?? [];
    group.push({
      kind: kind.kind,
      label: t(kind.ui.label),
      description: kind.ui.description ? t(kind.ui.description) : null,
      channels: chooseChannels(chosen.get(kind.kind), kind.defaultChannels, registered),
      isDefault: !chosen.has(kind.kind),
    });
    groups.set(kind.ui.group, group);
  }
  return {
    channels,
    groups: [...groups.entries()].map(([group, kinds]) => ({ group: t(group), kinds })),
  };
}

/** Sets the channels of one account-wide kind for a user. An empty list turns the kind off. */
export async function setNotificationPreference(userId: string, kind: string, channels: string[]) {
  const definition = getNotificationKind(kind);
  if (!definition || preferenceScopeOf(definition) !== "account") {
    throw new NotificationInputError("Unknown notification kind");
  }
  const unique = knownChannels(channels);
  await db
    .insert(notificationPreferences)
    .values({ userId, kind, channels: unique })
    .onConflictDoUpdate({
      target: [notificationPreferences.userId, notificationPreferences.kind],
      set: { channels: unique },
    });
}

/**
 * Sets the channels of one per-team kind for a member, in this team only. An
 * empty list turns the kind off. A kind the member lacks the permission for, or
 * that does not apply to the team, counts as unknown, as they do not see it either.
 */
export async function setTeamNotificationPreference(userId: string, teamId: string, kind: string, channels: string[]) {
  const definition = getNotificationKind(kind);
  if (
    !definition ||
    !(await isTeamKind(definition, teamId)) ||
    (definition.permission && !(await hasPermission(userId, teamId, definition.permission)))
  ) {
    throw new NotificationInputError("Unknown notification kind");
  }
  const unique = knownChannels(channels);
  await db
    .insert(notificationTeamPreferences)
    .values({ teamId, userId, kind, channels: unique })
    .onConflictDoUpdate({
      target: [
        notificationTeamPreferences.teamId,
        notificationTeamPreferences.userId,
        notificationTeamPreferences.kind,
      ],
      set: { channels: unique },
    });
}

function knownChannels(channels: string[]) {
  const registered = listNotificationChannels().map((channel) => channel.channel);
  const unknown = channels.filter((channel) => !registered.includes(channel));
  if (unknown.length > 0) {
    throw new NotificationInputError(`Unknown channel: ${unknown.join(", ")}`);
  }
  return [...new Set(channels)];
}
