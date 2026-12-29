import { RequirePermission } from "@core/components/no-access";
import {
  apiKeysClient,
  CredentialField,
  defaultKeyPermissionIds,
  EMPTY_API_KEYS_UI_CONFIG,
  type NewKey,
  toPermissionInput,
  TryItBlock,
  useAvailableKeyPermissions,
  useCreationPermission,
  useResourceScopeTypes,
} from "@core/components/api-keys/api-key-shared";
import { ResourceScopeChoiceField, useNotLimitedLabels, type ResourceScopeChoice } from "@core/components/permissions/resource-scope-choice";
import { AsyncButton } from "@core/components/async-button";
import { FormField } from "@core/components/form-section";
import { PageTemplate } from "@core/components/page-template";
import {
  MANAGE_TEAM_PERMISSION,
  ManageTeamPermission,
  PermissionGroups,
} from "@core/components/permissions/permission-groups";
import { Alert, AlertDescription, AlertTitle } from "@core/components/ui/alert";
import { Button, ButtonLink } from "@core/components/ui/button";
import { Checkbox } from "@core/components/ui/checkbox";
import { Input } from "@core/components/ui/input";
import { Label } from "@core/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@core/components/ui/select";
import { toast } from "@core/components/ui/sonner";
import { useDateFormat } from "@core/hooks/use-date-format";
import { useTranslation } from "@core/hooks/use-translation";
import { useUnsavedChanges } from "@core/hooks/use-unsaved-changes";
import { useActiveTeam } from "@core/hooks/user";
import { MAX_API_KEY_EXPIRES_IN_SECONDS } from "@core/lib/api-key-expiry";
import { API_KEYS_UI_CONFIG, type ApiKeysUIConfig } from "@core/lib/api-keys-ui-config";
import { useUIConfig } from "@core/lib/ui-config-store";
import { stringifyActionFailure } from "@recommand/lib/utils";
import { AlertCircle, AlertTriangle, Loader2 } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router";

export default function Page() {
  return (
    <RequirePermission permission="core.api_keys.write">
      <NewApiKeyPage />
    </RequirePermission>
  );
}

