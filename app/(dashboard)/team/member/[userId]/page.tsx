import { RequirePermission } from "@core/components/no-access";
import {
  ManageTeamPermission,
  MANAGE_TEAM_PERMISSION as MANAGE_TEAM,
  PermissionGroups,
  type GroupedPermission,
} from "@core/components/permissions/permission-groups";
import { ConfirmDialog } from "@core/components/confirm-dialog";
import { PageTemplate } from "@core/components/page-template";
import { PermissionSaveBar } from "@core/components/permissions/save-bar";
import { rc } from "@recommand/lib/client";
import type { Permissions } from "@core/api/permissions";
import type { Roles } from "@core/api/roles";
import type { TeamMembers } from "@core/api/team-members";
import { useCallback, useEffect, useState } from "react";
import { toast } from "@core/components/ui/sonner";
import { stringifyActionFailure } from "@recommand/lib/utils";
import { useActiveTeam, useUser } from "@core/hooks/user";
import { useUserStore } from "@core/lib/user-store";
import { Copy } from "lucide-react";
import { Link, useNavigate, useParams } from "react-router";
import { Button } from "@core/components/ui/button";
import { Checkbox } from "@core/components/ui/checkbox";
import { MemberPermissionTable } from "@core/components/permissions/member-permission-table";
import { RoleChecklist } from "@core/components/permissions/role-checklist";
import { Spinner } from "@core/components/ui/spinner";
import { useDateFormat } from "@core/hooks/use-date-format";
import { useTranslation } from "@core/hooks/use-translation";
import { useUnsavedChanges } from "@core/hooks/use-unsaved-changes";
import type { ReactNode } from "react";

const permissionsClient = rc<Permissions>("core");
const teamMembersClient = rc<TeamMembers>("core");
const rolesClient = rc<Roles>("core");
/** The permission the routes that grant and revoke permissions require. */
const TEAM_MANAGE_PERMISSION = "core.team.manage";

type Member = { email: string; joinedAt: string };

type Role = { description: string; id: string; name: string; permissionIds: string[] };

type ActionResult = { success: boolean; errors?: { [key: string]: string[] | undefined } };

const sameIds = (a: string[], b: string[]) => a.length === b.length && a.every((id) => b.includes(id));

export default function Page() {
  return (
    <RequirePermission permission="core.team.manage">
      <UserPermissionsPage />
    </RequirePermission>
  );
}

