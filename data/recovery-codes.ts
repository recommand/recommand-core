import type { Tx } from "@core/data/rules/db";
import { recoveryCodes } from "@core/db/schema";
import { db } from "@recommand/db";
import { and, count, eq, isNull } from "drizzle-orm";
import { createHash, randomBytes } from "node:crypto";

const CODE_COUNT = 10;
const CODE_LENGTH = 16;
// Crockford's base32, without the letters that look like a digit or another letter
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

// 32 characters, so each byte's last five bits pick one evenly
const createCode = () => [...randomBytes(CODE_LENGTH)].map((byte) => ALPHABET[byte & 31]).join("");

const formatCode = (code: string) => code.match(/.{4}/g)!.join("-");

// However the user typed it: without the dashes, in lower case, or with a letter for the digit it looks like
const normalizeCode = (code: string) =>
  code
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, "")
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1");

// With the user's ID as salt, so a guess can't be tried on every user's codes at once
const hashCode = (userId: string, code: string) => createHash("sha256").update(`${userId}:${normalizeCode(code)}`).digest("base64url");

/** Gives the user new recovery codes in place of the ones they have, and returns them. Only their hashes are stored. */
export const replaceRecoveryCodes = async (userId: string, tx: Tx): Promise<string[]> => {
  const codes = Array.from({ length: CODE_COUNT }, createCode);
  await tx.delete(recoveryCodes).where(eq(recoveryCodes.userId, userId));
  await tx.insert(recoveryCodes).values(codes.map((code) => ({ codeHash: hashCode(userId, code), userId })));

  return codes.map(formatCode);
};

/** Marks a recovery code used. False when it isn't one of the user's, or was used before. */
export const redeemRecoveryCode = async (userId: string, code: string): Promise<boolean> => {
  const used = await db
    .update(recoveryCodes)
    .set({ usedAt: new Date() })
    .where(and(eq(recoveryCodes.userId, userId), eq(recoveryCodes.codeHash, hashCode(userId, code)), isNull(recoveryCodes.usedAt)))
    .returning({ codeHash: recoveryCodes.codeHash });

  return used.length > 0;
};

export const countRecoveryCodesLeft = async (userId: string): Promise<number> => {
  const [left] = await db
    .select({ count: count() })
    .from(recoveryCodes)
    .where(and(eq(recoveryCodes.userId, userId), isNull(recoveryCodes.usedAt)));

  return left?.count ?? 0;
};

export const deleteRecoveryCodes = async (userId: string, tx: Tx): Promise<void> => {
  await tx.delete(recoveryCodes).where(eq(recoveryCodes.userId, userId));
};
