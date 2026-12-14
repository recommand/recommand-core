import type { OAuthAuthorize } from "@core/api/oauth/authorize";
import { AsyncButton } from "@core/components/async-button";
import { AuthHeading, AuthLayout } from "@core/components/auth-layout";
import { ConnectAppAside } from "@core/components/oauth/connect-app-aside";
import { ConsentPermissionList } from "@core/components/oauth/consent-permission-list";
import { Alert, AlertDescription, AlertTitle } from "@core/components/ui/alert";
import { Button } from "@core/components/ui/button";
import { Checkbox } from "@core/components/ui/checkbox";
import { Skeleton } from "@core/components/ui/skeleton";
import { toast } from "@core/components/ui/sonner";
import { useTranslation } from "@core/hooks/use-translation";
import { cn } from "@core/lib/utils";
import { appIdentity } from "@recommand/lib/app-identity-client";
import { rc } from "@recommand/lib/client";
import { stringifyActionFailure } from "@recommand/lib/utils";
import { AlertTriangle } from "lucide-react";
import type { FunctionComponent, ReactNode } from "react";
import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";

const client = rc<OAuthAuthorize>("core");

type Consent = {
  client: { firstParty: boolean; host: string | null; name: string | null; uri: string | null };
  connectsTo: ("api" | "mcp")[];
  isLoopbackRedirect: boolean;
  permissions: { delegation: string; description: string | null; id: string; name: string; resource: string | null; scope: "global" | "team" }[];
  redirectHost: string;
  teams: { id: string; name: string; permissionIds: string[] }[];
};

type Parameters = Record<string, string | string[]>;

const listHeldGlobalPermissionIds = (consent: Consent) =>
  consent.permissions.filter((permission) => permission.scope === "global").map((permission) => permission.id);

// What the picked teams and user's held global permissions can give the app
const listOffered = (consent: Consent, teamIds: string[]) =>
  new Set([
    ...consent.teams.filter((team) => teamIds.includes(team.id)).flatMap((team) => team.permissionIds),
    ...listHeldGlobalPermissionIds(consent),
  ]);

// The request exactly as the client sent it; `resource` can be repeated
const readParameters = (searchParams: URLSearchParams): Parameters => {
  const resources = searchParams.getAll("resource");

  return {
    ...Object.fromEntries([...searchParams].filter(([name]) => name !== "resource")),
    ...(resources.length > 0 ? { resource: resources } : {}),
  };
};

const Fact: FunctionComponent<{ children: ReactNode; label: string }> = ({ children, label }) => (
  <div className="flex items-baseline gap-3">
    <dt className="w-28 shrink-0 text-[13px] text-muted-foreground">{label}</dt>

    <dd className="flex min-w-0 flex-col gap-0.5">{children}</dd>
  </div>
);

const Section: FunctionComponent<{ children: ReactNode; description: string; id: string; title: string }> = ({
  children,
  description,
  id,
  title,
}) => (
  <section aria-labelledby={id} className="flex flex-col gap-2.5 pt-2">
    <div className="flex flex-col gap-0.5">
      <h2 className="text-base font-semibold text-foreground" id={id}>
        {title}
      </h2>

      <p className="text-[13px] text-muted-foreground">{description}</p>
    </div>

    {children}
  </section>
);

