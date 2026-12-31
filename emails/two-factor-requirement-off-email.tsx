import { getAppIdentity } from "@recommand/lib/app-identity";
import { EmailAction, EmailHeading, EmailLayout, EmailNote, EmailStatus, EmailText, baseUrl } from "./components/shared";
import { fallbackT, type TranslationFunction } from "@core/lib/translations";

type TwoFactorRequirementOffEmailProps = {
  /** The email address of whoever turned the requirement off. */
  changedBy: string | null;
  t?: TranslationFunction;
  teamLink: string;
  teamName: string;
};

export const TwoFactorRequirementOffEmail = ({ changedBy, t = fallbackT, teamLink, teamName }: TwoFactorRequirementOffEmailProps) => {
  const appName = getAppIdentity().name;

  return (
    <EmailLayout
      preview={t`Two-factor authentication is no longer required`}
      reason={t`You receive this email because you manage ${teamName} on ${appName}.`}
      t={t}
    >
      <EmailStatus tone="warning">{t`Team security`}</EmailStatus>
      <EmailHeading>{t`Two-factor authentication is no longer required`}</EmailHeading>
      <EmailText>
        {changedBy
          ? t`${changedBy} turned off the two-factor authentication requirement of ${teamName}. From now on its members can act in the team after logging in with their password alone.`
          : t`The two-factor authentication requirement of ${teamName} was turned off. From now on its members can act in the team after logging in with their password alone.`}
      </EmailText>
      <EmailAction href={teamLink}>{t`Go to the team`}</EmailAction>
      <EmailNote>{t`If this wasn't meant to happen, turn the requirement back on and contact support.`}</EmailNote>
    </EmailLayout>
  );
};

TwoFactorRequirementOffEmail.PreviewProps = {
  changedBy: "els@example.com",
  teamLink: `${baseUrl}/team`,
  teamName: "Noordhaven Logistics",
} as TwoFactorRequirementOffEmailProps;

export default TwoFactorRequirementOffEmail;

export const subject = ({ t = fallbackT }: { t?: TranslationFunction }) => t`Two-factor authentication is no longer required`;
