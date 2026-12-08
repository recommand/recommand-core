import { PageTemplate } from "@core/components/page-template";
import { StatusLabel } from "@core/components/ui/status-pixel";
import { rc } from "@recommand/lib/client";
import type { TeamMembers } from "api/team-members";
import type { Auth } from "api/auth";
import type { TeamLogo } from "api/team-logo";
import { useEffect, useMemo, useState, useCallback, type ReactNode } from "react";
import { DataTable } from "@core/components/data-table";
import { type ColumnDef, getCoreRowModel, useReactTable } from "@tanstack/react-table";
import { Button } from "@core/components/ui/button";
import { Input } from "@core/components/ui/input";
import { Label } from "@core/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@core/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@core/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger } from "@core/components/ui/tabs";
import { toast } from "@core/components/ui/sonner";
import { stringifyActionFailure } from "@recommand/lib/utils";
import type { MinimalTeamMember } from "@core/data/team-members";
import { useActiveTeam, useHasPermission, useFeatures, useUser } from "@core/hooks/user";
import { AsyncButton } from "@core/components/async-button";
import { Copy, Loader2, Upload, X } from "lucide-react";
import { ConfirmDialog } from "@core/components/confirm-dialog";
import { WorkInProgress } from "@core/components/work-in-progress";
import { useNavigate, Link, useSearchParams } from "react-router";
import { useUserStore } from "@core/lib/user-store";
import { useTranslation } from "@core/hooks/use-translation";
import { useUIConfig } from "@core/lib/ui-config-store";
import { SETTINGS_UI_CONFIG, type SettingsUIConfig } from "@core/lib/settings-ui-config";
import { languageOptionLabel, sortByLanguageOptionLabel } from "@core/lib/languages";
import { cn } from "@core/lib/utils";
import type { Languages } from "@core/api/languages";

const client = rc<TeamMembers>("core");
const authClient = rc<Auth>("core");
const teamLogoClient = rc<TeamLogo>("core");
const languagesClient = rc<Languages>("core");

type Language = { code: string; name: string };

const TABS = ["team", "notifications", "billing", "audit-log"] as const;
type Tab = (typeof TABS)[number];

const EMPTY_UI_CONFIG: SettingsUIConfig = {};

function initials(value: string) {
  const words = value
    .split(/[\s@._-]+/)
    .filter(Boolean)
    .slice(0, 2);
  return words.map((word) => word[0]).join("").toUpperCase() || "?";
}

function Card({ children, className }: { children: ReactNode; className?: string }) {
  return <section className={cn("flex flex-col gap-3 rounded-lg border bg-background p-5", className)}>{children}</section>;
}

