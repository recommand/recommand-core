import { PageTemplate } from "@core/components/page-template";
import { SettingsTabs } from "@core/components/settings-tabs";
import { Button } from "@core/components/ui/button";
import { Input } from "@core/components/ui/input";
import { toast } from "@core/components/ui/sonner";
import { Spinner } from "@core/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@core/components/ui/table";
import { useTranslation } from "@core/hooks/use-translation";
import { useActiveTeam, useHasPermission } from "@core/hooks/user";
import { rc } from "@recommand/lib/client";
import type { Roles } from "api/roles";
import { ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router";

const client = rc<Roles>("core");

type Role = { description: string; id: string; memberIds: string[]; name: string; permissionIds: string[] };

/** The team's roles as a list that can be searched, with the way to each role and to a new one. */
export default function Page() {
  const { t } = useTranslation();
  const activeTeam = useActiveTeam();
  const navigate = useNavigate();
  const canManageTeam = useHasPermission("core.team.manage");
  const [roles, setRoles] = useState<Role[] | null>(null);
  const [search, setSearch] = useState("");
  const teamId = activeTeam?.id;

  useEffect(() => {
    setRoles(null);
    if (!teamId || !canManageTeam) return;
    let cancelled = false;
    (async () => {
      try {
        const response = await client["auth"]["teams"][":teamId"]["roles"].$get({ param: { teamId } });
        const json = await response.json();
        if (cancelled) return;
        if (json.success && "roles" in json) setRoles(json.roles);
        else toast.error(t`Failed to load the roles`);
      } catch {
        if (!cancelled) toast.error(t`Failed to load the roles`);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [teamId, canManageTeam, t]);

  const query = search.trim().toLowerCase();
  const visibleRoles = (roles ?? []).filter(
    (role) => query === "" || role.name.toLowerCase().includes(query) || role.description.toLowerCase().includes(query)
  );

  return (
    <PageTemplate
      breadcrumbs={[{ label: t`Settings` }, { label: t`Roles` }]}
      controls={
        canManageTeam ? (
          <Button nativeButton={false} render={<Link to="/team/roles/new" />}>
            {t`New role`}
          </Button>
        ) : undefined
      }
      description={activeTeam ? t`${activeTeam.name} · applies to everyone in this team` : undefined}
      title={t`Settings`}
    >
      <div className="flex flex-col gap-6">
        <SettingsTabs />

        {!canManageTeam ? (
          <p className="rounded-lg border bg-background p-5 text-sm text-muted-foreground">
            {t`Only team managers can see and change roles.`}
          </p>
        ) : (
          <section className="flex flex-col rounded-lg border bg-background">
            <div className="flex flex-wrap items-start justify-between gap-3 p-5 pb-4">
              <div className="flex flex-col gap-1">
                <h2 className="text-base font-title">{t`Roles`}</h2>
                <p className="text-sm text-muted-foreground">
                  {roles === null
                    ? t`A role is a set of permissions. A member can hold several.`
                    : roles.length === 1
                      ? t`1 role · a member can hold several`
                      : t`${roles.length} roles · a member can hold several`}
                </p>
              </div>
              <Input
                aria-label={t`Search roles`}
                className="w-56"
                onChange={(event) => setSearch(event.target.value)}
                placeholder={t`Search roles`}
                value={search}
              />
            </div>

            {roles === null ? (
              <div className="flex items-center justify-center py-8">
                <Spinner className="size-6 text-muted-foreground" />
              </div>
            ) : visibleRoles.length === 0 ? (
              <p className="border-t px-5 py-6 text-sm text-muted-foreground">
                {roles.length === 0
                  ? t`This team has no roles. Members hold their permissions individually.`
                  : t`No role matches your search.`}
              </p>
            ) : (
              <div className="[&_tr>*:first-child]:pl-5 [&_tr>*:last-child]:pr-5">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t`Role`}</TableHead>
                      <TableHead className="w-36">{t`Permissions`}</TableHead>
                      <TableHead className="w-36">{t`Members`}</TableHead>
                      <TableHead className="w-10" />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {visibleRoles.map((role) => (
                      <TableRow className="cursor-pointer" key={role.id} onClick={() => navigate(`/team/roles/${role.id}`)}>
                        <TableCell className="max-w-0">
                          <div className="flex min-w-0 flex-col gap-0.5">
                            <Link
                              className="truncate font-medium hover:underline"
                              onClick={(event) => event.stopPropagation()}
                              to={`/team/roles/${role.id}`}
                            >
                              {role.name}
                            </Link>
                            {role.description && <span className="truncate text-xs text-muted-foreground">{role.description}</span>}
                          </div>
                        </TableCell>
                        <TableCell className="tabular-nums">{role.permissionIds.length}</TableCell>
                        <TableCell className={role.memberIds.length === 0 ? "text-muted-foreground" : "tabular-nums"}>
                          {role.memberIds.length === 0 ? t`Nobody` : role.memberIds.length}
                        </TableCell>
                        <TableCell>
                          <ChevronRight aria-hidden className="size-4 text-muted-foreground" />
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}

            {roles !== null && roles.length > 0 && (
              <p className="border-t px-5 py-4 text-xs text-muted-foreground">
                {t`Every role can be changed. A role can only be deleted once nobody holds it.`}
              </p>
            )}
          </section>
        )}
      </div>
    </PageTemplate>
  );
}
