import {
  Body,
  Column,
  Container,
  Font,
  Heading,
  Hr,
  Html,
  Img,
  Link,
  Preview,
  Button as ReactEmailButton,
  Head as ReactEmailHead,
  Row,
  Section,
  Tailwind,
  Text,
} from '@react-email/components';
import { getAppIdentity } from '@recommand/lib/app-identity';
import type * as React from 'react';
import { fallbackT, type TranslationFunction } from '../../lib/translations';

export const baseUrl = process.env.BASE_URL ?? 'http://localhost:3000';

const identity = getAppIdentity();

/** An asset of the app itself, such as `/email/header.png`, as an absolute URL. */
function absoluteUrl(url: string) {
  return /^https?:\/\//.test(url) ? url : `${baseUrl.replace(/\/$/, '')}${url.startsWith('/') ? '' : '/'}${url}`;
}

/**
 * The email palette. Neutral by default; the deployment's app identity
 * (`recommand.app`) sets the accent of buttons, links and the banner.
 */
export const colors = {
  ink: '#0B0E0C',
  body: '#404944',
  muted: '#5E6B64',
  line: '#E2E9E5',
  surface: '#F6F8F7',
  background: '#FFFFFF',
  accent: identity.emailAccent ?? '#0B0E0C',
  accentForeground: identity.emailAccentForeground ?? '#FFFFFF',
  signal: '#4ECB8E',
  warning: '#D98A2B',
  warningText: '#8F550F',
  destructive: '#A9373A',
};

