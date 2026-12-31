import { consumeAuthChallenge } from "@core/data/auth-challenges";
import type { Tx } from "@core/data/rules/db";
import { insertPasskey, MAX_PASSKEYS } from "@core/data/passkeys";
import { countRecoveryCodesLeft, deleteRecoveryCodes, redeemRecoveryCode, replaceRecoveryCodes } from "@core/data/recovery-codes";
import { insertTotpAuthenticator, MAX_TOTP_AUTHENTICATORS, redeemTotpCode } from "@core/data/totp-authenticators";
import { hasPassword } from "@core/data/users";
import { passkeys, teams, totpAuthenticators, users } from "@core/db/schema";
import type { StoredPasskey } from "@core/lib/passkeys";
import { assertSessionActive, revokeUserSessions } from "@core/lib/session";
import { isTotpCode } from "@core/lib/totp";
import { db } from "@recommand/db";
import { and, eq, inArray } from "drizzle-orm";

// A user has two-factor authentication once they have an authenticator app or a passkey. Their
// recovery codes come with the first of those and go with the last.

const listSecondFactors = async (userIds: string[], executor: Tx | typeof db = db) => {
  const [totp, passkey] = [
    await executor.select({ userId: totpAuthenticators.userId }).from(totpAuthenticators).where(inArray(totpAuthenticators.userId, userIds)),
    await executor.select({ userId: passkeys.userId }).from(passkeys).where(inArray(passkeys.userId, userIds)),
  ];

  return { passkey, totp };
};

/** Those of the users who have two-factor authentication. */
export const listUserIdsWithTwoFactor = async (userIds: string[]): Promise<Set<string>> => {
  if (userIds.length === 0) {
    return new Set();
  }

  const { passkey, totp } = await listSecondFactors(userIds);

  return new Set([...passkey, ...totp].map(({ userId }) => userId));
};

export const hasTwoFactor = async (userId: string, executor: Tx | typeof db = db): Promise<boolean> => {
  const { passkey, totp } = await listSecondFactors([userId], executor);

  return passkey.length + totp.length > 0;
};

/**
 * Whether the user has a way to log in: a password or a passkey. Someone who signed up,
 * or was invited, has none until they choose one.
 */
export const hasChosenLogin = async (userId: string): Promise<boolean> => (await hasPassword(userId)) || hasTwoFactor(userId);

export type SecondFactorMethod = "passkey" | "recovery_code" | "totp";

/** The second factors the user can finish signing in with; empty without two-factor authentication. */
export const listSecondFactorMethods = async (userId: string): Promise<SecondFactorMethod[]> => {
  const { passkey, totp } = await listSecondFactors([userId]);
  if (passkey.length + totp.length === 0) {
    return [];
  }

  return [
    ...(passkey.length > 0 ? (["passkey"] as const) : []),
    ...(totp.length > 0 ? (["totp"] as const) : []),
    ...((await countRecoveryCodesLeft(userId)) > 0 ? (["recovery_code"] as const) : []),
  ];
};

export type ConfirmationMethod = "code" | "passkey" | "password";

/** What the user can confirm a change to how they log in with; empty until they have chosen how to log in. */
export const listConfirmationMethods = async (userId: string): Promise<ConfirmationMethod[]> => {
  const [hasUserPassword, secondFactors] = await Promise.all([hasPassword(userId), listSecondFactorMethods(userId)]);

  return [
    ...(hasUserPassword ? (["password"] as const) : []),
    ...(secondFactors.includes("passkey") ? (["passkey"] as const) : []),
    ...(secondFactors.includes("totp") || secondFactors.includes("recovery_code") ? (["code"] as const) : []),
  ];
};

/** Uses up a code of an authenticator app or a recovery code, and says which it was, or `null` when it's neither. */
export const redeemSecondFactorCode = async (userId: string, input: string): Promise<"recovery_code" | "totp" | null> => {
  const code = input.replace(/\s/g, "");
  if (isTotpCode(code)) {
    return (await redeemTotpCode(userId, code)) ? "totp" : null;
  }

  return (await redeemRecoveryCode(userId, code)) ? "recovery_code" : null;
};

/**
 * Whether the team requires two-factor authentication and the user doesn't have it, so may not act there.
 * Having it is enough: turning it on ends the user's other sessions, and signing in then asks for it.
 */
export const lacksRequiredTwoFactor = async (userId: string, teamId: string): Promise<boolean> => {
  const [team] = await db.select({ requireTwoFactor: teams.requireTwoFactor }).from(teams).where(eq(teams.id, teamId)).limit(1);

  return !!team?.requireTwoFactor && !(await hasTwoFactor(userId));
};

// One change to a user's second factors at a time, so two can't both be the first or the last
const lockUser = async (userId: string, tx: Tx) => {
  const [user] = await tx.select({ passwordHash: users.passwordHash }).from(users).where(eq(users.id, userId)).for("update");

  return { hasPassword: !!user?.passwordHash };
};

/**
 * Starts a change to how the user logs in, one at a time. Throws a `SessionEndedError` when the session
 * asking for it was signed out in the meantime, such as by the removal of the factor it signed in with.
 */
export const startLoginChange = async (userId: string, currentSessionId: string | null, tx: Tx) => {
  const user = await lockUser(userId, tx);
  await assertSessionActive(currentSessionId, tx);

  return user;
};

export type SecondFactorAddition =
  | { type: "expired" }
  | { type: "added"; recoveryCodes: string[] | null }
  | { type: "already_added" }
  | { type: "too_many" };

