import type { OAuthConnectedApps } from "@core/api/oauth/connected-apps";
import { ConfirmDialog } from "@core/components/confirm-dialog";
import { Button } from "@core/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@core/components/ui/card";
import { toast } from "@core/components/ui/sonner";
import { useDateFormat } from "@core/hooks/use-date-format";
import { useTranslation } from "@core/hooks/use-translation";
import { groupPermissions, splitFolded } from "@core/lib/permission-groups";
import { cn } from "@core/lib/utils";
import { appIdentity } from "@recommand/lib/app-identity-client";
import { rc } from "@recommand/lib/client";
import { stringifyActionFailure } from "@recommand/lib/utils";
import { ChevronRight } from "lucide-react";
import type { FunctionComponent } from "react";
import { Fragment, useEffect, useState } from "react";

const client = rc<OAuthConnectedApps>("core");

type ConnectedPermission = { delegation: "all" | "opt_in"; id: string; name: string; resource: string | null };

// A kind of resource the app's permissions are limited to in a team, with the ones they reach
type LimitedResourceScopeType = { id: string; name: string; resources: { id: string; name: string }[] };

type ConnectedApp = {
  client: { firstParty: boolean; host: string | null; id: string; name: string | null; uri: string | null };
  connectedAt: string;
  globalPermissions: ConnectedPermission[];
  lastUsedAt: string | null;
  teams: { id: string; name: string; permissions: ConnectedPermission[]; resourceScopeTypes: LimitedResourceScopeType[] }[];
};

const FOLD_AFTER = 3;

/**
 * What an app holds in one team: a count, and per resource the permissions when opened. Where the user
 * limited the app to some of the team's resources, those are named first.
 */
const TeamAccess: FunctionComponent<{
  permissions: ConnectedPermission[];
  resourceScopeTypes: LimitedResourceScopeType[];
  teamName: string;
}> = ({ permissions, resourceScopeTypes, teamName }) => {
  const { language, t } = useTranslation();
  const [isOpen, setIsOpen] = useState(false);
  const [showAll, setShowAll] = useState(false);

  const resourceName = (resource: string) => (resource ? t(resource) : t`Other`);
  const groups = groupPermissions(permissions, resourceName, language);
  const { folded, visible } = showAll ? { folded: [], visible: groups } : splitFolded(groups, FOLD_AFTER);

  return (
    <div className="flex flex-col overflow-hidden rounded-md border border-border">
      <button
        aria-expanded={isOpen}
        className={cn(
          "flex items-center gap-3 px-3.5 py-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring",
          isOpen && "border-b border-border bg-muted"
        )}
        onClick={() => setIsOpen(!isOpen)}
        type="button"
      >
        <span className="min-w-0 grow text-[13px] font-semibold break-words text-foreground">{teamName}</span>

        <span className="shrink-0 text-[13px] text-foreground/80">
          {permissions.length === 1 ? t`1 permission` : t`${permissions.length} permissions`}
          {resourceScopeTypes.map((type) => (
            <span key={type.id}>
              {" · "}
              {t(type.name)}: {type.resources.length}
            </span>
          ))}
        </span>

        <ChevronRight className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", isOpen && "rotate-90")} />
      </button>

      {isOpen ? (
        <dl className="flex flex-col px-3.5 pt-1 pb-1.5">
          {resourceScopeTypes.map((type) => (
            <div className="flex flex-col gap-1 border-b border-border py-2 sm:flex-row sm:gap-3" key={type.id}>
              <dt className="shrink-0 text-[13px] font-medium text-foreground sm:w-[150px]">{t(type.name)}</dt>

              <dd className="grow basis-0 text-[13px] text-foreground/80">
                {type.resources.length > 0 ? t`Only ${type.resources.map((resource) => resource.name).join(", ")}` : t`none`}
              </dd>
            </div>
          ))}

          {visible.map((group, index) => (
            <div
              className={cn(
                "flex flex-col gap-1 py-2 sm:flex-row sm:gap-3",
                (index < visible.length - 1 || folded.length > 0) && "border-b border-border"
              )}
              key={group.resource}
            >
              <dt className="shrink-0 text-[13px] font-medium text-foreground sm:w-[150px]">{resourceName(group.resource)}</dt>

              <dd className="grow basis-0 text-[13px] text-foreground/80">
                {group.permissions.map((permission, permissionIndex) => (
                  <Fragment key={permission.id}>
                    {permissionIndex > 0 ? ", " : null}

                    <span className={cn(permission.delegation === "opt_in" && "font-medium text-warning-foreground")}>{t(permission.name)}</span>
                  </Fragment>
                ))}
              </dd>
            </div>
          ))}

          {folded.length > 0 ? (
            <button
              className="flex flex-col gap-1 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring sm:flex-row sm:gap-3"
              onClick={() => setShowAll(true)}
              type="button"
            >
              <span className="shrink-0 text-[13px] font-semibold text-primary sm:w-[150px]">{t`${folded.length} more groups`}</span>

              <span className="grow basis-0 text-[13px] text-muted-foreground">
                {folded.map((group) => resourceName(group.resource)).join(", ")}
              </span>
            </button>
          ) : null}
        </dl>
      ) : null}
    </div>
  );
};

