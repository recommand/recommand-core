import { AUTH_CHALLENGE_LIFETIMES, consumeAuthChallenge, createAuthChallenge, findAuthChallenge } from "@core/data/auth-challenges";
import { verifyPasskey } from "@core/data/passkeys";
import { countRecoveryCodesLeft } from "@core/data/recovery-codes";
import { redeemSecondFactorCode } from "@core/data/two-factor";
import { users } from "@core/db/schema";
import { describeErrorResponse, describeSuccessResponse } from "@core/lib/api-docs";
import { audit } from "@core/lib/audit";
import { getClientNetwork } from "@core/lib/client-ip";
import { authenticationCredentialSchema, createAuthenticationOptions, passkeyRequestOptionsSchema } from "@core/lib/passkeys";
import { rateLimit, withRateLimitHeaders } from "@core/lib/rate-limit";
import { createSession, type SessionAuthMethod } from "@core/lib/session";
import { withTranslation } from "@core/lib/translation-middleware";
import { limitVerificationAttempts } from "@core/lib/verification-attempts";
import { db } from "@recommand/db";
import { Server } from "@recommand/lib/api";
import { actionFailure, actionSuccess } from "@recommand/lib/utils";
import { zodValidator } from "@recommand/lib/zod-validator";
import { eq } from "drizzle-orm";
import type { Context } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";

// Finishing a sign-in with a second factor, and signing in with only a passkey. Signing in with a
// password starts at `/auth/login`.

const server = new Server();

const challengeSchema = z.string().min(1).max(128);

const challengeExpiredBody = z
  .object({
    code: z.literal("challenge_expired").optional().openapi({ description: "The sign-in took too long or was already finished, so it has to start again." }),
  })
  .openapi({ ref: "LoginChallengeErrorResponse" });
const challengeExpired = (message: string) => ({ ...actionFailure(message), code: "challenge_expired" as const });

const signIn = async (c: Context, userId: string, authMethod: SessionAuthMethod): Promise<void> => {
  const [user] = await db
    .select({ id: users.id, isAdmin: users.isAdmin, language: users.language })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  await createSession(c, user!, authMethod);
  await audit(c, {
    action: "authenticate",
    actorUserId: userId,
    metadata: { authMethod },
    objectId: userId,
    objectType: "core.user",
    subsystem: "core.auth",
  });
};

// Without an actor, since whoever tried didn't prove to be the user
const auditRefusal = (c: Context, reasonCode: "invalid_passkey" | "invalid_second_factor", userId: string | null) =>
  audit(c, {
    action: "authenticate",
    objectId: userId,
    objectType: "core.user",
    outcome: "denied",
    reasonCode,
    subsystem: "core.auth",
  });

const _loginWithCode = server.post(
  "/auth/login/two-factor",
  describeRoute({
    description: "Finish signing in with a code of an authenticator app, or with a recovery code.",
    hide: true,
    operationId: "loginWithTwoFactorCode",
    responses: {
      ...describeSuccessResponse("The user is signed in", z.object({
        recoveryCodesLeft: z.number().int().nullable().openapi({ description: "How many recovery codes are left, when one was used." }),
      })),
      ...describeErrorResponse(401, "The code is wrong or was used before, or the sign-in expired", challengeExpiredBody),
      ...describeErrorResponse(429, "Too many attempts for this user"),
    },
    security: [],
    summary: "Log In with a Two-Factor Code",
    tags: ["Account"],
  }),
  withTranslation(),
  zodValidator("json", z.object({ challenge: challengeSchema, code: z.string().min(1).max(64) })),
  async (c) => {
    const t = c.get("t");
    try {
      const { challenge, code } = c.req.valid("json");
      const userId = (await findAuthChallenge(challenge, "login"))?.userId;
      if (!userId) {
        return c.json(challengeExpired(t`This took too long. Log in again.`), 401);
      }

      const refusal = await limitVerificationAttempts(c, userId, t);
      if (refusal) {
        return refusal as never;
      }

      const method = await redeemSecondFactorCode(userId, code);
      if (!method) {
        await auditRefusal(c, "invalid_second_factor", userId);

        return c.json(actionFailure(t`This code is wrong or was already used`), 401);
      }

      if (!(await consumeAuthChallenge(challenge, "login"))) {
        return c.json(challengeExpired(t`This took too long. Log in again.`), 401);
      }

      await signIn(c, userId, `password_${method}`);

      return c.json(actionSuccess({ recoveryCodesLeft: method === "recovery_code" ? await countRecoveryCodesLeft(userId) : null }));
    } catch (e) {
      console.error(e);

      return c.json(actionFailure(t`Internal server error`), 500);
    }
  }
);

