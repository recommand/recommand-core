import { AUTH_CHALLENGE_LIFETIMES, createAuthChallenge, findAuthChallenge } from "@core/data/auth-challenges";
import { listPasskeyCredentials, listPasskeys } from "@core/data/passkeys";
import { countRecoveryCodesLeft } from "@core/data/recovery-codes";
import { encryptTotpSecret, listTotpAuthenticators, readTotpSecret } from "@core/data/totp-authenticators";
import {
  addPasskey,
  addTotpAuthenticator,
  listConfirmationMethods,
  regenerateRecoveryCodes,
  removeSecondFactor,
  type SecondFactorAddition,
} from "@core/data/two-factor";
import { users } from "@core/db/schema";
import { confirmationSchema, firstLoginConfirmationSchema, loginChangeFailure, requireConfirmation } from "@core/lib/account-confirmation";
import { describeErrorResponse, describeSuccessResponse, describeValidationErrorResponse } from "@core/lib/api-docs";
import { audit } from "@core/lib/audit";
import type { AuthenticatedUserContext } from "@core/lib/auth-middleware";
import { requireAuth } from "@core/lib/auth-middleware";
import {
  createAuthenticationOptions,
  createRegistrationOptions,
  passkeyCreationOptionsSchema,
  passkeyRequestOptionsSchema,
  registrationCredentialSchema,
  verifyRegistration,
} from "@core/lib/passkeys";
import { rateLimit, withRateLimitHeaders } from "@core/lib/rate-limit";
import { getCurrentSession } from "@core/lib/session";
import { createTotpSecret, findTotpStep, totpUri } from "@core/lib/totp";
import { withTranslation, type TranslationContext } from "@core/lib/translation-middleware";
import { sendTwoFactorChangedEmail } from "@core/lib/two-factor-email";
import { db } from "@recommand/db";
import { Server } from "@recommand/lib/api";
import { getAppIdentity } from "@recommand/lib/app-identity";
import { actionFailure, actionSuccess } from "@recommand/lib/utils";
import { zodValidator } from "@recommand/lib/zod-validator";
import { eq } from "drizzle-orm";
import type { Context } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";

const server = new Server();

type TwoFactorContext = AuthenticatedUserContext & TranslationContext;

const nameSchema = z.string().trim().min(1).max(100);
const challengeSchema = z.string().min(1).max(128);

const secondFactorSchema = z
  .object({
    createdAt: z.string().datetime(),
    id: z.string(),
    lastUsedAt: z.string().datetime().nullable(),
    name: z.string(),
  })
  .openapi({ ref: "AccountSecondFactor" });

const recoveryCodesSchema = z.array(z.string()).openapi({ description: "The user's recovery codes, which are shown only this once." });

const additionSchema = z.object({
  recoveryCodes: recoveryCodesSchema.nullable().openapi({
    description: "The recovery codes, when this turned two-factor authentication on. They are shown only this once.",
  }),
});

const confirmationErrors = {
  ...describeValidationErrorResponse("The password, code or passkey is wrong, or the request is invalid"),
  ...describeErrorResponse(401, "The user isn't signed in"),
  ...describeErrorResponse(403, "Only a signed-in browser session can change how the user signs in"),
  ...describeErrorResponse(429, "Too many attempts for this user"),
};

// What follows from a second factor that was added: the audit entries, and an email
const recordAddition = async (
  c: Context,
  addition: Extract<SecondFactorAddition, { type: "added" }>,
  type: "passkey" | "totp",
  name: string
) => {
  const userId = c.get("user").id;
  await audit(c, { action: "create", after: { name }, objectId: userId, objectType: `core.${type}`, subsystem: "core.account" });
  if (addition.recoveryCodes) {
    await audit(c, {
      action: "update",
      after: { twoFactorEnabled: true },
      before: { twoFactorEnabled: false },
      objectId: userId,
      objectType: "core.user",
      subsystem: "core.account",
    });
  }

  await (addition.recoveryCodes ? sendTwoFactorChangedEmail(userId, "enabled") : sendTwoFactorChangedEmail(userId, `${type}_added`, name));
};

