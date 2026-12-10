import { PageTemplate } from "@core/components/page-template";
import { rc } from "@recommand/lib/client";
import type { ApiKeys } from "api/api-keys";
import { useEffect, useState, useCallback, useMemo, type ReactNode } from "react";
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
import type { ApiKey } from "@core/data/api-keys";
import { useActiveTeam, useUser } from "@core/hooks/user";
import { Loader2, Copy, AlertCircle } from "lucide-react";
import { ColumnHeader } from "@core/components/data-table/column-header";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@core/components/ui/select";
import { Alert, AlertDescription, AlertTitle } from "@core/components/ui/alert";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@core/components/ui/dialog";
import { Sheet, SheetContent } from "@core/components/ui/sheet";
import { StatusLabel } from "@core/components/ui/status-pixel";
import { ConfirmDialog } from "@core/components/confirm-dialog";
import { SidePanel } from "@core/components/side-panel";
import { DetailItem, DetailList, DetailSection } from "@core/components/detail-list";
import { FilterTabs } from "@core/components/filter-tabs";
import { InfoStrip } from "@core/components/info-strip";
import { CodeBlock } from "@core/components/code-block";
import { DataTableToolbar } from "@core/components/data-table/toolbar";
import { DataTablePagination } from "@core/components/data-table/pagination";
import { useTranslation } from "@core/hooks/use-translation";
import { useDataTableState } from "@core/hooks/use-data-table-state";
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

const VIEWS = ["active", "expired"] as const;
type View = (typeof VIEWS)[number];

// A key is refused from the instant it expires
function isExpired(key: ApiKey, now = new Date()) {
  return key.expiresAt !== null && key.expiresAt <= now;
}

function isInteractiveTarget(target: EventTarget | null) {
  return target instanceof Element && Boolean(target.closest("button, a, input, label, [role=dialog]"));
}

/** Whether the page has room for its side panel (`PageTemplate` shows `aside` from `lg`). */
function useHasAsideRoom() {
  const query = "(min-width: 1024px)";
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mql = window.matchMedia(query);
    const onChange = () => setMatches(mql.matches);
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);
  return matches;
}

/** Shortens a key ID for the list, such as `key_01J8Q1…4f2a`. */
function shortenId(id: string) {
  return id.length > 18 ? `${id.slice(0, 10)}…${id.slice(-4)}` : id;
}

const matchesNameOrId: FilterFn<ApiKey> = (row, _columnId, value) => {
  const query = String(value ?? "").trim().toLowerCase();
  if (!query) return true;
  return (
    row.original.name.toLowerCase().includes(query) ||
    row.original.id.toLowerCase().includes(query)
  );
};

