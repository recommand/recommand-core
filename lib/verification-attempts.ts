import { rateLimit } from "@core/lib/rate-limit";
import type { TranslationFunction } from "@core/lib/translations";
import { actionFailure } from "@recommand/lib/utils";
import type { Context } from "hono";

const MINUTE = 60 * 1_000;

/**
 * Counts an attempt to give a password or code of a user who is already known: the code that finishes a
 * login, or what confirms a change to how they log in. Returns the `429` to answer with once there were too
 * many. Logging in with a password has its own limit, `limitPasswordAttempts`.
 *
 * It counts per user rather than per address or per sign-in, so starting over or using many addresses
 * doesn't give more guesses at a six-digit code.
 */
export const limitVerificationAttempts = async (c: Context, userId: string, t: TranslationFunction): Promise<Response | null> => {
  const limits = [
    { key: () => userId, limit: 10, name: "auth.verification.user", published: false, windowMs: 15 * MINUTE },
    { key: () => userId, limit: 50, name: "auth.verification.user.day", published: false, windowMs: 24 * 60 * MINUTE },
  ];
  const refusal = await rateLimit(limits, actionFailure(t`Too many attempts. Try again later.`))(c, async () => {});

  return refusal ?? null;
};
