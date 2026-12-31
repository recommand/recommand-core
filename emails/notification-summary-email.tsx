import { formatDateRange, formatWeekday } from "@core/lib/date-format";
import { formatNumber } from "@core/lib/number-format";
import type { SummarySettings } from "@core/lib/notifications/summary-schedule";
import { fallbackT, type TranslationFunction } from "@core/lib/translations";
import { getAppIdentity } from "@recommand/lib/app-identity";
import { Column, Row } from "@react-email/components";
import {
  EmailAction,
  EmailHeading,
  EmailLayout,
  EmailLink,
  EmailStatus,
  EmailText,
  Link,
  Section,
  Text,
  baseUrl,
  colors,
} from "./components/shared";

export interface NotificationSummaryEmailProps {
  teamName: string;
  /** The newest few notifications of each kind, and how many there are in all. Empty only for a test. */
  kinds: Array<{
    label: string;
    total: number;
    items: Array<{ title: string; url?: string }>;
    /** Where all of them are listed. */
    link?: { label: string; url: string };
  }>;
  period: { start: Date; end: Date };
  /** The user can have several summaries in the team, so the email says which one this is. */
  summary: SummarySettings;
  settingsUrl: string;
  /** Opens the app in the team. */
  appUrl: string;
  language: string;
  isTest?: boolean;
  t?: TranslationFunction;
}

const line = { margin: 0, fontSize: "15px", lineHeight: "24px" };

function getTitle({ kinds, teamName, summary, language, t = fallbackT }: NotificationSummaryEmailProps) {
  const total = kinds.reduce((sum, kind) => sum + kind.total, 0);
  if (total === 0) return t`Your notifications arrive at this address`;
  const isWeekly = summary.frequency === "weekly";
  if (total === 1) {
    return isWeekly ? t`1 notification last week in ${teamName}` : t`1 new notification in ${teamName}`;
  }
  const count = formatNumber(total, language);
  return isWeekly ? t`${count} notifications last week in ${teamName}` : t`${count} new notifications in ${teamName}`;
}

function getReason({ isTest, summary, teamName, language, t = fallbackT }: NotificationSummaryEmailProps) {
  if (isTest) return t`You get this email because you asked for a test.`;
  return summary.frequency === "weekly"
    ? t`You get this every ${formatWeekday(summary.weekday, language)} about ${teamName}.`
    : t`You get this every weekday about ${teamName}.`;
}

/**
 * The summary of a user's notifications in one team: per kind the newest few,
 * how many there are, and where all of them are listed.
 */
export const NotificationSummaryEmail = (props: NotificationSummaryEmailProps) => {
  const { appUrl, isTest, kinds, language, period, settingsUrl, summary, t = fallbackT } = props;
  const dates = formatDateRange(period.start, period.end, language, { timeZone: summary.timeZone });
  const title = getTitle(props);

  return (
    <EmailLayout
      preview={title}
      t={t}
      reason={
        <>
          {getReason(props)}{" "}
          <Link href={settingsUrl} style={{ color: colors.muted, textDecoration: "underline" }}>
            {t`Change your notifications`}
          </Link>
        </>
      }
    >
      <EmailStatus>
        {isTest ? t`Test` : t`Summary`} · {summary.name}
      </EmailStatus>
      <EmailHeading>{title}</EmailHeading>
      <EmailText>
        {kinds.length > 0
          ? dates
          : t`This is a test. Nothing is waiting for this summary now, and it is not sent when there is nothing to report.`}
      </EmailText>
      {kinds.length > 0 && (
        <Section style={{ borderBottom: `1px solid ${colors.line}` }}>
          {kinds.map((kind, kindIndex) => (
            <Section key={kindIndex} style={{ borderTop: `1px solid ${colors.line}`, padding: "10px 0" }}>
              <Row>
                <Column style={{ ...line, fontWeight: 500, color: colors.ink }}>{kind.label}</Column>
                <Column align="right" style={{ ...line, fontWeight: 600, color: colors.ink, verticalAlign: "top" }}>
                  {formatNumber(kind.total, language)}
                </Column>
              </Row>
              {kind.items.map((item, index) => (
                <Text key={index} style={{ ...line, color: colors.muted }}>
                  {item.url ? <EmailLink href={item.url}>{item.title}</EmailLink> : item.title}
                </Text>
              ))}
              {kind.total > kind.items.length && (
                <Text style={{ ...line, color: colors.muted }}>
                  {t`${formatNumber(kind.total - kind.items.length, language)} more`}
                  {kind.link && (
                    <>
                      {" · "}
                      <EmailLink href={kind.link.url}>{kind.link.label}</EmailLink>
                    </>
                  )}
                </Text>
              )}
            </Section>
          ))}
        </Section>
      )}
      <EmailAction href={appUrl}>{t`Open ${getAppIdentity().name}`}</EmailAction>
    </EmailLayout>
  );
};

NotificationSummaryEmail.PreviewProps = {
  appUrl: baseUrl,
  kinds: [
    {
      items: [
        { title: "Invoice 2026-0412 to Staalbouw Lemmens was not delivered", url: `${baseUrl}/documents/sample` },
        { title: "Invoice 2026-0409 to Bakkerij De Smet was not delivered", url: `${baseUrl}/documents/sample` },
        { title: "No confirmation yet for Credit note 2026-0031", url: `${baseUrl}/documents/sample` },
      ],
      label: "Delivery problems",
      link: { label: "Open the overview", url: baseUrl },
      total: 14,
    },
    {
      items: [{ title: "The verification of Havenlijn Transport was rejected", url: `${baseUrl}/companies/sample` }],
      label: "Companies that need verification",
      total: 1,
    },
  ],
  language: "en",
  period: { end: new Date("2027-01-04T07:00:00Z"), start: new Date("2026-12-28T07:00:00Z") },
  settingsUrl: `${baseUrl}/settings/notifications`,
  summary: { frequency: "weekly", hour: 8, name: "Weekly", timeZone: "Europe/Brussels", weekday: 1 },
  teamName: "Noordhaven Logistics",
} satisfies NotificationSummaryEmailProps;

export default NotificationSummaryEmail;

export const subject = (props: NotificationSummaryEmailProps) => {
  const { isTest, summary, t = fallbackT } = props;
  return isTest ? t`Test: ${getTitle(props)}` : `${summary.name}: ${getTitle(props)}`;
};
