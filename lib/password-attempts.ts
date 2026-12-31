import { findPasswordFingerprint } from "@core/data/users";
import { getClientNetwork } from "@core/lib/client-ip";
import { type RateLimit, rateLimit, refundRateLimits } from "@core/lib/rate-limit";
import type { TranslationFunction } from "@core/lib/translations";
import { actionFailure } from "@recommand/lib/utils";
import type { Context } from "hono";

const MINUTE = 60 * 1_000;

// Stops trying a few common passwords on many accounts. High, since an office can share one address
const networkLimits: RateLimit[] = [
  { key: getClientNetwork, limit: 100, name: "auth.password.network", published: false, windowMs: 15 * MINUTE },
];

/**
 * Per account, first from one network and then from anywhere. The one from anywhere is much higher, since
 * whoever knows an email address can use it up and keep its owner from logging in with their password.
 *
 * A fingerprint of the current password is part of the key, so a new password, such as after a reset,
 * starts from zero: earlier guesses say nothing about it. An unknown email address is limited just the same, so
 * the limit doesn't tell which accounts exist.
 */
const accountLimits = (email: string, passwordFingerprint: string | null): RateLimit[] => {
  const account = JSON.stringify([email.trim().toLowerCase(), passwordFingerprint]);

  return [
    { key: (c) => `${account}:${getClientNetwork(c) ?? "*"}`, limit: 10, name: "auth.password.account_network", published: false, windowMs: 15 * MINUTE },
    { key: () => account, limit: 100, name: "auth.password.account", published: false, windowMs: 24 * 60 * MINUTE },
  ];
};

const pass = async () => {};

/**
 * Counts an attempt to log in with a password before it's checked, so attempts at the same time can't get
 * past the limit together. Returns the `429` to answer with once there were too many wrong ones, or else
 * `forgive`, to call when the password was right, so only wrong ones count.
 */
export const limitPasswordAttempts = async (
  c: Context,
  email: string,
  t: TranslationFunction
): Promise<{ forgive: () => Promise<void>; refusal: null } | { refusal: Response }> => {
  const ofAccount = accountLimits(email, await findPasswordFingerprint(email));
  const refusal =
    (await rateLimit(ofAccount, actionFailure(t`Too many attempts. Try again later, or reset your password.`))(c, pass)) ??
    (await rateLimit(networkLimits, actionFailure(t`Too many attempts. Try again later.`))(c, pass));

  return refusal ? { refusal } : { forgive: () => refundRateLimits(c, [...ofAccount, ...networkLimits]), refusal: null };
};
