import { emailChannel } from "./email-channel";
import type { NotificationChannel, NotificationKind, NotificationPreferenceScope } from "./types";

const kinds = new Map<string, NotificationKind>();
// Core ships the email channel.
const channels = new Map<string, NotificationChannel>([[emailChannel.channel, emailChannel]]);

export function registerNotificationKind<TData>(definition: NotificationKind<TData>) {
  if (kinds.has(definition.kind)) {
    throw new Error(`Notification kind already registered: ${definition.kind}`);
  }
  if (definition.actions?.length && !definition.onAction) {
    throw new Error(`Notification kind ${definition.kind} has actions but no onAction`);
  }
  if (definition.actions?.length && definition.renderGroup) {
    throw new Error(`Notification kind ${definition.kind} has actions, so its messages can't be grouped`);
  }
  // The account settings show a kind without a team to check the permission in.
  if (definition.permission && preferenceScopeOf(definition) !== "team") {
    throw new Error(`Notification kind ${definition.kind} needs a permission, so its preferenceScope must be team`);
  }
  if (definition.appliesTo && preferenceScopeOf(definition) !== "team") {
    throw new Error(`Notification kind ${definition.kind} depends on the team, so its preferenceScope must be team`);
  }
  // The summaries are chosen on the page with the choices per team.
  if (definition.supportsSummary && preferenceScopeOf(definition) !== "team") {
    throw new Error(`Notification kind ${definition.kind} supports summaries, so its preferenceScope must be team`);
  }
  kinds.set(definition.kind, definition);
}

export function registerNotificationChannel(definition: NotificationChannel) {
  if (channels.has(definition.channel)) {
    throw new Error(`Notification channel already registered: ${definition.channel}`);
  }
  channels.set(definition.channel, definition);
}

export function preferenceScopeOf(kind: NotificationKind): NotificationPreferenceScope {
  return kind.preferenceScope ?? "account";
}

/** Whether members of the team can choose and get the kind there, apart from their permissions. */
export async function isTeamKind(kind: NotificationKind, teamId: string) {
  return preferenceScopeOf(kind) === "team" && (!kind.appliesTo || (await kind.appliesTo(teamId)));
}

export function getNotificationKind(kind: string) {
  return kinds.get(kind);
}

export function listNotificationKinds() {
  return [...kinds.values()];
}

export function getNotificationChannel(channel: string) {
  return channels.get(channel);
}

export function listNotificationChannels() {
  return [...channels.values()];
}

/** For tests: forget the registered kinds. The channels stay. */
export function clearNotificationKinds() {
  kinds.clear();
}