function UserPermissionsPage() {
  const { userId } = useParams<{ userId: string }>();
  const activeTeam = useActiveTeam();
  const user = useUser();
  const isAdmin = user?.isAdmin ?? false;
  const { t } = useTranslation();
  const { format } = useDateFormat();
  const navigate = useNavigate();
  // Someone editing their own permissions is asked first before losing any
  const isSelf = Boolean(user?.id) && user?.id === userId;
  const [isConfirmingOwnRemoval, setIsConfirmingOwnRemoval] = useState(false);
  // What the confirmation names, kept as it was asked while the page reloads behind it
  const [ownRemoval, setOwnRemoval] = useState({ names: "", managesTeam: false });

  const [teamPermissions, setTeamPermissions] = useState<GroupedPermission[]>([]);
  const [globalPermissions, setGlobalPermissions] = useState<GroupedPermission[]>([]);
  // What is saved, and what the page shows until it is saved
  const [savedIds, setSavedIds] = useState<string[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [savedGlobalIds, setSavedGlobalIds] = useState<string[]>([]);
  const [selectedGlobalIds, setSelectedGlobalIds] = useState<string[]>([]);
  const [roles, setRoles] = useState<Role[]>([]);
  const [savedRoleIds, setSavedRoleIds] = useState<string[]>([]);
  const [selectedRoleIds, setSelectedRoleIds] = useState<string[]>([]);
  // Whether this member is the only one with a confirmed email who manages the team
  const [isOnlyManager, setIsOnlyManager] = useState(false);
  const [member, setMember] = useState<Member | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);

  const fetchData = useCallback(async () => {
    if (!activeTeam?.id || !userId) {
      setIsLoading(false);
      return;
    }

    try {
      const [permissionsRes, userPermissionsRes, teamMembersRes, rolesRes, globalPermissionsRes, userGlobalPermissionsRes] =
        await Promise.all([
          permissionsClient["auth"]["teams"][":teamId"]["permissions"].$get({
            param: { teamId: activeTeam.id },
          }),
          permissionsClient["auth"]["teams"][":teamId"]["members"][":userId"]["permissions"].$get({
            param: { teamId: activeTeam.id, userId },
          }),
          teamMembersClient["auth"]["teams"][":teamId"]["members"].$get({
            param: { teamId: activeTeam.id },
          }),
          rolesClient["auth"]["teams"][":teamId"]["roles"].$get({
            param: { teamId: activeTeam.id },
          }),
          isAdmin ? permissionsClient["auth"]["permissions"]["global"].$get() : Promise.resolve(null),
          isAdmin
            ? permissionsClient["auth"]["users"][":userId"]["permissions"]["global"].$get({ param: { userId } })
            : Promise.resolve(null),
        ]);

      const permissionsJson = await permissionsRes.json();
      const userPermissionsJson = await userPermissionsRes.json();
      const teamMembersJson = await teamMembersRes.json();

      if (permissionsJson.success && permissionsJson.permissions) {
        setTeamPermissions(permissionsJson.permissions.map(toGroupedPermission));
      }

      if (userPermissionsJson.success && userPermissionsJson.permissions) {
        const ids = userPermissionsJson.permissions.map((permission) => permission.permissionId);
        setSavedIds(ids);
        setSelectedIds(ids);
      }

      if (teamMembersJson.success && teamMembersJson.members) {
        const found = teamMembersJson.members.find((m) => m.userId === userId);
        if (found) {
          setMember({ email: found.user.email, joinedAt: String(found.createdAt) });
          const roleIds = found.roles.map((role) => role.id);
          setSavedRoleIds(roleIds);
          setSelectedRoleIds(roleIds);
        }
        const managers = teamMembersJson.members.filter((m) => m.isManager && m.user.emailVerified && !m.user.isAdmin);
        setIsOnlyManager(managers.length === 1 && managers[0]?.userId === userId);
      }

      const rolesJson = await rolesRes.json();
      if (rolesJson.success && "roles" in rolesJson) {
        setRoles(rolesJson.roles.map(({ description, id, name, permissionIds }) => ({ description, id, name, permissionIds })));
      }

      if (globalPermissionsRes) {
        const globalPermissionsJson = await globalPermissionsRes.json();
        if (globalPermissionsJson.success && globalPermissionsJson.permissions) {
          setGlobalPermissions(globalPermissionsJson.permissions.map(toGroupedPermission));
        }
      }

      if (userGlobalPermissionsRes) {
        const userGlobalPermissionsJson = await userGlobalPermissionsRes.json();
        if (userGlobalPermissionsJson.success && userGlobalPermissionsJson.permissions) {
          const ids = userGlobalPermissionsJson.permissions.map((permission) => permission.permissionId);
          setSavedGlobalIds(ids);
          setSelectedGlobalIds(ids);
        }
      }
    } catch (error) {
      console.error("Error fetching data:", error);
      toast.error(t`Failed to load permissions data`);
    } finally {
      setIsLoading(false);
    }
  }, [activeTeam?.id, userId, isAdmin]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const listedPermissions = teamPermissions.filter((permission) => permission.id !== MANAGE_TEAM);
  const canGrantManageTeam = teamPermissions.some((permission) => permission.id === MANAGE_TEAM);
  const nameOf = (permissionId: string) => {
    const permission = [...teamPermissions, ...globalPermissions].find((p) => p.id === permissionId);

    return permission ? t(permission.name) : permissionId;
  };

  // What the ticked roles give. It shows before saving, so a role's effect is visible while choosing.
  const givenByRoles: Record<string, string[]> = {};
  roles
    .filter((role) => selectedRoleIds.includes(role.id))
    .forEach((role) =>
      role.permissionIds.forEach((permissionId) => {
        givenByRoles[permissionId] = [...(givenByRoles[permissionId] ?? []), role.name];
      })
    );
  // Next to a role that gives it, only the individual permission changes, not what the member can do
  const changeNameOf = (permissionId: string) => (givenByRoles[permissionId] ? t`${nameOf(permissionId)} individually` : nameOf(permissionId));
  const roleNameOf = (roleId: string) => roles.find((role) => role.id === roleId)?.name ?? roleId;
  const addedRoleIds = selectedRoleIds.filter((id) => !savedRoleIds.includes(id));
  const removedRoleIds = savedRoleIds.filter((id) => !selectedRoleIds.includes(id));
  const rolesChanged = addedRoleIds.length > 0 || removedRoleIds.length > 0;
  const effectiveCount = listedPermissions.filter(
    (permission) => selectedIds.includes(permission.id) || givenByRoles[permission.id]
  ).length;

  const granted = selectedIds.filter((id) => !savedIds.includes(id));
  const revoked = savedIds.filter((id) => !selectedIds.includes(id));
  const grantedGlobal = selectedGlobalIds.filter((id) => !savedGlobalIds.includes(id));
  const revokedGlobal = savedGlobalIds.filter((id) => !selectedGlobalIds.includes(id));
  const isDirty = !sameIds(savedIds, selectedIds) || !sameIds(savedGlobalIds, selectedGlobalIds) || rolesChanged;
  const { prompt, runUnguarded } = useUnsavedChanges(isDirty);
  // Without the individual permission, a role can still give it
  const lost = revoked.filter((id) => !givenByRoles[id]);
  const removesOwnPermissions = isSelf && (lost.length > 0 || revokedGlobal.length > 0 || removedRoleIds.length > 0);
  // Administrators keep every permission, so only others lose the way back here
  const removesOwnTeamManagement = isSelf && !isAdmin && revoked.includes(TEAM_MANAGE_PERMISSION);

  const permissionList = {
    disabled: isSaving,
    initialIds: savedIds,
    // The list leaves managing the team out, so its choice is kept as it is
    onChange: (ids: string[]) => setSelectedIds([...ids, ...selectedIds.filter((id) => id === MANAGE_TEAM)]),
    permissions: listedPermissions,
    selectedIds: selectedIds.filter((id) => id !== MANAGE_TEAM),
  };

  const discard = () => {
    setSelectedIds(savedIds);
    setSelectedGlobalIds(savedGlobalIds);
    setSelectedRoleIds(savedRoleIds);
  };

  const save = async () => {
    if (!activeTeam?.id || !userId) {
      return;
    }

    const succeed = async (response: { json: () => Promise<ActionResult> }) => {
      const json = await response.json();
      if (!json.success) {
        throw new Error(stringifyActionFailure(json.errors ?? {}));
      }
    };
    setIsSaving(true);

    try {
      // Each step waits for the one before and isn't sent after a failure: what is given comes before what is taken
      // away, so someone who gets a permission individually in place of a role, or the other way round, never goes
      // without it. What was saved before a failure stays, and the page then shows it. Managing the team is what lets these requests through, so taking it away goes last: removed earlier, it
      // would refuse the requests after it when someone edits their own permissions.
      const revokeTeamPermission = (permissionId: string) =>
        permissionsClient["auth"]["teams"][":teamId"]["members"][":userId"]["permissions"][":permissionId"]
          .$delete({ param: { teamId: activeTeam.id, userId, permissionId } })
          .then(succeed);
      const steps = [
        () => [
          ...granted.map((permissionId) =>
            permissionsClient["auth"]["teams"][":teamId"]["members"][":userId"]["permissions"]
              .$post({ param: { teamId: activeTeam.id, userId }, json: { permissionId } })
              .then(succeed)
          ),
          ...grantedGlobal.map((permissionId) =>
            permissionsClient["auth"]["users"][":userId"]["permissions"]["global"]
              .$post({ param: { userId }, json: { permissionId } })
              .then(succeed)
          ),
        ],
        () =>
          rolesChanged
            ? [
                rolesClient["auth"]["teams"][":teamId"]["members"][":userId"]["roles"]
                  .$put({ param: { teamId: activeTeam.id, userId }, json: { roleIds: selectedRoleIds } })
                  .then(succeed),
              ]
            : [],
        () => [
          ...revoked.filter((permissionId) => permissionId !== TEAM_MANAGE_PERMISSION).map(revokeTeamPermission),
          ...revokedGlobal.map((permissionId) =>
            permissionsClient["auth"]["users"][":userId"]["permissions"]["global"][":permissionId"]
              .$delete({ param: { userId, permissionId } })
              .then(succeed)
          ),
        ],
        () => (revoked.includes(TEAM_MANAGE_PERMISSION) ? [revokeTeamPermission(TEAM_MANAGE_PERMISSION)] : []),
      ];
      let failure: PromiseRejectedResult | undefined;
      for (const step of steps) {
        const results = await Promise.allSettled(step());
        failure = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
        if (failure) {
          break;
        }
      }
      if (failure) {
        console.error("Error updating permissions:", failure.reason);
        toast.error(failure.reason instanceof Error ? t(failure.reason.message) : t`Failed to update permission`);
      } else {
        toast.success(t`Permissions updated`);
      }

      if (isSelf) {
        // The rest of the app shows what the user can do from what it loaded at sign-in
        await useUserStore.getState().fetchUser().catch(() => undefined);
        if (!failure && removesOwnTeamManagement) {
          // This page is no longer theirs to open
          runUnguarded(() => navigate("/team"));
          return;
        }
      }

      await fetchData();
    } finally {
      setIsSaving(false);
    }
  };

  const email = member?.email ?? null;
  const breadcrumbs = [
    { label: t`Settings` },
    { label: t`Team`, href: "/team" },
    { label: email ?? t`Member permissions` },
  ];

  if (isLoading) {
    return (
      <PageTemplate breadcrumbs={breadcrumbs}>
        <div className="flex items-center justify-center py-16">
          <Spinner className="size-8 text-muted-foreground" />
        </div>
      </PageTemplate>
    );
  }

  return (
    <PageTemplate breadcrumbs={breadcrumbs} title={email ? t`What ${email} can do` : t`Member permissions`}>
      {prompt}

      <ConfirmDialog
        confirmButtonText={t`Remove my permissions`}
        description={
          ownRemoval.managesTeam
            ? t`You lose ${ownRemoval.names}. Without managing the team you can no longer change permissions in it. That includes your own. Only someone else who manages the team can give them back.`
            : t`You lose ${ownRemoval.names} right away. You can give them back on this page.`
        }
        onConfirm={save}
        onOpenChange={setIsConfirmingOwnRemoval}
        open={isConfirmingOwnRemoval}
        title={t`Remove your own permissions?`}
      />

      <dl className="flex flex-col gap-1.5 pb-4">
        {email ? (
          <MemberFact label={t`Email`}>
            <span className="font-mono text-xs">{email}</span>
          </MemberFact>
        ) : null}

        {userId ? (
          <MemberFact label={t`User ID`}>
            <span className="inline-flex items-center gap-1">
              <span className="font-mono text-xs">{userId}</span>

              <Button
                aria-label={t`Copy`}
                className="text-muted-foreground"
                onClick={() => {
                  navigator.clipboard.writeText(userId);
                  toast.success(t`User ID copied to clipboard`);
                }}
                size="icon-sm"
                title={t`Copy`}
                variant="ghost"
              >
                <Copy className="size-3.5" />
              </Button>
            </span>
          </MemberFact>
        ) : null}

        {activeTeam ? (
          <MemberFact label={t`In this team`}>
            <span className="font-medium">{activeTeam.name}</span>
            {member ? <span className="text-muted-foreground"> · {t`since ${format(member.joinedAt, "date")}`}</span> : null}
          </MemberFact>
        ) : null}
      </dl>

      <div className="grid items-start gap-x-12 gap-y-8 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="flex min-w-0 flex-col gap-6">
          <section aria-labelledby="member-roles" className="flex flex-col gap-2.5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex flex-col gap-0.5">
                <h2 className="text-base font-title" id="member-roles">
                  {t`Roles`}
                </h2>

                <p className="text-sm text-muted-foreground">
                  {t`A role gives a set of permissions. Tick as many as apply: they add up.`}
                </p>
              </div>

              <Button nativeButton={false} render={<Link to="/team/roles" />} size="sm" variant="ghost">
                {t`Manage roles`}
              </Button>
            </div>

            {roles.length === 0 ? (
              <p className="rounded-lg border px-4 py-3 text-sm text-muted-foreground">
                {t`This team has no roles. Give permissions individually below, or make a role in the team settings.`}
              </p>
            ) : (
              <RoleChecklist disabled={isSaving} onChange={setSelectedRoleIds} roles={roles} savedValue={savedRoleIds} value={selectedRoleIds} />
            )}
          </section>

          <section aria-labelledby="member-permissions" className="flex flex-col gap-2.5">
            <div className="flex flex-col gap-0.5">
              <h2 className="text-base font-title" id="member-permissions">
                {t`Permissions`}
              </h2>

              <p className="text-sm text-muted-foreground">
                {roles.length > 0
                  ? t`${effectiveCount} of ${listedPermissions.length}. What you grant individually stays when a role is taken away.`
                  : t`${effectiveCount} of ${listedPermissions.length}. Tick a group to give all of it, or open it to choose per permission. Nothing changes until you save.`}
              </p>
            </div>

            {roles.length > 0 ? (
              <MemberPermissionTable {...permissionList} givenByRoles={givenByRoles} />
            ) : (
              <PermissionGroups {...permissionList} idPrefix="member" />
            )}
          </section>

          <PermissionSaveBar
            added={[...addedRoleIds.map((id) => t`the ${roleNameOf(id)} role`), ...[...granted, ...grantedGlobal].map(changeNameOf)]}
            disabled={isSaving}
            onDiscard={discard}
            onSave={
              removesOwnPermissions
                ? async () => {
                    setOwnRemoval({
                      names: [...removedRoleIds.map((id) => t`the ${roleNameOf(id)} role`), ...[...lost, ...revokedGlobal].map(nameOf)].join(", "),
                      managesTeam: removesOwnTeamManagement,
                    });
                    setIsConfirmingOwnRemoval(true);
                  }
                : save
            }
            removed={[...removedRoleIds.map((id) => t`the ${roleNameOf(id)} role`), ...[...revoked, ...revokedGlobal].map(changeNameOf)]}
          />
        </div>

        <div className="flex flex-col gap-8">
          {canGrantManageTeam ? (
            <section aria-labelledby="member-manage-team" className="flex flex-col gap-2.5">
              <div className="flex flex-col gap-0.5">
                <h2 className="text-base font-title" id="member-manage-team">
                  {t`Managing the team`}
                </h2>

                <p className="text-sm text-muted-foreground">
                  {t`Kept apart from the other permissions, because it reaches further than all of them.`}
                </p>
              </div>

              <ManageTeamPermission
                checked={selectedIds.includes(MANAGE_TEAM)}
                disabled={isSaving}
                idPrefix="member"
                initiallyChecked={savedIds.includes(MANAGE_TEAM)}
                onlyManager={isOnlyManager ? (isSelf ? "self" : "other") : undefined}
                onChange={(checked) =>
                  setSelectedIds(
                    checked
                      ? [...selectedIds.filter((id) => id !== MANAGE_TEAM), MANAGE_TEAM]
                      : selectedIds.filter((id) => id !== MANAGE_TEAM)
                  )
                }
                subject="member"
              />
            </section>
          ) : null}

          {isAdmin && globalPermissions.length > 0 ? (
            <section aria-labelledby="member-global" className="flex flex-col gap-2.5">
              <div className="flex flex-col gap-0.5">
                <h2 className="text-base font-title" id="member-global">
                  {t`Across all teams`}
                </h2>

                <p className="text-sm text-muted-foreground">{t`These apply in every team. Only administrators see this section.`}</p>
              </div>

              <div className="flex flex-col overflow-hidden rounded-lg border">
                {globalPermissions.map((permission) => {
                  const id = `global-${permission.id}`;
                  const checked = selectedGlobalIds.includes(permission.id);
                  const changed = checked !== savedGlobalIds.includes(permission.id);

                  return (
                    <div className="flex items-start gap-3 border-b px-4 py-3 last:border-b-0" key={permission.id}>
                      <div className="flex h-5 items-center">
                        <Checkbox
                          checked={checked}
                          disabled={isSaving}
                          id={id}
                          onCheckedChange={() =>
                            setSelectedGlobalIds(
                              checked
                                ? selectedGlobalIds.filter((selected) => selected !== permission.id)
                                : [...selectedGlobalIds, permission.id]
                            )
                          }
                        />
                      </div>

                      <label className="flex min-w-0 flex-col gap-0.5 cursor-pointer" htmlFor={id}>
                        <span className="text-sm font-medium">
                          {t(permission.name)}
                          {changed ? (
                            <span className="font-normal text-warning-foreground"> · {checked ? t`added` : t`removed`}</span>
                          ) : null}
                        </span>

                        {permission.description ? (
                          <span className="text-xs text-muted-foreground">{t(permission.description)}</span>
                        ) : null}
                      </label>
                    </div>
                  );
                })}
              </div>
            </section>
          ) : null}
        </div>
      </div>
    </PageTemplate>
  );
}

const toGroupedPermission = (permission: {
  description?: string | null;
  id: string;
  name: string;
  resource?: string | null;
}): GroupedPermission => ({
  description: permission.description ?? undefined,
  id: permission.id,
  name: permission.name,
  resource: permission.resource ?? undefined,
});

function MemberFact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline gap-3 text-sm">
      <dt className="w-28 shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  );
}
