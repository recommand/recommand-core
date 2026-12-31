import { InvalidPermissionScopeError, NotAuthorizedError, PermissionNotRegisteredError } from "@core/data/permissions";
import { IndividualOnlyPermissionError, RoleInUseError, RoleNameTakenError, RoleNotFoundError } from "@core/data/roles";
import { audit } from "@core/lib/audit";
import type { Context } from "@recommand/lib/api";
import { actionFailure } from "@recommand/lib/utils";

type Failure = {
  body: ReturnType<typeof actionFailure> & { code?: string; memberIds?: string[] };
  reasonCode: string;
  status: 400 | 403 | 404 | 409;
};

const describeFailure = (error: unknown, t: (strings: TemplateStringsArray, ...values: unknown[]) => string): Failure | null => {
  if (error instanceof RoleNotFoundError) {
    return { body: actionFailure(t`Role not found`), reasonCode: "role_not_found", status: 404 };
  }
  if (error instanceof RoleNameTakenError) {
    return { body: { ...actionFailure(t`This team already has a role with that name.`), code: "role_name_taken" as const }, reasonCode: "role_name_taken", status: 409 };
  }
  if (error instanceof RoleInUseError) {
    return {
      body: { ...actionFailure(t`Members still hold this role. Take it from them first.`), code: "role_in_use" as const, memberIds: error.memberIds },
      reasonCode: "role_in_use",
      status: 409,
    };
  }
  if (error instanceof IndividualOnlyPermissionError) {
    return {
      body: { ...actionFailure(t`This permission is given to one member at a time and can't be part of a role.`), code: "individual_only_permission" as const },
      reasonCode: "individual_only_permission",
      status: 400,
    };
  }
  if (error instanceof PermissionNotRegisteredError || error instanceof InvalidPermissionScopeError) {
    return { body: actionFailure(error.message), reasonCode: "invalid_permission", status: 400 };
  }
  if (error instanceof NotAuthorizedError) {
    return { body: { ...actionFailure(error.message), code: "insufficient_permission" as const }, reasonCode: "not_authorized", status: 403 };
  }

  return null;
};

/** Answers a change that failed, and writes a refused one to the audit log. */
export const fail = async (
  c: Context,
  error: unknown,
  event: { action: string; objectId?: string; objectType: string; metadata?: Record<string, string> },
) => {
  const t = c.get("t");
  const failure = describeFailure(error, t);
  if (!failure) {
    console.error(error);

    return c.json(actionFailure(t`Internal server error`), 500);
  }
  if (failure.status !== 404) {
    await audit(c, { ...event, outcome: "denied", reasonCode: failure.reasonCode, subsystem: "core.roles" });
  }

  return c.json(failure.body, failure.status);
};
