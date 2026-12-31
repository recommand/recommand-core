import { getAppIdentity } from "@recommand/lib/app-identity";
import { EmailAction, EmailHeading, EmailLayout, EmailNote, EmailStatus, EmailText, baseUrl } from "./components/shared";
import { fallbackT, type TranslationFunction } from "@core/lib/translations";

export type TwoFactorChange =
  | "disabled"
  | "enabled"
  | "passkey_added"
  | "passkey_removed"
  | "password_changed"
  | "password_removed"
  | "password_set"
  | "recovery_codes_replaced"
  | "reset"
  | "totp_added"
  | "totp_removed";

interface TwoFactorChangedEmailProps {
  change: TwoFactorChange;
  accountLink: string;
  factorName?: string;
  /** False for a user who logs in with a passkey only. */
  hasPassword?: boolean;
  t?: TranslationFunction;
}

const heading = (change: TwoFactorChange, hasPassword: boolean, t: TranslationFunction) =>
  ({
    disabled: t`Two-factor authentication is off`,
    enabled: hasPassword ? t`Two-factor authentication is on` : t`You log in with a passkey`,
    passkey_added: t`Passkey added`,
    passkey_removed: t`Passkey removed`,
    password_changed: t`Password changed`,
    password_removed: t`Password removed`,
    password_set: t`Password set`,
    recovery_codes_replaced: t`New recovery codes`,
    reset: hasPassword ? t`Two-factor authentication is off` : t`Your passkeys were removed`,
    totp_added: t`Authenticator app added`,
    totp_removed: t`Authenticator app removed`,
  })[change];

const isWarning = (change: TwoFactorChange) => change === "disabled" || change === "reset";

/**
 * A new password doesn't take away a factor someone else added, so removing that comes first. With the
 * first factor in someone else's hands, the user can't log in to do either.
 */
const adviceIfNotYou = (change: TwoFactorChange, factorName: string, hasPassword: boolean, t: TranslationFunction) => {
  if (change === "passkey_added" || change === "totp_added") {
    return hasPassword
      ? t`If this wasn't you, remove "${factorName}" from your account right away, change your password and contact support.`
      : t`If this wasn't you, remove "${factorName}" from your account right away and contact support.`;
  }

  // Whoever made the change chose a password the user doesn't know, and ended the user's other sessions
  if (change === "password_changed" || change === "password_set") {
    return t`If this wasn't you, reset your password right away with "Forgot your password?" on the login page and contact support.`;
  }

  return hasPassword && change !== "enabled"
    ? t`If this wasn't you, change your password right away and contact support.`
    : t`If this wasn't you, contact support right away.`;
};

export const TwoFactorChangedEmail = ({ change, accountLink, factorName = "", hasPassword = true, t = fallbackT }: TwoFactorChangedEmailProps) => {
  const appName = getAppIdentity().name;

  return (
    <EmailLayout
      preview={heading(change, hasPassword, t)}
      reason={t`You receive this email because the security of your ${appName} account changed.`}
      t={t}
    >
      <EmailStatus tone={isWarning(change) ? "warning" : "signal"}>{t`Account security`}</EmailStatus>
      <EmailHeading>{heading(change, hasPassword, t)}</EmailHeading>
      <EmailText>
        {
          {
            disabled: t`Two-factor authentication was turned off for your ${appName} account. From now on your password is enough to log in.`,
            enabled: hasPassword
              ? t`Two-factor authentication was turned on for your ${appName} account. Logging in with your password now also asks for a second factor. Keep your recovery codes somewhere safe: they let you in when you lose your device.`
              : t`From now on you log in to ${appName} with a passkey, without a password. Keep your recovery codes somewhere safe: you need one to log in when you lose your passkey.`,
            passkey_added: t`The passkey "${factorName}" was added to your ${appName} account. It can be used to log in without your password.`,
            passkey_removed: t`The passkey "${factorName}" was removed from your ${appName} account and can no longer be used to log in.`,
            password_changed: t`The password of your ${appName} account was changed. You were signed out everywhere else.`,
            password_removed: t`The password was removed from your ${appName} account. From now on you log in with a passkey. Keep your recovery codes somewhere safe: you need one when you lose your passkey.`,
            password_set: t`A password was set for your ${appName} account. It can now be used to log in, together with your second factor.`,
            recovery_codes_replaced: t`New recovery codes were made for your ${appName} account. The ones you had no longer work.`,
            reset: hasPassword
              ? t`Our support team turned off two-factor authentication for your ${appName} account and signed you out everywhere. Log in with your password and set it up again.`
              : t`Our support team removed the passkeys from your ${appName} account and signed you out everywhere. Choose "Forgot your password?" on the login page to get back in.`,
            totp_added: t`The authenticator app "${factorName}" was added to your ${appName} account. Its codes can now be used as your second factor.`,
            totp_removed: t`The authenticator app "${factorName}" was removed from your ${appName} account. Its codes no longer work.`,
          }[change]
        }
      </EmailText>
      <EmailAction href={accountLink}>{t`Go to your account`}</EmailAction>
      <EmailNote>
        {adviceIfNotYou(change, factorName, hasPassword, t)}
      </EmailNote>
    </EmailLayout>
  );
};

TwoFactorChangedEmail.PreviewProps = {
  change: "enabled",
  accountLink: `${baseUrl}/account`,
} as TwoFactorChangedEmailProps;

export default TwoFactorChangedEmail;

export const subject = ({
  change,
  hasPassword = true,
  t = fallbackT,
}: {
  change: TwoFactorChange;
  hasPassword?: boolean;
  t?: TranslationFunction;
}) => heading(change, hasPassword, t);
