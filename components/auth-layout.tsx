import { useEffect, useState, type ReactNode } from 'react';
import { AppLogo } from '@core/components/app-logo';
import { setPreferredLanguage, useTranslation } from '@core/hooks/use-translation';
import { AUTH_ASIDE_UI_CONFIG, type AuthAsideUIConfig } from '@core/lib/auth-ui-config';
import { useUIConfig } from '@core/lib/ui-config-store';
import { cn } from '@core/lib/utils';
import { appIdentity } from '@recommand/lib/app-identity-client';
import { rc } from '@recommand/lib/client';
import type { Languages } from '@core/api/languages';

const languagesClient = rc<Languages>('core');

/**
 * The frame of the sign-in pages: the form on the page ground with a language
 * switch, and, when the app sets the `auth.aside` UI config, a panel beside it
 * with the app's logo, artwork and links. The app's logo sits above the form
 * when there is no panel, or on screens too narrow to show it.
 */
export function AuthLayout({ children }: { children: ReactNode }) {
  const aside = useUIConfig<AuthAsideUIConfig | null>(AUTH_ASIDE_UI_CONFIG, null);
  const logoSrc = useUIConfig<string | undefined>('auth.logo-src', undefined);

  return (
    <div className={cn('min-h-svh w-full', aside && 'lg:grid lg:grid-cols-[minmax(0,620px)_minmax(0,1fr)]')}>
      {aside && <AuthAside config={aside} />}
      <main className="relative flex min-h-svh flex-col items-center justify-center px-6 py-20">
        <LanguageSwitch className="absolute top-6 right-6 lg:top-10 lg:right-10" />
        <div className="flex w-full max-w-[380px] flex-col gap-6">
          <div className={cn('flex', aside ? 'lg:hidden' : 'justify-center')}>
            <AppLogo src={logoSrc} className={aside ? 'h-8 w-auto' : 'h-10 w-auto'} />
          </div>
          {children}
        </div>
      </main>
    </div>
  );
}

function AuthAside({ config }: { config: AuthAsideUIConfig }) {
  const logo = appIdentity.sidebarLogo;
  return (
    <aside className="relative hidden min-h-svh overflow-hidden bg-sidebar lg:block">
      {config.imageSrc && (
        <img src={config.imageSrc} alt="" className="absolute inset-0 size-full object-cover" aria-hidden />
      )}
      <div className="absolute top-8 left-8 bg-sidebar px-5 py-4">
        {logo ? (
          <img src={logo} alt={appIdentity.name} className="h-6 w-auto" />
        ) : (
          <span className="font-title text-xl text-sidebar-foreground">{appIdentity.name}</span>
        )}
      </div>
      {config.links && config.links.length > 0 && (
        <nav className="absolute bottom-8 left-8 flex gap-5 bg-sidebar px-4 py-3">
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
    </aside>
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

  if (codes.length < 2) return null;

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