export default function Page() {
  const { t, language } = useTranslation();
  const activeTeam = useActiveTeam();
  const user = useUser();
  const canManageTeam = useHasPermission("core.team.manage");
  const [searchParams, setSearchParams] = useSearchParams();
  const tab: Tab = TABS.includes(searchParams.get("tab") as Tab) ? (searchParams.get("tab") as Tab) : "team";
  const [isInviteOpen, setIsInviteOpen] = useState(false);

  const tabLabels: Record<Tab, string> = {
    team: t`Team`,
    notifications: t`Notifications`,
    billing: t`Billing`,
    "audit-log": t`Audit log`,
  };

  const setTab = (next: Tab) => {
    setSearchParams(
      (current) => {
        const params = new URLSearchParams(current);
        if (next === "team") params.delete("tab");
        else params.set("tab", next);
        return params;
      },
      { replace: true }
    );
  };

  return (
    <PageTemplate
      breadcrumbs={[{ label: t`Settings` }, { label: tabLabels[tab] }]}
      title={t`Settings`}
      description={activeTeam ? t`${activeTeam.name} · applies to everyone in this team` : undefined}
      controls={
        tab === "team" && canManageTeam ? (
          <Button onClick={() => setIsInviteOpen(true)} disabled={!activeTeam?.id}>
            {t`Invite member`}
          </Button>
        ) : undefined
      }
    >
      <div className="flex flex-col gap-6">
        <Tabs value={tab} onValueChange={(value) => setTab(value as Tab)}>
          <TabsList variant="line" className="-mx-gutter w-auto justify-start overflow-x-auto px-gutter">
            {TABS.map((value) => (
              <TabsTrigger key={value} value={value} className="font-normal">
                {tabLabels[value]}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        {tab === "team" ? (
          <TeamTab
            isInviteOpen={isInviteOpen}
            onInviteOpenChange={setIsInviteOpen}
            currentUserId={user?.id}
            canManageTeam={canManageTeam}
            language={language}
          />
        ) : tab === "notifications" ? (
          <WorkInProgress description={t`The notifications the team receives, such as about delivery problems, will be set here.`} />
        ) : tab === "billing" ? (
          <WorkInProgress description={t`The plan, invoices and billing profile of the team will be shown here.`} />
        ) : (
          <WorkInProgress description={t`A log of changes made in this team, such as to members, API keys and rules, will be shown here.`} />
        )}
      </div>
    </PageTemplate>
  );
}

function TeamTab({
  isInviteOpen,
  onInviteOpenChange,
  currentUserId,
  canManageTeam,
  language,
}: {
  isInviteOpen: boolean;
  onInviteOpenChange: (open: boolean) => void;
  currentUserId?: string;
  canManageTeam: boolean;
  language: string;
}) {
  const { t } = useTranslation();
  const activeTeam = useActiveTeam();
  const navigate = useNavigate();
  const fetchTeams = useUserStore((x) => x.fetchTeams);
  const uiConfig = useUIConfig<SettingsUIConfig>(SETTINGS_UI_CONFIG, EMPTY_UI_CONFIG);
  const [teamMembers, setTeamMembers] = useState<MinimalTeamMember[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [isEditOpen, setIsEditOpen] = useState(false);
  const [isDeletingTeam, setIsDeletingTeam] = useState(false);
  const [languages, setLanguages] = useState<Language[]>([]);

  const fetchTeamMembers = useCallback(async () => {
    if (!activeTeam?.id) {
      setTeamMembers([]);
      setIsLoading(false);
      return;
    }
    try {
      const response = await client["auth"]["teams"][":teamId"]["members"].$get({
        param: { teamId: activeTeam.id },
      });
      const json = await response.json();
      if (!json.success || !Array.isArray(json.members)) {
        toast.error(t`Failed to load team members`);
        setTeamMembers([]);
      } else {
        setTeamMembers(
          json.members.map((member) => ({
            ...member,
            createdAt: new Date(member.createdAt),
            updatedAt: new Date(member.updatedAt),
            user: {
              ...member.user,
              createdAt: new Date(member.user.createdAt),
              updatedAt: new Date(member.user.updatedAt),
            },
          }))
        );
      }
    } catch (error) {
      console.error("Error fetching team members:", error);
      toast.error(t`Failed to load team members`);
      setTeamMembers([]);
    } finally {
      setIsLoading(false);
    }
  }, [activeTeam?.id]);

  useEffect(() => {
    fetchTeamMembers();
  }, [fetchTeamMembers]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await languagesClient.languages.$get();
        const data = await res.json();
        if (!cancelled && data.success) setLanguages(data.languages);
      } catch {
        console.error("Failed to load languages");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const removeMember = async (userId: string) => {
    if (!activeTeam?.id) return;
    try {
      const res = await client["auth"]["teams"][":teamId"]["members"][":userId"].$delete({
        param: { teamId: activeTeam.id, userId },
      });
      const json = await res.json();
      if (!json.success) throw new Error(stringifyActionFailure(json.errors));
      toast.success(t`Team member removed successfully`);
      fetchTeamMembers();
    } catch (error) {
      console.error("Error removing team member:", error);
      toast.error(t`Failed to remove team member`);
    }
  };

  const handleDeleteTeam = async () => {
    if (!activeTeam?.id) return;
    setIsDeletingTeam(true);
    try {
      const response = await authClient["auth"]["teams"][":teamId"].$delete({
        param: { teamId: activeTeam.id },
      });
      const json = await response.json();
      if (!json.success) throw new Error(stringifyActionFailure(json.errors));
      toast.success(t`Team deleted successfully`);
      useUserStore.getState().removeTeam(activeTeam.id);
      navigate("/");
    } catch (error) {
      console.error("Error deleting team:", error);
      toast.error(error instanceof Error ? t`Failed to delete team. ${t(error.message)}` : t`Failed to delete team`);
    } finally {
      setIsDeletingTeam(false);
    }
  };

  const visibleMembers = useMemo(() => {
    const query = search.trim().toLowerCase();
    const members = query
      ? teamMembers.filter((member) => member.user.email.toLowerCase().includes(query))
      : teamMembers;
    return [...members].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  }, [teamMembers, search]);
  const pendingCount = teamMembers.filter((member) => !member.user.emailVerified).length;

  const formatDate = (date: Date) =>
    date.toLocaleDateString(language, { day: "numeric", month: "short", year: "numeric" });

  const columns: ColumnDef<MinimalTeamMember>[] = [
    {
      id: "member",
      header: t`Member`,
      cell: ({ row }) => {
        const { email, id } = row.original.user;
        const isYou = id === currentUserId;
        return (
          <div className="flex items-center gap-3">
            <span
              className={`flex size-8 shrink-0 items-center justify-center rounded-full text-micro font-medium ${
                isYou ? "bg-primary text-primary-foreground" : "border bg-muted text-foreground/80"
              }`}
              aria-hidden
            >
              {initials(email)}
            </span>
            <div className="flex min-w-0 items-center gap-2">
              <span className="truncate text-sm">{email}</span>
              {isYou && <span className="text-micro text-muted-foreground uppercase">{t`You`}</span>}
            </div>
          </div>
        );
      },
    },
    {
      id: "permissions",
      header: t`Permissions`,
      cell: ({ row }) =>
        canManageTeam ? (
          <Button
            variant="outline"
            size="sm"
            nativeButton={false}
            render={<Link to={`/team/member/${row.original.user.id}`} />}
          >
            {t`Manage`}
          </Button>
        ) : null,
    },
    {
      id: "status",
      header: t`Status`,
      cell: ({ row }) =>
        row.original.user.emailVerified ? (
          <StatusLabel tone="positive">{t`Active`}</StatusLabel>
        ) : (
          <StatusLabel tone="attention" shape="outline">{t`Invited`}</StatusLabel>
        ),
    },
    {
      id: "joined",
      header: () => <div className="text-right">{t`Joined`}</div>,
      cell: ({ row }) => (
        <div className="text-right text-xs text-foreground/80">{formatDate(row.original.createdAt)}</div>
      ),
    },
    ...(canManageTeam
      ? [
          {
            id: "actions",
            header: "",
            cell: ({ row }) => (
              <div className="flex justify-end">
                <ConfirmDialog
                  title={t`Remove team member`}
                  description={t`${row.original.user.email} loses access to this team and their API keys for it stop working.`}
                  confirmButtonText={t`Remove`}
                  onConfirm={() => removeMember(row.original.user.id)}
                  trigger={
                    <Button variant="ghost" size="sm" className="text-destructive">
                      {t`Remove`}
                    </Button>
                  }
                />
              </div>
            ),
          } satisfies ColumnDef<MinimalTeamMember>,
        ]
      : []),
  ];

  const table = useReactTable({
    data: visibleMembers,
    columns,
    getCoreRowModel: getCoreRowModel(),
  });

  const teamLanguageLabel = activeTeam
    ? languageOptionLabel(activeTeam.language, language, languages.find((lang) => lang.code === activeTeam.language)?.name)
    : "";

  return (
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
      <Card className="gap-0 p-0">
        <div className="flex flex-wrap items-start justify-between gap-3 p-5 pb-4">
          <div className="flex flex-col gap-1">
            <h2 className="text-base font-semibold">{t`Members`}</h2>
            <p className="text-xs text-muted-foreground">
              {teamMembers.length === 1
                ? t`1 person · permissions apply to every company in this team`
                : t`${teamMembers.length} people · permissions apply to every company in this team`}
            </p>
          </div>
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t`Search members`}
            aria-label={t`Search members`}
            className="w-56"
          />
        </div>
        {isLoading ? (
          <div className="flex items-center justify-center py-8">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          </div>
        ) : (
          <div className="[&_tr>*:first-child]:pl-5 [&_tr>*:last-child]:pr-5">
            <DataTable columns={columns} table={table} arrangement="gutter" />
          </div>
        )}
        {pendingCount > 0 && (
          <p className="px-5 py-4 text-xs text-muted-foreground">
            {pendingCount === 1
              ? t`1 invite is waiting to be accepted`
              : t`${pendingCount} invites are waiting to be accepted`}
          </p>
        )}
      </Card>

      <div className="flex flex-col gap-4">
        <Card>
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-base font-semibold">{t`Team`}</h2>
            {canManageTeam && (
              <Button variant="outline" size="sm" onClick={() => setIsEditOpen(true)}>
                {t`Edit`}
              </Button>
            )}
          </div>
          <TeamLogoRow />
          <dl className="flex flex-col gap-2 text-sm">
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">{t`Team name`}</dt>
              <dd className="truncate text-right">{activeTeam?.name}</dd>
            </div>
            <div className="flex items-center justify-between gap-3">
              <dt className="shrink-0 text-muted-foreground">{t`Team ID`}</dt>
              <dd className="flex min-w-0 items-center gap-1">
                <span className="truncate font-mono text-xs">{activeTeam?.id}</span>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="text-muted-foreground"
                  aria-label={t`Copy team ID`}
                  title={t`Copy`}
                  onClick={() => {
                    if (!activeTeam?.id) return;
                    navigator.clipboard.writeText(activeTeam.id);
                    toast.success(t`Team ID copied to clipboard`);
                  }}
                >
                  <Copy className="size-3.5" />
                </Button>
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">{t`Notification language`}</dt>
              <dd className="text-right">{teamLanguageLabel}</dd>
            </div>
          </dl>
        </Card>

        {canManageTeam && (
          <div className="flex items-center justify-between gap-3 rounded-lg border border-destructive-soft px-4 py-3">
            <div className="flex flex-col gap-0.5">
              <span className="text-sm font-semibold text-destructive">{t`Delete team`}</span>
              <span className="text-xs text-muted-foreground">
                {uiConfig.deleteTeamHint ?? t`Removes the team and everything in it`}
              </span>
            </div>
            <ConfirmDialog
              title={t`Delete Team`}
              description={t`Are you sure you want to delete the team "${activeTeam?.name}"? This action cannot be undone. All team members, API keys, and associated data will be permanently removed.`}
              confirmButtonText={t`Delete Team`}
              onConfirm={handleDeleteTeam}
              isLoading={isDeletingTeam}
              trigger={
                <Button variant="destructive" size="sm" disabled={isDeletingTeam}>
                  {t`Delete`}
                </Button>
              }
            />
          </div>
        )}
      </div>

      <InviteMemberDialog open={isInviteOpen} onOpenChange={onInviteOpenChange} onInvited={fetchTeamMembers} />
      {canManageTeam && (
        <EditTeamDialog
          open={isEditOpen}
          onOpenChange={setIsEditOpen}
          languages={languages}
          onSaved={() => fetchTeams()}
        />
      )}
    </div>
  );
}

function TeamLogoRow() {
  const { t } = useTranslation();
  const activeTeam = useActiveTeam();
  const { teamLogoEnabled } = useFeatures();
  if (!teamLogoEnabled || !activeTeam) return null;
  return (
    <div className="flex items-center gap-3">
      <div className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-md border border-dashed border-input text-micro text-muted-foreground">
        {activeTeam.logoUrl ? (
          <img src={activeTeam.logoUrl} alt={activeTeam.name} className="size-full object-contain p-1" />
        ) : (
          initials(activeTeam.name)
        )}
      </div>
      <div className="flex flex-col gap-0.5">
        <span className="text-sm">{t`Team logo`}</span>
        <span className="text-xs text-muted-foreground">{t`Shown on PDFs rendered for this team`}</span>
      </div>
    </div>
  );
}

function InviteMemberDialog({
  open,
  onOpenChange,
  onInvited,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onInvited: () => void;
}) {
  const { t } = useTranslation();
  const activeTeam = useActiveTeam();
  const [email, setEmail] = useState("");
  const [isInviting, setIsInviting] = useState(false);

  const handleInvite = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!activeTeam?.id || !email.trim()) return;
    setIsInviting(true);
    try {
      const response = await client["auth"]["teams"][":teamId"]["members"].$post({
        param: { teamId: activeTeam.id },
        json: { email: email.trim() },
      });
      const json = await response.json();
      if (!json.success) throw new Error(stringifyActionFailure(json.errors));
      toast.success(json.message ? t(json.message) : t`Team member added successfully`);
      setEmail("");
      onOpenChange(false);
      onInvited();
    } catch (error) {
      console.error("Error adding team member:", error);
      toast.error(error instanceof Error && error.message ? t(error.message) : t`Failed to add team member`);
    } finally {
      setIsInviting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={handleInvite} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>{t`Invite member`}</DialogTitle>
            <DialogDescription>
              {t`Someone without an account gets an email to set a password. Members start without permissions; grant them under Manage.`}
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-2">
            <Label htmlFor="invite-email">{t`Email`}</Label>
            <Input
              id="invite-email"
              type="email"
              autoFocus
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="name@example.com"
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t`Cancel`}
            </Button>
            <Button type="submit" disabled={isInviting || !email.trim()}>
              {isInviting && <Loader2 className="size-4 animate-spin" />}
              {t`Invite`}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function EditTeamDialog({
  open,
  onOpenChange,
  languages,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  languages: Language[];
  onSaved: () => Promise<void> | void;
}) {
  const { t, language } = useTranslation();
  const activeTeam = useActiveTeam();
  const { teamLogoEnabled } = useFeatures();
  const [name, setName] = useState(activeTeam?.name ?? "");
  const [teamLanguage, setTeamLanguage] = useState(activeTeam?.language ?? "en");
  const [isUploadingLogo, setIsUploadingLogo] = useState(false);
  const [isRemovingLogo, setIsRemovingLogo] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(activeTeam?.name ?? "");
    setTeamLanguage(activeTeam?.language ?? "en");
  }, [open, activeTeam?.name, activeTeam?.language]);

  const changes: { name?: string; language?: string } = {};
  if (name.trim() && name.trim() !== activeTeam?.name) changes.name = name.trim();
  if (teamLanguage !== activeTeam?.language) changes.language = teamLanguage;

  const handleSave = async () => {
    if (!activeTeam?.id || Object.keys(changes).length === 0) return;
    try {
      const response = await authClient["auth"]["teams"][":teamId"].$put({
        param: { teamId: activeTeam.id },
        json: changes,
      });
      const json = await response.json();
      if (!json.success) throw new Error(stringifyActionFailure(json.errors));
      await onSaved();
      toast.success(t`Team updated`);
      onOpenChange(false);
    } catch (error) {
      console.error("Error updating team:", error);
      toast.error(t`Failed to update team: ${error instanceof Error ? t(error.message) : t`Unknown error`}`);
    }
  };

  const handleUploadLogo = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file || !activeTeam?.id) return;
    setIsUploadingLogo(true);
    try {
      const formData = new FormData();
      formData.append("logo", file);
      const response = await fetch(`/api/core/auth/teams/${activeTeam.id}/logo`, { method: "POST", body: formData });
      const json = await response.json();
      if (!json.success) throw new Error(stringifyActionFailure(json.errors));
      await onSaved();
      toast.success(t`Logo uploaded successfully`);
    } catch (error) {
      console.error("Error uploading logo:", error);
      toast.error(t`Failed to upload logo`);
    } finally {
      setIsUploadingLogo(false);
      event.target.value = "";
    }
  };

  const handleRemoveLogo = async () => {
    if (!activeTeam?.id) return;
    setIsRemovingLogo(true);
    try {
      const response = await teamLogoClient["auth"]["teams"][":teamId"]["logo"].$delete({
        param: { teamId: activeTeam.id },
      });
      const json = await response.json();
      if (!json.success) throw new Error(stringifyActionFailure(json.errors));
      await onSaved();
      toast.success(t`Logo removed successfully`);
    } catch (error) {
      console.error("Error removing logo:", error);
      toast.error(t`Failed to remove logo`);
    } finally {
      setIsRemovingLogo(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t`Edit team`}</DialogTitle>
          <DialogDescription>{t`These settings apply to everyone in this team.`}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-4">
          {teamLogoEnabled && (
            <div className="flex flex-col gap-2">
              <Label>{t`Team logo`}</Label>
              <div className="flex items-center gap-3">
                <div className="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-md border border-dashed border-input text-micro text-muted-foreground">
                  {activeTeam?.logoUrl ? (
                    <img src={activeTeam.logoUrl} alt={activeTeam.name} className="size-full object-contain p-1" />
                  ) : (
                    initials(activeTeam?.name ?? "")
                  )}
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={isUploadingLogo}
                  onClick={() => document.getElementById("team-logo-upload")?.click()}
                >
                  {isUploadingLogo ? <Loader2 className="size-4 animate-spin" /> : <Upload className="size-4" />}
                  {activeTeam?.logoUrl ? t`Change Logo` : t`Upload Logo`}
                </Button>
                {activeTeam?.logoUrl && (
                  <Button variant="outline" size="sm" disabled={isRemovingLogo} onClick={handleRemoveLogo}>
                    {isRemovingLogo ? <Loader2 className="size-4 animate-spin" /> : <X className="size-4" />}
                    {t`Remove`}
                  </Button>
                )}
                <input
                  id="team-logo-upload"
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/svg+xml"
                  className="hidden"
                  onChange={handleUploadLogo}
                />
              </div>
            </div>
          )}
          <div className="flex flex-col gap-2">
            <Label htmlFor="team-name">{t`Team name`}</Label>
            <Input id="team-name" value={name} onChange={(event) => setName(event.target.value)} />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="team-language">{t`Notification language`}</Label>
            <Select value={teamLanguage} onValueChange={(value) => value && setTeamLanguage(value)}>
              <SelectTrigger id="team-language" className="w-full">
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
            <p className="text-xs text-muted-foreground">
              {t`Used for emails to addresses configured on this team, such as billing and document notifications. Emails addressed to a team member use their own language instead.`}
            </p>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t`Cancel`}
          </Button>
          <AsyncButton onClick={handleSave} disabled={Object.keys(changes).length === 0 || !name.trim()}>
            {t`Save`}
          </AsyncButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
