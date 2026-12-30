import { RequirePermission } from "@core/components/no-access";
import { PageTemplate } from "@core/components/page-template";
import { useEffect, useCallback, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { DataTable } from "@core/components/data-table";
import {
  type ColumnDef,
  type FilterFn,
  getCoreRowModel,
  getFilteredRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  useReactTable,
} from "@tanstack/react-table";
import { Button, ButtonLink } from "@core/components/ui/button";
import { toast } from "@core/components/ui/sonner";
import { stringifyActionFailure } from "@recommand/lib/utils";
import type { ApiKeyWithPermissions } from "@core/data/api-keys";
import { useActiveTeam, useHasPermission, useUser } from "@core/hooks/user";
import { Loader2, AlertCircle } from "lucide-react";
import {
  apiKeysClient,
  type KeyPermission,
  CopyButton,
  EMPTY_API_KEYS_UI_CONFIG,
  heldKeyPermissionIds,
  isExpired,
  resourceScopeTypeIds,
  savedResourceScopeChoice,
  TeamLabel,
  TryItBlock,
  useApiKeys,
  useAvailableKeyPermissions,
  useCreationPermission,
  useResourceScopeTypes,
} from "@core/components/api-keys/api-key-shared";
import { useResourceScopeChoiceSummary, type ResourceScopeTypeOption } from "@core/components/permissions/resource-scope-choice";
import {
  MANAGE_TEAM_PERMISSION,
  PermissionOverview,
  usePermissionSummary,
} from "@core/components/permissions/permission-groups";
import { ColumnHeader } from "@core/components/data-table/column-header";
import { Alert, AlertDescription, AlertTitle } from "@core/components/ui/alert";
import { StatusLabel } from "@core/components/ui/status-pixel";
import { ConfirmDialog } from "@core/components/confirm-dialog";
import { DateTime } from "@core/components/date-time";
import { EntityPanel, useEntityPanel } from "@core/components/entity-panel";
import { SidePanel } from "@core/components/side-panel";
import { DetailItem, DetailList, DetailSection } from "@core/components/detail-list";
import { FilterTabs } from "@core/components/filter-tabs";
import { InfoStrip } from "@core/components/info-strip";
import { CopyIdCell } from "@core/components/data-table/copy-id-cell";
import { DataTableToolbar } from "@core/components/data-table/toolbar";
import { DataTablePagination } from "@core/components/data-table/pagination";
import { useTranslation } from "@core/hooks/use-translation";
import { useDataTableState } from "@core/hooks/use-data-table-state";
import { useDateFormat } from "@core/hooks/use-date-format";
import { cn } from "@core/lib/utils";
import { useUIConfig } from "@core/lib/ui-config-store";
import { API_KEYS_UI_CONFIG, type ApiKeysUIConfig } from "@core/lib/api-keys-ui-config";
import type { Team } from "@core/data/teams";

const VIEWS = ["active", "expired"] as const;
type View = (typeof VIEWS)[number];

const matchesNameOrId: FilterFn<ApiKeyWithPermissions> = (row, _columnId, value) => {
  const query = String(value ?? "").trim().toLowerCase();
  if (!query) return true;
  return (
    row.original.name.toLowerCase().includes(query) ||
    row.original.id.toLowerCase().includes(query)
  );
};

export default function Page() {
  return (
    <RequirePermission permission="core.api_keys.read">
      <ApiKeysPage />
    </RequirePermission>
  );
}

function ApiKeysPage() {
  const [globalFilter, setGlobalFilter] = useState("");
  const { paginationState, onPaginationChange, sortingState, onSortingChange } = useDataTableState({
    tableId: "core-api-keys",
    defaultSorting: [{ id: "createdAt", desc: true }],
  });
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const activeTeam = useActiveTeam();
  const user = useUser();
  const uiConfig = useUIConfig<ApiKeysUIConfig>(API_KEYS_UI_CONFIG, EMPTY_API_KEYS_UI_CONFIG);
  const { t } = useTranslation();
  const { apiKeys, isLoading, refetch: fetchApiKeys } = useApiKeys(activeTeam?.id);
  const canEditKeys = useHasPermission("core.api_keys.write");
  const canRevokeKeys = useHasPermission("core.api_keys.delete");
  // What there is to put on a key is only told to who can do so
  const available = useAvailableKeyPermissions(canEditKeys ? activeTeam?.id : undefined);
  const creationPermission = useCreationPermission(activeTeam?.id);
  const summarizePermissions = usePermissionSummary();
  const { resourceScopeTypes } = useResourceScopeTypes(canEditKeys ? activeTeam?.id : undefined);
  const summarizeChoice = useResourceScopeChoiceSummary();
  const panel = useEntityPanel({ param: "key", fullPageHref: (id) => `/api-keys/${id}` });

  // Links such as the onboarding's ask for the form to create a key, which has its own page
  useEffect(() => {
    if (searchParams.has("create")) navigate("/api-keys/new", { replace: true });
  }, [searchParams, navigate]);

  const view: View = VIEWS.includes(searchParams.get("view") as View) ? (searchParams.get("view") as View) : "active";
  const openKeyId = panel.openId;
  const setSearchParam = useCallback(
    (key: string, value: string | null) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (value === null) next.delete(key);
          else next.set(key, value);
          return next;
        },
        { replace: true }
      );
    },
    [setSearchParams]
  );

  // Throws when the key is not revoked, so the confirmation shows why.
  const handleRevoke = async (apiKeyId: string) => {
    if (!activeTeam?.id) return;
    const response = await apiKeysClient[":teamId"]["api-keys"][":apiKeyId"]
      .$delete({ param: { teamId: activeTeam.id, apiKeyId } })
      .catch((error) => {
        console.error("Error revoking API key:", error);
        throw new Error(t`Failed to revoke API key`);
      });
    const json = await response.json();
    if (!json.success) throw new Error(stringifyActionFailure(json.errors));
    toast.success(t`API key revoked`);
    if (openKeyId === apiKeyId) panel.close({ force: true });
    fetchApiKeys();
  };

  const now = new Date();
  const counts = {
    active: apiKeys.filter((key) => !isExpired(key, now)).length,
    expired: apiKeys.filter((key) => isExpired(key, now)).length,
  };
  const visibleKeys = useMemo(
    () => apiKeys.filter((key) => (view === "expired" ? isExpired(key) : !isExpired(key))),
    [apiKeys, view]
  );
  const openKey = apiKeys.find((key) => key.id === openKeyId) ?? null;

  const columns: ColumnDef<ApiKeyWithPermissions>[] = [
    {
      accessorKey: "name",
      meta: { label: t`Key` },
      header: ({ column }) => <ColumnHeader column={column} title={t`Key`} />,
      cell: ({ row }) => (
        <div className="flex min-w-0 flex-col gap-0.5">
          <Link
            to={`/api-keys/${row.original.id}`}
            className="truncate rounded-sm text-sm font-medium outline-none hover:underline hover:underline-offset-4 focus-visible:ring-2 focus-visible:ring-ring"
          >
            {row.original.name || t`N/A`}
          </Link>
          <CopyIdCell
            value={row.original.id}
            label={t`Copy key ID`}
            message={t`Key ID copied to clipboard`}
            className="self-start text-xs text-muted-foreground"
          />
        </div>
      ),
    },
    {
      // Not shown; the list is sorted newest first on it.
      accessorKey: "createdAt",
      sortingFn: "datetime",
      enableHiding: false,
    },
    {
      accessorKey: "type",
      meta: { label: t`Type` },
      header: t`Type`,
      enableSorting: false,
      cell: ({ row }) => (
        <span className="text-sm whitespace-nowrap">
          {row.original.type === "jwt" ? t`JWT token` : t`Basic auth`}
        </span>
      ),
    },
    {
      id: "team",
      header: t`Team`,
      enableSorting: false,
      cell: () => (activeTeam ? <TeamLabel team={activeTeam} config={uiConfig} /> : null),
    },
    {
      id: "permissions",
      // Without the names of the permissions, the column has nothing to show
      enableHiding: false,
      header: t`Permissions`,
      enableSorting: false,
      cell: ({ row }) => {
        // Until the permissions there are to hold have loaded, every key would read as holding none of them
        if (available.permissions.length === 0) {
          return <span className="text-muted-foreground">—</span>;
        }
        const heldIds = heldKeyPermissionIds(row.original, available.permissions);

        return (
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="truncate text-sm">{summarizePermissions(available.permissions, heldIds)}</span>

            <span className="text-xs text-muted-foreground">
              {t`${heldIds.filter((id) => id !== MANAGE_TEAM_PERMISSION).length} of ${available.permissions.filter((permission) => permission.id !== MANAGE_TEAM_PERMISSION).length}`}
              {heldIds.includes(MANAGE_TEAM_PERMISSION) ? (
                <span className="text-warning-foreground"> · {t`manages the team`}</span>
              ) : null}
              {/* Only said of a key that doesn't reach all of them, which is the exception */}
              {resourceScopeTypes.map((type) => {
                const choice = savedResourceScopeChoice(row.original, type.id);

                return choice.access === "all" ? null : (
                  <span key={type.id}>
                    {" · "}
                    {t(type.name)}: {summarizeChoice(choice, type)}
                  </span>
                );
              })}
            </span>
          </div>
        );
      },
    },
    {
      id: "lastUsedAt",
      // Undefined rather than null, so keys never used sort last
      accessorFn: (key) => key.lastUsedAt ?? undefined,
      meta: { label: t`Last used` },
      header: ({ column }) => <ColumnHeader column={column} title={t`Last used`} />,
      cell: ({ row }) =>
        row.original.lastUsedAt ? (
          <DateTime value={row.original.lastUsedAt} format="eventTime" className="text-sm whitespace-nowrap" />
        ) : (
          <span className="text-sm text-muted-foreground">{t`never`}</span>
        ),
      sortingFn: "datetime",
      sortUndefined: "last",
    },
    {
      accessorKey: "expiresAt",
      meta: { label: t`Expires` },
      header: ({ column }) => (
        <div className="flex justify-end">
          <ColumnHeader column={column} title={t`Expires`} />
        </div>
      ),
      cell: ({ row }) => {
        const expiresAt = row.original.expiresAt;
        if (!expiresAt) return <div className="text-right text-sm text-muted-foreground">{t`never`}</div>;
        return (
          <DateTime
            value={expiresAt}
            format="date"
            className={cn("block text-right text-sm", isExpired(row.original) && "text-warning-foreground")}
          />
        );
      },
      sortingFn: "datetime",
    },
  ];

  const table = useReactTable({
    data: visibleKeys,
    columns,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    globalFilterFn: matchesNameOrId,
    // The page index does not reset by itself (`autoResetPageIndex` is off, as
    // the page lives in the URL), so a search starts again on the first page.
    onGlobalFilterChange: (updater) => {
      setGlobalFilter(updater);
      onPaginationChange({ pageIndex: 0, pageSize: paginationState.pageSize });
    },
    onSortingChange: onSortingChange,
    onPaginationChange: onPaginationChange,
    autoResetPageIndex: false,
    state: {
      columnVisibility: { createdAt: false, permissions: canEditKeys },
      sorting: sortingState,
      pagination: paginationState,
      globalFilter,
    },
  });

  const panelContent = openKey && (
    <ApiKeyPanel
      apiKey={openKey}
      team={activeTeam ?? undefined}
      config={uiConfig}
      createdBy={user?.email}
      onClose={() => panel.close()}
      onRevoke={canRevokeKeys ? () => handleRevoke(openKey.id) : undefined}
      canEdit={canEditKeys}
      availablePermissions={available.permissions}
      resourceScopeTypes={resourceScopeTypes}
    />
  );

  return (
    <PageTemplate
      breadcrumbs={[{ label: t`Developer` }, { label: t`API keys` }]}
      description={t`Basic auth with key ID and secret · each key holds only the permissions it is given`}
      controls={
        canEditKeys ? (
          <Button
            onClick={() => navigate("/api-keys/new")}
            disabled={!activeTeam?.id || creationPermission.status !== "permitted"}
          >
            {t`Create key`}
          </Button>
        ) : undefined
      }
      aside={<EntityPanel panel={panel}>{panelContent}</EntityPanel>}
    >
      {!canEditKeys ? null : creationPermission.status === "restricted" && creationPermission.reason === "client_assertion_enabled" ? (
        <Alert variant="default" className="max-w-2xl">
          <AlertCircle />
          <AlertTitle>{t`API key creation not available`}</AlertTitle>
          <AlertDescription>
            {t`API key creation in the dashboard is disabled because JWT-based token flow with assertion is enabled for this team. Keys can only be created via the API using a signed JWT assertion. Contact support if you have any questions.`}
          </AlertDescription>
        </Alert>
      ) : creationPermission.status === "restricted" && creationPermission.reason === "team_not_found" ? (
        <Alert variant="destructive" className="max-w-2xl">
          <AlertCircle />
          <AlertTitle>{t`API key creation not available`}</AlertTitle>
          <AlertDescription>
            {t`The selected team could not be found. Try switching teams or contact support if the problem persists.`}
          </AlertDescription>
        </Alert>
      ) : creationPermission.status === "check_failed" ? (
        <Alert variant="destructive" className="max-w-2xl">
          <AlertCircle />
          <AlertTitle>{t`Could not verify API key creation`}</AlertTitle>
          <AlertDescription>
            {t`We could not determine whether API key creation is available for this team. Please refresh the page or contact support if the problem persists.`}
          </AlertDescription>
        </Alert>
      ) : null}
      {isLoading ? (
        <div className="flex items-center justify-center py-8">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : (
        <>
          <DataTableToolbar
            table={table}
            enableGlobalSearch
            searchPlaceholder={t`Key name or ID`}
            filterColumns={[
              {
                id: "view",
                title: t`Status`,
                component: (
                  <FilterTabs
                    value={view}
                    onValueChange={(value) => {
                      setSearchParam("view", value === "active" ? null : value);
                      onPaginationChange({ pageIndex: 0, pageSize: paginationState.pageSize });
                    }}
                    options={[
                      { value: "active", label: t`Active`, count: counts.active },
                      { value: "expired", label: t`Expired`, count: counts.expired },
                    ]}
                  />
                ),
              },
            ]}
          />
          <DataTable
            columns={columns}
            table={table}
            arrangement="edge"
            rowProps={(row) => panel.rowProps(row.original.id)}
            keyboardNavigation
          />
          <DataTablePagination table={table} variant="compact" />
        </>
      )}
      <InfoStrip
        className="mt-4"
        title={t`Good practice`}
        items={uiConfig.goodPractice ?? [
          {
            title: t`One key per system`,
            description: t`Revoke one integration without touching the others.`,
          },
          {
            title: t`Keep secrets out of code`,
            description: t`Store the secret in a secret manager or an environment variable, never in source control.`,
          },
          {
            title: t`Rotate keys`,
            description: t`Create a new key, move the integration over, then revoke the old one.`,
          },
        ]}
      />
    </PageTemplate>
  );
}