const AuthorizePage: FunctionComponent = () => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const parameters = useMemo(() => readParameters(searchParams), [searchParams]);
  const [consent, setConsent] = useState<Consent | null>(null);
  const [error, setError] = useState<string | null>(null);
  // An error to tell the client about, after the user chose to go back to it
  const [errorRedirect, setErrorRedirect] = useState<URL | null>(null);
  const [teamIds, setTeamIds] = useState<string[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const { t } = useTranslation();

  // Picking teams keeps the choices made so far, and ticks what they newly offer,
  // except what the user grants deliberately
  const chooseTeams = (current: Consent, previousTeamIds: string[], nextTeamIds: string[]) => {
    const before = listOffered(current, previousTeamIds);
    const after = listOffered(current, nextTeamIds);
    setTeamIds(nextTeamIds);
    setSelectedIds((selected) =>
      current.permissions
        .filter((permission) =>
          after.has(permission.id) && (before.has(permission.id) ? selected.includes(permission.id) : permission.delegation !== "opt_in")
        )
        .map((permission) => permission.id)
    );
  };

  useEffect(() => {
    const load = async () => {
      const response = await client.oauth.authorize.$get({ query: parameters });
      const data = await response.json();
      if (response.status === 401) {
        // Only someone signed in to the dashboard can consent
        navigate(`/login?${new URLSearchParams({ returnTo: `${window.location.pathname}${window.location.search}` })}`);

        return;
      }

      if (!data.success) {
        setError(stringifyActionFailure(data.errors));

        return;
      }

      // Anyone can register a client with any redirect URI, so it isn't followed without the user (RFC 9700, section 4.11.2)
      if (data.redirectTo) {
        setErrorRedirect(new URL(data.redirectTo));

        return;
      }

      setConsent(data.consent);
      // One team to start with; the user adds others deliberately
      const firstTeam = data.consent?.teams.find((team) => team.permissionIds.length > 0);
      if (data.consent) {
        if (firstTeam) {
          chooseTeams(data.consent, [], [firstTeam.id]);
        } else {
          setSelectedIds(
            data.consent.permissions
              .filter((permission) => permission.scope === "global" && permission.delegation !== "opt_in")
              .map((permission) => permission.id)
          );
        }
      }
    };
    load().catch(() => setError(t`An unexpected error occurred`));
  }, [parameters]);

  const decide = async (approved: boolean) => {
    const response = await client.oauth.authorize.$post({
      json: { parameters, permissionIds: approved ? selectedIds : undefined, teamIds: approved ? teamIds : null },
    });
    const data = await response.json();
    if (!data.success) {
      toast.error(stringifyActionFailure(data.errors));

      return;
    }

    window.location.assign(data.redirectTo);
  };

  if (error || errorRedirect) {
    return (
      <AuthLayout showAside={false}>
        <AuthHeading
          description={t`Nothing was shared with the app. Go back and try connecting again, or contact the app's developer if this keeps happening.`}
          eyebrow={t`Authorize access`}
          title={t`This request can't be handled`}
        />

        {errorRedirect ? (
          <div>
            <Button onClick={() => window.location.assign(errorRedirect.href)} size="lg" variant="outline">
              {t`Back to ${errorRedirect.host}`}
            </Button>
          </div>
        ) : null}
      </AuthLayout>
    );
  }

  if (!consent) {
    return (
      <AuthLayout width="medium">
        <Skeleton className="h-96 w-full" />
      </AuthLayout>
    );
  }

  const offered = listOffered(consent, teamIds);
  // Its own name, else the host that identifies it, else where it sends the user back to
  const appName = consent.client.name ?? consent.client.host ?? consent.redirectHost;
  const requestsTeamPermissions = consent.permissions.some((permission) => permission.scope === "team");
  const offeredPermissions = consent.permissions.filter((permission) => offered.has(permission.id));
  const requestedTeamCount = consent.permissions.filter((permission) => permission.scope === "team").length;

  return (
    <AuthLayout
      asideContent={
        <ConnectAppAside appName={appName} connectsTo={consent.connectsTo} globalOnly={!requestsTeamPermissions} />
      }
      width="medium"
    >
      <div className="flex flex-col gap-2">
        <AuthHeading
          eyebrow={t`Authorize access`}
          title={
            <span className="break-words">
              {requestsTeamPermissions ? t`${appName} wants access to your teams` : t`${appName} wants access to your account`}
            </span>
          }
        />

        <dl className="flex flex-col gap-1.5 pt-1">
          {consent.client.host ? (
            <Fact label={t`Identified by`}>
              <span className="font-mono text-xs leading-[18px] break-all text-foreground">{consent.client.host}</span>
            </Fact>
          ) : null}

          <Fact label={t`Connects to`}>
            {consent.connectsTo.map((target) => (
              <span className="text-[13px] font-medium text-foreground" key={target}>
                {target === "mcp" ? t`MCP server` : t`API`}{" "}
                <span className="font-normal text-muted-foreground">
                  {target === "mcp" ? t`· for AI assistants` : t`· for integrations and your own software`}
                </span>
              </span>
            ))}
          </Fact>

          <Fact label={t`Returns you to`}>
            <span className="font-mono text-xs leading-[18px] break-all text-foreground">{consent.redirectHost}</span>
          </Fact>
        </dl>

        {consent.client.host || consent.client.firstParty ? null : (
          <p className="pt-1 text-[13px] text-muted-foreground">
            {t`This app registered itself, so ${appIdentity.name} hasn't checked its name. Only continue if you trust ${consent.redirectHost}.`}
          </p>
        )}
      </div>

      {consent.isLoopbackRedirect ? (
        <Alert variant="warning">
          <AlertTriangle />

          <AlertTitle>{t`Only continue if you started this yourself`}</AlertTitle>

          <AlertDescription>{t`This app returns to a program on your own computer. Any program can claim to be this app.`}</AlertDescription>
        </Alert>
      ) : null}

      {requestsTeamPermissions ? (
        <Section description={t`Each team only gets the permissions you hold there.`} id="consent-teams" title={t`Teams`}>
          {consent.teams.length > 0 ? (
            <ul className="flex flex-col overflow-hidden rounded-md border border-border">
              {consent.teams.map((choice, index) => {
                const checked = teamIds.includes(choice.id);
                const held = choice.permissionIds.length;
                const disabled = held === 0;
                const id = `team-${choice.id}`;

                return (
                  <li
                    className={cn(
                      "flex items-center gap-3 px-4 py-3",
                      index < consent.teams.length - 1 && "border-b border-border",
                      checked && "bg-active",
                      disabled && "bg-muted"
                    )}
                    key={choice.id}
                  >
                    <Checkbox
                      checked={checked}
                      disabled={disabled}
                      id={id}
                      onCheckedChange={(next) =>
                        chooseTeams(consent, teamIds, next === true ? [...teamIds, choice.id] : teamIds.filter((teamId) => teamId !== choice.id))
                      }
                    />

                    <label
                      className={cn("min-w-0 grow text-sm font-medium break-words", disabled ? "text-disabled" : "cursor-pointer text-foreground")}
                      htmlFor={id}
                    >
                      {choice.name}
                    </label>

                    <span className="shrink-0 text-right text-[13px] text-muted-foreground">
                      {disabled
                        ? t`No matching permissions`
                        : held === requestedTeamCount
                          ? requestedTeamCount === 1
                            ? t`1 permission`
                            : t`All ${requestedTeamCount} permissions`
                          : t`${held} of ${requestedTeamCount} permissions`}
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">{t`You're not a member of any team.`}</p>
          )}
        </Section>
      ) : null}

      {offeredPermissions.length > 0 ? (
        <Section
          description={t`Permissions that are off by default start unticked, so the app only gets them if you choose to. Open a group to choose per permission.`}
          id="consent-permissions"
          title={t`What the app can do`}
        >
          <ConsentPermissionList onChange={setSelectedIds} permissions={offeredPermissions} selectedIds={selectedIds} />
        </Section>
      ) : !requestsTeamPermissions ? (
        <p className="text-sm text-muted-foreground">{t`You don't hold the permissions this app requires.`}</p>
      ) : null}

      <div className="flex flex-col gap-4 border-t border-border pt-6 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
        <p className="text-xs text-muted-foreground sm:max-w-[220px]">{t`You can disconnect it any time under Account → Connected apps.`}</p>

        <div className="flex shrink-0 gap-2">
          <AsyncButton onClick={() => decide(false)} size="lg" variant="outline">
            {t`Cancel`}
          </AsyncButton>

          <AsyncButton disabled={(teamIds.length === 0 && listHeldGlobalPermissionIds(consent).length === 0) || selectedIds.length === 0} onClick={() => decide(true)} size="lg">
            {teamIds.length === 0
              ? t`Allow access`
              : teamIds.length === 1
                ? t`Allow access to 1 team`
                : t`Allow access to ${teamIds.length} teams`}
          </AsyncButton>
        </div>
      </div>
    </AuthLayout>
  );
};

export default AuthorizePage;
