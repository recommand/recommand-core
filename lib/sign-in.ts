import type { Login } from "@core/api/login";
import { toRequestCredential } from "@core/lib/passkey-actions";
import { rc } from "@recommand/lib/client";
import { stringifyActionFailure } from "@recommand/lib/utils";
import {
  type AuthenticationResponseJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  startAuthentication,
} from "@simplewebauthn/browser";

const client = rc<Login>("core");

/** A sign-in with the right password, which a second factor has to finish. */
export type PendingLogin = {
  challenge: string;
  methods: ("passkey" | "recovery_code" | "totp")[];
  passkeyOptions: PublicKeyCredentialRequestOptionsJSON | null;
};

/** The server refused the code or passkey, with a message for the user. */
export class LoginRefusedError extends Error {}

/** The sign-in took too long or was already finished, so it has to start again. */
export class LoginExpiredError extends LoginRefusedError {}

const refuse = (data: { code?: string; errors: Parameters<typeof stringifyActionFailure>[0] }): never => {
  const message = stringifyActionFailure(data.errors);
  throw data.code === "challenge_expired" ? new LoginExpiredError(message) : new LoginRefusedError(message);
};

/** Finishes signing in with a code of an authenticator app or a recovery code. */
export const finishLoginWithCode = async (login: PendingLogin, code: string): Promise<{ recoveryCodesLeft: number | null }> => {
  const response = await client.auth.login["two-factor"].$post({ json: { challenge: login.challenge, code } });
  const data = await response.json();

  return data.success ? { recoveryCodesLeft: data.recoveryCodesLeft } : refuse(data);
};

/** Finishes signing in with a passkey as the second factor. */
export const finishLoginWithPasskey = async (login: PendingLogin): Promise<void> => {
  if (!login.passkeyOptions) {
    throw new Error("This user has no passkey");
  }

  const credential = await startAuthentication({ optionsJSON: login.passkeyOptions });
  const response = await client.auth.login["two-factor"].passkey.$post({ json: { challenge: login.challenge, credential: toRequestCredential(credential) } });
  const data = await response.json();
  if (!data.success) {
    refuse(data);
  }
};

const signInWithCredential = async (challenge: string, credential: AuthenticationResponseJSON): Promise<void> => {
  const response = await client.auth.passkey.$post({ json: { challenge, credential: toRequestCredential(credential) } });
  const data = await response.json();
  if (!data.success) {
    refuse(data);
  }
};

const fetchPasskeyOptions = async (): Promise<PublicKeyCredentialRequestOptionsJSON> => {
  const response = await client.auth.passkey.options.$post();
  const data = await response.json();

  if (!data.success) {
    throw new Error(stringifyActionFailure(data.errors));
  }

  return data.options as unknown as PublicKeyCredentialRequestOptionsJSON;
};

/** Signs in with a passkey the user picks, and without a password. */
export const loginWithPasskey = async (): Promise<void> => {
  const optionsJSON = await fetchPasskeyOptions();
  await signInWithCredential(optionsJSON.challenge, await startAuthentication({ optionsJSON }));
};

/**
 * Offers the user's passkeys in the browser's suggestions for the email field, and signs in with the one
 * they pick. Waits for as long as they don't, until another passkey prompt takes over.
 */
export const loginWithSuggestedPasskey = async (isCancelled: () => boolean): Promise<boolean> => {
  const optionsJSON = await fetchPasskeyOptions();
  if (isCancelled()) {
    return false;
  }

  await signInWithCredential(optionsJSON.challenge, await startAuthentication({ optionsJSON, useBrowserAutofill: true }));

  return true;
};
