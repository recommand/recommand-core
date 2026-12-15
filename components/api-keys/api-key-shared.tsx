import type { ApiKeys } from "@core/api/api-keys";
import { CodeBlock } from "@core/components/code-block";
import { type GroupedPermission, MANAGE_TEAM_PERMISSION } from "@core/components/permissions/permission-groups";
import type { ResourceScopeChoice, ResourceScopeTypeOption } from "@core/components/permissions/resource-scope-choice";
import { Button } from "@core/components/ui/button";
import { toast } from "@core/components/ui/sonner";
import type { ApiKeyWithPermissions } from "@core/data/api-keys";
import type { Team } from "@core/data/teams";
import { useTranslation } from "@core/hooks/use-translation";
import type { ApiKeysUIConfig } from "@core/lib/api-keys-ui-config";
import type { CredentialResourceScope } from "@core/lib/permissions";
import { rc } from "@recommand/lib/client";
import { Copy } from "lucide-react";
import type { ReactNode } from "react";
import { useCallback, useEffect, useState } from "react";

export const apiKeysClient = rc<ApiKeys>("core");

/** A team or global permission that can be put on a key. With `resourceScopeType`, a key limited to some resources of that kind reaches only those with it. */
export type KeyPermission = GroupedPermission & { resourceScopeType?: string; scope: "global" | "team" };

export const EMPTY_API_KEYS_UI_CONFIG: ApiKeysUIConfig = {};

/** A key just created, with the secret or token that is shown only this once. */
export type NewKey =
  | { id: string; type: "basic"; secret: string; expiresAt: Date | null }
  | { id: string; type: "jwt"; jwt: string; expiresAt: Date };

export type CreationPermissionState =
  | { status: "loading" }
  | { status: "permitted" }
  | { status: "restricted"; reason: "client_assertion_enabled" | "team_not_found" }
  | { status: "check_failed" };

export type AvailablePermissionsStatus = "failed" | "loaded" | "loading";

type ApiKeyJson = Omit<ApiKeyWithPermissions, "createdAt" | "expiresAt" | "lastUsedAt" | "permissionIds" | "resourceScopes" | "updatedAt"> & {
  createdAt: string | Date;
  expiresAt: string | Date | null;
  lastUsedAt?: string | Date | null;
  permissionIds?: string[] | null;
  resourceScopes?: CredentialResourceScope[] | null;
  updatedAt: string | Date;
};

export const toApiKey = (key: ApiKeyJson): ApiKeyWithPermissions => ({
  ...key,
  permissionIds: key.permissionIds ?? [],
  resourceScopes: key.resourceScopes ?? [],
  createdAt: new Date(key.createdAt),
  updatedAt: new Date(key.updatedAt),
  expiresAt: key.expiresAt ? new Date(key.expiresAt) : null,
  lastUsedAt: key.lastUsedAt ? new Date(key.lastUsedAt) : null,
});

// A key is refused from the instant it expires
export function isExpired(key: ApiKeyWithPermissions, now = new Date()) {
  return key.expiresAt !== null && key.expiresAt <= now;
}

export const sameIds = (a: string[], b: string[]) => a.length === b.length && a.every((id) => b.includes(id));

/**
 * What a new key gets until its creator chooses: the team permissions but managing the team, as for
 * someone who joins a team. A global permission reaches beyond the team, so only a deliberate choice adds it.
 */
export const defaultKeyPermissionIds = (available: KeyPermission[]) =>
  available
    .filter((permission) => permission.scope === "team" && permission.id !== MANAGE_TEAM_PERMISSION)
    .map((permission) => permission.id);

/** A key's permissions that its creator can still give. A permission the creator lost isn't shown, and the key can't keep it. */
export const heldKeyPermissionIds = (key: ApiKeyWithPermissions, available: KeyPermission[]) =>
  key.permissionIds.filter((id) => available.some((permission) => permission.id === id));

/** The kinds of resource the permissions are about, which a key can be limited to. */
export const resourceScopeTypeIds = (available: KeyPermission[]) => [
  ...new Set(available.flatMap((permission) => (permission.resourceScopeType ? [permission.resourceScopeType] : []))),
];

/** Which resources of a kind a key reaches now. */
export const savedResourceScopeChoice = (key: ApiKeyWithPermissions, resourceScopeTypeId: string): ResourceScopeChoice => {
  const saved = key.resourceScopes.find((resourceScope) => resourceScope.resourceType === resourceScopeTypeId);

  return saved?.access === "selected" ? { resourceIds: saved.resourceIds, access: "selected" } : { access: "all" };
};

export const sameResourceScopeChoice = (a: ResourceScopeChoice, b: ResourceScopeChoice) =>
  a.access === "selected" && b.access === "selected" ? sameIds(a.resourceIds, b.resourceIds) : a.access === b.access;

/**
 * The selection as the API takes it: the permissions by id, and what the key reaches for each kind of
 * resource one of them is about. Every kind is stated, as one left out of a change keeps the limit it had.
 */
export const toPermissionInput = (
  selectedIds: string[],
  available: KeyPermission[],
  choices: Record<string, ResourceScopeChoice>
): { permissionIds: string[]; resourceScopes: CredentialResourceScope[] } => ({
  permissionIds: selectedIds,
  resourceScopes: resourceScopeTypeIds(available.filter((permission) => selectedIds.includes(permission.id))).map((resourceType) => {
    const choice = choices[resourceType];

    return choice?.access === "selected" ? { resourceIds: choice.resourceIds, resourceType, access: "selected" } : { resourceType, access: "all" };
  }),
});