const _getTwoFactor = server.get(
  "/account/two-factor",
  requireAuth({ browserSessionOnly: true }),
  describeRoute({
    description: "List the user's authenticator apps and passkeys, how many recovery codes they have left, and what they can confirm a change to these with.",
    hide: true,
    operationId: "getAccountTwoFactor",
    responses: {
      ...describeSuccessResponse("The user's second factors", z.object({
        confirmationMethods: z.array(z.enum(["code", "passkey", "password"]).openapi({ ref: "AccountConfirmationMethod" })),
        passkeys: z.array(secondFactorSchema),
        recoveryCodesLeft: z.number().int(),
        totpAuthenticators: z.array(secondFactorSchema),
      })),
      ...describeErrorResponse(401, "The user isn't signed in"),
      ...describeErrorResponse(403, "Only a signed-in browser session can list the second factors"),
    },
    summary: "Get Two-Factor Authentication",
    tags: ["Account"],
  }),
  withTranslation(),
  async (c) => {
    const t = c.get("t");
    try {
      const userId = c.get("user").id;
      const [confirmationMethods, passkeys, recoveryCodesLeft, totpAuthenticators] = await Promise.all([
        listConfirmationMethods(userId),
        listPasskeys(userId),
        countRecoveryCodesLeft(userId),
        listTotpAuthenticators(userId),
      ]);

      return c.json(actionSuccess({ confirmationMethods, passkeys, recoveryCodesLeft, totpAuthenticators }));
    } catch (e) {
      console.error(e);

      return c.json(actionFailure(t`Internal server error`), 500);
    }
  }
);

// Asking for a challenge stores it, so a session can't ask without end
const confirmationOptionsLimits = [
  { key: (c: Context) => c.get("user").id, limit: 60, name: "account.confirmation.passkey", windowMs: 10 * 60 * 1_000 },
];

const _getPasskeyConfirmationOptions = server.post(
  "/account/confirmation/passkey",
  requireAuth({ browserSessionOnly: true }),
  describeRoute({
    description: "Start confirming a change to how the user logs in with one of their passkeys. The answer goes in the `confirmation` of that change.",
    hide: true,
    operationId: "getAccountPasskeyConfirmationOptions",
    responses: withRateLimitHeaders(confirmationOptionsLimits, {
      ...describeSuccessResponse("The options for `navigator.credentials.get()`", z.object({ options: passkeyRequestOptionsSchema })),
      ...describeErrorResponse(401, "The user isn't signed in"),
      ...describeErrorResponse(403, "Only a signed-in browser session can change how the user signs in"),
      ...describeErrorResponse(409, "The user has no passkey"),
      ...describeErrorResponse(429, "Too many requests for this user"),
    }),
    summary: "Get Passkey Confirmation Options",
    tags: ["Account"],
  }),
  withTranslation(),
  rateLimit(confirmationOptionsLimits, (c) => actionFailure(c.get("t")`Too many attempts. Try again later.`)),
  async (c) => {
    const t = c.get("t");
    try {
      const userId = c.get("user").id;
      const allowed = await listPasskeyCredentials(userId);
      // Without any, the browser would offer every passkey it has for this site
      if (allowed.length === 0) {
        return c.json(actionFailure(t`You don't have a passkey`), 409);
      }

      const challenge = await createAuthChallenge({ type: "confirmation", userId });

      return c.json(actionSuccess({ options: await createAuthenticationOptions({ allowed, challenge, timeout: AUTH_CHALLENGE_LIFETIMES.confirmation }) }));
    } catch (e) {
      console.error(e);

      return c.json(actionFailure(t`Internal server error`), 500);
    }
  }
);