function NewApiKeyPage() {
  const { t } = useTranslation();
  const labelNotLimited = useNotLimitedLabels();
  const { format } = useDateFormat();
  const navigate = useNavigate();
  const activeTeam = useActiveTeam();
  const teamId = activeTeam?.id;
  const uiConfig = useUIConfig<ApiKeysUIConfig>(API_KEYS_UI_CONFIG, EMPTY_API_KEYS_UI_CONFIG);
  const creationPermission = useCreationPermission(teamId);
  const available = useAvailableKeyPermissions(teamId);
  const resourceScopeTypes = useResourceScopeTypes(teamId);

  const [name, setName] = useState("");
  const [keyType, setKeyType] = useState<"basic" | "jwt">("basic");
  // A JWT key always expires; a Basic key only when its creator asks for it
  const [basicKeyExpires, setBasicKeyExpires] = useState(false);
  const [expirationDuration, setExpirationDuration] = useState("24");
  const [expirationUnit, setExpirationUnit] = useState<"hours" | "days">("hours");
  // `null` until the user changes the permissions, meaning the default
  const [permissionIds, setPermissionIds] = useState<string[] | null>(null);
  // Per kind of resource, which ones the key reaches; the whole team for a kind that isn't in here
  const [resourceScopeChoices, setResourceScopeChoices] = useState<Record<string, ResourceScopeChoice>>({});
  // The key once it is created, with its secret, which is shown on this page only
  const [created, setCreated] = useState<(NewKey & { name: string }) | null>(null);

  const hasExpiration = keyType === "jwt" || basicKeyExpires;
  const expiresInSeconds =
    parseInt(expirationDuration.trim(), 10) * (expirationUnit === "days" ? 86_400 : 3_600);
  // The server refuses a key that would last longer, so the form says so first
  const isExpirationTooLong = hasExpiration && expiresInSeconds > MAX_API_KEY_EXPIRES_IN_SECONDS;
  // A whole number of at least 1; the form says so rather than only disable Create key
  const isExpirationNotAWholeNumber =
    hasExpiration && !(/^\d+$/.test(expirationDuration.trim()) && parseInt(expirationDuration.trim(), 10) > 0);
  const isValidExpiration = !hasExpiration || (!isExpirationNotAWholeNumber && !isExpirationTooLong);

  const selectedIds = permissionIds ?? defaultKeyPermissionIds(available.permissions);
  const listedPermissions = available.permissions.filter((permission) => permission.id !== MANAGE_TEAM_PERMISSION);
  const canGiveManageTeam = listedPermissions.length < available.permissions.length;
  const listedSelectedIds = selectedIds.filter((id) => id !== MANAGE_TEAM_PERMISSION);
  const managesTeam = selectedIds.includes(MANAGE_TEAM_PERMISSION);
  // Only the kinds one of these permissions is about
  const limitableTypes = resourceScopeTypes.resourceScopeTypes.filter((type) =>
    available.permissions.some((permission) => permission.resourceScopeType === type.id)
  );
  const permissionInput = toPermissionInput(selectedIds, available.permissions, resourceScopeChoices);
  // Limited to some resources, the key still reaches the whole team with the permissions these mark
  const notLimitedLabels = labelNotLimited(
    listedPermissions,
    limitableTypes.filter((type) => resourceScopeChoices[type.id]?.access === "selected")
  );
  // Limited to resources without any of them, the key would reach nothing
  const hasEmptyResourceScope = Object.values(resourceScopeChoices).some(
    (choice) => choice.access === "selected" && choice.resourceIds.length === 0
  );

  const canCreate =
    Boolean(teamId) &&
    creationPermission.status === "permitted" &&
    available.status === "loaded" &&
    Boolean(name.trim()) &&
    isValidExpiration &&
    !hasEmptyResourceScope;

  const isFormDirty =
    created === null && (name.trim() !== "" || permissionIds !== null || Object.keys(resourceScopeChoices).length > 0);
  // Leaving loses the secret for good, or what was filled in, so it asks first
  const { prompt, runUnguarded } = useUnsavedChanges(created !== null || isFormDirty, {
    prompt: created
      ? {
          title: t`Leave without the secret?`,
          description: t`The secret of this key is shown only once. Without it, the key cannot be used.`,
          confirmButtonText: t`Leave`,
          cancelButtonText: t`Back to the secret`,
        }
      : undefined,
  });

  const create = async () => {
    if (!teamId || !canCreate) {
      return;
    }

    const response = await apiKeysClient[":teamId"]["api-keys"].$post({
      param: { teamId },
      json: {
        name: name.trim(),
        type: keyType,
        expiresInSeconds: hasExpiration ? expiresInSeconds : undefined,
        // Sent also without a choice: the server's own default would include managing the team
        ...permissionInput,
      },
    });
    const json = await response.json();
    if (!json.success) {
      toast.error(t`Could not create API key: ${stringifyActionFailure(json.errors)}`);
      return;
    }

    const expiresAt = json.apiKey.expiresAt ? new Date(json.apiKey.expiresAt) : null;
    if (keyType === "basic" && "secret" in json.apiKey) {
      setCreated({ id: json.apiKey.id, name: json.apiKey.name, type: "basic", secret: json.apiKey.secret, expiresAt });
    } else if (keyType === "jwt" && "jwt" in json.apiKey && expiresAt) {
      setCreated({ id: json.apiKey.id, name: json.apiKey.name, type: "jwt", jwt: json.apiKey.jwt, expiresAt });
    } else {
      runUnguarded(() => navigate(`/api-keys?key=${json.apiKey.id}`));
    }
    toast.success(t`API key created successfully`);
  };

  const breadcrumbs = [
    { label: t`Developer` },
    { label: t`API keys`, href: "/api-keys" },
    { label: created ? created.name : t`New key` },
  ];

  if (created) {
    return (
      <PageTemplate
        breadcrumbs={breadcrumbs}
        description={t`It is shown once. Store it in your secret manager. Lost it? Create a new key and revoke this one.`}
        title={t`Copy the secret now`}
      >
        {prompt}

        <div className="flex max-w-2xl flex-col gap-6">
          <div className="rounded-xl bg-code">
            <div className="dark flex flex-col gap-3 p-5 text-foreground">
              <CredentialField label={t`Key ID`} value={created.id} message={t`Key ID copied to clipboard`} />
              <div className="h-px bg-border" />
              {created.type === "basic" ? (
                <CredentialField label={t`Secret`} value={created.secret} message={t`Secret copied to clipboard`} />
              ) : (
                <CredentialField label={t`JWT token`} value={created.jwt} message={t`JWT token copied to clipboard`} />
              )}
              <div className="h-px bg-border" />
              {/* Ready to paste into a client that asks for a header rather than a key ID and secret */}
              <CredentialField
                label={t`Authorization header`}
                value={
                  created.type === "basic"
                    ? `Authorization: Basic ${btoa(`${created.id}:${created.secret}`)}`
                    : `Authorization: Bearer ${created.jwt}`
                }
                message={t`Authorization header copied to clipboard`}
              />
              {created.expiresAt ? (
                <span className="text-xs text-muted-foreground">{t`Expires ${format(created.expiresAt, "dateTime")}`}</span>
              ) : null}
            </div>
          </div>

          <section className="flex flex-col gap-2.5">
            <h2 className="text-base font-title">{t`Try it`}</h2>
            <TryItBlock config={uiConfig} type={created.type} />
          </section>

          <div className="flex">
            <Button onClick={() => runUnguarded(() => navigate(`/api-keys?key=${created.id}`))} size="lg">
              {t`I have stored it`}
            </Button>
          </div>
        </div>
      </PageTemplate>
    );
  }

  return (
    <PageTemplate
      breadcrumbs={breadcrumbs}
      description={t`Give each key a name that says which system uses it. The secret is shown once, right after you create the key.`}
      title={t`Create API key`}
    >
      {prompt}

      {creationPermission.status === "restricted" || creationPermission.status === "check_failed" ? (
        <Alert className="max-w-2xl" variant="warning">
          <AlertCircle />
          <AlertTitle>{t`API key creation not available`}</AlertTitle>
          <AlertDescription>
            {creationPermission.status === "restricted" && creationPermission.reason === "client_assertion_enabled"
              ? t`API key creation in the dashboard is disabled because JWT-based token flow with assertion is enabled for this team. Keys can only be created via the API using a signed JWT assertion. Contact support if you have any questions.`
              : creationPermission.status === "restricted"
                ? t`The selected team could not be found. Try switching teams or contact support if the problem persists.`
                : t`We could not determine whether API key creation is available for this team. Please refresh the page or contact support if the problem persists.`}
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="grid items-start gap-x-12 gap-y-8 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="flex min-w-0 flex-col gap-8">
          <section aria-labelledby="new-key-details" className="flex flex-col gap-4">
            <h2 className="text-base font-title" id="new-key-details">
              {t`Key`}
            </h2>

            <div className="flex max-w-md flex-col gap-4">
              <FormField label={t`Name`} htmlFor="api-key-name">
                <Input
                  autoComplete="off"
                  autoFocus
                  id="api-key-name"
                  onChange={(event) => setName(event.target.value)}
                  placeholder={t`Such as "ERP production"`}
                  required
                  value={name}
                />
              </FormField>

              <FormField label={t`Type`} htmlFor="key-type">
                <Select onValueChange={(value) => setKeyType(value as "basic" | "jwt")} value={keyType}>
                  <SelectTrigger className="w-full" id="key-type">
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

              {hasExpiration ? (
                <FormField
                  error={
                    isExpirationNotAWholeNumber
                      ? expirationUnit === "days"
                        ? t`Enter a whole number of days from 1.`
                        : t`Enter a whole number of hours from 1.`
                      : isExpirationTooLong
                        ? t`An API key can last at most 100 years.`
                        : undefined
                  }
                  htmlFor="expiration-duration"
                  label={t`Expires after`}
                >
                  <div className="flex items-center gap-2">
                    <Input
                      aria-invalid={isExpirationNotAWholeNumber || isExpirationTooLong || undefined}
                      id="expiration-duration"
                      inputMode="numeric"
                      onChange={(event) => setExpirationDuration(event.target.value)}
                      type="text"
                      value={expirationDuration}
                    />
                    <Select onValueChange={(value) => setExpirationUnit(value as "hours" | "days")} value={expirationUnit}>
                      <SelectTrigger aria-label={t`Unit`} className="w-[120px]" id="expiration-unit">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="hours">{t`Hours`}</SelectItem>
                        <SelectItem value="days">{t`Days`}</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </FormField>
              ) : null}
            </div>
          </section>

          <section aria-labelledby="new-key-permissions" className="flex flex-col gap-2.5">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div className="flex flex-col gap-0.5">
                <h2 className="text-base font-title" id="new-key-permissions">
                  {t`Permissions`}
                </h2>

                <p className="text-sm text-muted-foreground">
                  {available.status === "loaded"
                    ? t`${listedSelectedIds.length} of ${listedPermissions.length}. A key can only receive permissions you have. Give it only what the system that uses it needs.`
                    : t`A key can only receive permissions you have.`}
                </p>
              </div>

              {available.status === "loaded" ? (
                <div className="flex shrink-0 gap-2">
                  <Button
                    onClick={() =>
                      setPermissionIds([
                        ...listedPermissions.map((permission) => permission.id),
                        ...(managesTeam ? [MANAGE_TEAM_PERMISSION] : []),
                      ])
                    }
                    size="sm"
                    variant="outline"
                  >
                    {t`Select all`}
                  </Button>
                  <Button
                    onClick={() => setPermissionIds(managesTeam ? [MANAGE_TEAM_PERMISSION] : [])}
                    size="sm"
                    variant="outline"
                  >
                    {t`Select none`}
                  </Button>
                </div>
              ) : null}
            </div>

            {available.status === "loaded" ? (
              <PermissionGroups
                idPrefix="new-key"
                notLimitedLabels={notLimitedLabels}
                onChange={(ids) => setPermissionIds(managesTeam ? [...ids, MANAGE_TEAM_PERMISSION] : ids)}
                permissions={listedPermissions}
                selectedIds={listedSelectedIds}
              />
            ) : available.status === "failed" ? (
              <Alert variant="warning">
                <AlertTriangle />
                <AlertTitle>{t`Permissions could not be loaded`}</AlertTitle>
                <AlertDescription className="flex flex-col items-start gap-3">
                  <span>{t`A key can only be created once it's clear which permissions it gets.`}</span>
                  <Button onClick={available.refetch} size="sm" variant="outline">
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
          </section>

          <div className="sticky bottom-0 flex flex-wrap items-center justify-between gap-4 border-t bg-background py-4">
            <p className="max-w-sm text-xs text-muted-foreground">
              {/* Counted as above the list, with managing the team said apart */}
              {available.status === "loaded"
                ? managesTeam
                  ? t`The key gets ${listedSelectedIds.length} of ${listedPermissions.length} permissions and can manage the team. You can change them later.`
                  : t`The key gets ${listedSelectedIds.length} of ${listedPermissions.length} permissions. You can change them later.`
                : null}
            </p>

            <div className="flex shrink-0 gap-2">
              <ButtonLink render={<Link to="/api-keys" />} size="lg" variant="outline">
                {t`Cancel`}
              </ButtonLink>
              <AsyncButton disabled={!canCreate} onClick={create} size="lg">
                {t`Create key`}
              </AsyncButton>
            </div>
          </div>
        </div>

        <div className="flex min-w-0 flex-col gap-8">
          {limitableTypes.map((type) => (
            <section aria-labelledby={`new-key-${type.id}`} className="flex flex-col gap-2.5" key={type.id}>
              <div className="flex flex-col gap-0.5">
                <h2 className="text-base font-title" id={`new-key-${type.id}`}>
                  {t(type.name)}
                </h2>
                {type.description ? <p className="text-sm text-muted-foreground">{t(type.description)}</p> : null}
              </div>

              <ResourceScopeChoiceField
                choice={resourceScopeChoices[type.id] ?? { access: "all" }}
                idPrefix="new-key"
                onChange={(choice) => setResourceScopeChoices((choices) => ({ ...choices, [type.id]: choice }))}
                resourceScopeType={type}
              />
            </section>
          ))}

          {canGiveManageTeam ? (
            <section aria-labelledby="new-key-manage-team" className="flex flex-col gap-2.5">
              <div className="flex flex-col gap-0.5">
                <h2 className="text-base font-title" id="new-key-manage-team">
                  {t`Managing the team`}
                </h2>
                <p className="text-sm text-muted-foreground">
                  {t`Kept apart from the other permissions, because it reaches further than all of them.`}
                </p>
              </div>

              <ManageTeamPermission
                checked={managesTeam}
                idPrefix="new-key"
                onChange={(checked) => setPermissionIds(checked ? [...listedSelectedIds, MANAGE_TEAM_PERMISSION] : listedSelectedIds)}
                subject="key"
              />
            </section>
          ) : null}
        </div>
      </div>
    </PageTemplate>
  );
}