const _loginWithSecondFactorPasskey = server.post(
  "/auth/login/two-factor/passkey",
  describeRoute({
    description: "Finish signing in with one of the user's passkeys as the second factor.",
    hide: true,
    operationId: "loginWithTwoFactorPasskey",
    responses: {
      ...describeSuccessResponse("The user is signed in"),
      ...describeErrorResponse(401, "The passkey isn't one of the user's, or the sign-in expired", challengeExpiredBody),
    },
    security: [],
    summary: "Log In with a Passkey as Second Factor",
    tags: ["Account"],
  }),
  withTranslation(),
  zodValidator("json", z.object({ challenge: challengeSchema, credential: authenticationCredentialSchema })),
  async (c) => {
    const t = c.get("t");
    try {
      const { challenge, credential } = c.req.valid("json");
      const userId = (await findAuthChallenge(challenge, "login"))?.userId;
      if (!userId) {
        return c.json(challengeExpired(t`This took too long. Log in again.`), 401);
      }

      if (!(await verifyPasskey(credential, challenge, userId))) {
        await auditRefusal(c, "invalid_second_factor", userId);

        return c.json(actionFailure(t`This passkey could not be verified`), 401);
      }

      if (!(await consumeAuthChallenge(challenge, "login"))) {
        return c.json(challengeExpired(t`This took too long. Log in again.`), 401);
      }

      await signIn(c, userId, "password_passkey");

      return c.json(actionSuccess());
    } catch (e) {
      console.error(e);

      return c.json(actionFailure(t`Internal server error`), 500);
    }
  }
);

// Anyone can ask for a challenge, and each one is stored
const passkeyLoginLimits = [{ key: getClientNetwork, limit: 120, name: "auth.passkey.ip", windowMs: 10 * 60 * 1_000 }];
const limitPasskeyLogins = () => rateLimit(passkeyLoginLimits, (c) => actionFailure(c.get("t")`Too many attempts. Try again later.`));

const _getPasskeyLoginOptions = server.post(
  "/auth/passkey/options",
  describeRoute({
    description: "Start signing in with a passkey. The options hold the challenge the passkey has to sign, and don't say which passkeys exist.",
    hide: true,
    operationId: "getPasskeyLoginOptions",
    responses: withRateLimitHeaders(passkeyLoginLimits, {
      ...describeSuccessResponse("The options for `navigator.credentials.get()`", z.object({ options: passkeyRequestOptionsSchema })),
      ...describeErrorResponse(429, "Too many requests from this address"),
    }),
    security: [],
    summary: "Get Passkey Login Options",
    tags: ["Account"],
  }),
  withTranslation(),
  limitPasskeyLogins(),
  async (c) => {
    const t = c.get("t");
    try {
      const challenge = await createAuthChallenge({ type: "passkey_login" });

      return c.json(actionSuccess({ options: await createAuthenticationOptions({ challenge, timeout: AUTH_CHALLENGE_LIFETIMES.passkey_login }) }));
    } catch (e) {
      console.error(e);

      return c.json(actionFailure(t`Internal server error`), 500);
    }
  }
);

const _loginWithPasskey = server.post(
  "/auth/passkey",
  describeRoute({
    description: "Sign in with a passkey. The authenticator checks who the user is, so no other factor is asked for.",
    hide: true,
    operationId: "loginWithPasskey",
    responses: withRateLimitHeaders(passkeyLoginLimits, {
      ...describeSuccessResponse("The user is signed in"),
      ...describeErrorResponse(401, "The passkey isn't known here, or the sign-in expired", challengeExpiredBody),
      ...describeErrorResponse(429, "Too many requests from this address"),
    }),
    security: [],
    summary: "Log In with a Passkey",
    tags: ["Account"],
  }),
  withTranslation(),
  limitPasskeyLogins(),
  zodValidator("json", z.object({ challenge: challengeSchema, credential: authenticationCredentialSchema })),
  async (c) => {
    const t = c.get("t");
    try {
      const { challenge, credential } = c.req.valid("json");
      if (!(await findAuthChallenge(challenge, "passkey_login"))) {
        return c.json(challengeExpired(t`This took too long. Try again.`), 401);
      }

      const userId = await verifyPasskey(credential, challenge);
      if (!userId) {
        await auditRefusal(c, "invalid_passkey", null);

        return c.json(actionFailure(t`This passkey isn't registered here. Log in with your password instead.`), 401);
      }

      if (!(await consumeAuthChallenge(challenge, "passkey_login"))) {
        return c.json(challengeExpired(t`This took too long. Try again.`), 401);
      }

      await signIn(c, userId, "passkey");

      return c.json(actionSuccess());
    } catch (e) {
      console.error(e);

      return c.json(actionFailure(t`Internal server error`), 500);
    }
  }
);

export type Login =
  | typeof _loginWithCode
  | typeof _loginWithSecondFactorPasskey
  | typeof _getPasskeyLoginOptions
  | typeof _loginWithPasskey;

export default server;