/** The keys of a team the user can see. */
export function useApiKeys(teamId: string | undefined) {
  const { t } = useTranslation();
  const [apiKeys, setApiKeys] = useState<ApiKeyWithPermissions[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  const refetch = useCallback(async () => {
    if (!teamId) {
      setApiKeys([]);
      setIsLoading(false);
      return;
    }

    try {
      const response = await apiKeysClient[":teamId"]["api-keys"].$get({ param: { teamId } });
      const json = await response.json();
      if (!json.success || !Array.isArray(json.apiKeys)) {
        console.error("Invalid API response format:", json);
        toast.error(t`Failed to load API keys`);
        setApiKeys([]);
      } else {
        setApiKeys(json.apiKeys.map(toApiKey));
      }
    } catch (error) {
      console.error("Error fetching API keys:", error);
      toast.error(t`Failed to load API keys`);
      setApiKeys([]);
    } finally {
      setIsLoading(false);
    }
  }, [teamId]);

  useEffect(() => {
    refetch();
  }, [refetch]);

  return { apiKeys, setApiKeys, isLoading, refetch };
}

/** The team and global permissions the user can put on a key of their own. */
export function useAvailableKeyPermissions(teamId: string | undefined) {
  const [permissions, setPermissions] = useState<KeyPermission[]>([]);
  // Until the list has loaded, a page can't tell what a key may get
  const [status, setStatus] = useState<AvailablePermissionsStatus>("loading");

  const refetch = useCallback(async () => {
    setPermissions([]);
    if (!teamId) {
      setStatus("failed");
      return;
    }

    setStatus("loading");
    try {
      const response = await apiKeysClient[":teamId"]["api-keys"]["available-permissions"].$get({ param: { teamId } });
      const json = await response.json();
      if (!json.success) {
        throw new Error("Failed to load the available permissions");
      }

      setPermissions(json.permissions);
      setStatus("loaded");
    } catch (error) {
      console.error("Error fetching available permissions:", error);
      setStatus("failed");
    }
  }, [teamId]);

  useEffect(() => {
    refetch();
  }, [refetch]);

  return { permissions, status, refetch };
}

/** The kinds of resource a key's permissions can be limited to, with the resources to choose from. */
export function useResourceScopeTypes(teamId: string | undefined) {
  const [resourceScopeTypes, setResourceScopeTypes] = useState<ResourceScopeTypeOption[]>([]);
  const [status, setStatus] = useState<AvailablePermissionsStatus>("loading");

  const refetch = useCallback(async () => {
    setResourceScopeTypes([]);
    if (!teamId) {
      setStatus("failed");
      return;
    }

    setStatus("loading");
    try {
      const response = await apiKeysClient[":teamId"]["api-keys"]["resource-scope-types"].$get({ param: { teamId } });
      const json = await response.json();
      if (!json.success) {
        throw new Error("Failed to load the resource scope types");
      }

      setResourceScopeTypes(json.resourceScopeTypes);
      setStatus("loaded");
    } catch (error) {
      console.error("Error fetching resource scope types:", error);
      setStatus("failed");
    }
  }, [teamId]);

  useEffect(() => {
    refetch();
  }, [refetch]);

  return { refetch, resourceScopeTypes, status };
}

/** Whether the user can create a key in the team from the dashboard, and why not. */
export function useCreationPermission(teamId: string | undefined) {
  const [state, setState] = useState<CreationPermissionState>({ status: "loading" });

  useEffect(() => {
    if (!teamId) {
      setState({ status: "check_failed" });
      return;
    }

    setState({ status: "loading" });
    const check = async () => {
      const response = await apiKeysClient[":teamId"]["api-keys"]["is-creation-permitted"].$get({ param: { teamId } });
      const json = await response.json();
      if (!json.success) {
        setState({ status: "check_failed" });
      } else if (json.isPermitted) {
        setState({ status: "permitted" });
      } else if (json.reason === "client_assertion_enabled" || json.reason === "team_not_found") {
        setState({ status: "restricted", reason: json.reason });
      } else {
        setState({ status: "check_failed" });
      }
    };
    check().catch((error) => {
      console.error("Error checking API key creation permission:", error);
      setState({ status: "check_failed" });
    });
  }, [teamId]);

  return state;
}

export function CopyButton({ value, message, label }: { value: string; message: string; label?: string }) {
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
export function TeamLabel({ team, config }: { team: Team; config: ApiKeysUIConfig }) {
  return config.team ? <>{config.team(team)}</> : <span className="text-xs text-foreground/80">{team.name}</span>;
}

export function CredentialField({ label, value, message }: { label: ReactNode; value: string; message: string }) {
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

/** A request to try a key with, against the path the app chose. */
export function TryItBlock({ type, config }: { type: ApiKeyWithPermissions["type"]; config: ApiKeysUIConfig }) {
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const url = `${origin}${config.tryItPath ?? "/api/core/auth/verify"}`;
  const code =
    type === "jwt" ? `curl -H "Authorization: Bearer $TOKEN" \\\n  ${url}` : `curl -u "$KEY_ID:$SECRET" \\\n  ${url}`;

  // Wraps rather than run past a narrow panel; the URL breaks only where it has to
  return (
    <CodeBlock
      className="min-w-0 [&_pre]:pr-10 [&_pre]:whitespace-pre-wrap [&_pre]:[overflow-wrap:anywhere]"
      code={code}
      copyable
    />
  );
}
