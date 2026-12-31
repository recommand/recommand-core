import type { Tx } from "@core/data/rules/db";
import { passkeys } from "@core/db/schema";
import type { AuthenticationCredential, StoredPasskey } from "@core/lib/passkeys";
import { verifyAuthentication } from "@core/lib/passkeys";
import { db } from "@recommand/db";
import { and, asc, eq, lt } from "drizzle-orm";

// Far more than anyone needs, so an account can't be filled without end
export const MAX_PASSKEYS = 20;

export const listPasskeys = async (userId: string) =>
  db
    .select({
      createdAt: passkeys.createdAt,
      id: passkeys.id,
      lastUsedAt: passkeys.lastUsedAt,
      name: passkeys.name,
    })
    .from(passkeys)
    .where(eq(passkeys.userId, userId))
    .orderBy(asc(passkeys.createdAt));

/** What the browser needs to find the user's passkeys. */
export const listPasskeyCredentials = async (userId: string) =>
  db
    .select({ credentialId: passkeys.credentialId, transports: passkeys.transports })
    .from(passkeys)
    .where(eq(passkeys.userId, userId));

/** Whether the passkey was stored: it isn't when it's already known, for this user or another. */
export const insertPasskey = async (input: StoredPasskey & { name: string; userId: string }, tx: Tx): Promise<boolean> => {
  const inserted = await tx.insert(passkeys).values(input).onConflictDoNothing({ target: passkeys.credentialId }).returning({ id: passkeys.id });

  return inserted.length > 0;
};

/**
 * The user whose passkey signed the challenge, or `null` when none did. With `userId`, only a passkey of
 * that user counts. The challenge itself isn't used up: the caller does that.
 */
export const verifyPasskey = async (credential: AuthenticationCredential, challenge: string, userId?: string): Promise<string | null> => {
  const [passkey] = await db.select().from(passkeys).where(eq(passkeys.credentialId, credential.id)).limit(1);
  if (!passkey || (userId && passkey.userId !== userId)) {
    return null;
  }

  const counter = await verifyAuthentication(credential, challenge, passkey);
  if (counter === null) {
    return null;
  }

  // Checked again while writing, so two uses at once can't both pass with the same count. A passkey that doesn't count stays at 0.
  const [used] = await db
    .update(passkeys)
    .set({ counter, lastUsedAt: new Date() })
    .where(and(eq(passkeys.id, passkey.id), counter === 0 ? eq(passkeys.counter, 0) : lt(passkeys.counter, counter)))
    .returning({ userId: passkeys.userId });

  return used?.userId ?? null;
};
