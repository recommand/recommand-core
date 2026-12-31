import { initials } from "@core/lib/initials";
import { useState, useEffect, useCallback, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { PageTemplate } from "@core/components/page-template";
import { Button } from "@core/components/ui/button";
import { Input } from "@core/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@core/components/ui/select";
import { FormDialog } from "@core/components/form-dialog";
import { FormField, FormGrid, fieldLabelClassName } from "@core/components/form-section";
import { Section } from "@core/components/section";
import { StatusLabel } from "@core/components/ui/status-pixel";
import { PasswordInput } from "@core/components/form/password-input";
import { NotificationPreferencesCard } from "@core/components/notifications/notification-preferences-card";
import { TeamNotificationsLink, useNotifiedTeamIds } from "@core/components/notifications/team-notifications-link";
import { AsyncButton } from "@core/components/async-button";
import { TwoFactorSection } from "@core/components/two-factor/two-factor-section";
import { RemovePasswordDialog } from "@core/components/two-factor/remove-password-dialog";
import { SetPasswordDialog } from "@core/components/two-factor/set-password-dialog";
import { CreateTeamButton } from "@core/components/create-team-button";
import { toast } from "@core/components/ui/sonner";
import { useTranslation } from "@core/hooks/use-translation";
import { useActiveTeam, useHasPermission, useTeams, useUser } from "@core/hooks/user";
import { languageOptionLabel, sortByLanguageOptionLabel } from "@core/lib/languages";
import { useUserStore } from "@core/lib/user-store";
import { useTranslationStore } from "@core/lib/translation-store";
import { useUIConfig } from "@core/lib/ui-config-store";
import { cn } from "@core/lib/utils";
import { rc } from "@recommand/lib/client";
import type { Languages } from "@core/api/languages";
import type { Account } from "@core/api/account";
import type { ApiKeys } from "@core/api/api-keys";
import type { Team } from "@core/data/teams";
import { stringifyActionFailure } from "@recommand/lib/utils";
import { browserSupportsWebAuthn } from "@simplewebauthn/browser";
import { ConnectedAppsCard } from "./connected-apps-card";
import { SessionsCard } from "./sessions-card";

const languagesClient = rc<Languages>("core");
const accountClient = rc<Account>("core");
const apiKeysClient = rc<ApiKeys>("core");

type Language = { code: string; name: string };
type TeamMeta = (team: Team, place: "sidebar" | "panel") => ReactNode;

export default function AccountPage() {
  const { t, language } = useTranslation();
  const user = useUser();
  const canReadApiKeys = useHasPermission("core.api_keys.read");
  const navigate = useNavigate();
  const logout = useUserStore((state) => state.logout);
  const fetchUser = useUserStore((state) => state.fetchUser);
  const hasPasskey = useUserStore((state) => state.hasPasskey);
  const hasPassword = useUserStore((state) => state.hasPassword);

  const [languages, setLanguages] = useState<Language[]>([]);
  const [selectedLanguage, setSelectedLanguage] = useState(user?.language ?? "en");
  const [isPasswordOpen, setIsPasswordOpen] = useState(false);
  const [isRemovePasswordOpen, setIsRemovePasswordOpen] = useState(false);

  const fetchLanguages = useCallback(async () => {
    try {
      const res = await languagesClient.languages.$get();
      const data = await res.json();
      if (data.success) setLanguages(data.languages);
    } catch {
      console.error("Failed to load languages");
    }
  }, []);

  useEffect(() => {
    fetchLanguages();
  }, [fetchLanguages]);

  useEffect(() => {
    if (user?.language) setSelectedLanguage(user.language);
  }, [user?.language]);

  const handleSaveProfile = async () => {
    try {
      const res = await accountClient.account.profile.$put({ json: { language: selectedLanguage } });
      const data = await res.json();
      if (data.success) {
        await fetchUser();
        // Confirm in the language just chosen, once its texts are loaded. The
        // user goes first: until then the app keeps asking for the old language.
        await useTranslationStore.getState().loadTranslations(selectedLanguage);
        toast.success(useTranslationStore.getState().t`Profile updated successfully`);
      } else {
        toast.error(stringifyActionFailure(data.errors));
      }
    } catch {
      toast.error(t`Failed to update profile`);
    }
  };

  const handleSignOut = async () => {
    try {
      await logout();
      toast.success(t`Signed out`);
      navigate("/");
    } catch {
      toast.error(t`Failed to sign out`);
    }
  };

  return (
    <PageTemplate
      breadcrumbs={[{ label: t`Account` }]}
      description={user ? t`${user.email} · your personal settings, across all teams` : undefined}
      controls={
        <AsyncButton variant="outline" onClick={handleSignOut}>
          {t`Sign out`}
        </AsyncButton>
      }
    >
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,4fr)_minmax(0,3fr)]">
        <div className="flex flex-col gap-4">
          <Section
            title={t`Profile`}
            description={t`Your personal information`}
            action={
              <AsyncButton size="sm" onClick={handleSaveProfile} disabled={selectedLanguage === user?.language}>
                {t`Save`}
              </AsyncButton>
            }
          >
            <div className="flex items-center gap-3">
              <span
                className="flex size-control-lg shrink-0 items-center justify-center rounded-full bg-primary text-micro font-semibold text-primary-foreground"
                aria-hidden
              >
                {initials(user?.email ?? "")}
              </span>
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="truncate text-base font-semibold">{user?.email}</span>
                <span className="text-xs text-muted-foreground">
                  {t`User ID`} <span className="font-mono break-all">{user?.id}</span>
                </span>
              </div>
            </div>
            <FormGrid>
              <FormField label={t`Email`} htmlFor="account-email">
                <Input id="account-email" type="email" value={user?.email ?? ""} readOnly />
              </FormField>
              <FormField label={t`Language`} htmlFor="account-language">
                <Select value={selectedLanguage} onValueChange={(value) => value && setSelectedLanguage(value)}>
                  <SelectTrigger id="account-language" className="w-full">
                    <SelectValue placeholder={t`Select a language`} />
                  </SelectTrigger>
                  <SelectContent>
                    {sortByLanguageOptionLabel(languages, language).map((lang) => (
                      <SelectItem key={lang.code} value={lang.code}>
                        {languageOptionLabel(lang.code, language, lang.name)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </FormField>
            </FormGrid>
            <div>
              {user?.emailVerified ? (
                <StatusLabel>{t`Email verified`}</StatusLabel>
              ) : (
                <StatusLabel tone="attention" shape="outline">{t`Email not verified`}</StatusLabel>
              )}
            </div>
          </Section>

          <Section title={t`Sign-in and security`}>
            <div className="flex items-center justify-between gap-3">
              <div className="flex flex-col gap-0.5">
                <span className="text-sm">{t`Password`}</span>
                <span className="text-xs text-muted-foreground">
                  {hasPassword ? t`Used to sign in with your email address` : t`Not set. You log in with a passkey.`}
                </span>
              </div>
              <div className="flex flex-wrap justify-end gap-2 sm:shrink-0 sm:flex-nowrap">
                {/* It's confirmed with the passkey, which the browser has to support */}
                {hasPassword && hasPasskey && browserSupportsWebAuthn() && (
                  <Button
                    aria-label={t`Remove password`}
                    variant="ghost-destructive"
                    size="sm"
                    onClick={() => setIsRemovePasswordOpen(true)}
                  >
                    {t`Remove`}
                  </Button>
                )}
                <Button variant="outline" size="sm" onClick={() => setIsPasswordOpen(true)}>
                  {hasPassword ? t`Change password` : t`Set password`}
                </Button>
              </div>
            </div>
          </Section>

          <TwoFactorSection />

          <NotificationPreferencesCard />

          <SessionsCard />

          <ConnectedAppsCard />

          {canReadApiKeys && <ApiAccessCard />}
        </div>

        <div className="flex flex-col gap-4">
          <TeamsCard />
        </div>
      </div>
      <ChangePasswordDialog open={isPasswordOpen && hasPassword} onOpenChange={setIsPasswordOpen} />
      <RemovePasswordDialog open={isRemovePasswordOpen} onOpenChange={setIsRemovePasswordOpen} />
      <SetPasswordDialog open={isPasswordOpen && !hasPassword} onOpenChange={setIsPasswordOpen} />
    </PageTemplate>
  );
}

function ApiAccessCard() {
  const { t } = useTranslation();
  const activeTeam = useActiveTeam();
  const [keyNames, setKeyNames] = useState<string[] | null>(null);

  useEffect(() => {
    if (!activeTeam?.id) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await apiKeysClient[":teamId"]["api-keys"].$get({ param: { teamId: activeTeam.id } });
        const json = await res.json();
        if (cancelled || !json.success) return;
        const now = Date.now();
        setKeyNames(
          json.apiKeys
            .filter((key) => !key.expiresAt || new Date(key.expiresAt).getTime() > now)
            .map((key) => key.name)
        );
      } catch {
        if (!cancelled) setKeyNames(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeTeam?.id]);

  const teamName = activeTeam?.name ?? "";
  const summary =
    keyNames === null
      ? null
      : keyNames.length === 0
        ? t`You have no active API keys in ${teamName}`
        : t`You created ${keyNames.join(", ")} in ${teamName}`;

  return (
    <Section title={t`API access`} description={t`How your integrations authenticate`}>
      <p className="text-sm text-foreground/80">
        {t`API keys belong to a team and hold only the permissions they are given. Keys you created stop working when you leave the team, so give integrations keys of their own.`}
      </p>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {summary && <span className="text-sm">{summary}</span>}
        <Button variant="link" size="sm" className="px-0" nativeButton={false} render={<Link to="/api-keys" />}>
          {t`Manage API keys`}
        </Button>
      </div>
    </Section>
  );
}

function TeamsCard() {
  const { t } = useTranslation();
  const teams = useTeams();
  const activeTeam = useActiveTeam();
  const setActiveTeam = useUserStore((state) => state.setActiveTeam);
  const teamMeta = useUIConfig<TeamMeta | null>("team-switcher.meta", null);
  const notifiedTeamIds = useNotifiedTeamIds();
  const teamRoleNames = useUserStore((state) => state.teamRoleNames);
  const teamPermissions = useUserStore((state) => state.teamPermissions);
  const accessOf = (teamId: string) => {
    const roles = teamRoleNames[teamId] ?? [];
    const managesTeam = (teamPermissions[teamId] ?? []).includes("core.team.manage");
    const named = roles.length > 0 ? roles.join(", ") : t`No roles`;

    return managesTeam ? t`${named} · manages the team` : named;
  };

  return (
    <Section title={t`Your teams`} description={t`What you may do is set per team by the people who manage it`}>
      <ul className="flex flex-col">
        {teams.map((team, index) => {
          const isCurrent = team.id === activeTeam?.id;
          return (
            <li
              key={team.id}
              className={cn("flex items-center justify-between gap-3 py-3", index > 0 && "border-t")}
            >
              <div className="flex min-w-0 flex-col gap-0.5">
                <div className="flex items-baseline gap-2">
                  <span className="truncate text-sm">{team.name}</span>
                  {isCurrent && (
                    <span className={fieldLabelClassName}>
                      {t`Current`}
                    </span>
                  )}
                </div>
                <div className="text-xs text-foreground/80">{accessOf(team.id)}</div>
                {teamMeta && <div className="text-xs text-muted-foreground">{teamMeta(team, "panel")}</div>}
                {notifiedTeamIds && <TeamNotificationsLink teamId={team.id} isOn={notifiedTeamIds.includes(team.id)} />}
              </div>
              {!isCurrent && (
                <Button variant="outline" size="sm" onClick={() => setActiveTeam(team)}>
                  {t`Switch`}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      <div>
        <CreateTeamButton variant="link" size="sm" />
      </div>
    </Section>
  );
}

function ChangePasswordDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t } = useTranslation();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");

  const reset = () => {
    setCurrentPassword("");
    setNewPassword("");
    setConfirmPassword("");
  };

  const handleChangePassword = async () => {
    if (newPassword !== confirmPassword) throw new Error(t`Passwords do not match`);
    if (newPassword.length < 8) throw new Error(t`Password must be at least 8 characters`);
    const res = await accountClient.account.password.$put({ json: { currentPassword, newPassword } });
    const data = await res.json();
    if (!data.success) throw new Error(stringifyActionFailure(data.errors));
    toast.success(t`Password changed successfully`);
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      onClosed={reset}
      size="sm"
      title={t`Change password`}
      description={t`Use at least 8 characters.`}
      submitLabel={t`Change password`}
      canSubmit={Boolean(currentPassword && newPassword && confirmPassword)}
      onSubmit={handleChangePassword}
    >
      <FormField label={t`Current password`} htmlFor="currentPassword">
        <PasswordInput
          name="currentPassword"
          required
          autoComplete="current-password"
          value={currentPassword}
          onChange={(e) => setCurrentPassword(e.target.value)}
        />
      </FormField>
      <FormField label={t`New password`} htmlFor="newPassword">
        <PasswordInput
          name="newPassword"
          required
          autoComplete="new-password"
          value={newPassword}
          onChange={(e) => setNewPassword(e.target.value)}
        />
      </FormField>
      <FormField label={t`Confirm new password`} htmlFor="confirmPassword">
        <PasswordInput
          name="confirmPassword"
          required
          autoComplete="new-password"
          value={confirmPassword}
          onChange={(e) => setConfirmPassword(e.target.value)}
        />
      </FormField>
    </FormDialog>
  );
}
