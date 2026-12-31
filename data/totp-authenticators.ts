import type { Tx } from "@core/data/rules/db";
import { totpAuthenticators } from "@core/db/schema";
import { decryptSecret, encryptSecret, usesCurrentKey } from "@core/lib/secret-encryption";
import { findTotpStep } from "@core/lib/totp";
import { db } from "@recommand/db";
import { and, asc, eq, lt } from "drizzle-orm";

// Each one makes three more codes right at any moment, so a guess would be right more often
export const MAX_TOTP_AUTHENTICATORS = 5;

// Bound to the user, so a stored secret can't be moved to another account
const secretContext = (userId: string) => `totp:${userId}`;

export const encryptTotpSecret = (userId: string, secret: string) => encryptSecret(secret, secretContext(userId));

/** The secret, or `null` when it can't be read, such as when its encryption key is gone. */
export const readTotpSecret = (userId: string, secretEncrypted: string): string | null => {
  try {
    return decryptSecret(secretEncrypted, secretContext(userId));
  } catch (error) {
    console.error(`Failed to decrypt the secret of an authenticator app of user ${userId}`, error);

    return null;
  }
};

export const listTotpAuthenticators = async (userId: string) =>
  db
    .select({
      createdAt: totpAuthenticators.createdAt,
      id: totpAuthenticators.id,
      lastUsedAt: totpAuthenticators.lastUsedAt,
      name: totpAuthenticators.name,
    })
    .from(totpAuthenticators)
    .where(eq(totpAuthenticators.userId, userId))
    .orderBy(asc(totpAuthenticators.createdAt));

export const insertTotpAuthenticator = async (
  input: { lastUsedStep: number; name: string; secretEncrypted: string; userId: string },
  tx: Tx
): Promise<boolean> => {
  await tx.insert(totpAuthenticators).values(input);

  return true;
};

/**
 * Whether a code is right for one of the user's authenticator apps, and wasn't used before. Using it is
 * recorded in the same statement that checks for that, so two requests can never both pass with one code
 * (RFC 6238, section 5.2).
 *
 * @see https://www.rfc-editor.org/rfc/rfc6238#section-5.2
 */
export const redeemTotpCode = async (userId: string, code: string): Promise<boolean> => {
  const authenticators = await db
    .select({ id: totpAuthenticators.id, secretEncrypted: totpAuthenticators.secretEncrypted })
    .from(totpAuthenticators)
    .where(eq(totpAuthenticators.userId, userId));
  for (const { id, secretEncrypted } of authenticators) {
    // One that can't be read doesn't stop the user's other authenticator apps from working
    const secret = readTotpSecret(userId, secretEncrypted);
    const step = secret === null ? null : findTotpStep(secret, code);
    if (secret === null || step === null) {
      continue;
    }

    const redeemed = await db
      .update(totpAuthenticators)
      .set({
        lastUsedAt: new Date(),
        lastUsedStep: step,
        ...(usesCurrentKey(secretEncrypted) ? {} : { secretEncrypted: encryptTotpSecret(userId, secret) }),
      })
      .where(and(eq(totpAuthenticators.id, id), lt(totpAuthenticators.lastUsedStep, step)))
      .returning({ id: totpAuthenticators.id });
    if (redeemed.length > 0) {
      return true;
    }
  }

  return false;
};

/**
 * Encrypts every secret that still uses another key with the current one, so the other keys can go. The
 * ones it can't read are counted as failed, and stay as they are.
 */
export const reencryptTotpSecrets = async (): Promise<{ failed: number; reencrypted: number; total: number }> => {
  const authenticators = await db
    .select({ id: totpAuthenticators.id, secretEncrypted: totpAuthenticators.secretEncrypted, userId: totpAuthenticators.userId })
    .from(totpAuthenticators);
  let failed = 0;
  let reencrypted = 0;
  for (const { id, secretEncrypted, userId } of authenticators) {
    if (usesCurrentKey(secretEncrypted)) {
      continue;
    }

    const secret = readTotpSecret(userId, secretEncrypted);
    if (secret === null) {
      failed += 1;
      continue;
    }

    await db.update(totpAuthenticators).set({ secretEncrypted: encryptTotpSecret(userId, secret) }).where(eq(totpAuthenticators.id, id));
    reencrypted += 1;
  }

  return { failed, reencrypted, total: authenticators.length };
};
