import type { Rule } from "./rules/types";

export const CORE_BACKEND_EVENTS = Object.freeze({
    TEAM_CREATED: "team.created",
    TEAM_BEFORE_DELETE: "team.before_delete",
    TEAM_DELETED: "team.deleted",
    TEAM_MEMBER_ADDED: "team.member.added",
    TEAM_MEMBER_REMOVED: "team.member.removed",
    PERMISSION_GRANTED: "permission.granted",
    PERMISSION_REVOKED: "permission.revoked",
    TEAM_ROLE_CREATED: "team.role.created",
    TEAM_ROLE_UPDATED: "team.role.updated",
    TEAM_ROLE_DELETED: "team.role.deleted",
    TEAM_MEMBER_ROLES_CHANGED: "team.member.roles_changed",
    RULE_ACTION_GIVEN_UP: "rule.action.given_up",
});

/**
 * The context of `TEAM_BEFORE_DELETE` and `TEAM_DELETED`. `deletedBy` is the
 * user who deleted the team, or null when no user did.
 */
export type TeamDeletionEvent = {
    teamId: string;
    deletedBy: string | null;
};

/** The context of `RULE_ACTION_GIVEN_UP`: a delivery of a rule action failed and is not retried. */
export type RuleActionGivenUpEvent = {
    teamId: string;
    rule: Pick<Rule, "actions" | "enabled" | "id" | "name">;
    actionIndex: number;
    /** What the last attempt ran into. */
    error: string | null;
    /** The status a webhook's endpoint answered the last attempt with, or null when there was no answer. */
    responseStatus: number | null;
    /**
     * The last delivery of the action that succeeded before this one, if any. It
     * is the same for all failures until the action works again.
     */
    lastSucceededId: string | null;
};

export type BackendEventListener<T> = (event: string, context: T) => void | Promise<void>;

const backendEventListeners: Record<string, BackendEventListener<any>[]> = {};

export function addBackendEventListener<T>(event: string, listener: BackendEventListener<T>) {
    if (!backendEventListeners[event]) {
        backendEventListeners[event] = [];
    }
    backendEventListeners[event].push(listener);
}

export function removeBackendEventListener<T>(event: string, listener: BackendEventListener<T>) {
    if (backendEventListeners[event]) {
        backendEventListeners[event] = backendEventListeners[event].filter(l => l !== listener);
    }
}

export async function emitBackendEvent<T>(event: string, context: T): Promise<void> {
    if (backendEventListeners[event]) {
        for (const listener of backendEventListeners[event]) {
            await listener(event, context);
        }
    }
}