export const ConnectedAppsCard: FunctionComponent = () => {
  const { formatDateTime } = useDateFormat();
  const [apps, setApps] = useState<ConnectedApp[]>([]);
  const { t } = useTranslation();

  const fetchApps = async () => {
    try {
      const response = await client.oauth["connected-apps"].$get();
      // An error answer has no list of apps
      if (!response.ok) {
        toast.error(t`Failed to load connected apps`);

        return;
      }

      setApps((await response.json()).apps);
    } catch {
      toast.error(t`Failed to load connected apps`);
    }
  };

  useEffect(() => {
    fetchApps();
  }, []);

  const disconnect = async (clientId: string) => {
    try {
      const response = await client.oauth["connected-apps"].$delete({ query: { clientId } });
      const data = await response.json();
      if (data.success) {
        toast.success(t`App disconnected`);
      } else {
        toast.error(stringifyActionFailure(data.errors));
      }
    } catch {
      toast.error(t`Failed to disconnect the app`);
    }
    await fetchApps();
  };

  const appName = (app: ConnectedApp) => app.client.name ?? app.client.host ?? t`An app`;

  return (
    <Card className="md:col-span-2">
      <CardHeader>
        <CardTitle>{t`Connected apps`}</CardTitle>

        <CardDescription>{t`Apps you allowed to access your teams. Disconnect any app you no longer use.`}</CardDescription>
      </CardHeader>

      <CardContent className="flex flex-col">
        {apps.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t`No connected apps`}</p>
        ) : (
          <>
            <ul className="flex flex-col">
              {apps.map((app) => (
                <li className="flex flex-col gap-3 border-t border-border py-4" key={app.client.id}>
                  <div className="flex items-center gap-3">
                    <span
                      aria-hidden
                      className="flex size-8 shrink-0 items-center justify-center rounded-md bg-primary text-[15px] font-semibold text-primary-foreground"
                    >
                      {appName(app).charAt(0).toUpperCase()}
                    </span>

                    <div className="flex min-w-0 grow basis-0 flex-col gap-0.5">
                      <span className="truncate text-sm font-semibold text-foreground">{appName(app)}</span>

                      <span className="text-xs text-muted-foreground">
                        {app.client.firstParty ? (
                          appIdentity.name
                        ) : app.client.host ? (
                          <span className="font-mono break-all text-foreground/80">{app.client.host}</span>
                        ) : (
                          t`Registered itself`
                        )}
                        {" · "}
                        {app.lastUsedAt ? t`Last used ${formatDateTime(app.lastUsedAt)}` : t`Not used yet`}
                        {" · "}
                        {t`Connected ${formatDateTime(app.connectedAt)}`}
                      </span>
                    </div>

                    <ConfirmDialog
                      confirmButtonText={t`Disconnect`}
                      description={
                        app.teams.length > 0
                          ? t`${appName(app)} will lose access to your teams right away.`
                          : t`${appName(app)} will lose access right away.`
                      }
                      onConfirm={() => disconnect(app.client.id)}
                      title={t`Disconnect ${appName(app)}`}
                      trigger={
                        <Button size="sm" variant="destructive">
                          {t`Disconnect`}
                        </Button>
                      }
                      variant="destructive"
                    />
                  </div>

                  <div className="flex flex-col gap-2 sm:pl-11">
                    {app.globalPermissions.length > 0 ? (
                      <TeamAccess permissions={app.globalPermissions} resourceScopeTypes={[]} teamName={t`Global permissions`} />
                    ) : null}
                    {app.teams.map((team) => (
                      <TeamAccess key={team.id} permissions={team.permissions} resourceScopeTypes={team.resourceScopeTypes} teamName={team.name} />
                    ))}
                  </div>
                </li>
              ))}
            </ul>

            <p className="border-t border-border pt-3.5 text-xs text-muted-foreground">
              {t`To change what an app can do, disconnect it and connect it again.`}
            </p>
          </>
        )}
      </CardContent>
    </Card>
  );
};
