import { describeRoute } from "hono-openapi";
import { zodValidator } from "@recommand/lib/zod-validator";
import { z } from "zod";
import { actionFailure, actionSuccess } from "@recommand/lib/utils";
import { Server } from "@recommand/lib/api";
import { db } from "@recommand/db";
import { hasTwoFactor, removePassword, startLoginChange } from "@core/data/two-factor";
import { users } from "@core/db/schema";
import { and, eq, isNull } from "drizzle-orm";
import bcrypt from "bcrypt";
import { requireAuth } from "@core/lib/auth-middleware";
import { withTranslation } from "@core/lib/translation-middleware";
import { toSupportedLanguage } from "@core/lib/translations-server";
import {
  getCurrentSession,
  listUserSessions,
  refreshSession,
  revokeUserSession,
  revokeUserSessions,
} from "@core/lib/session";
import { firstLoginConfirmationSchema, loginChangeFailure, passkeyConfirmationSchema, requireConfirmation } from "@core/lib/account-confirmation";
import { describeErrorResponse, describeSuccessResponse, describeValidationErrorResponse } from "@core/lib/api-docs";
import { audit } from "@core/lib/audit";
import { sendTwoFactorChangedEmail } from "@core/lib/two-factor-email";
import { limitVerificationAttempts } from "@core/lib/verification-attempts";

const server = new Server();

const newPasswordSchema = z.string().min(8, { message: "Password must be at least 8 characters" });

const _updateProfile = server.put(
  "/account/profile",
  requireAuth(),
  withTranslation(),
  zodValidator(
    "json",
    z.object({
      language: z.string().min(1).max(10),
    })
  ),
  async (c) => {
    const t = c.get("t");
    try {
      const userId = c.get("user")?.id;
      if (!userId) {
        return c.json(actionFailure(t`Unauthorized`), 401);
      }

      // Normalizes as well as validates, so "nl-BE" is stored as "nl".
      const language = await toSupportedLanguage(c.req.valid("json").language);
      if (!language) {
        return c.json(actionFailure(t`Unsupported language`), 400);
      }

      await db
        .update(users)
        .set({ language })
        .where(eq(users.id, userId));
      await audit(c, {
        action: "update",
        subsystem: "core.account",
        objectType: "core.user",
        objectId: userId,
        after: { language },
        metadata: { changedFields: ["language"] },
      });

      // Refresh session with updated language
      const user = await db
        .select({ id: users.id, isAdmin: users.isAdmin, language: users.language })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);

      // Refresh only an existing browser session; API credentials keep their scope.
      if (user[0] && c.get("authenticationMethod") === "cookie") {
        await refreshSession(c, user[0]);
      }

      return c.json(actionSuccess());
    } catch (e) {
      console.error(e);
      return c.json(actionFailure(t`Internal server error`), 500);
    }
  }
);

const _changePassword = server.put(
  "/account/password",
  requireAuth({ browserSessionOnly: true }),
  withTranslation(),
  zodValidator(
    "json",
    z.object({
      currentPassword: z.string(),
      newPassword: newPasswordSchema,
    })
  ),
  async (c) => {
    const t = c.get("t");
    try {
      const userId = c.get("user")?.id;
      if (!userId) {
        return c.json(actionFailure(t`Unauthorized`), 401);
      }

      const { currentPassword, newPassword } = c.req.valid("json");

      // The password also confirms changes to the second factors, so guesses here count towards the same limit
      const refusal = await limitVerificationAttempts(c, userId, t);
      if (refusal) {
        return refusal as never;
      }

      const user = await db
        .select({ passwordHash: users.passwordHash })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);

      if (!user[0]) {
        return c.json(actionFailure(t`User not found`), 404);
      }

      if (!user[0].passwordHash) {
        return c.json(actionFailure(t`Your account has no password`), 400);
      }

      const passwordMatch = await bcrypt.compare(currentPassword, user[0].passwordHash);
      if (!passwordMatch) {
        await audit(c, {
          action: "update",
          subsystem: "core.account",
          outcome: "denied",
          objectType: "core.user",
          objectId: userId,
          reasonCode: "invalid_current_password",
          metadata: { changedFields: ["passwordHash"] },
        });
        return c.json(actionFailure(t`Current password is incorrect`), 400);
      }

      const passwordHash = await bcrypt.hash(newPassword, 10);
      await db.transaction(async (tx) => {
        await startLoginChange(userId, getCurrentSession(c)?.id ?? null, tx);
        await tx
          .update(users)
          .set({ passwordHash })
          .where(eq(users.id, userId));
        // Sessions signed in with the old password end, except the one changing it
        await revokeUserSessions(userId, { except: getCurrentSession(c)?.id, executor: tx });
      });
      await audit(c, {
        action: "update",
        subsystem: "core.account",
        objectType: "core.user",
        objectId: userId,
        metadata: { changedFields: ["passwordHash"] },
      });
      await sendTwoFactorChangedEmail(userId, "password_changed");

      return c.json(actionSuccess());
    } catch (e) {
      return loginChangeFailure(c, e);
    }
  }
);

