import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { decryptSecret, encryptSecret, hasEncryptionKeys, usesCurrentKey } from "../lib/secret-encryption";

const original = { ENCRYPTION_KEYS: process.env.ENCRYPTION_KEYS, JWT_SECRET: process.env.JWT_SECRET };
beforeEach(() => {
  delete process.env.ENCRYPTION_KEYS;
  process.env.JWT_SECRET = "secret-encryption-test-only";
});
afterEach(() => {
  for (const [name, value] of Object.entries(original)) {
    if (value === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = value;
    }
  }
});

const createKey = (kid: string) => ({ k: randomBytes(32).toString("base64url"), kid, kty: "oct" });
const [first, second] = [createKey("first"), createKey("second")];
const useKeys = (...keys: unknown[]) => {
  process.env.ENCRYPTION_KEYS = JSON.stringify({ keys });
};

describe.each([
  ["a key derived from JWT_SECRET", () => {}],
  ["ENCRYPTION_KEYS", () => useKeys(first)],
])("with %s", (_, configure) => {
  beforeEach(configure);

  test("decrypts what it encrypted, and never encrypts the same way twice", () => {
    const encrypted = encryptSecret("GEZDGNBV", "user_1");
    expect(encrypted).not.toContain("GEZDGNBV");
    expect(encryptSecret("GEZDGNBV", "user_1")).not.toBe(encrypted);
    expect(decryptSecret(encrypted, "user_1")).toBe("GEZDGNBV");
    expect(usesCurrentKey(encrypted)).toBe(true);
  });

  test("refuses a value of another user, and a changed value", () => {
    const encrypted = encryptSecret("GEZDGNBV", "user_1");
    expect(() => decryptSecret(encrypted, "user_2")).toThrow();
    const start = encrypted.indexOf(".") + 1;
    const bytes = Buffer.from(encrypted.slice(start), "base64url");
    bytes[bytes.length - 1]! ^= 1;
    expect(() => decryptSecret(encrypted.slice(0, start) + bytes.toString("base64url"), "user_1")).toThrow();
  });
});

test("refuses a value made with another JWT_SECRET", () => {
  const encrypted = encryptSecret("GEZDGNBV", "user_1");
  process.env.JWT_SECRET = "another-secret";
  expect(() => decryptSecret(encrypted, "user_1")).toThrow();
});

test("encrypts with the first key, and decrypts with every key that is still there", () => {
  useKeys(first, second);
  const encrypted = encryptSecret("GEZDGNBV", "user_1");
  useKeys(second, first);
  expect(usesCurrentKey(encrypted)).toBe(false);
  expect(decryptSecret(encrypted, "user_1")).toBe("GEZDGNBV");
  const again = encryptSecret("GEZDGNBV", "user_1");
  useKeys(second);
  expect(decryptSecret(again, "user_1")).toBe("GEZDGNBV");
  expect(() => decryptSecret(encrypted, "user_1")).toThrow("ENCRYPTION_KEYS has no key first");
  // Another key under the same name
  useKeys(createKey("second"));
  expect(() => decryptSecret(again, "user_1")).toThrow();
});

test("doesn't depend on JWT_SECRET, but still reads what was encrypted before the keys were set", () => {
  const before = encryptSecret("GEZDGNBV", "user_1");
  useKeys(first);
  expect(decryptSecret(before, "user_1")).toBe("GEZDGNBV");
  expect(usesCurrentKey(before)).toBe(false);
  const encrypted = encryptSecret("GEZDGNBV", "user_1");
  process.env.JWT_SECRET = "another-secret";
  expect(decryptSecret(encrypted, "user_1")).toBe("GEZDGNBV");
});

test.each([
  ["not json", "ENCRYPTION_KEYS isn't valid JSON"],
  ["{}", "ENCRYPTION_KEYS needs a `keys` array with at least one key"],
  [JSON.stringify({ keys: [] }), "ENCRYPTION_KEYS needs a `keys` array with at least one key"],
  [JSON.stringify({ keys: [{ ...first, kid: undefined }] }), "ENCRYPTION_KEYS key 0 needs a `kid` of letters, digits, - and _"],
  [JSON.stringify({ keys: [{ ...first, kid: "a.b" }] }), "ENCRYPTION_KEYS key 0 needs a `kid` of letters, digits, - and _"],
  [JSON.stringify({ keys: [first, { ...second, k: "c2hvcnQ" }] }), "ENCRYPTION_KEYS key 1 isn't an `oct` key of 32 bytes"],
  [JSON.stringify({ keys: [{ ...first, kty: "RSA" }] }), "ENCRYPTION_KEYS key 0 isn't an `oct` key of 32 bytes"],
  [JSON.stringify({ keys: [first, { ...second, kid: "first" }] }), "Two keys in ENCRYPTION_KEYS have the same `kid`"],
])("refuses %s at startup and when encrypting", (value, message) => {
  process.env.ENCRYPTION_KEYS = value;
  expect(hasEncryptionKeys).toThrow(message);
  expect(() => encryptSecret("GEZDGNBV", "user_1")).toThrow(message);
});

test("says whether the keys are set", () => {
  expect(hasEncryptionKeys()).toBe(false);
  useKeys(first);
  expect(hasEncryptionKeys()).toBe(true);
});
