import { consumeAuthChallenge, findAuthChallenge } from "@core/data/auth-challenges";
import { verifyPasskey } from "@core/data/passkeys";
import { hasChosenLogin, redeemSecondFactorCode } from "@core/data/two-factor";
import { isUserPassword } from "@core/data/users";
import { audit } from "@core/lib/audit";
import type { AuthenticatedUserContext } from "@core/lib/auth-middleware";
import { authenticationCredentialSchema } from "@core/lib/passkeys";
import { SessionEndedError } from "@core/lib/session";
import type { TranslationContext } from "@core/lib/translation-middleware";
import type { TranslationFunction } from "@core/lib/translations";
import { limitVerificationAttempts } from "@core/lib/verification-attempts";
import { actionFailure } from "@recommand/lib/utils";
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import "zod-openapi/extend";

/** For a change after which the user needs a passkey to log in, so it's sure that they have one that works. */
export const passkeyConfirmationSchema = z
  .object({
    passkey: z
      .object({ challenge: z.string().min(1).max(128), credential: authenticationCredentialSchema })
      .openapi({ ref: "AccountPasskeyAnswer" }),
  })
  .strict()
  .openapi({ ref: "AccountPasskeyConfirmation" });

/**
 * The user's password, a code of an authenticator app or a recovery code, or one of their passkeys. Every
 * change to how the user logs in needs it, so a session someone else got hold of can't be turned into
 * lasting access.
 */
export const confirmationSchema = z
  .union([
    z.object({ password: z.string().min(1).max(1_024) }).strict().openapi({ ref: "AccountPasswordConfirmation" }),
    z.object({ code: z.string().min(1).max(64) }).strict().openapi({ ref: "AccountCodeConfirmation" }),
    passkeyConfirmationSchema,
  ])
  .openapi({ description: "The user's password, a two-factor code or a passkey, to confirm that it's them.", ref: "AccountConfirmation" });

/** For the changes a new account starts with: until the user has chosen how to log in, there's nothing to confirm with. */
export const firstLoginConfirmationSchema = confirmationSchema.nullable().openapi({
  description: "Null only for a user who has no password and no second factor yet, right after confirming their email address.",
});

type Confirmation = z.infer<typeof confirmationSchema>;

const confirmWithPasskey = async (userId: string, { challenge, credential }: Extract<Confirmation, { passkey: unknown }>["passkey"]) =>
  !!(await findAuthChallenge(challenge, "confirmation", userId)) &&
  !!(await verifyPasskey(credential, challenge, userId)) &&
  consumeAuthChallenge(challenge, "confirmation");

const isConfirmed = async (userId: string, confirmation: Confirmation | null): Promise<boolean> => {
  if (confirmation === null) {
    return !(await hasChosenLogin(userId));
  }

  if ("passkey" in confirmation) {
    return confirmWithPasskey(userId, confirmation.passkey);
  }

  return "code" in confirmation
    ? (await redeemSecondFactorCode(userId, confirmation.code)) !== null
    : isUserPassword(userId, confirmation.password);
};

const describeRefusal = (confirmation: Confirmation | null, t: TranslationFunction) => {
  if (confirmation === null) {
    return t`Confirm that it's you first`;
  }

  if ("passkey" in confirmation) {
    return t`This passkey could not be verified. Try again.`;
  }

  return "code" in confirmation ? t`This code is wrong or was already used` : t`This password is incorrect`;
};

/** Lets the request pass once its `confirmation` is right. Runs after the body is validated. */
export const requireConfirmation = createMiddleware<AuthenticatedUserContext & TranslationContext>(async (c, next) => {
  const t = c.get("t");
  const userId = c.get("user").id;
  const { confirmation } = (c.req.valid as (target: "json") => { confirmation: Confirmation | null })("json");
  // A passkey can't be guessed, so only passwords and codes count
  if (confirmation && !("passkey" in confirmation)) {
    const refusal = await limitVerificationAttempts(c, userId, t);
    if (refusal) {
      return refusal;
    }
  }

  if (!(await isConfirmed(userId, confirmation))) {
    await audit(c, {
      action: "authenticate",
      objectId: userId,
      objectType: "core.user",
      outcome: "denied",
      reasonCode: "invalid_confirmation",
      subsystem: "core.account",
    });

    return c.json(actionFailure(describeRefusal(confirmation, t)), 400);
  }

  await next();
});

/** Answers a change to how the user logs in that failed: like any request of a session that ended, when it did in the meantime. */
export const loginChangeFailure = <E extends TranslationContext>(c: Context<E>, error: unknown) => {
  const t = c.get("t");
  if (error instanceof SessionEndedError) {
    return c.json(actionFailure(t`Unauthorized`), 401);
  }

  console.error(error);

  return c.json(actionFailure(t`Internal server error`), 500);
};
