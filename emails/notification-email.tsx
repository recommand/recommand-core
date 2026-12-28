import { fallbackT, type TranslationFunction } from "@core/lib/translations";
import type { NotificationContent, NotificationDelivery } from "@core/lib/notifications/types";
import {
  Button,
  EmailDetails,
  EmailHeading,
  EmailLayout,
  EmailLink,
  EmailNote,
  EmailStatus,
  EmailText,
  InfoSection,
  Link,
  Section,
  Text,
  baseUrl,
  colors,
} from "./components/shared";

export interface NotificationEmailProps {
  content: NotificationContent;
  actions: NotificationDelivery["actions"];
  settingsUrl: string;
  t?: TranslationFunction;
}

/** Makes an app path such as `/documents/1` absolute, for use in an email. */
export function absoluteUrl(url: string) {
  return /^https?:\/\//.test(url) ? url : `${baseUrl}${url.startsWith("/") ? "" : "/"}${url}`;
}

/**
 * The one email layout of all notifications: an eyebrow, the title, a summary,
 * a table of fields, the list of a grouped message, a note, the action buttons
 * and why the user gets it.
 */
export const NotificationEmail = ({ content, actions, settingsUrl, t = fallbackT }: NotificationEmailProps) => (
  <EmailLayout
    preview={content.summary ?? content.title}
    t={t}
    reason={
      <>
        {content.explanation && `${content.explanation} `}
        <Link href={settingsUrl} style={{ color: colors.muted, textDecoration: "underline" }}>
          {t`Change which messages you get`}
        </Link>
      </>
    }
  >
    {content.eyebrow && <EmailStatus tone="warning">{content.eyebrow}</EmailStatus>}
    <EmailHeading>{content.title}</EmailHeading>
    {content.summary && <EmailText>{content.summary}</EmailText>}
    <EmailDetails
      items={(content.fields ?? []).map((field) => ({
        label: field.label,
        value: Array.isArray(field.value)
          ? field.value.map((line, index) => <div key={index}>{line}</div>)
          : field.value,
        mono: field.style === "mono",
        strong: field.style === "strong",
      }))}
    />
    {content.list && (
      <Section style={{ margin: "16px 0 0", borderBottom: `1px solid ${colors.line}` }}>
        {content.list.items.map((item, index) => (
          <Section key={index} style={{ borderTop: `1px solid ${colors.line}` }}>
            <Text style={{ margin: 0, padding: "12px 0", fontSize: "15px", lineHeight: "20px" }}>
              {item.url ? <EmailLink href={absoluteUrl(item.url)}>{item.title}</EmailLink> : item.title}
            </Text>
          </Section>
        ))}
        {content.list.total > content.list.items.length && (
          <Section style={{ borderTop: `1px solid ${colors.line}` }}>
            <Text style={{ margin: 0, padding: "12px 0", fontSize: "15px", lineHeight: "20px", color: colors.muted }}>
              {t`${content.list.total - content.list.items.length} more`}
            </Text>
          </Section>
        )}
      </Section>
    )}
    {content.note && (
      <InfoSection>
        <span style={{ fontWeight: 600, color: colors.ink }}>{content.note.title}</span>
        {content.note.text && (
          <>
            <br />
            {content.note.text}
          </>
        )}
      </InfoSection>
    )}
    {actions.length > 0 && (
      <Section style={{ margin: "32px 0 0" }}>
        {/* Side by side when they fit, else one per row at the same width (a
            phone). No media query: not every mail app supports one. */}
        {actions.map((action, index) => (
          <div
            key={action.action}
            style={{ display: "inline-block", width: "100%", maxWidth: "200px", margin: "0 8px 8px 0", verticalAlign: "top" }}
          >
            <Button
              href={action.url}
              variant={index === 0 ? "primary" : "secondary"}
              style={{ display: "block", boxSizing: "border-box", width: "100%", textAlign: "center" }}
            >
              {action.label}
            </Button>
          </div>
        ))}
        <EmailNote>
          {actions.length === 1
            ? t`The button opens a page where you confirm, so opening this email changes nothing. It works once, only for you.`
            : t`The buttons open a page where you confirm, so opening this email changes nothing. They work once, only for you.`}
        </EmailNote>
      </Section>
    )}
    {content.link && (
      <Text style={{ margin: "24px 0 0", fontSize: "15px", lineHeight: "20px" }}>
        <EmailLink href={absoluteUrl(content.link.url)}>{content.link.label}</EmailLink>
      </Text>
    )}
  </EmailLayout>
);

NotificationEmail.PreviewProps = {
  content: {
    eyebrow: "Approval needed",
    title: "Your sign-off for Staalbouw Lemmens",
    subject: "Approve: Staalbouw Lemmens, € 18.900,20, due 11 Nov",
    summary: "Noordhaven Logistics asks you to approve this invoice. All lines are on your project.",
    fields: [
      { label: "From", value: "Staalbouw Lemmens NV" },
      { label: "Document number", value: "F2026-0412", style: "mono" },
      { label: "Due", value: "11 Nov 2026" },
      { label: "Lines", value: ["Steel beams S235 IPE 200 · 14.760,00", "Cutting to size · 520,00"] },
      { label: "Amount", value: "€ 18.900,20 · net € 15.620,00", style: "strong" },
    ],
    note: { title: "Already approved by Sofie Wouters on 22 Oct", text: "“Steel price agreed in September.”" },
    link: { label: "Open the invoice", url: "/documents/sample" },
    explanation: "You receive this email because the Purchase invoices workflow of Noordhaven Logistics asks you to approve.",
  },
  actions: [
    { action: "approve", label: "Approve", reason: "optional", url: `${baseUrl}/notification-action/sample?action=approve` },
    { action: "reject", label: "Reject", reason: "required", url: `${baseUrl}/notification-action/sample?action=reject` },
  ],
  settingsUrl: `${baseUrl}/account`,
} as NotificationEmailProps;

export default NotificationEmail;

export const subject = (props: NotificationEmailProps) => props.content.subject ?? props.content.title;