const sans = `${identity.emailFontFamily ? `'${identity.emailFontFamily}', ` : ''}-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif`;
const mono = `${identity.emailMonoFontFamily ? `'${identity.emailMonoFontFamily}', ` : ''}ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;

const text = {
  caption: { fontSize: '13px', lineHeight: '20px' },
  label: { fontSize: '15px', lineHeight: '20px' },
  body: { fontSize: '16px', lineHeight: '24px' },
  heading: { fontSize: '28px', lineHeight: '36px', letterSpacing: '-0.02em' },
  code: { fontFamily: mono, fontSize: '13px', lineHeight: '20px' },
} satisfies Record<string, React.CSSProperties>;

const CARD_WIDTH = 600;
const INSET = 40;

export const Head = () => (
  <ReactEmailHead>
    <meta name="color-scheme" content="light" />
    <meta name="supported-color-schemes" content="light" />
    {identity.emailFontUrl && <link rel="stylesheet" href={identity.emailFontUrl} />}
    {identity.emailFontFamily && (
      <Font fontFamily={identity.emailFontFamily} fallbackFontFamily="Helvetica" />
    )}
  </ReactEmailHead>
);

export const Button = ({
  children,
  variant = 'primary',
  href,
}: {
  children: React.ReactNode;
  href: string;
  variant?: 'primary' | 'secondary';
}) => (
  <ReactEmailButton
    href={href}
    style={{
      ...text.label,
      display: 'inline-block',
      whiteSpace: 'nowrap',
      fontWeight: 600,
      borderRadius: '8px',
      padding: '12px 20px',
      textDecoration: 'none',
      ...(variant === 'primary'
        ? { backgroundColor: colors.accent, color: colors.accentForeground }
        : {
            backgroundColor: colors.background,
            color: colors.ink,
            border: `1px solid ${colors.line}`,
          }),
    }}
  >
    {children}
  </ReactEmailButton>
);

interface EmailLayoutProps {
  preview: string;
  children: React.ReactNode;
  /** Why the recipient gets this email, shown under the card. */
  reason?: React.ReactNode;
  /** The banner to show: billing emails can have their own. */
  header?: 'default' | 'billing';
  t?: TranslationFunction;
}

/**
 * The frame of every email: a card on a light ground with the app's banner,
 * and under it why the email was sent and who sent it. The content goes in
 * the card, usually a status, a heading, a paragraph, details and an action.
 */
export function EmailLayout({ preview, children, reason, header = 'default', t = fallbackT }: EmailLayoutProps) {
  const { name, website, supportEmail } = identity;
  const headerImage =
    header === 'billing'
      ? (identity.emailBillingHeaderImageUrl ?? identity.emailHeaderImageUrl)
      : identity.emailHeaderImageUrl;

  return (
    <Html>
      <Head />
      <Preview>{preview}</Preview>
      <Tailwind>
      <Body style={{ margin: 0, backgroundColor: colors.surface, fontFamily: sans, color: colors.ink }}>
        <Container style={{ width: '100%', maxWidth: `${CARD_WIDTH}px`, padding: '48px 0 64px' }}>
          <Section
            style={{
              backgroundColor: colors.background,
              border: `1px solid ${colors.line}`,
              borderRadius: '12px',
              overflow: 'hidden',
            }}
          >
            {headerImage ? (
              <Img
                src={absoluteUrl(headerImage)}
                alt={name}
                width={CARD_WIDTH}
                // The colours and text styles are for mail clients that block
                // images: they show the alt text on the accent ground instead.
                style={{
                  display: 'block',
                  width: '100%',
                  height: 'auto',
                  backgroundColor: colors.accent,
                  color: colors.accentForeground,
                  fontSize: '18px',
                  lineHeight: '64px',
                  fontWeight: 600,
                  textAlign: 'center',
                }}
              />
            ) : (
              <Section style={{ padding: `32px ${INSET}px 0` }}>
                {identity.emailLogoUrl ? (
                  <Img src={absoluteUrl(identity.emailLogoUrl)} alt={name} height={32} />
                ) : (
                  <Text style={{ ...text.label, margin: 0, fontWeight: 600 }}>{name}</Text>
                )}
              </Section>
            )}
            <Section style={{ padding: `40px ${INSET}px 40px` }}>{children}</Section>
          </Section>
          <Section style={{ padding: '24px 4px 0' }}>
            {reason && <Text style={{ ...text.caption, margin: '0 0 8px', color: colors.muted }}>{reason}</Text>}
            <Row>
              <Column style={{ ...text.caption, color: colors.muted }}>
                {identity.emailTagline ? `${name} · ${t(identity.emailTagline)}` : name}
              </Column>
              {(website || supportEmail) && (
                <Column align="right" style={{ ...text.caption, color: colors.muted }}>
                  {website && (
                    <Link href={website} style={{ color: colors.muted, textDecoration: 'none' }}>
                      {website.replace(/^https?:\/\//, '').replace(/\/$/, '')}
                    </Link>
                  )}
                  {website && supportEmail && ' · '}
                  {supportEmail && (
                    <Link href={`mailto:${supportEmail}`} style={{ color: colors.muted, textDecoration: 'none' }}>
                      {supportEmail}
                    </Link>
                  )}
                </Column>
              )}
            </Row>
          </Section>
        </Container>
      </Body>
      </Tailwind>
    </Html>
  );
}

export type EmailStatusTone = 'signal' | 'normal' | 'warning' | 'destructive' | 'outline';

/** A small square and a word above the heading that says what the email is about. */
export function EmailStatus({ tone = 'normal', children }: { tone?: EmailStatusTone; children: React.ReactNode }) {
  const fill = {
    signal: colors.signal,
    normal: colors.accent,
    warning: colors.warning,
    destructive: colors.destructive,
    outline: colors.background,
  }[tone];
  const label = { warning: colors.warningText, destructive: colors.destructive }[tone as string] ?? colors.ink;
  return (
    <Text style={{ ...text.caption, margin: '0 0 12px', fontWeight: 500, color: label }}>
      <span
        style={{
          display: 'inline-block',
          width: tone === 'outline' ? '6px' : '9px',
          height: tone === 'outline' ? '6px' : '9px',
          marginRight: '8px',
          verticalAlign: '0px',
          backgroundColor: fill,
          border: tone === 'outline' ? `1.5px solid ${colors.accent}` : undefined,
        }}
      />
      {children}
    </Text>
  );
}

export function EmailHeading({ children }: { children: React.ReactNode }) {
  return (
    <Heading as="h1" style={{ ...text.heading, margin: '0 0 12px', fontWeight: 600, color: colors.ink }}>
      {children}
    </Heading>
  );
}

/** The title of a section in a longer email, such as an announcement. */
export function EmailSubheading({ children }: { children: React.ReactNode }) {
  return (
    <Heading as="h2" style={{ margin: '28px 0 8px', fontSize: '18px', lineHeight: '24px', fontWeight: 600, color: colors.ink }}>
      {children}
    </Heading>
  );
}

/** A paragraph of the email's body. */
export function EmailText({ children }: { children: React.ReactNode }) {
  return <Text style={{ ...text.body, margin: '0 0 16px', color: colors.body }}>{children}</Text>;
}

export interface EmailDetail {
  label: React.ReactNode;
  value: React.ReactNode;
  /** Identifiers and numbers in the monospaced font. */
  mono?: boolean;
  /** The value that matters most, such as a total. */
  strong?: boolean;
}

/** Facts about the subject of the email as label and value rows. Empty values are left out. */
export function EmailDetails({ items }: { items: (EmailDetail | false | null | undefined)[] }) {
  const rows = items.filter(
    (item): item is EmailDetail => !!item && item.value !== undefined && item.value !== null && item.value !== '',
  );
  if (rows.length === 0) return null;
  return (
    <Section style={{ margin: '16px 0 0', borderBottom: `1px solid ${colors.line}` }}>
      {rows.map((row, index) => (
        <Row key={index} style={{ borderTop: `1px solid ${colors.line}` }}>
          <Column style={{ ...text.label, padding: '12px 16px 12px 0', color: colors.muted, verticalAlign: 'top' }}>
            {row.label}
          </Column>
          <Column
            align="right"
            style={{
              ...(row.mono ? text.code : text.label),
              padding: '12px 0',
              color: colors.ink,
              fontWeight: row.mono ? 400 : row.strong ? 600 : 500,
              verticalAlign: 'top',
            }}
          >
            {row.value}
          </Column>
        </Row>
      ))}
    </Section>
  );
}

/** The email's main action, with an optional short note next to it. */
export function EmailAction({ href, children, note }: { href?: string; children?: React.ReactNode; note?: React.ReactNode }) {
  if (!href && !note) return null;
  return (
    <Section style={{ margin: '32px 0 0' }}>
      <Row>
        {href && (
          <Column style={{ width: '1%', paddingRight: note ? '16px' : 0, whiteSpace: 'nowrap' }}>
            <Button href={href}>{children}</Button>
          </Column>
        )}
        {note && <Column style={{ ...text.label, color: colors.muted }}>{note}</Column>}
      </Row>
    </Section>
  );
}

/** A block of machine text, such as a JSON payload, in the monospaced font. */
export function EmailCode({ children }: { children: string }) {
  return (
    <pre
      style={{
        ...text.code,
        margin: '0 0 16px',
        padding: '12px 16px',
        color: colors.ink,
        backgroundColor: colors.surface,
        border: `1px solid ${colors.line}`,
        borderRadius: '6px',
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-word',
      }}
    >
      {children}
    </pre>
  );
}

export function EmailLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link href={href} style={{ color: colors.accent, textDecoration: 'underline', wordBreak: 'break-all' }}>
      {children}
    </Link>
  );
}

/** A note set apart from the body, such as a link to copy or what to do if the email was unexpected. */
export function InfoSection({ children }: { children: React.ReactNode }) {
  return (
    <Section
      style={{
        margin: '24px 0 0',
        padding: '12px 16px',
        backgroundColor: colors.surface,
        border: `1px solid ${colors.line}`,
        borderRadius: '8px',
        color: colors.body,
        ...text.label,
      }}
    >
      {children}
    </Section>
  );
}

/** Small print inside the card, such as a link to copy when the button does not work. */
export function EmailNote({ children }: { children: React.ReactNode }) {
  return <Text style={{ ...text.caption, margin: '16px 0 0', color: colors.muted }}>{children}</Text>;
}

export { Heading, Hr, Link, Section, Text };