export default function Page() {
  const [apiKeys, setApiKeys] = useState<ApiKey[]>([]);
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
  const hasAsideRoom = useHasAsideRoom();
  const { t, language } = useTranslation();

  const view: View = VIEWS.includes(searchParams.get("view") as View) ? (searchParams.get("view") as View) : "active";
  const openKeyId = searchParams.get("key");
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

  useEffect(() => {
    fetchApiKeys();
    checkCreationPermission();
  }, [fetchApiKeys, checkCreationPermission]);

  const closePanel = useCallback(() => {
    setNewKey(null);
    setSearchParam("key", null);
  }, [setSearchParam]);

  const handleCreated = (apiKey: ApiKey, created: NewKey | null) => {
    setApiKeys((prev) => [...prev, apiKey]);
    setNewKey(created);
    setIsCreateOpen(false);
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete("view");
        next.set("key", apiKey.id);
        return next;
      },
      { replace: true }
    );
    toast.success(t`API key created successfully`);
  };

  const handleRevoke = async (apiKeyId: string) => {
    if (!activeTeam?.id) return;
    try {
      const res = await client[":teamId"]["api-keys"][":apiKeyId"].$delete({
        param: { teamId: activeTeam.id, apiKeyId },
      });
      const json = await res.json();
      if (json.success) {
        toast.success(t`API key revoked`);
        if (openKeyId === apiKeyId) closePanel();
        fetchApiKeys();
      } else {
        toast.error(stringifyActionFailure(json.errors));
      }
    } catch (error) {
      console.error("Error revoking API key:", error);
      toast.error(t`Failed to revoke API key`);
    }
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

  const formatDate = (date: Date) =>
    date.toLocaleDateString(language, { day: "numeric", month: "short", year: "numeric" });

  const columns: ColumnDef<ApiKey>[] = [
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
      id: "scopes",
      header: t`Scopes`,
      enableSorting: false,
      // Keys have no scopes of their own: each reaches everything of its team.
      cell: () => <ScopeTag>{t`all scopes`}</ScopeTag>,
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
          <div className={cn("text-right text-xs", isExpired(row.original) && "text-warning-foreground")}>
            {formatDate(expiresAt)}
          </div>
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

  const panel = openKey && (
    <ApiKeyPanel
      apiKey={openKey}
      newKey={shownNewKey}
      team={activeTeam ?? undefined}
      config={uiConfig}
      createdBy={user?.email}
      onClose={closePanel}
      onStored={() => setNewKey(null)}
      onRevoke={() => handleRevoke(openKey.id)}
    />
  );

  return (
    <PageTemplate
      breadcrumbs={[{ label: t`Developer` }, { label: t`API keys` }]}
      description={t`Basic auth with key ID and secret · each key reaches everything of its team`}
      controls={
        <Button
          onClick={() => setIsCreateOpen(true)}
          disabled={!activeTeam?.id || creationPermission.status !== "permitted"}
        >
          {t`Create key`}
        </Button>
      }
      aside={hasAsideRoom ? panel : null}
    >
      {creationPermission.status === "restricted" && creationPermission.reason === "client_assertion_enabled" ? (
        <Alert variant="default" className="max-w-2xl">
          <AlertCircle />
          <AlertTitle>{t`API Key Creation Not Available`}</AlertTitle>
          <AlertDescription>
            {t`API key creation in the dashboard is disabled because JWT-based token flow with assertion is enabled for this team. Keys can only be created via the API using a signed JWT assertion. Contact support if you have any questions.`}
          </AlertDescription>
        </Alert>
      ) : creationPermission.status === "restricted" && creationPermission.reason === "team_not_found" ? (
        <Alert variant="destructive" className="max-w-2xl">
          <AlertCircle />
          <AlertTitle>{t`API Key Creation Not Available`}</AlertTitle>
          <AlertDescription>
            {t`The selected team could not be found. Try switching teams or contact support if the problem persists.`}
          </AlertDescription>
        </Alert>
      ) : creationPermission.status === "check_failed" ? (
        <Alert variant="destructive" className="max-w-2xl">
          <AlertCircle />
          <AlertTitle>{t`Could Not Verify API Key Creation`}</AlertTitle>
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
            rowClassName={(row) =>
              cn("cursor-pointer", row.original.id === openKeyId && "bg-active hover:bg-active")
            }
            rowProps={(row) => ({
              onClick: (event) => {
                if (isInteractiveTarget(event.target)) return;
                setSearchParam("key", row.original.id === openKeyId ? null : row.original.id);
              },
            })}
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
      />
      {!hasAsideRoom && (
        <Sheet
          open={Boolean(panel)}
          onOpenChange={(open) => {
            // Escape or a tap beside the sheet must not discard a secret that
            // cannot be shown again; the panel's own button closes it.
            if (!open && !shownNewKey) closePanel();
          }}
        >
          <SheetContent showCloseButton={false} className="overflow-y-auto">
            {panel}
          </SheetContent>
        </Sheet>
      )}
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
}: {
  apiKey: ApiKey;
  newKey: NewKey | null;
  team?: Team;
  config: ApiKeysUIConfig;
  createdBy?: string;
  onClose: () => void;
  onStored: () => void;
  onRevoke: () => Promise<void>;
}) {
  const { t, language } = useTranslation();
  const [isRevoking, setIsRevoking] = useState(false);
  const expired = isExpired(apiKey);
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const tryItUrl = `${origin}${config.tryItPath ?? "/api/core/auth/verify"}`;
  const tryIt =
    apiKey.type === "jwt"
      ? `curl -H "Authorization: Bearer $TOKEN" \\\n  ${tryItUrl}`
      : `curl -u "$KEY_ID:$SECRET" \\\n  ${tryItUrl}`;
  const formatDate = (date: Date) =>
    date.toLocaleDateString(language, { day: "numeric", month: "short", year: "numeric" });
  const created = newKey ? t`just now` : formatDate(apiKey.createdAt);
  const when = createdBy ? t`${created} by ${createdBy}` : created;

  const revokeButton = (
    <ConfirmDialog
      title={t`Revoke API key`}
      description={t`Requests with "${apiKey.name}" stop working immediately. This cannot be undone.`}
      confirmButtonText={t`Revoke`}
      isLoading={isRevoking}
      onConfirm={async () => {
        setIsRevoking(true);
        try {
          await onRevoke();
        } finally {
          setIsRevoking(false);
        }
      }}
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
        <>
          {newKey && (
            <Button size="sm" onClick={onStored}>
              {t`I have stored it`}
            </Button>
          )}
          {revokeButton}
        </>
      }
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
                    {t`Expires ${newKey.expiresAt.toLocaleString(language, { dateStyle: "medium", timeStyle: "short" })}`}
                  </span>
                ) : null}
              </>
            ) : (
              <>
                <CredentialField label={t`JWT token`} value={newKey.jwt} message={t`JWT token copied to clipboard`} />
                <span className="text-xs text-muted-foreground">
                  {t`Expires ${newKey.expiresAt.toLocaleString(language, { dateStyle: "medium", timeStyle: "short" })}`}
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
            <DetailItem label={t`Created`}>{formatDate(apiKey.createdAt)}</DetailItem>
            <DetailItem label={t`Expires`}>
              {apiKey.expiresAt
                ? apiKey.expiresAt.toLocaleString(language, { dateStyle: "medium", timeStyle: "short" })
                : t`never`}
            </DetailItem>
          </DetailList>
        </DetailSection>
      )}
      <DetailSection title={t`Try it`}>
        <CodeBlock code={tryIt} copyable />
      </DetailSection>
      <DetailSection title={t`Scopes`}>
        <div className="flex items-center justify-between gap-3 border-b py-2 text-xs">
          <ScopeTag>{t`all scopes`}</ScopeTag>
          <span className="text-muted-foreground">{t`every endpoint of this team`}</span>
        </div>
      </DetailSection>
    </SidePanel>
  );
}

