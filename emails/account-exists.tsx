import { Section, Text } from "@react-email/components";
import { Button, EmailLayout, EmailHeading, EmailLink, InfoSection, baseUrl } from "./components/shared";
import { fallbackT, type TranslationFunction } from "@core/lib/translations";

interface AccountExistsEmailProps {
  firstName: string | null;
  loginUrl: string;
  resetPasswordUrl: string;
  t?: TranslationFunction;
}

export const AccountExistsEmail = ({
  firstName,
  loginUrl,
  resetPasswordUrl,
  t = fallbackT,
}: AccountExistsEmailProps) => (
  <EmailLayout preview={t`You already have a Recommand account`} t={t}>
    <EmailHeading>{t`You already have an account`}</EmailHeading>
    <Text className="mb-4">{firstName ? t`Hello ${firstName},` : t`Hello,`}</Text>
    <Text className="mb-4">
      {t`Someone tried to sign up for Recommand with this email address, but it already has an account. Log in to continue.`}
    </Text>
    <Section className="my-6 text-center">
      <Button variant="primary" href={loginUrl}>
        {t`Log in`}
      </Button>
    </Section>
    <Text className="mb-4">
      {t`Forgot your password, or never set one?`}{" "}
      <EmailLink href={resetPasswordUrl}>{t`Reset your password`}</EmailLink>
    </Text>
    <InfoSection>
      <Text className="my-1 text-sm">
        {t`If you didn't try to sign up, you can safely ignore this email.`}
      </Text>
    </InfoSection>
  </EmailLayout>
);

AccountExistsEmail.PreviewProps = {
  firstName: "Max",
  loginUrl: `${baseUrl}/login`,
  resetPasswordUrl: `${baseUrl}/reset-password`,
} as AccountExistsEmailProps;

export default AccountExistsEmail;

export const subject = (props: { t?: TranslationFunction }) => {
  const t = props.t ?? fallbackT;
  return t`You already have a Recommand account`;
};