const _startTotpSetup = server.post(
  "/account/two-factor/totp/setup",
  requireAuth({ browserSessionOnly: true }),
  describeRoute({
    description: "Start setting up an authenticator app. Nothing changes until a code of the app confirms it.",
    hide: true,
    operationId: "startAccountTotpSetup",
    responses: {
      ...describeSuccessResponse("The secret for the authenticator app", z.object({
        challenge: z.string().openapi({ description: "Identifies this setup when confirming it." }),
        secret: z.string().openapi({ description: "The secret in base32, to type over when scanning isn't possible." }),
        uri: z.string().openapi({ description: "What the QR code holds." }),
      })),
      ...confirmationErrors,
    },
    summary: "Start Authenticator App Setup",
    tags: ["Account"],
  }),
  withTranslation(),
  zodValidator("json", z.object({ confirmation: confirmationSchema })),
  requireConfirmation,
  async (c) => {
    const t = c.get("t");
    try {
      const userId = c.get("user").id;
      const [user] = await db.select({ email: users.email }).from(users).where(eq(users.id, userId)).limit(1);
      const secret = createTotpSecret();
      const challenge = await createAuthChallenge({ totpSecretEncrypted: encryptTotpSecret(userId, secret), type: "totp_setup", userId });
      c.header("Cache-Control", "no-store");

      return c.json(actionSuccess({ challenge, secret, uri: totpUri({ accountName: user!.email, issuer: getAppIdentity().name, secret }) }));
    } catch (e) {
      console.error(e);

      return c.json(actionFailure(t`Internal server error`), 500);
    }
  }
);

const _addTotpAuthenticator = server.post(
  "/account/two-factor/totp",
  requireAuth({ browserSessionOnly: true }),
  describeRoute({
    description: "Confirm an authenticator app with a code it shows. The first second factor also signs out the user's other sessions.",
    hide: true,
    operationId: "addAccountTotpAuthenticator",
    responses: {
      ...describeSuccessResponse("The authenticator app was added", additionSchema),
      ...describeValidationErrorResponse("The code is wrong, the setup expired, or the user has too many authenticator apps"),
      ...describeErrorResponse(401, "The user isn't signed in"),
      ...describeErrorResponse(403, "Only a signed-in browser session can add an authenticator app"),
    },
    summary: "Add an Authenticator App",
    tags: ["Account"],
  }),
  withTranslation(),
  zodValidator("json", z.object({ challenge: challengeSchema, code: z.string().min(1).max(16), name: nameSchema })),
  async (c) => {
    const t = c.get("t");
    try {
      const userId = c.get("user").id;
      const { challenge, code, name } = c.req.valid("json");
      const secretEncrypted = (await findAuthChallenge(challenge, "totp_setup", userId))?.totpSecretEncrypted;
      const secret = secretEncrypted ? readTotpSecret(userId, secretEncrypted) : null;
      if (!secret) {
        return c.json(actionFailure(t`This took too long. Try again.`), 400);
      }

      const lastUsedStep = findTotpStep(secret, code.replace(/\s/g, ""));
      if (lastUsedStep === null) {
        return c.json(actionFailure(t`This code is wrong. Check that the clock of your device is right and try the next code.`), 400);
      }

      // Encrypted again, since the key may have changed since the setup started
      const addition = await addTotpAuthenticator(
        { lastUsedStep, name, secretEncrypted: encryptTotpSecret(userId, secret), userId },
        getCurrentSession(c)?.id ?? null,
        challenge
      );
      if (addition.type === "expired") {
        return c.json(actionFailure(t`This took too long. Try again.`), 400);
      }

      if (addition.type !== "added") {
        return c.json(actionFailure(t`You have the maximum number of authenticator apps. Remove one first.`), 400);
      }

      await recordAddition(c, addition, "totp", name);
      c.header("Cache-Control", "no-store");

      return c.json(actionSuccess({ recoveryCodes: addition.recoveryCodes }));
    } catch (e) {
      return loginChangeFailure(c, e);
    }
  }
);