function CreateKeyDialog({
  open,
  onOpenChange,
  teamId,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  teamId?: string;
  onCreated: (apiKey: ApiKey, created: NewKey | null) => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const [keyType, setKeyType] = useState<"basic" | "jwt">("basic");
  const [expirationDuration, setExpirationDuration] = useState("24");
  const [expirationUnit, setExpirationUnit] = useState<"hours" | "days">("hours");
  // A JWT key always expires; a Basic key only when its creator asks for it
  const [basicKeyExpires, setBasicKeyExpires] = useState(false);
  const hasExpiration = keyType === "jwt" || basicKeyExpires;
  const [isCreating, setIsCreating] = useState(false);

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
  const canSubmit = Boolean(teamId) && Boolean(name.trim()) && isValidExpirationDuration() && !isCreating;

  const handleCreate = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!teamId || !name.trim()) {
      toast.error(t`Please enter a valid name for the API key`);
      return;
    }
    if (hasExpiration && !isValidExpirationDuration()) {
      toast.error(t`Please enter a valid expiration duration`);
      return;
    }

    setIsCreating(true);
    try {
      let expiresInSeconds: number | undefined;
      if (hasExpiration) {
        const hoursPerUnit = { hours: 1, days: 24 };
        expiresInSeconds = parseInt(expirationDuration.trim(), 10) * hoursPerUnit[expirationUnit] * 60 * 60;
      }

      const response = await client[":teamId"]["api-keys"].$post({
        param: { teamId },
        json: { name, type: keyType, expiresInSeconds },
      });
      const json = await response.json();
      if (!json.success) {
        throw new Error(t`Could not create API key: ${stringifyActionFailure(json.errors)}`);
      }

      const apiKey: ApiKey = {
        id: json.apiKey.id,
        name: json.apiKey.name,
        teamId: json.apiKey.teamId,
        userId: json.apiKey.userId,
        secretHash: json.apiKey.secretHash,
        type: json.apiKey.type,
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
      setName("");
      setBasicKeyExpires(false);
      onCreated(apiKey, created);
    } catch (error: any) {
      toast.error(t(error.message));
    } finally {
      setIsCreating(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={handleCreate} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>{t`Create API key`}</DialogTitle>
            <DialogDescription>
              {t`Give each key a name that says which system uses it. The secret is shown once, right after you create the key.`}
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-2">
            <Label htmlFor="api-key-name">{t`Name`}</Label>
            <Input
              id="api-key-name"
              autoFocus
              placeholder={t`New API Key Name`}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="key-type">{t`Type`}</Label>
            <Select value={keyType} onValueChange={(value) => setKeyType(value as "basic" | "jwt")}>
              <SelectTrigger id="key-type">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="basic">{t`Basic Authentication`}</SelectItem>
                <SelectItem value="jwt">{t`JWT Token`}</SelectItem>
              </SelectContent>
            </Select>
          </div>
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
            <div className="flex flex-col gap-2">
              <Label htmlFor="expiration-duration">{t`API Key Expiration in`}</Label>
              <div className="flex items-center gap-2">
                <Input
                  id="expiration-duration"
                  type="text"
                  value={expirationDuration}
                  onChange={(e) => setExpirationDuration(e.target.value)}
                  placeholder="24"
                  className="max-w-xs"
                />
                <Select
                  value={expirationUnit}
                  onValueChange={(value) => setExpirationUnit(value as "hours" | "days")}
                >
                  <SelectTrigger id="expiration-unit" className="w-[120px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="hours">{t`Hours`}</SelectItem>
                    <SelectItem value="days">{t`Days`}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {isExpirationTooLong ? (
                <p className="text-sm text-destructive">{t`An API key can last at most 100 years.`}</p>
              ) : null}
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t`Cancel`}
            </Button>
            <Button type="submit" disabled={!canSubmit}>
              {isCreating ? t`Creating...` : t`Create key`}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