/** The detail of a key in the list: what it is, how to try it, and what it can do, with a link to change it. */
function ApiKeyPanel({
  apiKey,
  team,
  config,
  createdBy,
  onClose,
  onRevoke,
  canEdit,
  availablePermissions,
  resourceScopeTypes,
}: {
  apiKey: ApiKeyWithPermissions;
  team?: Team;
  config: ApiKeysUIConfig;
  createdBy?: string;
  onClose: () => void;
  /** Left out for who can't revoke it. */
  onRevoke?: () => Promise<void>;
  /** Whether the user can change what the key can do. */
  canEdit: boolean;
  availablePermissions: KeyPermission[];
  resourceScopeTypes: ResourceScopeTypeOption[];
}) {
  const { t } = useTranslation();
  const { format } = useDateFormat();
  const summarizeChoice = useResourceScopeChoiceSummary();
  const limitableTypeIds = resourceScopeTypeIds(availablePermissions);
  const expired = isExpired(apiKey);
  const created = format(apiKey.createdAt, "date");
  const when = createdBy ? t`${created} by ${createdBy}` : created;
  const editLink = `/api-keys/${apiKey.id}`;

  return (
    <SidePanel
      eyebrow={
        expired ? (
          <StatusLabel shape="outline" tone="attention">{t`Expired`}</StatusLabel>
        ) : (
          <StatusLabel>{t`Active`}</StatusLabel>
        )
      }
      title={apiKey.name}
      subtitle={
        <span className="inline-flex flex-wrap items-center gap-x-1">
          {team && (
            <>
              {config.team ? config.team(team) : team.name}
              <span>·</span>
            </>
          )}
          <span>{when}</span>
        </span>
      }
      onClose={onClose}
      footer={
        <ButtonLink render={<Link to={editLink} />} size="sm">
          {canEdit ? t`Edit key` : t`Open key`}
        </ButtonLink>
      }
      footerEnd={
        onRevoke && (
          <ConfirmDialog
            title={t`Revoke API key`}
            description={t`Requests with "${apiKey.name}" stop working immediately. This cannot be undone.`}
            confirmButtonText={t`Revoke`}
            onConfirm={onRevoke}
            trigger={
              <Button variant="destructive" size="sm">
                {t`Revoke`}
              </Button>
            }
          />
        )
      }
    >
      <DetailSection title={t`Details`}>
        <DetailList>
          <DetailItem label={t`Key ID`} mono>
            <span className="inline-flex items-center gap-1">
              {apiKey.id}
              <CopyButton value={apiKey.id} message={t`Key ID copied to clipboard`} />
            </span>
          </DetailItem>
          <DetailItem label={t`Type`}>
            {apiKey.type === "jwt" ? t`JWT token` : t`Basic auth`}
          </DetailItem>
          <DetailItem label={t`Created`}>{created}</DetailItem>
          <DetailItem label={t`Expires`}>
            {apiKey.expiresAt ? format(apiKey.expiresAt, "dateTime") : t`never`}
          </DetailItem>
          <DetailItem label={t`Last used`}>
            <span className="inline-flex flex-wrap items-center gap-x-2">
              {apiKey.lastUsedAt ? format(apiKey.lastUsedAt, "dateTime") : t`never`}
              {config.activityHref && (
                <Link className="text-xs font-medium text-primary hover:underline" to={config.activityHref(apiKey.id)}>
                  {t`View activity`}
                </Link>
              )}
            </span>
          </DetailItem>
          {resourceScopeTypes
            .filter((type) => limitableTypeIds.includes(type.id))
            .map((type) => (
              <DetailItem key={type.id} label={t(type.name)}>
                {summarizeChoice(savedResourceScopeChoice(apiKey, type.id), type)}
              </DetailItem>
            ))}
        </DetailList>
      </DetailSection>
      <DetailSection title={t`Try it`}>
        <TryItBlock type={apiKey.type} config={config} />
      </DetailSection>
      {canEdit && (
        <DetailSection
          title={t`API key permissions`}
          action={
            <Link className="text-xs font-medium text-primary hover:underline" to={editLink}>
              {t`Edit`}
            </Link>
          }
        >
          {availablePermissions.length > 0 ? (
            <PermissionOverview
              permissions={availablePermissions}
              selectedIds={heldKeyPermissionIds(apiKey, availablePermissions)}
            />
          ) : (
            <p className="text-sm text-muted-foreground">—</p>
          )}
        </DetailSection>
      )}
    </SidePanel>
  );
}
