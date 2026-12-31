import { initials } from "@core/lib/initials";
import { PageTemplate } from "@core/components/page-template";
import { StatusLabel } from "@core/components/ui/status-pixel";
import { appFetch, rc } from "@recommand/lib/client";
import type { TeamMembers } from "api/team-members";
import type { Roles } from "api/roles";
import type { Auth } from "api/auth";
import type { TeamLogo } from "api/team-logo";
import { useEffect, useMemo, useRef, useState, useCallback, type ReactNode } from "react";
import { DataTable } from "@core/components/data-table";
import { type ColumnDef, getCoreRowModel, useReactTable } from "@tanstack/react-table";
import { Button } from "@core/components/ui/button";
import { Input } from "@core/components/ui/input";
import { Spinner } from "@core/components/ui/spinner";
import { toast } from "@core/components/ui/sonner";
import { stringifyActionFailure } from "@recommand/lib/utils";
import type { TeamMemberWithRoles } from "@core/data/team-members";
import { RolePicker } from "@core/components/permissions/role-picker";
import { Tooltip, TooltipContent, TooltipTrigger } from "@core/components/ui/tooltip";
import { useActiveTeam, useHasPermission, useFeatures, useUser } from "@core/hooks/user";
import { Copy, Upload } from "lucide-react";
import { ConfirmDialog } from "@core/components/confirm-dialog";
import { DateTime } from "@core/components/date-time";
import { DetailItem, DetailList } from "@core/components/detail-list";
import { FormDialog } from "@core/components/form-dialog";
import { FormField, fieldLabelClassName } from "@core/components/form-section";
import { Section } from "@core/components/section";
import { TwoFactorRequirement } from "./two-factor-requirement";
import { SettingsTabs } from "@core/components/settings-tabs";
import { EditTeamDialog } from "@core/components/team-dialogs";
import { useNavigate, Link } from "react-router";
import { useUserStore } from "@core/lib/user-store";
import { leaveTeam } from "@core/lib/recent-teams";
import { useTranslation } from "@core/hooks/use-translation";
import { useUIConfig } from "@core/lib/ui-config-store";
import { SETTINGS_UI_CONFIG, type SettingsUIConfig } from "@core/lib/settings-ui-config";
import { languageOptionLabel } from "@core/lib/languages";
import { isInteractiveTarget } from "@core/lib/dom";
import { cn } from "@core/lib/utils";
import type { Languages } from "@core/api/languages";

const client = rc<TeamMembers>("core");
const rolesClient = rc<Roles>("core");

type Role = { description: string; id: string; memberIds: string[]; name: string; permissionIds: string[] };