const _startPasskeySetup = server.post(
  "/account/passkeys/setup",
  requireAuth({ allowBeforeLoginChoice: true, browserSessionOnly: true }),
  describeRoute({
    description: "Start adding a passkey. A new account without a password starts with this, and has nothing to confirm it with yet.",
    hide: true,
    operationId: "startAccountPasskeySetup",
    responses: {
      ...describeSuccessResponse("The options for `navigator.credentials.create()`", z.object({
        options: passkeyCreationOptionsSchema,
      })),
      ...confirmationErrors,
    },
    summary: "Start Passkey Setup",
    tags: ["Account"],
  }),
  withTranslation(),
  zodValidator("json", z.object({ confirmation: firstLoginConfirmationSchema })),
  requireConfirmation,
  async (c) => {
    const t = c.get("t");
    try {
      const userId = c.get("user").id;
      const [user] = await db.select({ email: users.email, id: users.id }).from(users).where(eq(users.id, userId)).limit(1);
      const options = await createRegistrationOptions({
        challenge: await createAuthChallenge({ type: "passkey_setup", userId }),
        existing: await listPasskeyCredentials(userId),
        timeout: AUTH_CHALLENGE_LIFETIMES.passkey_setup,
        user: user!,
      });

      return c.json(actionSuccess({ options }));
    } catch (e) {
      console.error(e);

      return c.json(actionFailure(t`Internal server error`), 500);
    }
  }
);

const _addPasskey = server.post(
  "/account/passkeys",
  requireAuth({ allowBeforeLoginChoice: true, browserSessionOnly: true }),
  describeRoute({
    description: "Add the passkey the browser made. The first second factor also signs out the user's other sessions.",
    hide: true,
    operationId: "addAccountPasskey",
    responses: {
      ...describeSuccessResponse("The passkey was added", additionSchema),
      ...describeValidationErrorResponse("The passkey could not be verified, the setup expired, or the user has too many passkeys"),
      ...describeErrorResponse(401, "The user isn't signed in"),
      ...describeErrorResponse(403, "Only a signed-in browser session can add a passkey"),
    },
    summary: "Add a Passkey",
    tags: ["Account"],
  }),
  withTranslation(),
  zodValidator("json", z.object({ challenge: challengeSchema, credential: registrationCredentialSchema, name: nameSchema })),
  async (c) => {
    const t = c.get("t");
    try {
      const userId = c.get("user").id;
      const { challenge, credential, name } = c.req.valid("json");
      if (!(await findAuthChallenge(challenge, "passkey_setup", userId))) {
        return c.json(actionFailure(t`This took too long. Try again.`), 400);
      }

      const passkey = await verifyRegistration(credential, challenge);
      if (!passkey) {
        return c.json(actionFailure(t`This passkey could not be verified`), 400);
      }

      const addition = await addPasskey({ ...passkey, name, userId }, getCurrentSession(c)?.id ?? null, challenge);
      if (addition.type === "expired") {
        return c.json(actionFailure(t`This took too long. Try again.`), 400);
      }

      if (addition.type !== "added") {
        return c.json(
          actionFailure(
            addition.type === "already_added"
              ? t`This passkey was already added`
              : t`You have the maximum number of passkeys. Remove one first.`
          ),
          400
        );
      }

      await recordAddition(c, addition, "passkey", name);
      c.header("Cache-Control", "no-store");

      return c.json(actionSuccess({ recoveryCodes: addition.recoveryCodes }));
    } catch (e) {
      return loginChangeFailure(c, e);
    }
  }
);

// Shared by the two routes below. A `POST`, since a body on a `DELETE` has no defined meaning and may be dropped on the way
const removeFactor = async (c: Context<TwoFactorContext>, type: "passkey" | "totp", id: string) => {
  const userId = c.get("user").id;
  const removed = await removeSecondFactor(userId, getCurrentSession(c)?.id ?? null, type, id);
  if (removed.type !== "removed") {
    return removed.type;
  }

  await audit(c, { action: "delete", before: { name: removed.name }, objectId: id, objectType: `core.${type}`, subsystem: "core.account" });
  if (removed.turnedOff) {
    await audit(c, {
      action: "update",
      after: { twoFactorEnabled: false },
      before: { twoFactorEnabled: true },
      objectId: userId,
      objectType: "core.user",
      subsystem: "core.account",
    });
  }

  await (removed.turnedOff
    ? sendTwoFactorChangedEmail(userId, "disabled")
    : sendTwoFactorChangedEmail(userId, `${type}_removed`, removed.name));

  return removed.type;
};

