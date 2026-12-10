import { PageTemplate } from "@core/components/page-template";
import { rc } from "@recommand/lib/client";
import type { ApiKeys } from "api/api-keys";
import { useEffect, useState, useCallback, useMemo, useRef, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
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
import { Button } from "@core/components/ui/button";
import { Checkbox } from "@core/components/ui/checkbox";
import { Input } from "@core/components/ui/input";
import { Label } from "@core/components/ui/label";
import { toast } from "@core/components/ui/sonner";
import { stringifyActionFailure } from "@recommand/lib/utils";
import type { ApiKeyWithPermissions } from "@core/data/api-keys";
import { useActiveTeam, useUser } from "@core/hooks/user";
import { Loader2, Copy, AlertCircle, ChevronDown } from "lucide-react";
import type { KeyPermission } from "@core/components/api-keys/permission-checklist";
import { PermissionChecklist } from "@core/components/api-keys/permission-checklist";
import { ColumnHeader } from "@core/components/data-table/column-header";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@core/components/ui/select";
import { Alert, AlertDescription, AlertTitle } from "@core/components/ui/alert";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@core/components/ui/collapsible";
import { StatusLabel } from "@core/components/ui/status-pixel";
import { ConfirmDialog } from "@core/components/confirm-dialog";
import { DateTime } from "@core/components/date-time";
import { EntityPanel, useEntityPanel } from "@core/components/entity-panel";
import { FormDialog } from "@core/components/form-dialog";
import { FormField } from "@core/components/form-section";
import { SidePanel } from "@core/components/side-panel";
import { DetailItem, DetailList, DetailSection } from "@core/components/detail-list";
import { FilterTabs } from "@core/components/filter-tabs";
import { InfoStrip } from "@core/components/info-strip";
import { CodeBlock } from "@core/components/code-block";
import { DataTableToolbar } from "@core/components/data-table/toolbar";
import { DataTablePagination } from "@core/components/data-table/pagination";
import { useTranslation } from "@core/hooks/use-translation";
import { useDataTableState } from "@core/hooks/use-data-table-state";
import { useDateFormat } from "@core/hooks/use-date-format";
import { cn } from "@core/lib/utils";
import { MAX_API_KEY_EXPIRES_IN_SECONDS } from "@core/lib/api-key-expiry";
import { useUIConfig } from "@core/lib/ui-config-store";
import { API_KEYS_UI_CONFIG, type ApiKeysUIConfig } from "@core/lib/api-keys-ui-config";
import type { Team } from "@core/data/teams";

const client = rc<ApiKeys>("core");

type CreationPermissionState =
  | { status: "loading" }
  | { status: "permitted" }
  | { status: "restricted"; reason: "client_assertion_enabled" | "team_not_found" }
  | { status: "check_failed" };

type NewKey =
  | { id: string; type: "basic"; secret: string; expiresAt: Date | null }
  | { id: string; type: "jwt"; jwt: string; expiresAt: Date };

const EMPTY_UI_CONFIG: ApiKeysUIConfig = {};

type AvailablePermissionsStatus = "failed" | "loaded" | "loading";

const VIEWS = ["active", "expired"] as const;
type View = (typeof VIEWS)[number];

// A key is refused from the instant it expires
function isExpired(key: ApiKeyWithPermissions, now = new Date()) {
  return key.expiresAt !== null && key.expiresAt <= now;
}

/** Shortens a key ID for the list, such as `key_01J8Q1…4f2a`. */
function shortenId(id: string) {
  return id.length > 18 ? `${id.slice(0, 10)}…${id.slice(-4)}` : id;
}

const matchesNameOrId: FilterFn<ApiKeyWithPermissions> = (row, _columnId, value) => {
  const query = String(value ?? "").trim().toLowerCase();
  if (!query) return true;
  return (
    row.original.name.toLowerCase().includes(query) ||
    row.original.id.toLowerCase().includes(query)
  );
};

export default function Page() {
  const [apiKeys, setApiKeys] = useState<ApiKeyWithPermissions[]>([]);
  const [availablePermissions, setAvailablePermissions] = useState<KeyPermission[]>([]);
  // Until the list has loaded, the page can't tell what a key may get
  const [availablePermissionsStatus, setAvailablePermissionsStatus] = useState<AvailablePermissionsStatus>("loading");
  // The permissions a new key gets; every available one until the user changes it
  const [newKeyPermissionIds, setNewKeyPermissionIds] = useState<string[] | null>(null);
  const [pendingPermissionIds, setPendingPermissionIds] = useState<string[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [newKey, setNewKey] = useState<NewKey | null>(null);
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [globalFilter, setGlobalFilter] = useState("");
  const { paginationState, onPaginationChange, sortingState, onSortingChange } = useDataTableState({
    tableId: "core-api-keys",
    defaultSorting: [{ id: "createdAt", desc: true }],
  });
  const [creationPermission, setCreationPermission] = useState<CreationPermissionState>({ status: "loading" });
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTeam = useActiveTeam();
  const user = useUser();
  const uiConfig = useUIConfig<ApiKeysUIConfig>(API_KEYS_UI_CONFIG, EMPTY_UI_CONFIG);
  const { t } = useTranslation();
  // Leaving the panel of a new key loses its secret, so it asks first.
  const panel = useEntityPanel({
    param: "key",
    isDirty: newKey !== null && newKey.id === searchParams.get("key"),
    dirtyPrompt: {
      title: t`Close without the secret?`,
      description: t`The secret of this key is shown only once. Without it, the key cannot be used.`,
      confirmButtonText: t`Close`,
      cancelButtonText: t`Back to the secret`,
    },
  });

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

  const fetchApiKeys = useCallback(async () => {
    if (!activeTeam?.id) {
      setApiKeys([]);
      setIsLoading(false);
      return;
    }

    try {
      const response = await client[":teamId"]["api-keys"].$get({
        param: { teamId: activeTeam.id },
      });
      const json = await response.json();

      if (!json.success || !Array.isArray(json.apiKeys)) {
        console.error("Invalid API response format:", json);
        toast.error(t`Failed to load API keys`);
        setApiKeys([]);
      } else {
        setApiKeys(
          json.apiKeys.map((key) => ({
            ...key,
            permissionIds: key.permissionIds ?? [],
            createdAt: new Date(key.createdAt),
            updatedAt: new Date(key.updatedAt),
            expiresAt: key.expiresAt ? new Date(key.expiresAt) : null,
          }))
        );
      }
    } catch (error) {
      console.error("Error fetching API keys:", error);
      toast.error(t`Failed to load API keys`);
      setApiKeys([]);
    } finally {
      setIsLoading(false);
    }
  }, [activeTeam?.id]);

  const checkCreationPermission = useCallback(async () => {
    if (!activeTeam?.id) {
      setCreationPermission({ status: "check_failed" });
      return;
    }
    setCreationPermission({ status: "loading" });
    try {
      const response = await client[":teamId"]["api-keys"]["is-creation-permitted"].$get({
        param: { teamId: activeTeam.id },
      });
      const json = await response.json();
      if (!json.success) {
        setCreationPermission({ status: "check_failed" });
        return;
      }
      if (json.isPermitted) {
        setCreationPermission({ status: "permitted" });
        return;
      }
      if (json.reason === "client_assertion_enabled" || json.reason === "team_not_found") {
        setCreationPermission({ status: "restricted", reason: json.reason });
        return;
      }
      setCreationPermission({ status: "check_failed" });
    } catch (error) {
      console.error("Error checking API key creation permission:", error);
      setCreationPermission({ status: "check_failed" });
    }
  }, [activeTeam?.id]);

  const fetchAvailablePermissions = useCallback(async () => {
    setNewKeyPermissionIds(null);
    setAvailablePermissions([]);
    if (!activeTeam?.id) {
      setAvailablePermissionsStatus("failed");

      return;
    }

    setAvailablePermissionsStatus("loading");
    try {
      const response = await client[":teamId"]["api-keys"]["available-permissions"].$get({
        param: { teamId: activeTeam.id },
      });
      const json = await response.json();
      if (!json.success) {
        throw new Error(stringifyActionFailure(json.errors));
      }

      setAvailablePermissions(json.permissions);
      setAvailablePermissionsStatus("loaded");
    } catch (error) {
      console.error("Error fetching available permissions:", error);
      setAvailablePermissionsStatus("failed");
    }
  }, [activeTeam?.id]);

  useEffect(() => {
    fetchApiKeys();
    checkCreationPermission();
    fetchAvailablePermissions();
  }, [fetchApiKeys, checkCreationPermission, fetchAvailablePermissions]);

  const handleKeyPermissionsChange = async (key: ApiKeyWithPermissions, changedIds: string[]) => {
    if (!activeTeam?.id) {
      return;
    }

    // A permission the owner lost isn't shown, and the key can't keep it, so it's dropped
    const permissionIds = changedIds.filter((id) => availablePermissions.some((permission) => permission.id === id));
    // Only the permissions that change show as saving
    setPendingPermissionIds([
      ...permissionIds.filter((id) => !key.permissionIds.includes(id)),
      ...key.permissionIds.filter((id) => !permissionIds.includes(id)),
    ]);
    try {
      const response = await client[":teamId"]["api-keys"][":apiKeyId"]["permissions"].$put({
        json: { permissionIds },
        param: { apiKeyId: key.id, teamId: activeTeam.id },
      });
      const json = await response.json();
      if (!json.success) {
        throw new Error(stringifyActionFailure(json.errors));
      }

      const nextIds = json.apiKey.permissionIds ?? permissionIds;
      setApiKeys((prev) =>
        prev.map((item) =>
          item.id === key.id ? { ...item, permissionIds: nextIds } : item
        )
      );
      toast.success(t`Permissions updated`);
    } catch (error) {
      toast.error(error instanceof Error ? t(error.message) : t`Failed to update permission`);
    } finally {
      setPendingPermissionIds([]);
    }
  };

  // The secret is gone for good once its panel closes, also through the back button.
  const shownKeyId = useRef(openKeyId);
  useEffect(() => {
    if (shownKeyId.current !== openKeyId && shownKeyId.current === newKey?.id) setNewKey(null);
    shownKeyId.current = openKeyId;
  }, [openKeyId, newKey?.id]);

  // A link with ?create=1, such as the overview's checklist, opens the form for a new key
  // once the team may create one.
  useEffect(() => {
    if (searchParams.get("create") !== "1" || creationPermission.status === "loading") return;
    if (creationPermission.status === "permitted") setIsCreateOpen(true);
    setSearchParams((params) => {
      params.delete("create");
      return params;
    }, { replace: true });
  }, [searchParams, setSearchParams, creationPermission.status]);

  const handleCreated = (apiKey: ApiKeyWithPermissions, created: NewKey | null) => {
    setApiKeys((prev) => [...prev, apiKey]);
    setNewKeyPermissionIds(null);
    setNewKey(created);
    // A new key is active, so the list switches to the active keys to show it.
    panel.open(apiKey.id, { update: (params) => params.delete("view") });
    toast.success(t`API key created successfully`);
  };

  // Throws when the key is not revoked, so the confirmation shows why.
  const handleRevoke = async (apiKeyId: string) => {
    if (!activeTeam?.id) return;
    const response = await client[":teamId"]["api-keys"][":apiKeyId"]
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
      header: ({ column }) => <ColumnHeader column={column} title={t`Key`} />,
      cell: ({ row }) => (
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="truncate text-sm font-medium">{row.original.name || t`N/A`}</span>
          <span className="font-mono text-xs text-muted-foreground" title={row.original.id}>
            {shortenId(row.original.id)}
          </span>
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
      id: "team",
      header: t`Team`,
      enableSorting: false,
      cell: () => (activeTeam ? <TeamLabel team={activeTeam} config={uiConfig} /> : null),
    },
    {
      id: "permissions",
      header: t`Permissions`,
      enableSorting: false,
      cell: ({ row }) => (
        <ScopeTag>
          {row.original.permissionIds.filter((id) => availablePermissions.some((permission) => permission.id === id)).length}
          /{availablePermissions.length}
        </ScopeTag>
      ),
    },
    {
      accessorKey: "expiresAt",
      header: ({ column }) => (
        <div className="flex justify-end">
          <ColumnHeader column={column} title={t`Expires`} />
        </div>
      ),
      cell: ({ row }) => {
        const expiresAt = row.original.expiresAt;
        if (!expiresAt) return <div className="text-right text-xs text-muted-foreground">{t`never`}</div>;
        return (
          <DateTime
            value={expiresAt}
            format="date"
            className={cn("block text-right text-xs", isExpired(row.original) && "text-warning-foreground")}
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
    initialState: { columnVisibility: { createdAt: false } },
    state: {
      sorting: sortingState,
      pagination: paginationState,
      globalFilter,
    },
  });

  // The secret of a key is shown once, in the panel of the key just created.
  const shownNewKey = openKey && newKey?.id === openKey.id ? newKey : null;

  const panelContent = openKey && (
    <ApiKeyPanel
      apiKey={openKey}
      newKey={shownNewKey}
      team={activeTeam ?? undefined}
      config={uiConfig}
      createdBy={user?.email}
      onClose={() => panel.close()}
      onStored={() => setNewKey(null)}
      onRevoke={() => handleRevoke(openKey.id)}
      availablePermissions={availablePermissions}
      pendingPermissionIds={pendingPermissionIds}
      onPermissionsChange={(permissionIds) => handleKeyPermissionsChange(openKey, permissionIds)}
    />
  );

  return (
    <PageTemplate
      breadcrumbs={[{ label: t`Developer` }, { label: t`API keys` }]}
      description={t`Basic auth with key ID and secret · each key holds only the permissions it is given`}
      controls={
        <Button
          onClick={() => setIsCreateOpen(true)}
          disabled={!activeTeam?.id || creationPermission.status !== "permitted"}
        >
          {t`Create key`}
        </Button>
      }
      aside={
        <EntityPanel panel={panel} dismissible={!shownNewKey}>
          {panelContent}
        </EntityPanel>
      }
    >
      {creationPermission.status === "restricted" && creationPermission.reason === "client_assertion_enabled" ? (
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
      <CreateKeyDialog
        open={isCreateOpen}
        onOpenChange={setIsCreateOpen}
        teamId={activeTeam?.id}
        onCreated={handleCreated}
        availablePermissions={availablePermissions}
        availablePermissionsStatus={availablePermissionsStatus}
        onRetryAvailablePermissions={fetchAvailablePermissions}
        permissionIds={newKeyPermissionIds}
        onPermissionIdsChange={setNewKeyPermissionIds}
      />
    </PageTemplate>
  );
}

function CopyButton({ value, message, label }: { value: string; message: string; label?: string }) {
  const { t } = useTranslation();
  return (
    <Button
      variant="ghost"
      size={label ? "sm" : "icon-sm"}
      className="text-muted-foreground"
      onClick={() => {
        navigator.clipboard.writeText(value);
        toast.success(message);
      }}
      aria-label={label ?? t`Copy`}
      title={t`Copy`}
    >
      <Copy className="size-3.5" />
      {label}
    </Button>
  );
}

/** The team of a key, as the app describes it (such as its environment), or its name. */
function TeamLabel({ team, config }: { team: Team; config: ApiKeysUIConfig }) {
  return config.team ? <>{config.team(team)}</> : <span className="text-xs text-foreground/80">{team.name}</span>;
}

function ScopeTag({ children }: { children: ReactNode }) {
  return <span className="inline-flex rounded-sm bg-accent px-2 py-1 text-xs whitespace-nowrap">{children}</span>;
}

function CredentialField({
  label,
  value,
  message,
}: {
  label: ReactNode;
  value: string;
  message: string;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2 text-xs font-semibold tracking-wide uppercase">
        <span className="text-muted-foreground">{label}</span>
        <button
          type="button"
          className="rounded-sm text-primary uppercase hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          onClick={() => {
            navigator.clipboard.writeText(value);
            toast.success(message);
          }}
        >
          {t`Copy`}
        </button>
      </div>
      <span className="font-mono text-sm break-all text-primary">{value}</span>
    </div>
  );
}

function ApiKeyPanel({
  apiKey,
  newKey,
  team,
  config,
  createdBy,
  onClose,
  onStored,
  onRevoke,
  availablePermissions,
  pendingPermissionIds,
  onPermissionsChange,
}: {
  apiKey: ApiKeyWithPermissions;
  newKey: NewKey | null;
  team?: Team;
  config: ApiKeysUIConfig;
  createdBy?: string;
  onClose: () => void;
  onStored: () => void;
  onRevoke: () => Promise<void>;
  availablePermissions: KeyPermission[];
  pendingPermissionIds: string[];
  onPermissionsChange: (permissionIds: string[]) => void;
}) {
  const { t } = useTranslation();
  const { format } = useDateFormat();
  const expired = isExpired(apiKey);
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const tryItUrl = `${origin}${config.tryItPath ?? "/api/core/auth/verify"}`;
  const tryIt =
    apiKey.type === "jwt"
      ? `curl -H "Authorization: Bearer $TOKEN" \\\n  ${tryItUrl}`
      : `curl -u "$KEY_ID:$SECRET" \\\n  ${tryItUrl}`;
  const created = newKey ? t`just now` : format(apiKey.createdAt, "date");
  const when = createdBy ? t`${created} by ${createdBy}` : created;

  const revokeButton = (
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
  );

  return (
    <SidePanel
      eyebrow={
        newKey ? (
          <StatusLabel>{t`Key created`}</StatusLabel>
        ) : expired ? (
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
      closeOnEscape={!newKey}
      footer={
        newKey && (
          <Button size="sm" onClick={onStored}>
            {t`I have stored it`}
          </Button>
        )
      }
      footerEnd={revokeButton}
    >
      {newKey && (
        <div className="flex flex-col gap-1.5 rounded-lg border border-warning-line bg-warning-soft p-4">
          <span className="text-sm font-semibold text-warning-foreground">{t`Copy the secret now`}</span>
          <span className="text-sm text-foreground/80">
            {t`It is shown once. Store it in your secret manager. Lost it? Create a new key and revoke this one.`}
          </span>
        </div>
      )}
      {newKey ? (
        <div className="rounded-xl bg-code">
          <div className="dark flex flex-col gap-3 p-5 text-foreground">
            <CredentialField label={t`Key ID`} value={newKey.id} message={t`Key ID copied to clipboard`} />
            <div className="h-px bg-border" />
            {newKey.type === "basic" ? (
              <>
                <CredentialField label={t`Secret`} value={newKey.secret} message={t`Secret copied to clipboard`} />
                {newKey.expiresAt ? (
                  <span className="text-xs text-muted-foreground">
                    {t`Expires ${format(newKey.expiresAt, "dateTime")}`}
                  </span>
                ) : null}
              </>
            ) : (
              <>
                <CredentialField label={t`JWT token`} value={newKey.jwt} message={t`JWT token copied to clipboard`} />
                <span className="text-xs text-muted-foreground">
                  {t`Expires ${format(newKey.expiresAt, "dateTime")}`}
                </span>
              </>
            )}
          </div>
        </div>
      ) : (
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
            <DetailItem label={t`Created`}>{format(apiKey.createdAt, "date")}</DetailItem>
            <DetailItem label={t`Expires`}>
              {apiKey.expiresAt ? format(apiKey.expiresAt, "dateTime") : t`never`}
            </DetailItem>
          </DetailList>
        </DetailSection>
      )}
      <DetailSection title={t`Try it`}>
        <CodeBlock code={tryIt} copyable />
      </DetailSection>
      <DetailSection title={t`API key permissions`}>
        <p className="text-xs text-muted-foreground">
          {t`This key can only receive permissions its creator has.`}
        </p>
        <PermissionChecklist
          disabled={pendingPermissionIds.length > 0}
          idPrefix={`key-${apiKey.id}`}
          onChange={onPermissionsChange}
          pendingIds={pendingPermissionIds}
          permissions={availablePermissions}
          selectedIds={apiKey.permissionIds}
        />
      </DetailSection>
    </SidePanel>
  );
}

function CreateKeyDialog({
  open,
  onOpenChange,
  teamId,
  onCreated,
  availablePermissions,
  availablePermissionsStatus,
  onRetryAvailablePermissions,
  permissionIds,
  onPermissionIdsChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  teamId?: string;
  onCreated: (apiKey: ApiKeyWithPermissions, created: NewKey | null) => void;
  availablePermissions: KeyPermission[];
  availablePermissionsStatus: AvailablePermissionsStatus;
  onRetryAvailablePermissions: () => void;
  /** The permissions the new key gets; `null` until the user changes them, meaning all available ones. */
  permissionIds: string[] | null;
  onPermissionIdsChange: (permissionIds: string[] | null) => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const [keyType, setKeyType] = useState<"basic" | "jwt">("basic");
  const [expirationDuration, setExpirationDuration] = useState("24");
  const [expirationUnit, setExpirationUnit] = useState<"hours" | "days">("hours");
  // A JWT key always expires; a Basic key only when its creator asks for it
  const [basicKeyExpires, setBasicKeyExpires] = useState(false);
  const hasExpiration = keyType === "jwt" || basicKeyExpires;
  const selectedPermissionIds = permissionIds ?? availablePermissions.map((permission) => permission.id);

  // The server refuses a key that would last longer, so the form says so first
  const isExpirationTooLong =
    hasExpiration &&
    parseInt(expirationDuration.trim(), 10) * (expirationUnit === "days" ? 86_400 : 3_600) > MAX_API_KEY_EXPIRES_IN_SECONDS;

  const isValidExpirationDuration = () => {
    if (!hasExpiration) return true;
    const trimmed = expirationDuration.trim();
    if (trimmed === "") return false;
    const num = parseInt(trimmed, 10);
    return !isNaN(num) && num > 0 && num.toString() === trimmed && !isExpirationTooLong;
  };
  // Without the list, the form can't show what the key gets, so it doesn't create one
  const canSubmit =
    Boolean(teamId) && Boolean(name.trim()) && isValidExpirationDuration() && availablePermissionsStatus === "loaded";

  const reset = () => {
    setName("");
    setKeyType("basic");
    setExpirationDuration("24");
    setExpirationUnit("hours");
    setBasicKeyExpires(false);
  };

  const handleCreate = async () => {
    if (!teamId || availablePermissionsStatus !== "loaded") return false;
    let expiresInSeconds: number | undefined;
    if (hasExpiration) {
      const hoursPerUnit = { hours: 1, days: 24 };
      expiresInSeconds = parseInt(expirationDuration.trim(), 10) * hoursPerUnit[expirationUnit] * 60 * 60;
    }

    const response = await client[":teamId"]["api-keys"].$post({
      param: { teamId },
      json: {
        name: name.trim(),
        type: keyType,
        expiresInSeconds,
        // Without a choice, the key gets every permission in the list, which the server works out the same way
        permissionIds: permissionIds ?? undefined,
      },
    });
    const json = await response.json();
    if (!json.success) {
      throw new Error(t`Could not create API key: ${stringifyActionFailure(json.errors)}`);
    }

    const apiKey: ApiKeyWithPermissions = {
      id: json.apiKey.id,
      name: json.apiKey.name,
      teamId: json.apiKey.teamId,
      userId: json.apiKey.userId,
      secretHash: json.apiKey.secretHash,
      type: json.apiKey.type,
      permissionIds: json.apiKey.permissionIds ?? [],
      expiresAt: json.apiKey.expiresAt ? new Date(json.apiKey.expiresAt) : null,
      createdAt: new Date(json.apiKey.createdAt),
      updatedAt: new Date(json.apiKey.updatedAt),
    };
    let created: NewKey | null = null;
    if (keyType === "basic" && "secret" in json.apiKey) {
      created = { id: apiKey.id, type: "basic", secret: json.apiKey.secret, expiresAt: apiKey.expiresAt };
    } else if (keyType === "jwt" && "jwt" in json.apiKey && json.apiKey.expiresAt) {
      created = { id: apiKey.id, type: "jwt", jwt: json.apiKey.jwt, expiresAt: new Date(json.apiKey.expiresAt) };
    }
    onCreated(apiKey, created);
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      onClosed={reset}
      size="sm"
      title={t`Create API key`}
      description={t`Give each key a name that says which system uses it. The secret is shown once, right after you create the key.`}
      submitLabel={t`Create key`}
      canSubmit={canSubmit}
      onSubmit={handleCreate}
    >
      <FormField label={t`Name`} htmlFor="api-key-name">
        <Input
          id="api-key-name"
          autoFocus
          required
          autoComplete="off"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </FormField>
      <FormField label={t`Type`} htmlFor="key-type">
        <Select value={keyType} onValueChange={(value) => setKeyType(value as "basic" | "jwt")}>
          <SelectTrigger id="key-type" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="basic">{t`Basic auth`}</SelectItem>
            <SelectItem value="jwt">{t`JWT token`}</SelectItem>
          </SelectContent>
        </Select>
      </FormField>
      {keyType === "basic" ? (
        <div className="flex items-center gap-2">
          <Checkbox
            checked={basicKeyExpires}
            id="basic-key-expires"
            onCheckedChange={(checked) => setBasicKeyExpires(checked === true)}
          />
          <Label htmlFor="basic-key-expires">{t`Let this key expire`}</Label>
        </div>
      ) : null}
      {hasExpiration && (
        <FormField
          label={t`Expires after`}
          htmlFor="expiration-duration"
          error={isExpirationTooLong ? t`An API key can last at most 100 years.` : undefined}
        >
          <div className="flex items-center gap-2">
            <Input
              id="expiration-duration"
              type="text"
              inputMode="numeric"
              aria-describedby={isExpirationTooLong ? "expiration-duration-error" : undefined}
              aria-invalid={isExpirationTooLong || undefined}
              value={expirationDuration}
              onChange={(e) => setExpirationDuration(e.target.value)}
              className="max-w-xs"
            />
            <Select
              value={expirationUnit}
              onValueChange={(value) => setExpirationUnit(value as "hours" | "days")}
            >
              <SelectTrigger id="expiration-unit" className="w-[120px]" aria-label={t`Unit`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="hours">{t`Hours`}</SelectItem>
                <SelectItem value="days">{t`Days`}</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </FormField>
      )}
      {availablePermissionsStatus === "loaded" ? (
        <Collapsible>
          <CollapsibleTrigger render={<Button className="gap-2 px-0" type="button" variant="ghost" />}>
            {t`Permissions`} ({selectedPermissionIds.length}/{availablePermissions.length})
            <ChevronDown className="size-4" />
          </CollapsibleTrigger>
          <CollapsibleContent className="flex flex-col gap-4 pt-2">
            <div className="flex gap-2">
              <Button onClick={() => onPermissionIdsChange(null)} size="sm" type="button" variant="outline">
                {t`Select all`}
              </Button>
              <Button onClick={() => onPermissionIdsChange([])} size="sm" type="button" variant="outline">
                {t`Select none`}
              </Button>
            </div>
            <div className="max-h-[40vh] overflow-y-auto">
              <PermissionChecklist
                idPrefix="new-key"
                onChange={onPermissionIdsChange}
                permissions={availablePermissions}
                selectedIds={selectedPermissionIds}
              />
            </div>
          </CollapsibleContent>
        </Collapsible>
      ) : availablePermissionsStatus === "failed" ? (
        <Alert variant="warning">
          <AlertCircle />

          <AlertTitle>{t`Permissions could not be loaded`}</AlertTitle>

          <AlertDescription className="flex flex-col items-start gap-3">
            <span>{t`A key can only be created once it's clear which permissions it gets.`}</span>

            <Button onClick={onRetryAvailablePermissions} size="sm" type="button" variant="outline">
              {t`Retry`}
            </Button>
          </AlertDescription>
        </Alert>
      ) : (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          {t`Loading permissions...`}
        </p>
      )}
    </FormDialog>
  );
}
