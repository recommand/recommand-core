import { RequirePermission } from "@core/components/no-access";
import { AsyncButton } from "@core/components/async-button";
import { ConfirmDialog } from "@core/components/confirm-dialog";
import { FormField } from "@core/components/form-section";
import { PageTemplate } from "@core/components/page-template";
import { PermissionGroups, type GroupedPermission } from "@core/components/permissions/permission-groups";
import { Alert, AlertDescription, AlertTitle } from "@core/components/ui/alert";
import { Button } from "@core/components/ui/button";
import { Input } from "@core/components/ui/input";
import { toast } from "@core/components/ui/sonner";
import { Spinner } from "@core/components/ui/spinner";
import type { Permissions } from "@core/api/permissions";
import type { Roles } from "@core/api/roles";
import type { TeamMembers } from "@core/api/team-members";
import { useActiveTeam, useUser } from "@core/hooks/user";
import { useTranslation } from "@core/hooks/use-translation";
import { useUnsavedChanges } from "@core/hooks/use-unsaved-changes";
import { useUserStore } from "@core/lib/user-store";
import { rc } from "@recommand/lib/client";
import { stringifyActionFailure } from "@recommand/lib/utils";
import { Info } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";

const permissionsClient = rc<Permissions>("core");
const rolesClient = rc<Roles>("core");
const teamMembersClient = rc<TeamMembers>("core");

type Saved = { description: string; memberIds: string[]; name: string; permissionIds: string[] };

const EMPTY: Saved = { description: "", memberIds: [], name: "", permissionIds: [] };

const sameIds = (a: string[], b: string[]) => a.length === b.length && a.every((id) => b.includes(id));

/** Makes a role, or changes or deletes one: its name, what it is for and the permissions it gives. */
export default function Page() {
  return (
    <RequirePermission permission="core.team.manage">
      <RolePage />
    </RequirePermission>
  );
}

