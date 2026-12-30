import { RequirePermission } from "@core/components/no-access";
import {
  apiKeysClient,
  CopyButton,
  EMPTY_API_KEYS_UI_CONFIG,
  heldKeyPermissionIds,
  isExpired,
  resourceScopeTypeIds,
  sameIds,
  sameResourceScopeChoice,
  savedResourceScopeChoice,
  TeamLabel,
  toPermissionInput,
  TryItBlock,
  useApiKeys,
  useAvailableKeyPermissions,
  useResourceScopeTypes,
} from "@core/components/api-keys/api-key-shared";
import { ResourceScopeChoiceField, useNotLimitedLabels, useResourceScopeChoiceSummary, type ResourceScopeChoice } from "@core/components/permissions/resource-scope-choice";
import { ConfirmDialog } from "@core/components/confirm-dialog";
import { PageTemplate } from "@core/components/page-template";
import {
  MANAGE_TEAM_PERMISSION,
  ManageTeamPermission,
  PermissionGroups,
} from "@core/components/permissions/permission-groups";
import { PermissionSaveBar } from "@core/components/permissions/save-bar";
import { Alert, AlertDescription, AlertTitle } from "@core/components/ui/alert";
import { Button, ButtonLink } from "@core/components/ui/button";
import { toast } from "@core/components/ui/sonner";
import { StatusLabel } from "@core/components/ui/status-pixel";
import { useDateFormat } from "@core/hooks/use-date-format";
import { useTranslation } from "@core/hooks/use-translation";
import { useUnsavedChanges } from "@core/hooks/use-unsaved-changes";
import { useActiveTeam, useHasPermission, useUser } from "@core/hooks/user";
import { API_KEYS_UI_CONFIG, type ApiKeysUIConfig } from "@core/lib/api-keys-ui-config";
import { useUIConfig } from "@core/lib/ui-config-store";
import { stringifyActionFailure } from "@recommand/lib/utils";
import { AlertTriangle, Loader2 } from "lucide-react";
import type { ReactNode } from "react";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";

export default function Page() {
  return (
    <RequirePermission permission="core.api_keys.read">
      <ApiKeyPage />
    </RequirePermission>
  );
}

