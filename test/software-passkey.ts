import { isoCBOR } from "@simplewebauthn/server/helpers";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";

const USER_PRESENT = 0x01;
const USER_VERIFIED = 0x04;
const HAS_CREDENTIAL = 0x40;

const ML_DSA_IDS = { "ml-dsa-44": -48, "ml-dsa-65": -49, "ml-dsa-87": -50 } as const;
export type PasskeyAlgorithm = "ES256" | keyof typeof ML_DSA_IDS;

const fromBase64url = (data: string) => new Uint8Array(Buffer.from(data, "base64url"));
const base64url = (data: Uint8Array | string) => Buffer.from(data).toString("base64url");
const sha256 = (data: Uint8Array | string) => createHash("sha256").update(data).digest();
const uint = (value: number, bytes: number) => {
  const buffer = Buffer.alloc(bytes);
  buffer.writeUIntBE(value, 0, bytes);

  return buffer;
};

// The public key as COSE writes it: RFC 9053, section 7.1.1 for ES256, and RFC 9964 for ML-DSA
const createKey = (algorithm: PasskeyAlgorithm) => {
  if (algorithm === "ES256") {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const { x, y } = publicKey.export({ format: "jwk" });
    const coseKey = new Map<number, number | Uint8Array<ArrayBuffer>>([[1, 2], [3, -7], [-1, 1], [-2, fromBase64url(x!)], [-3, fromBase64url(y!)]]);

    return { coseKey, sign: (data: Buffer) => sign("sha256", data, privateKey) };
  }

  const { privateKey, publicKey } = generateKeyPairSync(algorithm);
  const { pub } = publicKey.export({ format: "jwk" }) as { pub: string };
  const coseKey = new Map<number, number | Uint8Array<ArrayBuffer>>([[1, 7], [3, ML_DSA_IDS[algorithm]], [-1, fromBase64url(pub)]]);

  return { coseKey, sign: (data: Buffer) => sign(null, data, privateKey) };
};

/**
 * A passkey that lives in the test instead of in a device, and answers the way a browser would.
 *
 * @see https://www.w3.org/TR/webauthn-3/#sctn-authenticator-data
 */
export const createSoftwarePasskey = ({
  algorithm = "ES256",
  origin,
  userId,
}: {
  algorithm?: PasskeyAlgorithm;
  origin: string;
  userId: string;
}) => {
  const key = createKey(algorithm);
  const id = randomBytes(16);
  let counter = 0;

  const clientData = (type: string, challenge: string, clientOrigin: string) =>
    Buffer.from(JSON.stringify({ challenge, crossOrigin: false, origin: clientOrigin, type }));
  const authenticatorData = (flags: number, extra = Buffer.alloc(0)) =>
    Buffer.concat([sha256(new URL(origin).hostname), uint(flags, 1), uint(counter, 4), extra]);
  const credential = { clientExtensionResults: {}, id: base64url(id), rawId: base64url(id), type: "public-key" as const };

  return {
    id: base64url(id),
    create: (challenge: string, { from = origin, userVerified = true } = {}) => {
      const authData = authenticatorData(
        USER_PRESENT | (userVerified ? USER_VERIFIED : 0) | HAS_CREDENTIAL,
        Buffer.concat([Buffer.alloc(16), uint(id.length, 2), id, isoCBOR.encode(key.coseKey)])
      );
      const attestation = isoCBOR.encode(
        new Map<string, unknown>([
          ["fmt", "none"],
          ["attStmt", new Map()],
          ["authData", new Uint8Array(authData)],
        ]) as Parameters<typeof isoCBOR.encode>[0]
      );

      return {
        ...credential,
        response: {
          attestationObject: base64url(attestation),
          clientDataJSON: base64url(clientData("webauthn.create", challenge, from)),
          transports: ["internal"],
        },
      };
    },
    get: (challenge: string, { from = origin, userHandle = userId, userVerified = true } = {}) => {
      counter += 1;
      const client = clientData("webauthn.get", challenge, from);
      const authData = authenticatorData(USER_PRESENT | (userVerified ? USER_VERIFIED : 0));

      return {
        ...credential,
        response: {
          authenticatorData: base64url(authData),
          clientDataJSON: base64url(client),
          signature: base64url(key.sign(Buffer.concat([authData, sha256(client)]))),
          userHandle: base64url(userHandle),
        },
      };
    },
    /** A copy of the passkey elsewhere, which doesn't know how often the original was used. */
    rewind: () => {
      counter = 0;
    },
  };
};
