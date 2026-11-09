import { PermissionChecklist } from "@core/components/api-keys/permission-checklist";
import { PageTemplate } from "@core/components/page-template";
import { rc } from "@recommand/lib/client";
import type { Permissions } from "@core/api/permissions";
import type { TeamMembers } from "@core/api/team-members";
import { useEffect, useState, useCallback } from "react";
import { toast } from "@core/components/ui/sonner";
import { stringifyActionFailure } from "@recommand/lib/utils";
import { useActiveTeam, useUser } from "@core/hooks/user";
import { Info } from "lucide-react";
import { useParams } from "react-router";
import { Alert, AlertDescription } from "@core/components/ui/alert";
import { Checkbox } from "@core/components/ui/checkbox";
import { Label } from "@core/components/ui/label";
import { Spinner } from "@core/components/ui/spinner";
import { Section } from "@core/components/section";
import { useTranslation } from "@core/hooks/use-translation";

const permissionsClient = rc<Permissions>("core");
const teamMembersClient = rc<TeamMembers>("core");

type PermissionWithGrantable = {
  id: string;
  name: string;
  description?: string;
  resource?: string;
};

type UserPermission = {
  userId: string;
  teamId: string;
  permissionId: string;
  grantedByUserId: string | null;
  createdAt: string;
  updatedAt: string;
};

type UserGlobalPermission = {
  userId: string;
  permissionId: string;
  grantedByUserId: string | null;
  createdAt: string;
  updatedAt: string;
};

