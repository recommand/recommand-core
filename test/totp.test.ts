import { describe, expect, test } from "bun:test";
import { createTotpSecret, findTotpStep, totpCode, totpStep, totpUri } from "../lib/totp";

// "12345678901234567890" in base32, the secret of the test vectors
const SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"; // gitleaks:allow: published in RFC 6238

describe("codes of authenticator apps", () => {
  // The last 6 digits of the SHA-1 vectors in RFC 6238, appendix B
  test.each([
    [59, "287082"],
    [1111111109, "081804"],
    [1111111111, "050471"],
    [1234567890, "005924"],
    [2000000000, "279037"],
    [20000000000, "353130"],
  ])("follow RFC 6238 at %i seconds", (seconds, code) => {
    expect(totpCode(SECRET, totpStep(seconds * 1_000))).toBe(code);
  });

  test("pass one step early or late, and no further", () => {
    const now = 1_900_000_000_000;
    const step = totpStep(now);
    for (const drift of [-1, 0, 1]) {
      expect(findTotpStep(SECRET, totpCode(SECRET, step + drift), now)).toBe(step + drift);
    }
    for (const drift of [-2, 2]) {
      expect(findTotpStep(SECRET, totpCode(SECRET, step + drift), now)).toBeNull();
    }
  });

  test("must be 6 digits", () => {
    for (const code of ["", "12345", "1234567", "12345a", "１２３４５６", "XXXX-XXXX-XXXX-XXXX"]) {
      expect(findTotpStep(SECRET, code)).toBeNull();
    }
  });

  test("a new secret works, and is another one each time", () => {
    const secret = createTotpSecret();
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(createTotpSecret()).not.toBe(secret);
    expect(findTotpStep(secret, totpCode(secret, totpStep()))).not.toBeNull();
  });

  test("the QR code names the app and the account", () => {
    const uri = totpUri({ accountName: "anna+test@acme.example", issuer: "Example App", secret: SECRET });
    expect(uri).toStartWith("otpauth://totp/Example%20App:anna%2Btest%40acme.example?");
    expect(uri).not.toContain("+");
    expect(Object.fromEntries(new URL(uri).searchParams)).toEqual({
      algorithm: "SHA1",
      digits: "6",
      issuer: "Example App",
      period: "30",
      secret: SECRET,
    });
  });
});
