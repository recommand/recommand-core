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

interface PasswordResetEmailProps {
  firstName: string | null;
  resetPasswordLink: string;
  t?: TranslationFunction;
}

export const PasswordResetEmail = ({
  firstName,
  resetPasswordLink,
  t = fallbackT,
}: PasswordResetEmailProps) => {
  const appName = getAppIdentity().name;
  return (
    <EmailLayout
      preview={t`Reset your ${appName} password`}
      reason={t`You receive this email because a password reset was requested for your ${appName} account.`}
      t={t}
    >
      <EmailStatus tone="outline">{t`Password reset`}</EmailStatus>
      <EmailHeading>{t`Reset your ${appName} password`}</EmailHeading>
      <EmailText>
        {firstName
          ? t`Hello ${firstName}, we received a request to reset your password for your ${appName} account.`
          : t`Hello, we received a request to reset your password for your ${appName} account.`}
      </EmailText>
      <EmailAction href={resetPasswordLink} note={t`The link expires after 1 hour for security reasons`}>
        {t`Reset password`}
      </EmailAction>
      <EmailNote>
        {t`If you didn't request this, you can safely ignore this email.`}{" "}
        {t`If the button does not work, copy this link:`}{" "}
        <EmailLink href={resetPasswordLink}>{resetPasswordLink}</EmailLink>
      </EmailNote>
    </EmailLayout>
  );
};

PasswordResetEmail.PreviewProps = {
  firstName: "Lien",
  resetPasswordLink: `${baseUrl}/reset-password/sample-token`,
} as PasswordResetEmailProps;

export default PasswordResetEmail;

export const subject = (props: { t?: TranslationFunction }) => {
  const t = props.t ?? fallbackT;
  return t`Reset your ${getAppIdentity().name} password`;
};