const _removeTotpAuthenticator = server.post(
  "/account/two-factor/totp/:authenticatorId/remove",
  requireAuth({ browserSessionOnly: true }),
  describeRoute({
    description: "Remove an authenticator app. Signs out the user's other sessions. Without another second factor, this turns two-factor authentication off.",
    hide: true,
    operationId: "removeAccountTotpAuthenticator",
    responses: {
      ...describeSuccessResponse("The authenticator app was removed"),
      ...confirmationErrors,
      ...describeErrorResponse(404, "The user has no such authenticator app"),
    },
    summary: "Remove an Authenticator App",
    tags: ["Account"],
  }),
  withTranslation(),
  zodValidator("json", z.object({ confirmation: confirmationSchema })),
  requireConfirmation,
  async (c) => {
    const t = c.get("t");
    try {
      return (await removeFactor(c, "totp", c.req.param("authenticatorId"))) === "removed"
        ? c.json(actionSuccess())
        : c.json(actionFailure(t`Authenticator app not found`), 404);
    } catch (e) {
      return loginChangeFailure(c, e);
    }
  }
);

const _removePasskey = server.post(
  "/account/passkeys/:passkeyId/remove",
  requireAuth({ browserSessionOnly: true }),
  describeRoute({
    description: "Remove a passkey. Signs out the user's other sessions. Without another second factor, this turns two-factor authentication off.",
    hide: true,
    operationId: "removeAccountPasskey",
    responses: {
      ...describeSuccessResponse("The passkey was removed"),
      ...confirmationErrors,
      ...describeErrorResponse(404, "The user has no such passkey"),
      ...describeErrorResponse(409, "The user has no password, so can't log in without this passkey"),
    },
    summary: "Remove a Passkey",
    tags: ["Account"],
  }),
  withTranslation(),
  zodValidator("json", z.object({ confirmation: confirmationSchema })),
  requireConfirmation,
  async (c) => {
    const t = c.get("t");
    try {
      const outcome = await removeFactor(c, "passkey", c.req.param("passkeyId"));
      if (outcome === "only_login") {
        return c.json(actionFailure(t`This is the only way you log in. Add another passkey or set a password first.`), 409);
      }

      return outcome === "removed" ? c.json(actionSuccess()) : c.json(actionFailure(t`Passkey not found`), 404);
    } catch (e) {
      return loginChangeFailure(c, e);
    }
  }
);

const _regenerateRecoveryCodes = server.post(
  "/account/two-factor/recovery-codes",
  requireAuth({ browserSessionOnly: true }),
  describeRoute({
    description: "Make new recovery codes. The ones the user had stop working.",
    hide: true,
    operationId: "regenerateAccountRecoveryCodes",
    responses: {
      ...describeSuccessResponse("The new recovery codes", z.object({ recoveryCodes: recoveryCodesSchema })),
      ...confirmationErrors,
      ...describeErrorResponse(409, "The user has no two-factor authentication"),
    },
    summary: "Regenerate Recovery Codes",
    tags: ["Account"],
  }),
  withTranslation(),
  zodValidator("json", z.object({ confirmation: confirmationSchema })),
  requireConfirmation,
  async (c) => {
    const t = c.get("t");
    try {
      const userId = c.get("user").id;
      const recoveryCodes = await regenerateRecoveryCodes(userId, getCurrentSession(c)?.id ?? null);
      if (!recoveryCodes) {
        return c.json(actionFailure(t`Set up two-factor authentication first`), 409);
      }

      await audit(c, {
        action: "update",
        metadata: { changedFields: ["recoveryCodes"] },
        objectId: userId,
        objectType: "core.user",
        subsystem: "core.account",
      });
      await sendTwoFactorChangedEmail(userId, "recovery_codes_replaced");
      c.header("Cache-Control", "no-store");

      return c.json(actionSuccess({ recoveryCodes }));
    } catch (e) {
      return loginChangeFailure(c, e);
    }
  }
);

export type TwoFactor =
  | typeof _getPasskeyConfirmationOptions
  | typeof _getTwoFactor
  | typeof _startTotpSetup
  | typeof _addTotpAuthenticator
  | typeof _startPasskeySetup
  | typeof _addPasskey
  | typeof _removeTotpAuthenticator
  | typeof _removePasskey
  | typeof _regenerateRecoveryCodes;

export default server;
