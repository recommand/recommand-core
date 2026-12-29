import { useEffect, useState, type ReactNode } from 'react';
import { Check } from 'lucide-react';
import { AppLogo } from '@core/components/app-logo';
import { setPreferredLanguage, useTranslation } from '@core/hooks/use-translation';
import { AUTH_ASIDE_UI_CONFIG, type AuthAsideUIConfig } from '@core/lib/auth-ui-config';
import { useUIConfig } from '@core/lib/ui-config-store';
import { useOnboardingSteps, usePermittedOnboardingSteps } from '@core/lib/onboarding-store';
import { cn } from '@core/lib/utils';
import { appIdentity } from '@recommand/lib/app-identity-client';
import { rc } from '@recommand/lib/client';
import { useUser } from '@core/hooks/user';
import type { Languages } from '@core/api/languages';

const languagesClient = rc<Languages>('core');

/**
 * The frame of the sign-in pages: the form on the page ground with a language
 * switch, and, when the app sets the `auth.aside` UI config, a panel beside it
 * with the app's logo, artwork and links. The app's logo sits above the form
 * when there is no panel, or on screens too narrow to show it.
 */
export function AuthLayout({
  children,
  activeStep,
  asideContent,
  width = 'narrow',
  showAside = true,
  steps = 'sign-up',
  action,
}: {
  children: ReactNode;
  activeStep?: number;
  /** What the panel shows instead of the sign-up steps, such as an <AuthAsideCard>. */
  asideContent?: ReactNode;
  /** Room for wider content: `medium` for a longer form, `wide` for content such as the onboarding steps. */
  width?: 'narrow' | 'medium' | 'wide';
  /** Leave out the panel, for pages that are not part of signing up. */
  showAside?: boolean;
  /**
   * The steps the panel lists: signing up, which starts with creating the
   * account and confirming the email, or setting up a team added later.
   */
  steps?: StepsVariant;
  /** Shown at the top right instead of the language switch, such as a way out. */
  action?: ReactNode;
}) {
  const wide = width !== 'narrow';
  const configuredAside = useUIConfig<AuthAsideUIConfig | null>(AUTH_ASIDE_UI_CONFIG, null);
  const aside = showAside ? configuredAside : null;
  const logoSrc = useUIConfig<string | undefined>('auth.logo-src', undefined);

  return (
    <div
      className={cn(
        'min-h-svh w-full',
        aside &&
          (wide
            ? // On smaller laptops the panel gives up width so wide content, such as three plans, fits beside it.
              'lg:grid min-[1024px]:grid-cols-[minmax(0,500px)_minmax(0,1fr)] min-[1400px]:grid-cols-[minmax(0,620px)_minmax(0,1fr)]'
            : 'lg:grid lg:grid-cols-[minmax(0,620px)_minmax(0,1fr)]')
      )}
    >
      {aside && <AuthAside config={aside} activeStep={activeStep} content={asideContent} steps={steps} />}
      {/* Wide pages, such as the plans, keep less room around them so they fit the screen when they can. */}
      <main
        className={cn(
          'relative flex min-h-svh flex-col items-center justify-center px-6',
          wide ? 'py-20 lg:py-8' : 'py-20'
        )}
      >
        {action ? (
          <div className="absolute top-6 right-6 lg:top-8 lg:right-8">{action}</div>
        ) : (
          <LanguageSwitch className="absolute top-6 right-6 lg:top-10 lg:right-10" />
        )}
        <div
          className={cn(
            'flex w-full flex-col gap-6',
            { medium: 'max-w-[560px]', narrow: 'max-w-[380px]', wide: 'max-w-[780px]' }[width]
          )}
        >
          <div className={cn('flex', aside ? 'lg:hidden' : 'justify-center')}>
            {/* The logo with the product name is about nine times as wide as it is high, so it stays low on a phone. */}
            <AppLogo src={logoSrc} className={aside ? 'h-6 w-auto' : 'h-6 w-auto sm:h-8'} />
          </div>
          {children}
        </div>
      </main>
    </div>
  );
}

type StepsVariant = 'sign-up' | 'new-team';

function AuthAside({
  config,
  activeStep,
  content,
  steps,
}: {
  config: AuthAsideUIConfig;
  activeStep?: number;
  content?: ReactNode;
  steps: StepsVariant;
}) {
  const logo = appIdentity.sidebarLogo;
  return (
    <aside className="hidden bg-sidebar lg:sticky lg:top-0 lg:block lg:h-svh lg:overflow-y-auto">
      {/* The logo, the card and the links take turns from top to bottom, so on a low screen the card pushes the links down instead of covering them. */}
      <div className="relative flex min-h-full flex-col items-start gap-8 p-8">
        {config.imageSrc && (
          <img src={config.imageSrc} alt="" className="absolute inset-0 size-full object-cover" aria-hidden />
        )}
        <div className="relative bg-sidebar px-5 py-4">
          {logo ? (
            <img src={logo} alt={appIdentity.name} className="h-6 w-auto" />
          ) : (
            <span className="font-title text-xl text-sidebar-foreground">{appIdentity.name}</span>
          )}
        </div>
        <div className="relative flex w-full grow items-center">
          {content ?? (activeStep !== undefined && <GettingStartedSteps activeStep={activeStep} variant={steps} />)}
        </div>
        {config.links && config.links.length > 0 && (
          <nav className="relative flex gap-5 bg-sidebar px-4 py-3">
            {config.links.map((link) => (
              <a
                key={link.href}
                href={link.href}
                {...(link.external ? { target: '_blank', rel: 'noreferrer' } : {})}
                className="text-micro font-semibold tracking-wide text-sidebar-foreground uppercase hover:underline"
              >
                {link.label}
                {link.external && ' ↗'}
              </a>
            ))}
          </nav>
        )}
      </div>
    </aside>
  );
}

