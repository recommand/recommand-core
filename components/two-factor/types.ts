import type { TwoFactor } from "@core/api/two-factor";
import { rc } from "@recommand/lib/client";

export const twoFactorClient = rc<TwoFactor>("core");

export type SecondFactor = { createdAt: string; id: string; lastUsedAt: string | null; name: string };

/** What the user can confirm a change to how they log in with. */
export type ConfirmationMethod = "code" | "passkey" | "password";

export type TwoFactorState = {
  confirmationMethods: ConfirmationMethod[];
  passkeys: SecondFactor[];
  recoveryCodesLeft: number;
  totpAuthenticators: SecondFactor[];
};