const _setPassword = server.post(
  "/account/password",
  requireAuth({ allowBeforeLoginChoice: true, browserSessionOnly: true }),
  describeRoute({
    description:
      "Set a password for a user who has none, such as someone who logs in with a passkey. Signs out their other sessions. A new account without a passkey has nothing to confirm this with yet.",
    hide: true,
    operationId: "setAccountPassword",
    responses: {
      ...describeSuccessResponse("The password was set"),
      ...describeValidationErrorResponse("The code or passkey is wrong, or the request is invalid"),
      ...describeErrorResponse(401, "The user isn't signed in"),
      ...describeErrorResponse(403, "Only a signed-in browser session can set a password"),
      ...describeErrorResponse(409, "The user already has a password"),
      ...describeErrorResponse(429, "Too many attempts for this user"),
    },
    summary: "Set a Password",
    tags: ["Account"],
  }),
  withTranslation(),
  zodValidator("json", z.object({ confirmation: firstLoginConfirmationSchema, newPassword: newPasswordSchema })),
  requireConfirmation,
  async (c) => {
    const t = c.get("t");
    try {
      const userId = c.get("user").id;
      const passwordHash = await bcrypt.hash(c.req.valid("json").newPassword, 10);
      const { couldLogIn, isSet } = await db.transaction(async (tx) => {
        await startLoginChange(userId, getCurrentSession(c)?.id ?? null, tx);
        const updated = await tx
          .update(users)
          .set({ passwordHash })
          .where(and(eq(users.id, userId), isNull(users.passwordHash)))
          .returning({ id: users.id });
        if (updated.length > 0) {
          await revokeUserSessions(userId, { except: getCurrentSession(c)?.id, executor: tx });
        }

        return { couldLogIn: await hasTwoFactor(userId, tx), isSet: updated.length > 0 };
      });
      if (!isSet) {
        return c.json(actionFailure(t`You already have a password. Change it instead.`), 409);
      }

      await audit(c, {
        action: "update",
        subsystem: "core.account",
        objectType: "core.user",
        objectId: userId,
        metadata: { changedFields: ["passwordHash"], reason: "password_set" },
      });
      // A new account choosing how to log in had no way in before, so there's nobody to warn yet
      if (couldLogIn) {
        await sendTwoFactorChangedEmail(userId, "password_set");
      }

      return c.json(actionSuccess());
    } catch (e) {
      return loginChangeFailure(c, e);
    }
  }
);

// A `POST`, since a body on a `DELETE` has no defined meaning and may be dropped on the way
const _removePassword = server.post(
  "/account/password/remove",
  requireAuth({ browserSessionOnly: true }),
  describeRoute({
    description: "Remove the password of a user who has a passkey, which they log in with from then on. Signs out their other sessions.",
    hide: true,
    operationId: "removeAccountPassword",
    responses: {
      ...describeSuccessResponse("The password was removed"),
      ...describeValidationErrorResponse("The passkey could not be verified, or the request is invalid"),
      ...describeErrorResponse(401, "The user isn't signed in"),
      ...describeErrorResponse(403, "Only a signed-in browser session can remove the password"),
      ...describeErrorResponse(409, "The user has no password, or no passkey to log in with instead"),
    },
    summary: "Remove the Password",
    tags: ["Account"],
  }),
  withTranslation(),
  zodValidator("json", z.object({ confirmation: passkeyConfirmationSchema })),
  requireConfirmation,
  async (c) => {
    const t = c.get("t");
    try {
      const userId = c.get("user").id;
      const outcome = await removePassword(userId, getCurrentSession(c)?.id ?? null);
      if (outcome !== "removed") {
        return c.json(actionFailure(outcome === "no_password" ? t`Your account has no password` : t`Add a passkey first`), 409);
      }

      await audit(c, {
        action: "update",
        subsystem: "core.account",
        objectType: "core.user",
        objectId: userId,
        metadata: { changedFields: ["passwordHash"], reason: "password_removed" },
      });
      await sendTwoFactorChangedEmail(userId, "password_removed");

      return c.json(actionSuccess());
    } catch (e) {
      return loginChangeFailure(c, e);
    }
  }
);

