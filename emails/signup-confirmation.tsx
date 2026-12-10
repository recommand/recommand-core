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

interface EmailConfirmationProps {
  firstName: string | null;
  confirmationUrl: string;
  t?: TranslationFunction;
}

export const SignupEmailConfirmation = ({
  firstName,
  confirmationUrl,
  t = fallbackT,
}: EmailConfirmationProps) => {
  const appName = getAppIdentity().name;
  return (
    <EmailLayout
      preview={t`Confirm your email address`}
      reason={t`You receive this email because this address was used to sign up for ${appName}.`}
      t={t}
    >
      <EmailStatus tone="outline">{t`Confirm your email`}</EmailStatus>
      <EmailHeading>{t`Confirm your email address to start using ${appName}`}</EmailHeading>
      <EmailText>
        {firstName
          ? t`Hello ${firstName}, thank you for signing up for ${appName}. Please confirm your email address to get started.`
          : t`Hello, thank you for signing up for ${appName}. Please confirm your email address to get started.`}
      </EmailText>
      <EmailAction href={confirmationUrl}>{t`Confirm email address`}</EmailAction>
      <EmailNote>
        {t`If you didn't create an account, you can safely ignore this email.`}{" "}
        {t`If the button does not work, copy this link:`}{" "}
        <EmailLink href={confirmationUrl}>{confirmationUrl}</EmailLink>
      </EmailNote>
    </EmailLayout>
  );
};

SignupEmailConfirmation.PreviewProps = {
  firstName: "Lien",
  confirmationUrl: `${baseUrl}/email-confirmation/sample-token`,
} as EmailConfirmationProps;

export default SignupEmailConfirmation;

export const subject = (props: { t?: TranslationFunction }) => {
  const t = props.t ?? fallbackT;
  return t`Confirm your email address`;
};
