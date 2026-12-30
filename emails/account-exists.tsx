import { getAppIdentity } from "@recommand/lib/app-identity";
import {
  EmailAction,
  EmailHeading,
  EmailLayout,
  EmailLink,
  EmailNote,
  EmailStatus,
  EmailText,
  baseUrl,
} from "./components/shared";
import { fallbackT, type TranslationFunction } from "@core/lib/translations";

interface AccountExistsEmailProps {
  firstName: string | null;
  loginUrl: string;
  resetPasswordUrl: string;
  t?: TranslationFunction;
}

/**
 * The main action is a password reset instead of logging in: it also lets in an owner who never confirmed
 * their address or never chose a password, and so has nothing to log in with yet.
 */
export const AccountExistsEmail = ({
  firstName,
  loginUrl,
  resetPasswordUrl,
  t = fallbackT,
}: AccountExistsEmailProps) => {
  const appName = getAppIdentity().name;
  return (
    <EmailLayout
      preview={t`You already have a ${appName} account`}
      reason={t`You receive this email because this address was used to sign up for ${appName}.`}
      t={t}
    >
      <EmailStatus tone="outline">{t`Existing account`}</EmailStatus>
      <EmailHeading>{t`You already have a ${appName} account`}</EmailHeading>
      <EmailText>
        {firstName
          ? t`Hello ${firstName}, someone tried to sign up for ${appName} with this email address, but it already has an account. Can't log in, or never chose a password? Set a new one.`
          : t`Hello, someone tried to sign up for ${appName} with this email address, but it already has an account. Can't log in, or never chose a password? Set a new one.`}
      </EmailText>
      <EmailText>
        {t`Still know how you log in?`} <EmailLink href={loginUrl}>{t`Log in`}</EmailLink>
      </EmailText>
      <EmailAction href={resetPasswordUrl}>{t`Reset password`}</EmailAction>
      <EmailNote>
        {t`If you didn't try to sign up, you can safely ignore this email.`}{" "}
        {t`If the button does not work, copy this link:`}{" "}
        <EmailLink href={resetPasswordUrl}>{resetPasswordUrl}</EmailLink>
      </EmailNote>
    </EmailLayout>
  );
};

AccountExistsEmail.PreviewProps = {
  firstName: "Lien",
  loginUrl: `${baseUrl}/login`,
  resetPasswordUrl: `${baseUrl}/reset-password`,
} as AccountExistsEmailProps;

export default AccountExistsEmail;

export const subject = (props: { t?: TranslationFunction }) => {
  const t = props.t ?? fallbackT;
  return t`You already have a ${getAppIdentity().name} account`;
};