export default function UserPermissionsPage() {
  const { userId } = useParams<{ userId: string }>();
  const activeTeam = useActiveTeam();
  const user = useUser();
  const isAdmin = user?.isAdmin ?? false;
  const { t } = useTranslation();

  const [allPermissions, setAllPermissions] = useState<PermissionWithGrantable[]>([]);
  const [userPermissions, setUserPermissions] = useState<UserPermission[]>([]);
  const [allGlobalPermissions, setAllGlobalPermissions] = useState<PermissionWithGrantable[]>([]);
  const [userGlobalPermissions, setUserGlobalPermissions] = useState<UserGlobalPermission[]>([]);
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [pendingPermissions, setPendingPermissions] = useState<Set<string>>(new Set());

  const fetchData = useCallback(async () => {
    if (!activeTeam?.id || !userId) {
      setIsLoading(false);
      return;
    }

    try {
      // Fetch all permissions with grantability info, user's permissions, and team members in parallel
      const [
        permissionsRes,
        userPermissionsRes,
        teamMembersRes,
        globalPermissionsRes,
        userGlobalPermissionsRes,
      ] = await Promise.all([
        permissionsClient["auth"]["teams"][":teamId"]["permissions"].$get({
          param: { teamId: activeTeam.id },
        }),
        permissionsClient["auth"]["teams"][":teamId"]["members"][":userId"]["permissions"].$get({
          param: { teamId: activeTeam.id, userId },
        }),
        teamMembersClient["auth"]["teams"][":teamId"]["members"].$get({
          param: { teamId: activeTeam.id },
        }),
        isAdmin
          ? permissionsClient["auth"]["permissions"]["global"].$get()
          : Promise.resolve(null),
        isAdmin
          ? permissionsClient["auth"]["users"][":userId"]["permissions"]["global"].$get({
              param: { userId },
            })
          : Promise.resolve(null),
      ]);

      const permissionsJson = await permissionsRes.json();
      const userPermissionsJson = await userPermissionsRes.json();
      const teamMembersJson = await teamMembersRes.json();

      if (permissionsJson.success && permissionsJson.permissions) {
        setAllPermissions(permissionsJson.permissions);
      }

      if (userPermissionsJson.success && userPermissionsJson.permissions) {
        setUserPermissions(userPermissionsJson.permissions);
      }

      if (teamMembersJson.success && teamMembersJson.members) {
        const member = teamMembersJson.members.find((m) => m.userId === userId);
        if (member) {
          setUserEmail(member.user.email);
        }
      }

      if (globalPermissionsRes) {
        const globalPermissionsJson = await globalPermissionsRes.json();
        if (globalPermissionsJson.success && globalPermissionsJson.permissions) {
          setAllGlobalPermissions(globalPermissionsJson.permissions);
        }
      }

      if (userGlobalPermissionsRes) {
        const userGlobalPermissionsJson = await userGlobalPermissionsRes.json();
        if (userGlobalPermissionsJson.success && userGlobalPermissionsJson.permissions) {
          setUserGlobalPermissions(userGlobalPermissionsJson.permissions);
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

  const hasPermission = (permissionId: string): boolean => {
    return userPermissions.some((p) => p.permissionId === permissionId);
  };

  const hasGlobalPermission = (permissionId: string): boolean => {
    return userGlobalPermissions.some((p) => p.permissionId === permissionId);
  };

  const handlePermissionsChange = async (permissionIds: string[]) => {
    if (!activeTeam?.id || !userId) {
      return;
    }

    const current = userPermissions.map((permission) => permission.permissionId);
    const granted = permissionIds.filter((id) => !current.includes(id));
    const revoked = current.filter((id) => !permissionIds.includes(id));
    setPendingPermissions(new Set([...granted, ...revoked]));

    const grant = async (permissionId: string) => {
      const res = await permissionsClient["auth"]["teams"][":teamId"]["members"][":userId"]["permissions"].$post({
        param: { teamId: activeTeam.id, userId },
        json: { permissionId },
      });
      const json = await res.json();
      if (!json.success) {
        throw new Error(stringifyActionFailure(json.errors));
      }

      if (json.permission) {
        const permission = json.permission;
        setUserPermissions((prev) => [...prev, permission]);
      }
    };
    const revoke = async (permissionId: string) => {
      const res = await permissionsClient["auth"]["teams"][":teamId"]["members"][":userId"]["permissions"][":permissionId"].$delete({
        param: { teamId: activeTeam.id, userId, permissionId },
      });
      const json = await res.json();
      if (!json.success) {
        throw new Error(stringifyActionFailure(json.errors));
      }

      setUserPermissions((prev) => prev.filter((p) => p.permissionId !== permissionId));
    };

    try {
      await Promise.all([...granted.map(grant), ...revoked.map(revoke)]);
      toast.success(t`Permissions updated`);
    } catch (error) {
      console.error("Error updating permissions:", error);
      toast.error(error instanceof Error ? t(error.message) : t`Failed to update permission`);
    } finally {
      setPendingPermissions(new Set());
    }
  };

  const handleGlobalPermissionToggle = async (permissionId: string, currentlyHas: boolean) => {
    if (!userId) return;

    setPendingPermissions((prev) => new Set([...prev, permissionId]));

    try {
      if (currentlyHas) {
        const res = await permissionsClient["auth"]["users"][":userId"]["permissions"]["global"][":permissionId"].$delete({
          param: { userId, permissionId },
        });
        const json = await res.json();

        if (!json.success) {
          throw new Error(stringifyActionFailure(json.errors));
        }

        setUserGlobalPermissions((prev) => prev.filter((p) => p.permissionId !== permissionId));
        toast.success(t`Permission revoked`);
      } else {
        const res = await permissionsClient["auth"]["users"][":userId"]["permissions"]["global"].$post({
          param: { userId },
          json: { permissionId },
        });
        const json = await res.json();

        if (!json.success) {
          throw new Error(stringifyActionFailure(json.errors));
        }

        if (json.permission) {
          setUserGlobalPermissions((prev) => [...prev, json.permission]);
        }
        toast.success(t`Permission granted`);
      }
    } catch (error) {
      console.error("Error toggling global permission:", error);
      toast.error(error instanceof Error ? t(error.message) : t`Failed to update permission`);
    } finally {
      setPendingPermissions((prev) => {
        const newSet = new Set(prev);
        newSet.delete(permissionId);
        return newSet;
      });
    }
  };

  const breadcrumbs = [
    { label: t`Settings` },
    { label: t`Team`, href: "/team" },
    { label: t`Member permissions` },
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
    <PageTemplate
      breadcrumbs={breadcrumbs}
      title={userEmail ? t`Permissions for ${userEmail}` : t`Member permissions`}
      description={t`What this member may do. Each change is saved right away.`}
    >
      <div className="flex flex-col gap-4">
        <Section
          title={t`Team permissions`}
          description={t`Select which permissions this team member should have within ${activeTeam?.name ?? t`this team`}.`}
        >
          <div className="flex flex-col gap-4">
            {hasPermission("core.team.manage") ? (
              <Alert>
                <Info />

                <AlertDescription>{t`This member manages the team, so they can give themselves any of these permissions.`}</AlertDescription>
              </Alert>
            ) : null}

            <PermissionChecklist
              // A change made while another saves would start from permissions about to change
              disabled={pendingPermissions.size > 0}
              idPrefix="member"
              onChange={handlePermissionsChange}
              pendingIds={[...pendingPermissions]}
              permissions={allPermissions}
              selectedIds={userPermissions.map((permission) => permission.permissionId)}
            />
          </div>
        </Section>

        {isAdmin && (
          <Section
            title={t`Global permissions`}
            description={t`These permissions apply to this user across all teams. Only administrators can manage them.`}
          >
            {allGlobalPermissions.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t`No global permissions are available to manage.`}</p>
            ) : (
              <PermissionList
                permissions={allGlobalPermissions}
                idPrefix="global"
                isGranted={hasGlobalPermission}
                pending={pendingPermissions}
                onToggle={handleGlobalPermissionToggle}
              />
            )}
          </Section>
        )}
      </div>
    </PageTemplate>
  );
}

/** Permissions as checkboxes, each saved as soon as it is changed. */
function PermissionList({
  permissions,
  idPrefix,
  isGranted,
  pending,
  onToggle,
}: {
  permissions: PermissionWithGrantable[];
  idPrefix: string;
  isGranted: (permissionId: string) => boolean;
  pending: Set<string>;
  onToggle: (permissionId: string, currentlyHas: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <ul className="flex flex-col divide-y">
      {permissions.map((permission) => {
        const has = isGranted(permission.id);
        const isPending = pending.has(permission.id);
        const id = `${idPrefix}-${permission.id}`;
        return (
          <li key={permission.id} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
            <div className="flex size-4 shrink-0 items-center justify-center pt-0.5">
              {isPending ? (
                <Spinner className="size-4 text-muted-foreground" aria-label={t`Saving`} />
              ) : (
                <Checkbox id={id} checked={has} onCheckedChange={() => onToggle(permission.id, has)} />
              )}
            </div>
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <Label htmlFor={id} className="cursor-pointer text-sm font-medium">
                {t(permission.name)}
              </Label>
              {permission.description && (
                <p className="text-sm text-muted-foreground">{t(permission.description)}</p>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