/** The team's roles, for those who manage the team: only they may read them. `null` until they are loaded. */
function useTeamRoles(teamId: string | undefined, enabled: boolean) {
  const [roles, setRoles] = useState<Role[] | null>(null);
  const [hasFailed, setHasFailed] = useState(false);

  useEffect(() => {
    setRoles(null);
    setHasFailed(false);
    if (!teamId || !enabled) return;
    let cancelled = false;
    (async () => {
      try {
        const response = await rolesClient["auth"]["teams"][":teamId"]["roles"].$get({ param: { teamId } });
        const json = await response.json();
        if (cancelled) return;
        if (json.success && "roles" in json) setRoles(json.roles);
        else setHasFailed(true);
      } catch {
        if (!cancelled) setHasFailed(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [teamId, enabled]);

  return { hasFailed, roles };
}
const authClient = rc<Auth>("core");
const teamLogoClient = rc<TeamLogo>("core");
const languagesClient = rc<Languages>("core");

type Language = { code: string; name: string };

// Null for who can't manage the team, and so isn't told
type ListedMember = TeamMemberWithRoles & { twoFactorEnabled: boolean | null };

const EMPTY_UI_CONFIG: SettingsUIConfig = {};

function Card({ children, className }: { children: ReactNode; className?: string }) {
  return <section className={cn("flex flex-col gap-3 rounded-lg border bg-background p-5", className)}>{children}</section>;
}

export default function Page() {
  const { t } = useTranslation();
  const activeTeam = useActiveTeam();
  const user = useUser();
  const canManageTeam = useHasPermission("core.team.manage");
  const [isInviteOpen, setIsInviteOpen] = useState(false);

  return (
    <PageTemplate
      breadcrumbs={[{ label: t`Settings` }, { label: t`Team` }]}
      title={t`Settings`}
      description={activeTeam ? t`${activeTeam.name} · applies to everyone in this team` : undefined}
      controls={
        canManageTeam ? (
          <Button onClick={() => setIsInviteOpen(true)} disabled={!activeTeam?.id}>
            {t`Invite member`}
          </Button>
        ) : undefined
      }
    >
      <div className="flex flex-col gap-6">
        <SettingsTabs />
        <TeamTab
          isInviteOpen={isInviteOpen}
          onInviteOpenChange={setIsInviteOpen}
          currentUserId={user?.id}
          canManageTeam={canManageTeam}
        />
      </div>
    </PageTemplate>
  );
}

function TeamTab({
  isInviteOpen,
  onInviteOpenChange,
  currentUserId,
  canManageTeam,
}: {
  isInviteOpen: boolean;
  onInviteOpenChange: (open: boolean) => void;
  currentUserId?: string;
  canManageTeam: boolean;
}) {
  const { t, language } = useTranslation();
  const activeTeam = useActiveTeam();
  const canReadMembers = useHasPermission("core.members.read") || canManageTeam;
  const navigate = useNavigate();
  const fetchTeams = useUserStore((x) => x.fetchTeams);
  const uiConfig = useUIConfig<SettingsUIConfig>(SETTINGS_UI_CONFIG, EMPTY_UI_CONFIG);
  const [teamMembers, setTeamMembers] = useState<ListedMember[]>([]);
  const { hasFailed: haveRolesFailed, roles } = useTeamRoles(activeTeam?.id, canManageTeam);
  const [isLoading, setIsLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [isEditOpen, setIsEditOpen] = useState(false);
  const [languages, setLanguages] = useState<Language[]>([]);
  const [deleteBlocker, setDeleteBlocker] = useState<string | null>(null);

  const fetchTeamMembers = useCallback(async () => {
    if (!activeTeam?.id || !canReadMembers) {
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
  }, [activeTeam?.id, canReadMembers]);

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

  const getDeleteTeamBlocker = uiConfig.getDeleteTeamBlocker;
  useEffect(() => {
    setDeleteBlocker(null);
    if (!activeTeam?.id || !canManageTeam || !getDeleteTeamBlocker) return;
    let cancelled = false;
    getDeleteTeamBlocker(activeTeam.id)
      .then((reason) => {
        if (!cancelled) setDeleteBlocker(reason);
      })
      .catch(() => {
        // Without an answer the button stays available and the server decides.
      });
    return () => {
      cancelled = true;
    };
  }, [activeTeam?.id, canManageTeam, getDeleteTeamBlocker]);

  const removeMember = async (userId: string) => {
    if (!activeTeam?.id) return;
    const res = await client["auth"]["teams"][":teamId"]["members"][":userId"].$delete({
      param: { teamId: activeTeam.id, userId },
    });
    const json = await res.json();
    if (!json.success) {
      throw new Error(stringifyActionFailure(json.errors).trim() || t`Failed to remove team member`);
    }
    if (userId === currentUserId) {
      // Leaving the team: it is no longer yours to show, so the team used before it is.
      leaveTeam(activeTeam.id);
      try {
        await fetchTeams();
      } catch {
        // The team is already left and taken out of the list; the next load refreshes the rest.
      }
      toast.success(t`You left the team`);
      navigate("/");
      return;
    }
    toast.success(t`Team member removed successfully`);
    fetchTeamMembers();
  };

  const handleDeleteTeam = async () => {
    if (!activeTeam?.id) return;
    const response = await authClient["auth"]["teams"][":teamId"].$delete({
      param: { teamId: activeTeam.id },
    });
    const json = await response.json();
    if (!json.success) throw new Error(t(stringifyActionFailure(json.errors)));
    toast.success(t`Team deleted successfully`);
    // Back to the team used before it
    leaveTeam(activeTeam.id);
    navigate("/");
  };

  const visibleMembers = useMemo(() => {
    const query = search.trim().toLowerCase();
    const members = query
      ? teamMembers.filter((member) => member.user.email.toLowerCase().includes(query))
      : teamMembers;
    return [...members].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  }, [teamMembers, search]);
  const pendingCount = teamMembers.filter((member) => !member.user.emailVerified).length;
  // A team always keeps a manager with a confirmed email, so the only one can't leave or be removed
  const managers = teamMembers.filter((member) => member.isManager && member.user.emailVerified && !member.user.isAdmin);
  const onlyManagerId = managers.length === 1 ? managers[0]!.user.id : null;

  const columns: ColumnDef<ListedMember>[] = [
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
            <div className="flex max-w-44 min-w-0 items-center gap-2 2xl:max-w-none">
              {canManageTeam ? (
                <Link
                  className="truncate text-sm hover:underline"
                  title={email}
                  to={`/team/member/${id}`}
                >
                  {email}
                </Link>
              ) : (
                <span className="truncate text-sm" title={email}>{email}</span>
              )}
              {isYou && <span className="text-micro text-muted-foreground uppercase">{t`You`}</span>}
            </div>
          </div>
        );
      },
    },
    {
      id: "roles",
      header: t`Roles`,
      cell: ({ row }) => {
        const { individualPermissionCount, isManager, roles: held } = row.original;
        const individual =
          individualPermissionCount === 0
            ? null
            : individualPermissionCount === 1
              ? t`1 individual permission`
              : t`${individualPermissionCount} individual permissions`;
        // The first of these is what the member's access comes down to; the others go under it
        const [main, ...others] = [
          held.length > 0 ? held.map((role) => role.name).join(", ") : individual,
          isManager ? t`Manages the team` : null,
          held.length > 0 ? individual : null,
        ].filter((part) => part !== null);
        return (
          // Wraps where the table is narrow, so the actions at the end of the row stay in view
          <div className="flex min-w-28 flex-col gap-0.5 whitespace-normal">
            <span className={cn("text-sm", !main && "text-muted-foreground")}>{main ?? t`No permissions`}</span>
            {others.length > 0 && (
              <span className="flex flex-wrap gap-x-1 text-xs text-muted-foreground">
                {others.map((part, index) => (
                  <span key={part}>{index < others.length - 1 ? `${part} ·` : part}</span>
                ))}
              </span>
            )}
          </div>
        );
      },
    },
    {
      id: "status",
      header: t`Status`,
      cell: ({ row }) => {
        const { twoFactorEnabled, user } = row.original;
        if (!user.emailVerified) {
          return <StatusLabel tone="attention" shape="outline" className="text-sm font-normal whitespace-nowrap">{t`Invited`}</StatusLabel>;
        }

        return (
          <div className="flex flex-col gap-0.5">
            <StatusLabel tone="positive" className="text-sm font-normal whitespace-nowrap">{t`Active`}</StatusLabel>
            {twoFactorEnabled === null ? null : (
              <span
                className={cn(
                  "text-xs whitespace-nowrap",
                  !twoFactorEnabled && activeTeam?.requireTwoFactor ? "text-warning-foreground" : "text-muted-foreground"
                )}
              >
                {twoFactorEnabled ? t`2FA on` : t`2FA off`}
              </span>
            )}
          </div>
        );
      },
    },
    {
      id: "joined",
      header: () => <div className="text-right">{t`Joined`}</div>,
      cell: ({ row }) => (
        <DateTime
          value={row.original.createdAt}
          format="date"
          className="block text-right text-sm text-foreground/80"
        />
      ),
    },
    ...(canManageTeam
      ? [
          {
            id: "actions",
            header: "",
            cell: ({ row }) => {
              const isYou = row.original.user.id === currentUserId;
              if (row.original.user.id === onlyManagerId) {
                // Shown and switched off, with the reason, so the way out is clear: give someone else
                // the permission, or delete the team
                return (
                  <div className="flex justify-end">
                    <Tooltip>
                      <TooltipTrigger render={<span onClick={(event) => event.stopPropagation()} tabIndex={0} />}>
                        <Button variant="ghost-destructive" size="sm" disabled>
                          {isYou ? t`Leave` : t`Remove`}
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent side="left" className="flex-col items-start gap-0.5 py-1.5">
                        <span className="font-medium">
                          {isYou ? t`You're the only team manager` : t`The only team manager`}
                        </span>
                        <span>
                          {isYou
                            ? t`A team always keeps a manager, so you can't leave yet. Open another member and give them Manage team first.`
                            : t`A team always keeps a manager, so this member can't be removed yet. Give another member Manage team first.`}
                        </span>
                      </TooltipContent>
                    </Tooltip>
                  </div>
                );
              }
              return (
                <div className="flex justify-end">
                  <ConfirmDialog
                    title={isYou ? t`Leave team` : t`Remove team member`}
                    description={
                      isYou
                        ? t`You lose access to ${activeTeam?.name ?? ""} and your API keys for it stop working. Make sure another member can manage the team.`
                        : t`${row.original.user.email} loses access to this team and their API keys for it stop working.`
                    }
                    confirmButtonText={isYou ? t`Leave team` : t`Remove`}
                    onConfirm={() => removeMember(row.original.user.id)}
                    trigger={
                      <Button variant="ghost-destructive" size="sm">
                        {isYou ? t`Leave` : t`Remove`}
                      </Button>
                    }
                  />
                </div>
              );
            },
          } satisfies ColumnDef<ListedMember>,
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
    <div className={cn("grid items-start gap-4", canReadMembers ? "lg:grid-cols-[minmax(0,1fr)_22rem]" : "max-w-xl")}>
      {canReadMembers && (
        <Card className="@container/members gap-0 p-0">
          <div className="flex flex-wrap items-start justify-between gap-3 p-5 pb-4">
            <div className="flex flex-col gap-1">
              <h2 className="text-base font-title">{t`Members`}</h2>
              <p className="text-sm text-muted-foreground">
                {teamMembers.length === 1
                  ? t`1 person · roles and permissions apply to every company in this team`
                  : t`${teamMembers.length} people · roles and permissions apply to every company in this team`}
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
              <Spinner className="size-6 text-muted-foreground" />
            </div>
          ) : (
            // A narrow card leaves out the fourth column, when the member joined, to keep the actions in view
            <div className="[&_tr>*:first-child]:pl-5 [&_tr>*:last-child]:pr-5 @max-2xl/members:[&_tr>*:nth-child(4)]:hidden">
              <DataTable
                columns={columns}
                table={table}
                arrangement="gutter"
                // The row opens the member's page, where roles and permissions are changed. The email
                // is the link to it, so the row itself is no second stop for the keyboard.
                rowProps={
                  canManageTeam
                    ? (row) => ({
                        className: "cursor-pointer",
                        onClick: (event) => {
                          if (isInteractiveTarget(event.target, event.currentTarget)) return;
                          navigate(`/team/member/${row.original.user.id}`);
                        },
                        tabIndex: -1,
                      })
                    : undefined
                }
              />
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
      )}

      <div className="flex flex-col gap-4">
        <Section
          title={t`Team`}
          action={
            canManageTeam ? (
              <Button variant="outline" size="sm" onClick={() => setIsEditOpen(true)}>
                {t`Edit`}
              </Button>
            ) : undefined
          }
        >
          <TeamLogoRow canManageTeam={canManageTeam} onChanged={() => fetchTeams()} />
          <DetailList>
            <DetailItem label={t`Team name`}>{activeTeam?.name ?? ""}</DetailItem>
            <DetailItem label={t`Notification language`}>{teamLanguageLabel}</DetailItem>
            <div className="flex flex-col gap-1">
              <dt className="text-sm text-muted-foreground">{t`Team ID`}</dt>
              <dd className="flex items-center justify-between gap-1">
                <span className="min-w-0 font-mono text-xs break-all">{activeTeam?.id}</span>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="shrink-0 text-muted-foreground"
                  aria-label={t`Copy team ID`}
                  title={t`Copy team ID`}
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
          </DetailList>
        </Section>

        {canManageTeam && activeTeam && (
          <TwoFactorRequirement
            lackingCount={
              isLoading || !canReadMembers ? null : teamMembers.filter((member) => member.user.emailVerified && !member.twoFactorEnabled).length
            }
            onChanged={fetchTeams}
            team={activeTeam}
          />
        )}

        {canManageTeam && (
          <div className="flex items-center justify-between gap-3 rounded-lg border bg-background px-4 py-3">
            <div className="flex flex-col gap-0.5">
              <span className="text-sm font-semibold text-destructive">{t`Delete team`}</span>
              <span className="text-xs text-muted-foreground">
                {deleteBlocker ?? uiConfig.deleteTeamHint ?? t`Removes the team and everything in it`}
              </span>
            </div>
            <ConfirmDialog
              title={t`Delete team`}
              description={t`Are you sure you want to delete the team "${activeTeam?.name}"? This action cannot be undone. All team members, API keys, and associated data will be permanently removed.`}
              confirmButtonText={t`Delete team`}
              confirmText={activeTeam?.name}
              onConfirm={handleDeleteTeam}
              trigger={
                <Button variant="destructive" size="sm" disabled={Boolean(deleteBlocker)}>
                  {t`Delete`}
                </Button>
              }
            />
          </div>
        )}
      </div>

      <InviteMemberDialog open={isInviteOpen} onOpenChange={onInviteOpenChange} onInvited={fetchTeamMembers} haveRolesFailed={haveRolesFailed} roles={roles} />
      {canManageTeam && <EditTeamDialog team={activeTeam} open={isEditOpen} onOpenChange={setIsEditOpen} />}
    </div>
  );
}

/**
 * The team's logo, uploaded or removed right away: each is a change of its
 * own, unlike the name and language, which are edited together and saved.
 */
function TeamLogoRow({ canManageTeam, onChanged }: { canManageTeam: boolean; onChanged: () => Promise<void> | void }) {
  const { t } = useTranslation();
  const activeTeam = useActiveTeam();
  const { teamLogoEnabled } = useFeatures();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isUploading, setIsUploading] = useState(false);

  if (!teamLogoEnabled || !activeTeam) return null;

  const handleUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setIsUploading(true);
    try {
      const formData = new FormData();
      formData.append("logo", file);
      const response = await appFetch(`/api/core/auth/teams/${activeTeam.id}/logo`, { method: "POST", body: formData });
      const json = await response.json();
      if (!json.success) throw new Error(stringifyActionFailure(json.errors));
      await onChanged();
      toast.success(t`Logo uploaded successfully`);
    } catch (error) {
      console.error("Error uploading logo:", error);
      toast.error(t`Failed to upload logo`);
    } finally {
      setIsUploading(false);
      event.target.value = "";
    }
  };

  const handleRemove = async () => {
    const response = await teamLogoClient["auth"]["teams"][":teamId"]["logo"].$delete({
      param: { teamId: activeTeam.id },
    });
    const json = await response.json();
    if (!json.success) throw new Error(t`Failed to remove logo`);
    await onChanged();
    toast.success(t`Logo removed successfully`);
  };

  return (
    <div className="flex items-center gap-3">
      <div className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-md border border-dashed border-input text-micro text-muted-foreground">
        {activeTeam.logoUrl ? (
          // biome-ignore lint/performance/noImgElement: a plain Vite app; there is no image component to use.
          <img src={activeTeam.logoUrl} alt={activeTeam.name} className="size-full object-contain p-1" />
        ) : (
          initials(activeTeam.name)
        )}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm">{t`Team logo`}</span>
        <span className="text-xs text-muted-foreground">{t`Shown on PDFs rendered for this team`}</span>
      </div>
      {canManageTeam && (
        <div className="flex shrink-0 items-center gap-1">
          <Button
            variant="ghost"
            size="icon-sm"
            disabled={isUploading}
            aria-label={activeTeam.logoUrl ? t`Change logo` : t`Upload logo`}
            title={activeTeam.logoUrl ? t`Change logo` : t`Upload logo`}
            onClick={() => fileInputRef.current?.click()}
          >
            {isUploading ? <Spinner aria-hidden /> : <Upload className="size-4" />}
          </Button>
          {activeTeam.logoUrl && (
            <ConfirmDialog
              title={t`Remove logo`}
              description={t`PDFs rendered for this team from now on show no logo.`}
              confirmButtonText={t`Remove`}
              onConfirm={handleRemove}
              trigger={
                <Button variant="ghost-destructive" size="sm">
                  {t`Remove`}
                </Button>
              }
            />
          )}
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/svg+xml"
            className="hidden"
            onChange={handleUpload}
          />
        </div>
      )}
    </div>
  );
}

function InviteMemberDialog({
  open,
  onOpenChange,
  onInvited,
  haveRolesFailed,
  roles,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onInvited: () => void;
  haveRolesFailed: boolean;
  /** `null` until they are loaded. Whether the team has any decides what the member gets, so inviting waits for it. */
  roles: Role[] | null;
}) {
  const { t } = useTranslation();
  const activeTeam = useActiveTeam();
  const [email, setEmail] = useState("");
  const [roleIds, setRoleIds] = useState<string[]>([]);
  const permissionCount = new Set((roles ?? []).filter((role) => roleIds.includes(role.id)).flatMap((role) => role.permissionIds)).size;

  const handleInvite = async () => {
    if (!activeTeam?.id || !email.trim() || !roles) return false;
    const response = await client["auth"]["teams"][":teamId"]["members"].$post({
      param: { teamId: activeTeam.id },
      // Without `roleIds` the member gets the default permissions, with an empty list none at all
      json: { email: email.trim(), ...(roles.length > 0 ? { roleIds } : {}) },
    });
    const json = await response.json();
    if (!json.success) {
      throw new Error(t(stringifyActionFailure(json.errors)) || t`Failed to add team member`);
    }
    toast.success("message" in json && json.message ? t(json.message) : t`Team member added successfully`);
    onInvited();
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      onClosed={() => {
        setEmail("");
        setRoleIds([]);
      }}
      size="sm"
      title={t`Invite member`}
      description={
        roles?.length === 0
          ? t`Someone without an account gets an email to set a password.`
          : t`Someone without an account gets an email to set a password. They can do what the roles you choose allow; change that later on the member's page.`
      }
      submitLabel={t`Invite`}
      canSubmit={email.trim() !== "" && roles !== null}
      onSubmit={handleInvite}
    >
      <FormField label={t`Email`} htmlFor="invite-email">
        <Input
          id="invite-email"
          type="email"
          required
          autoFocus
          autoComplete="off"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          placeholder="name@company.com"
        />
      </FormField>
      <div className="flex flex-col gap-2">
        <label className={fieldLabelClassName} htmlFor="invite-roles">
          {t`Roles`}
        </label>
        {roles === null ? (
          haveRolesFailed ? (
            <p className="text-sm text-muted-foreground">{t`Failed to load the roles. Reload the page to invite someone.`}</p>
          ) : (
            <Spinner className="size-5 text-muted-foreground" />
          )
        ) : roles.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {t`This team has no roles, so the member starts with the default permissions, which don't include managing the team. Change them on the member's page.`}
          </p>
        ) : (
          <>
            <RolePicker id="invite-roles" onChange={setRoleIds} roles={roles} value={roleIds} />
            <p className="text-xs text-muted-foreground">
              {roleIds.length === 0
                ? t`Without a role the member starts without permissions.`
                : permissionCount === 1
                  ? t`Starts with 1 permission. Managing the team is given separately, on the member's page.`
                  : t`Starts with ${permissionCount} permissions. Managing the team is given separately, on the member's page.`}
            </p>
          </>
        )}
      </div>
    </FormDialog>
  );
}
