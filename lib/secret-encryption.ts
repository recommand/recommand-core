import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

const ALGORITHM = "aes-256-gcm";
const KEY_LENGTH = 32;
const IV_LENGTH = 12;
const TAG_LENGTH = 16;
const KID = /^[A-Za-z0-9_-]{1,64}$/;

type EncryptionKey = { key: Buffer; kid: string | null };

/**
 * Reads `ENCRYPTION_KEYS`, a JSON Web Key Set (RFC 7517) of 256-bit `oct` keys, and refuses one that
 * can't work. The errors name the key's position, never its material.
 */
const parseEncryptionKeys = (value: string): EncryptionKey[] => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error("ENCRYPTION_KEYS isn't valid JSON");
  }

  const jwks = (parsed as { keys?: unknown } | null)?.keys;
  if (!Array.isArray(jwks) || jwks.length === 0) {
    throw new Error("ENCRYPTION_KEYS needs a `keys` array with at least one key");
  }

  const keys = jwks.map((jwk, index) => {
    if (typeof jwk?.kid !== "string" || !KID.test(jwk.kid)) {
      throw new Error(`ENCRYPTION_KEYS key ${index} needs a \`kid\` of letters, digits, - and _`);
    }

    const key = jwk.kty === "oct" && typeof jwk.k === "string" ? Buffer.from(jwk.k, "base64url") : null;
    if (key?.length !== KEY_LENGTH) {
      throw new Error(`ENCRYPTION_KEYS key ${index} isn't an \`oct\` key of ${KEY_LENGTH} bytes`);
    }

    return { key, kid: jwk.kid };
  });
  if (new Set(keys.map(({ kid }) => kid)).size !== keys.length) {
    throw new Error("Two keys in ENCRYPTION_KEYS have the same `kid`");
  }

  return keys;
};

// A key of its own, derived from the app's secret, so what is encrypted with it shares nothing with the
// tokens signed with that secret
const jwtSecretKey = (): EncryptionKey => {
  if (!process.env.JWT_SECRET) {
    throw new Error("JWT_SECRET is not set");
  }

  return { key: Buffer.from(hkdfSync("sha256", process.env.JWT_SECRET, "", "recommand/secret-encryption", KEY_LENGTH)), kid: null };
};

/** Whether `ENCRYPTION_KEYS` is set. Throws when it can't work, so call this at startup. */
export const hasEncryptionKeys = () => !!process.env.ENCRYPTION_KEYS && parseEncryptionKeys(process.env.ENCRYPTION_KEYS).length > 0;

/**
 * The first key of `ENCRYPTION_KEYS` encrypts, and every one of them decrypts. Without that setting, a key
 * derived from `JWT_SECRET` encrypts. What it encrypted names no key, and can still be read afterwards.
 */
const currentKey = () => (process.env.ENCRYPTION_KEYS ? parseEncryptionKeys(process.env.ENCRYPTION_KEYS)[0]! : jwtSecretKey());

const findKey = (kid: string | null) => {
  if (kid === null) {
    return jwtSecretKey();
  }

  const key = process.env.ENCRYPTION_KEYS ? parseEncryptionKeys(process.env.ENCRYPTION_KEYS).find((candidate) => candidate.kid === kid) : null;
  if (!key) {
    throw new Error(`ENCRYPTION_KEYS has no key ${kid}`);
  }

  return key;
};

// `<kid>.<data>`, or only the data for the key derived from `JWT_SECRET`
const splitValue = (value: string) => {
  const dot = value.indexOf(".");

  return dot === -1 ? { data: value, kid: null } : { data: value.slice(dot + 1), kid: value.slice(0, dot) };
};

/**
 * Encrypts a secret to store it, for one the server has to read back; hash any other. It can only be
 * decrypted with the same `context`, such as the ID of the user it belongs to, so a value copied to
 * another row is worthless there.
 */
export const encryptSecret = (secret: string, context: string): string => {
  const { key, kid } = currentKey();
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, key, iv, { authTagLength: TAG_LENGTH }).setAAD(Buffer.from(context));
  const encrypted = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  const data = Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64url");

  return kid === null ? data : `${kid}.${data}`;
};

/** Decrypts what `encryptSecret` returned. Throws when it was changed, encrypted with another context, or its key is gone. */
export const decryptSecret = (value: string, context: string): string => {
  const { data, kid } = splitValue(value);
  const bytes = Buffer.from(data, "base64url");
  const decipher = createDecipheriv(ALGORITHM, findKey(kid).key, bytes.subarray(0, IV_LENGTH), { authTagLength: TAG_LENGTH })
    .setAAD(Buffer.from(context))
    .setAuthTag(bytes.subarray(IV_LENGTH, IV_LENGTH + TAG_LENGTH));

  return Buffer.concat([decipher.update(bytes.subarray(IV_LENGTH + TAG_LENGTH)), decipher.final()]).toString("utf8");
};

/** Whether a value was encrypted with the key that encrypts now, so it doesn't have to be encrypted again. */
export const usesCurrentKey = (value: string) => splitValue(value).kid === currentKey().kid;
