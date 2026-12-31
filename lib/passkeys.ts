import type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON, WebAuthnCredential } from "@simplewebauthn/server";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { getAppIdentity } from "@recommand/lib/app-identity";
import { z } from "zod";
import "zod-openapi/extend";

// In order of preference: ML-DSA-44, -65 and -87, which a quantum computer can't break either, then ES256,
// EdDSA and RS256, which together cover every authenticator in use. The runtime has to support ML-DSA, or a
// passkey that uses it can be added but not used.
const ALGORITHMS = [-48, -49, -50, -7, -8, -257];

// Passkeys work only on the host they were made for, so this one must not change without a plan for them
const relyingParty = () => {
  const { hostname, origin } = new URL(process.env.BASE_URL!);

  return { id: hostname, origin };
};

const base64url = z.string().regex(/^[A-Za-z0-9_-]+$/).max(16_384);

const credentialSchema = z.object({
  authenticatorAttachment: z
    .enum(["cross-platform", "platform"])
    .openapi({ ref: "PasskeyAuthenticatorAttachment" })
    .nullish()
    .transform((attachment) => attachment ?? undefined),
  clientExtensionResults: z.object({}).passthrough(),
  id: base64url,
  rawId: base64url,
  type: z.literal("public-key"),
});

/**
 * What the browser returns for a passkey that was just made.
 *
 * @see https://developer.mozilla.org/en-US/docs/Web/API/PublicKeyCredential/toJSON
 */
export const registrationCredentialSchema = credentialSchema
  .extend({
    response: z
      .object({
        attestationObject: base64url,
        clientDataJSON: base64url,
        transports: z.array(z.string().max(32)).max(10).optional(),
      })
      .openapi({ ref: "PasskeyRegistrationResponse" }),
  })
  .openapi({ ref: "PasskeyRegistrationCredential" });

/** What the browser returns when a passkey is used. */
export const authenticationCredentialSchema = credentialSchema
  .extend({
    response: z
      .object({
        authenticatorData: base64url,
        clientDataJSON: base64url,
        signature: base64url,
        userHandle: base64url.nullish().transform((handle) => handle ?? undefined),
      })
      .openapi({ ref: "PasskeyAuthenticationResponse" }),
  })
  .openapi({ ref: "PasskeyAuthenticationCredential" });

/** How the options for the browser look in the API's description: the browser defines the rest of them. */
export const passkeyCreationOptionsSchema = z.object({ challenge: z.string() }).passthrough().openapi({ ref: "PasskeyCreationOptions" });
export const passkeyRequestOptionsSchema = z.object({ challenge: z.string() }).passthrough().openapi({ ref: "PasskeyRequestOptions" });

export type RegistrationCredential = z.infer<typeof registrationCredentialSchema>;
export type AuthenticationCredential = z.infer<typeof authenticationCredentialSchema>;

export type StoredPasskey = { counter: number; credentialId: string; publicKey: string; transports: string[] };

type AllowedCredential = Pick<StoredPasskey, "credentialId" | "transports">;

const toDescriptors = (passkeys: AllowedCredential[]) => passkeys.map(({ credentialId, transports }) => ({ id: credentialId, transports }));

/** The options to make a passkey with, for `navigator.credentials.create()`. */
export const createRegistrationOptions = ({
  challenge,
  existing,
  timeout,
  user,
}: {
  challenge: string;
  existing: AllowedCredential[];
  timeout: number;
  user: { email: string; id: string };
}): Promise<PublicKeyCredentialCreationOptionsJSON> =>
  generateRegistrationOptions({
    attestationType: "none",
    // It signs in on its own: found without an email address, and unlocked by the user rather than only touched
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
    challenge: Buffer.from(challenge, "base64url"),
    // One authenticator doesn't need a second passkey for the same account
    excludeCredentials: toDescriptors(existing),
    rpID: relyingParty().id,
    rpName: getAppIdentity().name,
    supportedAlgorithmIDs: ALGORITHMS,
    timeout,
    userDisplayName: user.email,
    userID: Buffer.from(user.id),
    userName: user.email,
  });

/** The options to use a passkey with, for `navigator.credentials.get()`: any of the user's own, or one of `allowed`. */
export const createAuthenticationOptions = ({
  allowed,
  challenge,
  timeout,
}: {
  allowed?: AllowedCredential[];
  challenge: string;
  timeout: number;
}): Promise<PublicKeyCredentialRequestOptionsJSON> =>
  generateAuthenticationOptions({
    allowCredentials: allowed && toDescriptors(allowed),
    challenge: Buffer.from(challenge, "base64url"),
    rpID: relyingParty().id,
    timeout,
    userVerification: "required",
  });

/** The passkey to store for a registration, or `null` when it doesn't answer the challenge on this site. */
export const verifyRegistration = async (credential: RegistrationCredential, challenge: string): Promise<StoredPasskey | null> => {
  const { id, origin } = relyingParty();
  try {
    const { registrationInfo } = await verifyRegistrationResponse({
      expectedChallenge: challenge,
      expectedOrigin: origin,
      expectedRPID: id,
      requireUserVerification: true,
      response: credential as Parameters<typeof verifyRegistrationResponse>[0]["response"],
      supportedAlgorithmIDs: ALGORITHMS,
    });
    if (!registrationInfo) {
      return null;
    }

    return {
      counter: registrationInfo.credential.counter,
      credentialId: registrationInfo.credential.id,
      publicKey: Buffer.from(registrationInfo.credential.publicKey).toString("base64url"),
      transports: credential.response.transports ?? [],
    };
  } catch (error) {
    console.warn("A passkey registration could not be verified", error);

    return null;
  }
};

/** The passkey's new use counter, or `null` when the passkey didn't sign the challenge on this site. */
export const verifyAuthentication = async (
  credential: AuthenticationCredential,
  challenge: string,
  passkey: StoredPasskey & { userId: string }
): Promise<number | null> => {
  // The user the authenticator holds the passkey for
  // https://www.w3.org/TR/webauthn-3/#sctn-verifying-assertion
  const { userHandle } = credential.response;
  if (userHandle && Buffer.from(userHandle, "base64url").toString() !== passkey.userId) {
    return null;
  }

  const { id, origin } = relyingParty();
  try {
    const { authenticationInfo, verified } = await verifyAuthenticationResponse({
      credential: {
        counter: passkey.counter,
        id: passkey.credentialId,
        publicKey: new Uint8Array(Buffer.from(passkey.publicKey, "base64url")),
        transports: passkey.transports as WebAuthnCredential["transports"],
      },
      expectedChallenge: challenge,
      expectedOrigin: origin,
      expectedRPID: id,
      requireUserVerification: true,
      response: credential as Parameters<typeof verifyAuthenticationResponse>[0]["response"],
    });

    return verified ? authenticationInfo.newCounter : null;
  } catch (error) {
    // Also when the counter went back, which can mean that the passkey was copied
    console.warn("A passkey could not be verified", error);

    return null;
  }
};