const sessionSchema = z
  .object({
    createdAt: z.string().datetime().openapi({ description: "When the session signed in." }),
    expiresAt: z.string().datetime(),
    id: z.string(),
    isCurrent: z.boolean().openapi({ description: "Whether this is the session making the request." }),
    lastSeenAt: z.string().datetime().nullable().openapi({ description: "When the session was last used, updated at most every ten minutes." }),
    userAgent: z.string().nullable().openapi({ description: "The User-Agent the session signed in with." }),
  })
  .openapi({ ref: "AccountSession" });

const _getSessions = server.get(
  "/account/sessions",
  requireAuth({ browserSessionOnly: true }),
  describeRoute({
    description: "List the user's active sessions, most recently used first.",
    hide: true,
    operationId: "listAccountSessions",
    responses: {
      ...describeSuccessResponse("The active sessions", z.object({ sessions: z.array(sessionSchema) })),
      ...describeErrorResponse(401, "The user isn't signed in"),
      ...describeErrorResponse(403, "Only a signed-in browser session can list the sessions"),
      ...describeErrorResponse(500, "Failed to list the sessions"),
    },
    summary: "List Sessions",
    tags: ["Account"],
  }),
  withTranslation(),
  async (c) => {
    const t = c.get("t");
    try {
      const userId = c.get("user")?.id;
      if (!userId) {
        return c.json(actionFailure(t`Unauthorized`), 401);
      }

      const currentSessionId = getCurrentSession(c)?.id;
      const sessions = await listUserSessions(userId);

      return c.json(actionSuccess({
        sessions: sessions.map((session) => ({ ...session, isCurrent: session.id === currentSessionId })),
      }));
    } catch (e) {
      console.error(e);

      return c.json(actionFailure(t`Internal server error`), 500);
    }
  }
);

const _revokeSession = server.delete(
  "/account/sessions/:sessionId",
  requireAuth({ browserSessionOnly: true }),
  describeRoute({
    description: "Sign out one of the user's sessions.",
    hide: true,
    operationId: "revokeAccountSession",
    responses: {
      ...describeSuccessResponse("The session was signed out"),
      ...describeErrorResponse(401, "The user isn't signed in"),
      ...describeErrorResponse(403, "Only a signed-in browser session can sign out a session"),
      ...describeErrorResponse(404, "The user has no such active session"),
      ...describeErrorResponse(500, "Failed to sign out the session"),
    },
    summary: "Sign Out a Session",
    tags: ["Account"],
  }),
  withTranslation(),
  async (c) => {
    const t = c.get("t");
    try {
      const userId = c.get("user")?.id;
      if (!userId) {
        return c.json(actionFailure(t`Unauthorized`), 401);
      }

      const sessionId = c.req.param("sessionId");
      if (!(await revokeUserSession(userId, sessionId))) {
        return c.json(actionFailure(t`Session not found`), 404);
      }

      await audit(c, {
        action: "revoke_access",
        objectId: sessionId,
        objectType: "core.session",
        subsystem: "core.account",
      });

      return c.json(actionSuccess());
    } catch (e) {
      console.error(e);

      return c.json(actionFailure(t`Internal server error`), 500);
    }
  }
);

const _revokeOtherSessions = server.delete(
  "/account/sessions",
  requireAuth({ browserSessionOnly: true }),
  describeRoute({
    description: "Sign out every session of the user except the one making the request.",
    hide: true,
    operationId: "revokeOtherAccountSessions",
    responses: {
      ...describeSuccessResponse("The other sessions were signed out"),
      ...describeErrorResponse(401, "The user isn't signed in"),
      ...describeErrorResponse(403, "Only a signed-in browser session can sign out sessions"),
      ...describeErrorResponse(500, "Failed to sign out the other sessions"),
    },
    summary: "Sign Out Other Sessions",
    tags: ["Account"],
  }),
  withTranslation(),
  async (c) => {
    const t = c.get("t");
    try {
      const userId = c.get("user")?.id;
      if (!userId) {
        return c.json(actionFailure(t`Unauthorized`), 401);
      }

      await revokeUserSessions(userId, { except: getCurrentSession(c)?.id });
      await audit(c, {
        action: "revoke_access",
        metadata: { scope: "other_sessions" },
        objectType: "core.session",
        subsystem: "core.account",
      });

      return c.json(actionSuccess());
    } catch (e) {
      console.error(e);

      return c.json(actionFailure(t`Internal server error`), 500);
    }
  }
);

export type Account =
  | typeof _updateProfile
  | typeof _changePassword
  | typeof _setPassword
  | typeof _removePassword
  | typeof _getSessions
  | typeof _revokeSession
  | typeof _revokeOtherSessions;

export default server;