function GettingStartedSteps({ activeStep, variant }: { activeStep: number; variant: StepsVariant }) {
  const { t } = useTranslation();
  const onboardingSteps = useOnboardingSteps();
  const permittedSteps = usePermittedOnboardingSteps();
  // Whoever adds a team sets it up, so what they may do in the active team doesn't matter for its steps.
  const teamSteps = (variant === 'sign-up' ? permittedSteps : onboardingSteps.filter((step) => step.scope === 'team'))
    .map((step) => ({ id: step.id, title: step.title, summary: step.summary }));
  // A team added later is set up by someone who already has an account.
  const steps =
    variant === 'sign-up'
      ? [
          { id: 'core.account', title: t`Create your account`, summary: t`With your email address` },
          { id: 'core.email', title: t`Confirm your email`, summary: t`We send a confirmation link` },
          ...teamSteps,
        ]
      : teamSteps;

  return (
    <AuthAsideCard
      title={variant === 'sign-up' ? t`Getting started · ${steps.length} steps` : t`New team · ${steps.length} steps`}
    >
      <ol className="flex flex-col gap-6">
        {steps.map((step, index) => {
          const isActive = index === activeStep;
          const isDone = index < activeStep;
          return (
            <li key={step.id} className="flex items-start gap-3" aria-current={isActive ? 'step' : undefined}>
              <span
                className={cn(
                  'flex size-6 shrink-0 items-center justify-center text-micro tabular-nums',
                  isActive
                    ? 'bg-sidebar-primary text-sidebar-primary-foreground'
                    : isDone
                      ? 'border border-sidebar-border-strong bg-sidebar-accent text-sidebar-primary'
                      : 'border border-sidebar-border-strong text-sidebar-foreground'
                )}
              >
                {isDone ? (
                  <Check className="size-3" aria-label={t`Done`} />
                ) : (
                  String(index + 1).padStart(2, '0')
                )}
              </span>
              <div className="flex flex-col gap-1 pt-0.5">
                <span
                  className={cn(
                    isActive ? 'text-base font-semibold text-sidebar-accent-foreground' : 'text-sm text-sidebar-foreground'
                  )}
                >
                  {step.title}
                </span>
                {step.summary && <span className="text-[13px] text-sidebar-muted-foreground">{step.summary}</span>}
              </div>
            </li>
          );
        })}
      </ol>
    </AuthAsideCard>
  );
}

/** A card in the middle of the panel beside the sign-in pages, which pages fill through `asideContent`. */
export function AuthAsideCard({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <div className="flex w-[420px] max-w-full flex-col gap-6 border border-sidebar-border bg-sidebar p-6">
      <div className="text-micro font-semibold tracking-wide text-sidebar-muted-foreground uppercase">{title}</div>
      {children}
    </div>
  );
}

/** The title and introduction of a sign-in or onboarding page. */
export function AuthHeading({
  title,
  description,
  eyebrow,
}: {
  title: ReactNode;
  description?: ReactNode;
  /** A short label above the title, such as where a step stands in the flow. */
  eyebrow?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2">
      {eyebrow && (
        <div className="text-micro font-semibold tracking-wide text-muted-foreground uppercase">{eyebrow}</div>
      )}
      <h1 className="text-page-title">{title}</h1>
      {description && <p className="text-sm text-balance text-foreground/80">{description}</p>}
    </div>
  );
}

const LANGUAGE_ORDER = ['en', 'nl', 'fr', 'de'];

function orderLanguages(codes: string[]) {
  const rank = (code: string) => {
    const index = LANGUAGE_ORDER.indexOf(code);
    return index === -1 ? LANGUAGE_ORDER.length : index;
  };
  return [...codes].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

function LanguageSwitch({ className }: { className?: string }) {
  const { language } = useTranslation();
  const user = useUser();
  const [codes, setCodes] = useState<string[]>([]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await languagesClient.languages.$get();
        const data = await res.json();
        if (!cancelled && data.success) setCodes(orderLanguages(data.languages.map((lang) => lang.code)));
      } catch {
        // Without the list there is nothing to switch to.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // A signed-in user's own language wins over the one picked here.
  if (user || codes.length < 2) return null;

  return (
    <div className={cn('flex items-center gap-1.5 text-micro', className)}>
      {codes.map((code, index) => (
        <span key={code} className="flex items-center gap-1.5">
          {index > 0 && <span className="text-muted-foreground" aria-hidden>·</span>}
          <button
            type="button"
            onClick={() => setPreferredLanguage(code)}
            aria-pressed={code === language}
            className={cn(
              'rounded-sm uppercase focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
              code === language ? 'text-foreground' : 'text-muted-foreground hover:text-foreground'
            )}
          >
            {code}
          </button>
        </span>
      ))}
    </div>
  );
}