function RolePage() {
  const { roleId } = useParams<{ roleId: string }>();
  const isNew = roleId === "new";
  const activeTeam = useActiveTeam();
  const user = useUser();
  const { t } = useTranslation();
  const navigate = useNavigate();

  const [permissions, setPermissions] = useState<GroupedPermission[]>([]);
  const [saved, setSaved] = useState<Saved>(EMPTY);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [memberEmails, setMemberEmails] = useState<Record<string, string>>({});
  const [isLoading, setIsLoading] = useState(true);
  const [isMissing, setIsMissing] = useState(false);

  const show = (role: Saved) => {
    setSaved(role);
    setName(role.name);
    setDescription(role.description);
    setSelectedIds(role.permissionIds);
  };

  const fetchData = useCallback(async () => {
    if (!activeTeam?.id || !roleId) {
      setIsLoading(false);
      return;
    }

    try {
      const param = { teamId: activeTeam.id };
      const [permissionsRes, membersRes, roleRes] = await Promise.all([
        permissionsClient["auth"]["teams"][":teamId"]["permissions"].$get({ param }),
        teamMembersClient["auth"]["teams"][":teamId"]["members"].$get({ param }),
        isNew ? null : rolesClient["auth"]["teams"][":teamId"]["roles"][":roleId"].$get({ param: { ...param, roleId } }),
      ]);
      const permissionsJson = await permissionsRes.json();
      if (permissionsJson.success && permissionsJson.permissions) {
        setPermissions(
          permissionsJson.permissions
            // A permission given to one member at a time, such as managing the team, is never part of a role
            .filter((permission) => !permission.isIndividualOnly)
            .map((permission) => ({
              description: permission.description ?? undefined,
              id: permission.id,
              name: permission.name,
              resource: permission.resource ?? undefined,
            }))
        );
      }
      const membersJson = await membersRes.json();
      if (membersJson.success && membersJson.members) {
        setMemberEmails(Object.fromEntries(membersJson.members.map((member) => [member.user.id, member.user.email])));
      }
      if (roleRes) {
        const roleJson = await roleRes.json();
        if (roleJson.success && "role" in roleJson) {
          show(roleJson.role);
        } else {
          setIsMissing(true);
        }
      }
    } catch (error) {
      console.error("Error fetching role:", error);
      toast.error(t`Failed to load the role`);
    } finally {
      setIsLoading(false);
    }
  }, [activeTeam?.id, roleId, isNew]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const added = selectedIds.filter((id) => !saved.permissionIds.includes(id));
  const removed = saved.permissionIds.filter((id) => !selectedIds.includes(id));
  const isDirty = name.trim() !== saved.name || description.trim() !== saved.description || !sameIds(saved.permissionIds, selectedIds);
  const { prompt, runUnguarded } = useUnsavedChanges(isDirty);
  const holders = saved.memberIds.length;
  const holdsItThemself = Boolean(user?.id) && saved.memberIds.includes(user!.id);

  const save = async () => {
    if (!activeTeam?.id || !roleId) return;
    const json = { description: description.trim(), name: name.trim(), permissionIds: selectedIds };
    const response = isNew
      ? await rolesClient["auth"]["teams"][":teamId"]["roles"].$post({ json, param: { teamId: activeTeam.id } })
      : await rolesClient["auth"]["teams"][":teamId"]["roles"][":roleId"].$put({ json, param: { roleId, teamId: activeTeam.id } });
    const result = await response.json();
    if (!result.success || !("role" in result)) {
      toast.error(t(stringifyActionFailure(result.errors ?? {})) || t`Failed to save the role`);
      return;
    }

    toast.success(isNew ? t`Role created` : t`Role saved`);
    if (holdsItThemself) {
      // The rest of the app shows what the user can do from what it loaded at sign-in
      await useUserStore.getState().fetchUser().catch(() => undefined);
    }
    if (isNew) {
      runUnguarded(() => navigate("/team/roles"));
      return;
    }
    show(result.role);
  };

  const remove = async () => {
    if (!activeTeam?.id || !roleId) return;
    const response = await rolesClient["auth"]["teams"][":teamId"]["roles"][":roleId"].$delete({
      param: { roleId, teamId: activeTeam.id },
    });
    const result = await response.json();
    if (!result.success) {
      throw new Error(t(stringifyActionFailure(result.errors ?? {})) || t`Failed to delete the role`);
    }
    toast.success(t`Role deleted`);
    runUnguarded(() => navigate("/team/roles"));
  };

  const breadcrumbs = [
    { label: t`Settings` },
    { label: t`Roles`, href: "/team/roles" },
    { label: isNew ? t`New role` : saved.name || t`Role` },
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

  if (isMissing) {
    return (
      <PageTemplate breadcrumbs={breadcrumbs} title={t`Role not found`}>
        <p className="text-sm text-muted-foreground">{t`This role doesn't exist in this team. It may have been deleted.`}</p>
        <div>
          <Button nativeButton={false} render={<Link to="/team/roles" />} variant="outline">
            {t`Back to roles`}
          </Button>
        </div>
      </PageTemplate>
    );
  }

  const addedWords = added.length === 1 ? t`1 permission added` : t`${added.length} permissions added`;
  const removedWords = removed.length === 1 ? t`1 permission removed` : t`${removed.length} permissions removed`;
  const changes =
    added.length > 0 && removed.length > 0 ? t`${addedWords} and ${removedWords}` : added.length > 0 ? addedWords : removedWords;
  const summary = !isDirty
    ? t`Nothing changes until you save.`
    : isNew
      ? selectedIds.length === 1
        ? t`A new role with 1 permission. Nobody holds it until you give it to a member.`
        : t`A new role with ${selectedIds.length} permissions. Nobody holds it until you give it to a member.`
      : added.length + removed.length === 0
        ? t`Only the name or description changes.`
        : holders === 0
          ? t`${changes}. Nobody holds this role yet.`
          : holders === 1
            ? t`${changes}, for the 1 member who holds this role, as soon as you save.`
            : t`${changes}, for the ${holders} members who hold this role, as soon as you save.`;

  return (
    <PageTemplate
      breadcrumbs={breadcrumbs}
      title={isNew ? t`New role` : t`Role: ${saved.name}`}
      description={t`A role is a set of permissions you give to members of ${activeTeam?.name ?? ""}. A member can hold several.`}
    >
      {prompt}

      <div className="grid items-start gap-x-12 gap-y-8 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="flex min-w-0 flex-col gap-6">
          <section className="flex max-w-xl flex-col gap-4">
            <FormField htmlFor="role-name" label={t`Name`}>
              <Input
                autoFocus={isNew}
                id="role-name"
                maxLength={60}
                onChange={(event) => setName(event.target.value)}
                placeholder={t`Such as Accountant`}
                required
                value={name}
              />
            </FormField>

            <FormField htmlFor="role-description" label={t`What it is for`}>
              <Input
                id="role-description"
                maxLength={200}
                onChange={(event) => setDescription(event.target.value)}
                placeholder={t`One line that helps choose the right role`}
                value={description}
              />
            </FormField>
          </section>

          <section aria-labelledby="role-permissions" className="flex flex-col gap-2.5">
            <div className="flex flex-col gap-0.5">
              <h2 className="text-base font-title" id="role-permissions">
                {t`Permissions`}
              </h2>

              <p className="text-sm text-muted-foreground">
                {t`${selectedIds.length} of ${permissions.length}. Tick a group to give all of it, or open it to choose per permission.`}
              </p>
            </div>

            <PermissionGroups
              idPrefix="role"
              initialIds={isNew ? undefined : saved.permissionIds}
              onChange={setSelectedIds}
              permissions={permissions}
              selectedIds={selectedIds}
            />
          </section>

          <div className="sticky bottom-0 flex flex-wrap items-center justify-between gap-4 border-t bg-background py-4">
            <p className="max-w-sm text-xs text-muted-foreground">{summary}</p>

            <div className="flex shrink-0 gap-2">
              <Button
                disabled={!isDirty}
                onClick={() => (isNew ? runUnguarded(() => navigate("/team/roles")) : show(saved))}
                size="lg"
                variant="outline"
              >
                {t`Discard`}
              </Button>

              <AsyncButton disabled={!isDirty || name.trim() === ""} onClick={save} size="lg">
                {isNew ? t`Create role` : t`Save`}
              </AsyncButton>
            </div>
          </div>
        </div>

        <div className="flex flex-col gap-8">
          <Alert>
            <Info />

            <AlertTitle>{t`Managing the team isn't part of any role`}</AlertTitle>

            <AlertDescription>
              {t`It is given to one member at a time, on that member's page, so changing a role can never leave the team without a manager.`}
            </AlertDescription>
          </Alert>

          {isNew ? null : (
            <section aria-labelledby="role-members" className="flex flex-col gap-2.5">
              <div className="flex flex-col gap-0.5">
                <h2 className="text-base font-title" id="role-members">
                  {t`Members with this role`}
                </h2>

                <p className="text-sm text-muted-foreground">
                  {holders === 0
                    ? t`Nobody holds it. Give it on a member's page or when you invite someone.`
                    : t`A change to this role applies to them, and to their API keys, at once.`}
                </p>
              </div>

              {holders > 0 ? (
                <ul className="flex flex-col overflow-hidden rounded-lg border">
                  {saved.memberIds.map((memberId) => (
                    <li className="flex items-center justify-between gap-3 border-b px-4 py-2.5 last:border-b-0" key={memberId}>
                      <span className="min-w-0 truncate text-sm">{memberEmails[memberId] ?? memberId}</span>

                      <Button nativeButton={false} render={<Link to={`/team/member/${memberId}`} />} size="sm" variant="ghost">
                        {t`Manage`}
                      </Button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </section>
          )}

          {isNew ? null : (
            <div className="flex items-center justify-between gap-3 rounded-lg border bg-background px-4 py-3">
              <div className="flex flex-col gap-0.5">
                <span className="text-sm font-semibold text-destructive">{t`Delete role`}</span>

                <span className="text-xs text-muted-foreground">
                  {holders === 0
                    ? t`Nobody holds it, so nobody loses anything`
                    : holders === 1
                      ? t`1 member holds it. Take it from them first.`
                      : t`${holders} members hold it. Take it from them first.`}
                </span>
              </div>

              <ConfirmDialog
                confirmButtonText={t`Delete role`}
                description={t`The role "${saved.name}" is removed from this team. Nobody holds it, so nobody loses a permission. This can't be undone.`}
                onConfirm={remove}
                title={t`Delete role`}
                trigger={
                  <Button disabled={holders > 0} size="sm" variant="destructive">
                    {t`Delete`}
                  </Button>
                }
              />
            </div>
          )}
        </div>
      </div>
    </PageTemplate>
  );
}
