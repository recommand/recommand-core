import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const DIGITS = 6;
const PERIOD_SECONDS = 30;
// A code of the step before or after passes too, for a clock that is slightly off (RFC 6238, section 5.2)
const ACCEPTED_DRIFT = [0, -1, 1];

const encodeBase32 = (bytes: Uint8Array) => {
  const bits = [...bytes].map((byte) => byte.toString(2).padStart(8, "0")).join("");

  return (bits.match(/.{1,5}/g) ?? []).map((group) => BASE32_ALPHABET[parseInt(group.padEnd(5, "0"), 2)]).join("");
};

const decodeBase32 = (text: string) => {
  const bits = [...text].map((character) => BASE32_ALPHABET.indexOf(character).toString(2).padStart(5, "0")).join("");

  return Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => parseInt(byte, 2)));
};

/** A new secret for an authenticator app, in the base32 that apps take. As long as RFC 4226, section 4 recommends. */
export const createTotpSecret = () => encodeBase32(randomBytes(20));

/** The time step a moment falls in. */
export const totpStep = (now = Date.now()) => Math.floor(now / 1_000 / PERIOD_SECONDS);

/**
 * The code for a time step.
 *
 * @see https://www.rfc-editor.org/rfc/rfc6238#section-4
 * @see https://www.rfc-editor.org/rfc/rfc4226#section-5.3
 */
export const totpCode = (secret: string, step: number) => {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  // SHA-1, since several authenticator apps ignore any other algorithm the URI names
  const digest = createHmac("sha1", decodeBase32(secret)).update(counter).digest();
  const offset = digest[digest.length - 1]! & 0xf;

  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 10 ** DIGITS).padStart(DIGITS, "0");
};

/** Whether a code has the form of an authenticator app's, which a recovery code never has. */
export const isTotpCode = (code: string) => /^[0-9]{6}$/.test(code);

/** The time step a code is for, or `null` when it's wrong or its step isn't about now. */
export const findTotpStep = (secret: string, code: string, now = Date.now()): number | null => {
  if (!isTotpCode(code)) {
    return null;
  }

  const current = totpStep(now);
  const drift = ACCEPTED_DRIFT.find((steps) => timingSafeEqual(Buffer.from(totpCode(secret, current + steps)), Buffer.from(code)));

  return drift === undefined ? null : current + drift;
};

/**
 * The URI an authenticator app reads from the QR code.
 *
 * @see https://github.com/google/google-authenticator/wiki/Key-Uri-Format
 */
export const totpUri = ({ accountName, issuer, secret }: { accountName: string; issuer: string; secret: string }) => {
  // Written by hand, since some apps show the `+` that URLSearchParams writes for a space
  const parameters = Object.entries({ secret, issuer, algorithm: "SHA1", digits: DIGITS, period: PERIOD_SECONDS })
    .map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
    .join("&");

  return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(accountName)}?${parameters}`;
};