function ApiKeyPage() {
  const { keyId } = useParams<{ keyId: string }>();
  const { t } = useTranslation();
  const labelNotLimited = useNotLimitedLabels();
  const { format } = useDateFormat();
  const navigate = useNavigate();
  const activeTeam = useActiveTeam();
  const user = useUser();
  const teamId = activeTeam?.id;
  const uiConfig = useUIConfig<ApiKeysUIConfig>(API_KEYS_UI_CONFIG, EMPTY_API_KEYS_UI_CONFIG);
  const { apiKeys, setApiKeys, isLoading } = useApiKeys(teamId);
  const canEdit = useHasPermission("core.api_keys.write");
  const canRevoke = useHasPermission("core.api_keys.delete");
  // What there is to put on a key is only told to who can do so
  const available = useAvailableKeyPermissions(canEdit ? teamId : undefined);
  const resourceScopeTypes = useResourceScopeTypes(canEdit ? teamId : undefined);
  const summarizeChoice = useResourceScopeChoiceSummary();
  // What the page shows until it is saved; `null` while nothing changed
  const [draftIds, setDraftIds] = useState<string[] | null>(null);
  // Per kind of resource, which ones the key is to reach; what is saved for a kind that isn't in here
  const [draftChoices, setDraftChoices] = useState<Record<string, ResourceScopeChoice>>({});
  const [isSaving, setIsSaving] = useState(false);

  const apiKey = apiKeys.find((key) => key.id === keyId) ?? null;
  const savedIds = apiKey ? heldKeyPermissionIds(apiKey, available.permissions) : [];
  const selectedIds = draftIds ?? savedIds;
  const savedChoices: Record<string, ResourceScopeChoice> = Object.fromEntries(
    resourceScopeTypeIds(available.permissions).map((typeId) => [
      typeId,
      apiKey ? savedResourceScopeChoice(apiKey, typeId) : { access: "all" },
    ])
  );
  const choices = { ...savedChoices, ...draftChoices };
  const changedTypeIds = Object.keys(savedChoices).filter((typeId) => !sameResourceScopeChoice(choices[typeId], savedChoices[typeId]));
  // Only the kinds one of these permissions is about
  const limitableTypes = resourceScopeTypes.resourceScopeTypes.filter((type) => type.id in savedChoices);
  const hasEmptyResourceScope = Object.values(choices).some((choice) => choice.access === "selected" && choice.resourceIds.length === 0);
  const isDirty = (draftIds !== null && !sameIds(draftIds, savedIds)) || changedTypeIds.length > 0;
  const { prompt, runUnguarded } = useUnsavedChanges(isDirty);

  const listedPermissions = available.permissions.filter((permission) => permission.id !== MANAGE_TEAM_PERMISSION);
  const canGiveManageTeam = listedPermissions.length < available.permissions.length;
  const listedSelectedIds = selectedIds.filter((id) => id !== MANAGE_TEAM_PERMISSION);
  const managesTeam = selectedIds.includes(MANAGE_TEAM_PERMISSION);
  // Limited to some resources, the key still reaches the whole team with the permissions these mark
  const notLimitedLabels = labelNotLimited(
    listedPermissions,
    limitableTypes.filter((type) => choices[type.id]?.access === "selected")
  );
  const nameOf = (permissionId: string) => {
    const permission = available.permissions.find((p) => p.id === permissionId);

    return permission ? t(permission.name) : permissionId;
  };

  const save = async () => {
    if (!teamId || !apiKey || !isDirty) {
      return;
    }
    if (hasEmptyResourceScope) {
      toast.error(t`Select at least one, or give the key access to all of them.`);
      return;
    }

    setIsSaving(true);
    try {
      const response = await apiKeysClient[":teamId"]["api-keys"][":apiKeyId"]["permissions"].$put({
        json: toPermissionInput(selectedIds, available.permissions, choices),
        param: { apiKeyId: apiKey.id, teamId },
      });
      const json = await response.json();
      if (!json.success) {
        throw new Error(stringifyActionFailure(json.errors));
      }

      const { permissionIds, resourceScopes } = json.apiKey;
      setApiKeys((keys) => keys.map((key) => (key.id === apiKey.id ? { ...key, permissionIds, resourceScopes } : key)));
      setDraftIds(null);
      setDraftChoices({});
      toast.success(t`Permissions updated`);
    } catch (error) {
      toast.error(error instanceof Error ? t(error.message) : t`Failed to update permission`);
    } finally {
      setIsSaving(false);
    }
  };

  // Throws when the key is not revoked, so the confirmation shows why
  const revoke = async () => {
    if (!teamId || !apiKey) {
      return;
    }

    const response = await apiKeysClient[":teamId"]["api-keys"][":apiKeyId"]
      .$delete({ param: { teamId, apiKeyId: apiKey.id } })
      .catch((error) => {
        console.error("Error revoking API key:", error);
        throw new Error(t`Failed to revoke API key`);
      });
    const json = await response.json();
    if (!json.success) {
      throw new Error(stringifyActionFailure(json.errors));
    }

    toast.success(t`API key revoked`);
    runUnguarded(() => navigate("/api-keys"));
  };

  const breadcrumbs = [
    { label: t`Developer` },
    { label: t`API keys`, href: "/api-keys" },
    { label: apiKey?.name ?? t`API key` },
  ];

  if (isLoading || available.status === "loading") {
    return (
      <PageTemplate breadcrumbs={breadcrumbs}>
        <div className="flex items-center justify-center py-16">
          <Loader2 className="size-6 animate-spin text-muted-foreground" />
        </div>
      </PageTemplate>
    );
  }

  if (!apiKey) {
    return (
      <PageTemplate breadcrumbs={breadcrumbs} title={t`API key not found`}>
        <div className="flex flex-col items-start gap-4">
          <p className="text-sm text-muted-foreground">{t`It may have been revoked, or it belongs to another team.`}</p>
          <ButtonLink render={<Link to="/api-keys" />} variant="outline">
            {t`Back to API keys`}
          </ButtonLink>
        </div>
      </PageTemplate>
    );
  }

  const expired = isExpired(apiKey);

  return (
    <PageTemplate
      breadcrumbs={breadcrumbs}
      controls={
        canRevoke ? (
          <ConfirmDialog
            confirmButtonText={t`Revoke`}
            description={t`Requests with "${apiKey.name}" stop working immediately. This cannot be undone.`}
            onConfirm={revoke}
            title={t`Revoke API key`}
            trigger={<Button variant="destructive">{t`Revoke`}</Button>}
          />
        ) : undefined
      }
      title={apiKey.name}
    >
      {prompt}

      <dl className="flex flex-col gap-1.5 pb-4">
        <KeyFact label={t`Status`}>
          {expired ? (
            <StatusLabel shape="outline" tone="attention">
              {t`Expired`}
            </StatusLabel>
          ) : (
            <StatusLabel>{t`Active`}</StatusLabel>
          )}
        </KeyFact>

        <KeyFact label={t`Key ID`}>
          <span className="inline-flex items-center gap-1">
            <span className="font-mono text-xs">{apiKey.id}</span>
            <CopyButton message={t`Key ID copied to clipboard`} value={apiKey.id} />
          </span>
        </KeyFact>

        <KeyFact label={t`Type`}>{apiKey.type === "jwt" ? t`JWT token` : t`Basic auth`}</KeyFact>

        {activeTeam ? (
          <KeyFact label={t`Team`}>
            <TeamLabel config={uiConfig} team={activeTeam} />
          </KeyFact>
        ) : null}

        <KeyFact label={t`Created`}>
          {user?.email ? t`${format(apiKey.createdAt, "date")} by ${user.email}` : format(apiKey.createdAt, "date")}
        </KeyFact>

        <KeyFact label={t`Expires`}>{apiKey.expiresAt ? format(apiKey.expiresAt, "dateTime") : t`never`}</KeyFact>

        <KeyFact label={t`Last used`}>
          <span className="inline-flex flex-wrap items-center gap-x-2">
            {apiKey.lastUsedAt ? format(apiKey.lastUsedAt, "dateTime") : t`never`}
            {uiConfig.activityHref && (
              <Link className="text-xs font-medium text-primary hover:underline" to={uiConfig.activityHref(apiKey.id)}>
                {t`View activity`}
              </Link>
            )}
          </span>
        </KeyFact>
        {limitableTypes.map((type) => (
          <KeyFact key={type.id} label={t(type.name)}>
            {summarizeChoice(savedChoices[type.id], type)}
          </KeyFact>
        ))}
      </dl>

      <div className="grid items-start gap-x-12 gap-y-8 lg:grid-cols-[minmax(0,1fr)_380px]">
        {canEdit ? (
          <div className="flex min-w-0 flex-col gap-6">
            <section aria-labelledby="key-permissions" className="flex flex-col gap-2.5">
              <div className="flex flex-col gap-0.5">
                <h2 className="text-base font-title" id="key-permissions">
                  {t`Permissions`}
                </h2>

                <p className="text-sm text-muted-foreground">
                  {t`${listedSelectedIds.length} of ${listedPermissions.length}. This key can only receive permissions its creator has. Nothing changes until you save.`}
                </p>
              </div>

              {available.status === "failed" ? (
                <Alert variant="warning">
                  <AlertTriangle />
                  <AlertTitle>{t`Permissions could not be loaded`}</AlertTitle>
                  <AlertDescription className="flex flex-col items-start gap-3">
                    <Button onClick={available.refetch} size="sm" variant="outline">
                      {t`Retry`}
                    </Button>
                  </AlertDescription>
                </Alert>
              ) : (
                <PermissionGroups
                  disabled={isSaving}
                  idPrefix={`key-${apiKey.id}`}
                  initialIds={savedIds}
                  notLimitedLabels={notLimitedLabels}
                  onChange={(ids) => setDraftIds(managesTeam ? [...ids, MANAGE_TEAM_PERMISSION] : ids)}
                  permissions={listedPermissions}
                  selectedIds={listedSelectedIds}
                />
              )}
            </section>

            <PermissionSaveBar
              added={selectedIds.filter((id) => !savedIds.includes(id)).map(nameOf)}
              disabled={isSaving}
              onDiscard={() => {
                setDraftIds(null);
                setDraftChoices({});
              }}
              onSave={save}
              otherChanges={changedTypeIds.map((typeId) => {
                const type = resourceScopeTypes.resourceScopeTypes.find((candidate) => candidate.id === typeId);

                return `${type ? t(type.name) : typeId}: ${summarizeChoice(choices[typeId], type)}.`;
              })}
              removed={savedIds.filter((id) => !selectedIds.includes(id)).map(nameOf)}
            />
          </div>
        ) : null}

        <div className="flex min-w-0 flex-col gap-8">
          {limitableTypes.map((type) => (
            <section aria-labelledby={`key-${type.id}`} className="flex flex-col gap-2.5" key={type.id}>
              <div className="flex flex-col gap-0.5">
                <h2 className="text-base font-title" id={`key-${type.id}`}>
                  {t(type.name)}
                  {changedTypeIds.includes(type.id) ? (
                    <span className="text-sm font-normal text-warning-foreground"> · {t`changed`}</span>
                  ) : null}
                </h2>
                {type.description ? <p className="text-sm text-muted-foreground">{t(type.description)}</p> : null}
              </div>

              <ResourceScopeChoiceField
                choice={choices[type.id]}
                disabled={isSaving}
                idPrefix={`key-${apiKey.id}`}
                onChange={(choice) => setDraftChoices((drafts) => ({ ...drafts, [type.id]: choice }))}
                resourceScopeType={type}
              />
            </section>
          ))}

          {canEdit && resourceScopeTypes.status === "failed" && Object.keys(savedChoices).length > 0 ? (
            <Alert variant="warning">
              <AlertTriangle />
              <AlertTitle>{t`The key's access could not be loaded`}</AlertTitle>
              <AlertDescription className="flex flex-col items-start gap-3">
                <span>{t`Saving keeps the access the key has now.`}</span>
                <Button onClick={resourceScopeTypes.refetch} size="sm" variant="outline">
                  {t`Retry`}
                </Button>
              </AlertDescription>
            </Alert>
          ) : null}

          {canGiveManageTeam ? (
            <section aria-labelledby="key-manage-team" className="flex flex-col gap-2.5">
              <div className="flex flex-col gap-0.5">
                <h2 className="text-base font-title" id="key-manage-team">
                  {t`Managing the team`}
                </h2>
                <p className="text-sm text-muted-foreground">
                  {t`Kept apart from the other permissions, because it reaches further than all of them.`}
                </p>
              </div>

              <ManageTeamPermission
                checked={managesTeam}
                disabled={isSaving}
                idPrefix={`key-${apiKey.id}`}
                initiallyChecked={savedIds.includes(MANAGE_TEAM_PERMISSION)}
                onChange={(checked) => setDraftIds(checked ? [...listedSelectedIds, MANAGE_TEAM_PERMISSION] : listedSelectedIds)}
                subject="key"
              />
            </section>
          ) : null}

          <section aria-labelledby="key-try-it" className="flex flex-col gap-2.5">
            <h2 className="text-base font-title" id="key-try-it">
              {t`Try it`}
            </h2>
            <TryItBlock config={uiConfig} type={apiKey.type} />
          </section>
        </div>
      </div>
    </PageTemplate>
  );
}

function KeyFact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline gap-3 text-sm">
      <dt className="w-28 shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  );
}
