import { getAppIdentity } from "@recommand/lib/app-identity";
import {
  EmailCode,
  EmailDetails,
  EmailHeading,
  EmailLayout,
  EmailStatus,
  EmailText,
} from "./components/shared";
import { fallbackT, type TranslationFunction } from "@core/lib/translations";

interface RuleTestEmailProps {
  ruleName: string;
  /** The event type as the rule editor names it, such as "Document received". */
  eventLabel: string;
  /** The event's name in webhooks, such as `document.received`. */
  eventName: string;
  /** The sample event's payload, as JSON. */
  payload: string;
  t?: TranslationFunction;
}

/** What an email action sends for "Send test event": a test, with the sample event. */
export const RuleTestEmail = ({
  ruleName = "Rule",
  eventLabel = "Event",
  eventName = "event",
  payload = "{}",
  t = fallbackT,
}: RuleTestEmailProps) => {
  const appName = getAppIdentity().name;
  return (
    <EmailLayout
      preview={t`Test event for the rule ${ruleName}`}
      reason={t`You receive this email because someone sent a test event for an automation rule on ${appName} that emails this address.`}
      t={t}
    >
      <EmailStatus tone="outline">{t`Test`}</EmailStatus>
      <EmailHeading>{t`Test event for ${ruleName}`}</EmailHeading>
      <EmailText>
        {t`This is a test. The rule sends this email to check that its address works; nothing happened to a real document or company. When a real event matches the rule, you get its own email.`}
      </EmailText>
      <EmailDetails
        items={[
          { label: t`Rule`, value: ruleName },
          { label: t`Event`, value: eventLabel },
          { label: t`Event name`, value: eventName, mono: true },
        ]}
      />
      <EmailCode>{payload}</EmailCode>
    </EmailLayout>
  );
};

RuleTestEmail.PreviewProps = {
  ruleName: "Notify accounting",
  eventLabel: "Document received",
  eventName: "document.received",
  payload: JSON.stringify({ companyId: "c_01H8PQ3VXA", docType: "invoice" }, null, 2),
} as RuleTestEmailProps;

export default RuleTestEmail;

export const subject = (props: { ruleName: string; t?: TranslationFunction }) => {
  const t = props.t ?? fallbackT;
  return t`[Test] ${props.ruleName}`;
};
