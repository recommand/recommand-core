import type { Tx } from "@core/data/rules/db";
import { authChallenges } from "@core/db/schema";
import { db } from "@recommand/db";
import { and, eq, gt, lt } from "drizzle-orm";
import { createHash, randomBytes } from "node:crypto";

export type AuthChallenge = typeof authChallenges.$inferSelect;
export type AuthChallengeType = AuthChallenge["type"];

const MINUTE = 60 * 1_000;

export const AUTH_CHALLENGE_LIFETIMES: Record<AuthChallengeType, number> = {
  confirmation: 10 * MINUTE,
  login: 10 * MINUTE,
  // The browser offers passkeys in the email field for as long as the login page is open
  passkey_login: 60 * MINUTE,
  passkey_setup: 10 * MINUTE,
  totp_setup: 15 * MINUTE,
};

const hashToken = (token: string) => createHash("sha256").update(token).digest("base64url");

/**
 * Starts a step that waits for the user's answer, and returns its token. The token is random bytes in
 * base64url, so it also serves as the challenge a passkey signs. Only its hash is stored.
 */
export const createAuthChallenge = async (input: {
  totpSecretEncrypted?: string;
  type: AuthChallengeType;
  userId?: string;
}): Promise<string> => {
  const token = randomBytes(32).toString("base64url");
  await db.insert(authChallenges).values({
    ...input,
    expiresAt: new Date(Date.now() + AUTH_CHALLENGE_LIFETIMES[input.type]),
    tokenHash: hashToken(token),
  });

  return token;
};

const isOpen = (token: string, type: AuthChallengeType, userId?: string) =>
  and(
    eq(authChallenges.tokenHash, hashToken(token)),
    eq(authChallenges.type, type),
    gt(authChallenges.expiresAt, new Date()),
    userId ? eq(authChallenges.userId, userId) : undefined
  );

/** The challenge behind a token, while it is neither used nor expired; with `userId`, only one of that user. */
export const findAuthChallenge = async (token: string, type: AuthChallengeType, userId?: string): Promise<AuthChallenge | null> => {
  const [challenge] = await db.select().from(authChallenges).where(isOpen(token, type, userId)).limit(1);

  return challenge ?? null;
};

/** Uses up a challenge. False when another request used it first, or it expired, so the answer doesn't count. */
export const consumeAuthChallenge = async (token: string, type: AuthChallengeType, executor: Tx | typeof db = db): Promise<boolean> => {
  const consumed = await executor.delete(authChallenges).where(isOpen(token, type)).returning({ tokenHash: authChallenges.tokenHash });

  return consumed.length > 0;
};

export const deleteExpiredAuthChallenges = async (): Promise<void> => {
  await db.delete(authChallenges).where(lt(authChallenges.expiresAt, new Date()));
};
