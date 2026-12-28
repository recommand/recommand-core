import { hasPermission, listOwnerTeamPermissionIds } from "@core/data/permissions";
import {
  notificationPreferences,
  notificationSummaries,
  notificationSummaryKinds,
  notificationTeamPreferences,
} from "@core/db/notification-schema";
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
import { and, eq, inArray, notInArray, sql } from "drizzle-orm";

/** What a member chose per team and kind: the channels that tell them right away, and the summaries it is in. */
async function listTeamChoices(userId: string, teamId?: string) {
  const preferences = notificationTeamPreferences;
  const inSummary = notificationSummaryKinds.summaryId;
  return db
    .select({
      teamId: preferences.teamId,
      kind: preferences.kind,
      channels: preferences.channels,
      summaryIds: sql<string[]>`coalesce(array_agg(${inSummary}) filter (where ${inSummary} is not null), '{}')`,
    })
    .from(preferences)
    .leftJoin(
      notificationSummaryKinds,
      and(
        eq(notificationSummaryKinds.teamId, preferences.teamId),
        eq(notificationSummaryKinds.userId, preferences.userId),
        eq(notificationSummaryKinds.kind, preferences.kind)
      )
    )
    .where(and(eq(preferences.userId, userId), teamId === undefined ? undefined : eq(preferences.teamId, teamId)))
    .groupBy(preferences.teamId, preferences.userId, preferences.kind);
}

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
  const rows = await listTeamChoices(userId, teamId);
  const permissionIds = new Set(await listOwnerTeamPermissionIds(userId, teamId));
  const permitted = listNotificationKinds().filter((kind) => !kind.permission || permissionIds.has(kind.permission));
  const isAvailable = await Promise.all(permitted.map((kind) => isTeamKind(kind, teamId)));
  return groupPreferences(permitted.filter((_, index) => isAvailable[index]), rows, t);
}

/** The teams where a member gets at least one of the kinds they can choose there. */
export async function listTeamsWithNotificationsOn(userId: string) {
  const rows = await listTeamChoices(userId);
  const registered = listNotificationChannels().map((channel) => channel.channel);
  const teams = Map.groupBy(
    rows.filter(
      (row) =>
        row.channels.some((channel) => registered.includes(channel)) ||
        (row.summaryIds.length > 0 && getNotificationKind(row.kind)?.supportsSummary)
    ),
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

type NotificationPreference = {
  kind: string;
  label: string;
  description: string | null;
  channels: string[];
  supportsSummary: boolean;
  summaryIds: string[];
  isDefault: boolean;
};

function groupPreferences(
  kinds: NotificationKind[],
  choices: Array<{ kind: string; channels: string[]; summaryIds?: string[] }>,
  t: TranslationFunction
) {
  const chosen = new Map(choices.map((choice) => [choice.kind, choice]));
  const channels = listNotificationChannels().map((channel) => ({ channel: channel.channel, label: t(channel.ui.label) }));
  const registered = channels.map((channel) => channel.channel);

  const groups = new Map<string, NotificationPreference[]>();
  for (const kind of kinds) {
    const choice = chosen.get(kind.kind);
    const supportsSummary = kind.supportsSummary ?? false;
    const group = groups.get(kind.ui.group) ?? [];
    group.push({
      kind: kind.kind,
      label: t(kind.ui.label),
      description: kind.ui.description ? t(kind.ui.description) : null,
      channels: chooseChannels(choice?.channels, kind.defaultChannels, registered),
      supportsSummary,
      summaryIds: supportsSummary ? (choice?.summaryIds ?? []) : [],
      isDefault: !choice,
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
 * Sets how a member gets one per-team kind, in this team only: the channels that
 * tell them right away, and which of their summaries in the team it is in. With neither, the
 * kind is off. A kind the member lacks the permission for, or that does not apply
 * to the team, counts as unknown, as they do not see it either.
 */
export async function setTeamNotificationPreference(
  userId: string,
  teamId: string,
  kind: string,
  channels: string[],
  summaryIds: string[] = []
) {
  const definition = getNotificationKind(kind);
  if (
    !definition ||
    !(await isTeamKind(definition, teamId)) ||
    (definition.permission && !(await hasPermission(userId, teamId, definition.permission)))
  ) {
    throw new NotificationInputError("Unknown notification kind");
  }
  if (summaryIds.length > 0 && !definition.supportsSummary) {
    throw new NotificationInputError("This notification can't be in a summary");
  }
  const unique = knownChannels(channels);
  const uniqueSummaryIds = [...new Set(summaryIds)];
  await db.transaction(async (tx) => {
    if (uniqueSummaryIds.length > 0) {
      const own = await tx
        .select({ id: notificationSummaries.id })
        .from(notificationSummaries)
        .where(
          and(
            eq(notificationSummaries.teamId, teamId),
            eq(notificationSummaries.userId, userId),
            inArray(notificationSummaries.id, uniqueSummaryIds)
          )
        )
        .for("key share");
      if (own.length < uniqueSummaryIds.length) {
        throw new NotificationInputError("Unknown summary");
      }
    }
    const preference = { teamId, userId, kind };
    await tx
      .insert(notificationTeamPreferences)
      .values({ ...preference, channels: unique })
      .onConflictDoUpdate({
        target: [
          notificationTeamPreferences.teamId,
          notificationTeamPreferences.userId,
          notificationTeamPreferences.kind,
        ],
        set: { channels: unique },
      });
    await tx
      .delete(notificationSummaryKinds)
      .where(
        and(
          eq(notificationSummaryKinds.teamId, teamId),
          eq(notificationSummaryKinds.userId, userId),
          eq(notificationSummaryKinds.kind, kind),
          notInArray(notificationSummaryKinds.summaryId, uniqueSummaryIds)
        )
      );
    if (uniqueSummaryIds.length > 0) {
      await tx
        .insert(notificationSummaryKinds)
        .values(uniqueSummaryIds.map((summaryId) => ({ ...preference, summaryId })))
        .onConflictDoNothing();
    }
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