/**
 * Adds a second factor. The user's first one turns two-factor authentication on: it returns the recovery
 * codes to show the user, and ends their other sessions, which signed in without one.
 */
const addSecondFactor = async (
  userId: string,
  currentSessionId: string | null,
  challenge: string,
  factor: { insert: (tx: Tx) => Promise<boolean>; max: number; type: "passkey" | "totp" }
): Promise<SecondFactorAddition> =>
  db.transaction(async (tx) => {
    await startLoginChange(userId, currentSessionId, tx);
    // Here rather than before, so a change that ends the user's challenges ends this one too
    if (!(await consumeAuthChallenge(challenge, `${factor.type}_setup`, tx))) {
      return { type: "expired" };
    }

    const { passkey, totp } = await listSecondFactors([userId], tx);
    if ({ passkey, totp }[factor.type].length >= factor.max) {
      return { type: "too_many" };
    }

    if (!(await factor.insert(tx))) {
      return { type: "already_added" };
    }

    if (passkey.length + totp.length > 0) {
      return { recoveryCodes: null, type: "added" };
    }

    await revokeUserSessions(userId, { except: currentSessionId, executor: tx });

    return { recoveryCodes: await replaceRecoveryCodes(userId, tx), type: "added" };
  });

export const addTotpAuthenticator = (
  input: { lastUsedStep: number; name: string; secretEncrypted: string; userId: string },
  currentSessionId: string | null,
  challenge: string
) =>
  addSecondFactor(input.userId, currentSessionId, challenge, {
    insert: (tx) => insertTotpAuthenticator(input, tx),
    max: MAX_TOTP_AUTHENTICATORS,
    type: "totp",
  });

export const addPasskey = (input: StoredPasskey & { name: string; userId: string }, currentSessionId: string | null, challenge: string) =>
  addSecondFactor(input.userId, currentSessionId, challenge, {
    insert: (tx) => insertPasskey(input, tx),
    max: MAX_PASSKEYS,
    type: "passkey",
  });

export type SecondFactorRemoval =
  | { name: string; turnedOff: boolean; type: "removed" }
  | { type: "not_found" }
  // Without a password, the last passkey is the only way to log in
  | { type: "only_login" };

/**
 * Removes one of the user's second factors. Removing the last one turns two-factor authentication off,
 * which ends the recovery codes too. Ends the user's other sessions, and any factor they were still adding:
 * someone else may have had the removed one, and used it for those.
 */
export const removeSecondFactor = async (
  userId: string,
  currentSessionId: string | null,
  type: "passkey" | "totp",
  id: string
): Promise<SecondFactorRemoval> => {
  const table = type === "totp" ? totpAuthenticators : passkeys;

  return db.transaction(async (tx) => {
    const user = await startLoginChange(userId, currentSessionId, tx);
    const isFactor = and(eq(table.id, id), eq(table.userId, userId));
    const [factor] = await tx.select({ name: table.name }).from(table).where(isFactor).limit(1);
    if (!factor) {
      return { type: "not_found" };
    }

    if (type === "passkey" && !user.hasPassword && (await listSecondFactors([userId], tx)).passkey.length === 1) {
      return { type: "only_login" };
    }

    await tx.delete(table).where(isFactor);

    const turnedOff = !(await hasTwoFactor(userId, tx));
    if (turnedOff) {
      await deleteRecoveryCodes(userId, tx);
    }

    await revokeUserSessions(userId, { except: currentSessionId, executor: tx });

    return { name: factor.name, turnedOff, type: "removed" };
  });
};

/**
 * Removes the user's password, after which they log in with a passkey only. Ends their other sessions, and
 * the link of a password reset that's still open.
 */
export const removePassword = async (userId: string, currentSessionId: string | null): Promise<"no_passkey" | "no_password" | "removed"> =>
  db.transaction(async (tx) => {
    // The same lock as for removing a passkey, so the user can't lose both at once
    const user = await startLoginChange(userId, currentSessionId, tx);
    if (!user.hasPassword) {
      return "no_password";
    }

    if ((await listSecondFactors([userId], tx)).passkey.length === 0) {
      return "no_passkey";
    }

    await tx.update(users).set({ passwordHash: null, resetToken: null, resetTokenExpires: null }).where(eq(users.id, userId));
    await revokeUserSessions(userId, { except: currentSessionId, executor: tx });

    return "removed";
  });

/** Gives the user new recovery codes, or returns `null` without two-factor authentication, which they'd be of no use to. */
export const regenerateRecoveryCodes = async (userId: string, currentSessionId: string | null): Promise<string[] | null> =>
  db.transaction(async (tx) => {
    await startLoginChange(userId, currentSessionId, tx);

    return (await hasTwoFactor(userId, tx)) ? replaceRecoveryCodes(userId, tx) : null;
  });

/**
 * Turns two-factor authentication off for a user who is locked out, and ends their sessions, since
 * whatever they lost may still be signed in. They sign in with only their password afterwards; a user
 * without one sets it through the link of a password reset.
 */
export const resetTwoFactor = async (userId: string): Promise<{ passkeyCount: number; totpCount: number }> =>
  db.transaction(async (tx) => {
    await lockUser(userId, tx);
    const totp = await tx.delete(totpAuthenticators).where(eq(totpAuthenticators.userId, userId)).returning({ id: totpAuthenticators.id });
    const removedPasskeys = await tx.delete(passkeys).where(eq(passkeys.userId, userId)).returning({ id: passkeys.id });
    await deleteRecoveryCodes(userId, tx);
    await revokeUserSessions(userId, { executor: tx });

    return { passkeyCount: removedPasskeys.length, totpCount: totp.length };
  });
