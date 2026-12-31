import type { TwoFactor } from "@core/api/two-factor";
import { describePasskeyError } from "@core/lib/passkey-errors";
import type { TranslationFunction } from "@core/lib/translations";
import { describeUserAgent } from "@core/lib/user-agent";
import { rc } from "@recommand/lib/client";
import { stringifyActionFailure } from "@recommand/lib/utils";
import {
  type AuthenticationResponseJSON,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
  startAuthentication,
  startRegistration,
} from "@simplewebauthn/browser";

const client = rc<TwoFactor>("core");

type RequestCredential<T> = Omit<T, "clientExtensionResults"> & { clientExtensionResults: Record<string, unknown> };

type PasskeyConfirmation = { passkey: { challenge: string; credential: RequestCredential<AuthenticationResponseJSON> } };

/** What proves that a change to how the user logs in is made by them. */
export type Confirmation = { code: string } | PasskeyConfirmation | { password: string };

/** A copy of the extension results has a type that fits the request's schema, unlike the library's own. */
export const toRequestCredential = <T extends AuthenticationResponseJSON | RegistrationResponseJSON>({
  clientExtensionResults,
  ...credential
}: T): RequestCredential<T> => ({ ...credential, clientExtensionResults: { ...clientExtensionResults } });

/** A name for a passkey made in this browser, for the user to recognize it by. */
export const suggestPasskeyName = (t: TranslationFunction): string => {
  const { browser, system } = describeUserAgent(navigator.userAgent);

  return browser && system ? t`${browser} on ${system}` : t`Passkey`;
};

/** Has the user confirm a change with one of their passkeys. */
export const confirmWithPasskey = async (t: TranslationFunction): Promise<PasskeyConfirmation> => {
  const response = await client.account.confirmation.passkey.$post();
  const data = await response.json();
  if (!data.success) {
    throw new Error(stringifyActionFailure(data.errors));
  }

  const optionsJSON = data.options as unknown as PublicKeyCredentialRequestOptionsJSON;
  try {
    const credential = await startAuthentication({ optionsJSON });

    return { passkey: { challenge: optionsJSON.challenge, credential: toRequestCredential(credential) } };
  } catch (error) {
    throw new Error(describePasskeyError(error, t));
  }
};

/** Starts adding a passkey. A new account, with no way to log in yet, has nothing to confirm it with. */
export const startPasskeySetup = async (confirmation: Confirmation | null): Promise<PublicKeyCredentialCreationOptionsJSON> => {
  const response = await client.account.passkeys.setup.$post({ json: { confirmation } });
  const data = await response.json();
  if (!data.success) {
    throw new Error(stringifyActionFailure(data.errors));
  }

  return data.options as unknown as PublicKeyCredentialCreationOptionsJSON;
};

/** The server refused the passkey, so adding it has to start again. */
export class PasskeyRefusedError extends Error {}

/** Has the browser make the passkey and adds it. Returns the recovery codes when it's the user's first second factor. */
export const createPasskey = async (
  optionsJSON: PublicKeyCredentialCreationOptionsJSON,
  name: string,
  t: TranslationFunction
): Promise<string[] | null> => {
  let credential: RegistrationResponseJSON;
  try {
    credential = await startRegistration({ optionsJSON });
  } catch (error) {
    throw new Error(describePasskeyError(error, t));
  }

  const response = await client.account.passkeys.$post({
    json: { challenge: optionsJSON.challenge, credential: toRequestCredential(credential), name },
  });
  const data = await response.json();
  if (!data.success) {
    throw new PasskeyRefusedError(stringifyActionFailure(data.errors));
  }

  return data.recoveryCodes;
};
