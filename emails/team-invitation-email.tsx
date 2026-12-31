import { getAppIdentity } from "@recommand/lib/app-identity";
import {
  EmailAction,
  EmailDetails,
  EmailHeading,
  EmailLayout,
  EmailStatus,
  EmailText,
  baseUrl,
} from "./components/shared";
import { fallbackT, type TranslationFunction } from "@core/lib/translations";

interface TeamInvitationEmailProps {
  firstName: string | null;
  teamName: string;
  resetPasswordLink: string;
  /** The email address of whoever sent the invitation. */
  invitedBy?: string | null;
  /** The invited email address. */
  email?: string | null;
  /** The names of the roles the invited member gets in the team. */
  roles?: string[];
  t?: TranslationFunction;
}

export const TeamInvitationEmail = ({
  firstName,
  teamName = "Team",
  resetPasswordLink = "https://example.com/reset-password/token",
  invitedBy,
  email,
  roles = [],
  t = fallbackT,
}: TeamInvitationEmailProps) => {
  const appName = getAppIdentity().name;
  return (
    <EmailLayout
      preview={t`You've been invited to join ${teamName} on ${appName}`}
      reason={
        email
          ? t`You receive this email because someone invited ${email} to a team on ${appName}.`
          : t`You receive this email because someone invited you to a team on ${appName}.`
      }
      t={t}
    >
      <EmailStatus tone="outline">{t`Invitation`}</EmailStatus>
      <EmailHeading>{t`You're invited to ${teamName}`}</EmailHeading>
      <EmailText>
        {firstName
          ? t`Hello ${firstName}, you've been invited to join ${teamName} on ${appName}. We've created an account for you; set a password to get started.`
          : t`Hello, you've been invited to join ${teamName} on ${appName}. We've created an account for you; set a password to get started.`}
      </EmailText>
      <EmailDetails
        items={[
          { label: t`Team`, value: teamName },
          { label: t`Invited by`, value: invitedBy },
          { label: roles.length === 1 ? t`Role` : t`Roles`, value: roles.join(", ") },
          { label: t`Expires`, value: t`In 7 days` },
        ]}
      />
      <EmailAction href={resetPasswordLink} note={t`After 7 days, ask your administrator to resend`}>
        {t`Set your password`}
      </EmailAction>
    </EmailLayout>
  );
};

TeamInvitationEmail.PreviewProps = {
  firstName: "Lien",
  teamName: "Noordhaven Logistics",
  invitedBy: "els@example.com",
  email: "lien@example.com",
  roles: ["Support agent", "Subscription manager"],
  resetPasswordLink: `${baseUrl}/reset-password/sample-token`,
} as TeamInvitationEmailProps;

export default TeamInvitationEmail;

export const subject = (props: { teamName: string; t?: TranslationFunction }) => {
  const t = props.t ?? fallbackT;
  return t`You've been invited to join ${props.teamName} on ${getAppIdentity().name}`;
};
