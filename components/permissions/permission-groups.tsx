import { Checkbox } from "@core/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@core/components/ui/collapsible";
import { useTranslation } from "@core/hooks/use-translation";
import { cn } from "@core/lib/utils";
import { Alert, AlertDescription, AlertTitle } from "@core/components/ui/alert";
import { AlertTriangle, Check, ChevronRight, Info, Lock, Minus } from "lucide-react";
import type { FunctionComponent } from "react";

export type GroupedPermission = { description?: string; id: string; name: string; resource?: string; scope?: "global" | "team" };

type Props = {
  disabled?: boolean;
  idPrefix: string;
  /** What is saved now, so the list can mark what the selection adds and removes. */
  initialIds?: string[];
  /**
   * What marks the permissions a limit to some resources doesn't apply to, by permission id,
   * while there is such a limit: it is clear from the list that they keep reaching the whole team.
   */
  notLimitedLabels?: Record<string, string>;
  /**
   * The permissions that roles give, each with the names of those roles. They show as given and
   * can't be unticked here: a role only adds, so taking one away means changing the roles.
   */
  lockedBy?: Record<string, string[]>;
  onChange: (permissionIds: string[]) => void;
  permissions: GroupedPermission[];
  selectedIds: string[];
};

// Within a group, reading comes first, then changing, the other actions, and deleting last
const actionRank = (permissionId: string) => {
  const action = permissionId.slice(permissionId.lastIndexOf(".") + 1);

  return { delete: 3, read: 0, write: 1 }[action] ?? 2;
};

/**
 * Permissions as one list of groups, one per resource. A group's checkbox ticks
 * all of it; opening the group shows each permission with its description.
 * With `initialIds`, permissions the selection adds or removes are marked.
 */
export const PermissionGroups: FunctionComponent<Props> = ({
  disabled = false,
  idPrefix,
  initialIds,
  notLimitedLabels = {},
  lockedBy,
  onChange,
  permissions,
  selectedIds,
}) => {
  const { language, t } = useTranslation();
  const rolesGiving = (permissionId: string) => lockedBy?.[permissionId] ?? [];
  const isLocked = (permissionId: string) => rolesGiving(permissionId).length > 0;
  const isGiven = (permissionId: string) => isLocked(permissionId) || selectedIds.includes(permissionId);

  if (permissions.length === 0) {
    return <p className="text-sm text-muted-foreground">{t`No permissions are available to manage.`}</p>;
  }

  // Alphabetical by name in the user's language, with permissions without a resource last
  const resourceName = (resource: string) => (resource ? t(resource) : t`Other`);
  const resources = [...new Set(permissions.map((permission) => permission.resource ?? ""))].toSorted(
    (a, b) => Number(a === "") - Number(b === "") || resourceName(a).localeCompare(resourceName(b), language)
  );
  const changeOf = (permissionId: string) => {
    if (!initialIds || isLocked(permissionId)) return null;
    const was = initialIds.includes(permissionId);
    const is = selectedIds.includes(permissionId);

    return was === is ? null : is ? "added" : "removed";
  };

  return (
    <div className="@container flex flex-col overflow-hidden rounded-lg border">
      {resources.map((resource) => {
        const group = permissions
          .filter((permission) => (permission.resource ?? "") === resource)
          .toSorted((a, b) => actionRank(a.id) - actionRank(b.id));
        const groupIds = group.map((permission) => permission.id);
        const selectedCount = groupIds.filter(isGiven).length;
        const allSelected = selectedCount === groupIds.length;
        const freeIds = groupIds.filter((id) => !isLocked(id));
        const lockedCount = groupIds.length - freeIds.length;
        const lockingRoles = [...new Set(groupIds.flatMap(rolesGiving))];
        const added = groupIds.filter((id) => changeOf(id) === "added").length;
        const removed = groupIds.filter((id) => changeOf(id) === "removed").length;
        // Said on the group's row when it goes for all of the group
        const notLimitedLabel = groupIds.every((id) => notLimitedLabels[id] === notLimitedLabels[groupIds[0]]) ? notLimitedLabels[groupIds[0]] : undefined;
        const groupId = `${idPrefix}-${resource || "other"}`;

        return (
          <Collapsible className="border-b last:border-b-0" key={resource}>
            {/* The padding is the trigger's, so the whole row opens the group, not only its line of text */}
            <div className="flex items-center pl-4">
              <Checkbox
                aria-label={resourceName(resource)}
                checked={allSelected}
                disabled={disabled || freeIds.length === 0}
                id={groupId}
                indeterminate={!allSelected && selectedCount > 0}
                onCheckedChange={() =>
                  onChange(
                    allSelected
                      ? selectedIds.filter((id) => !freeIds.includes(id))
                      : [...new Set([...selectedIds, ...freeIds])]
                  )
                }
              />

              <CollapsibleTrigger className="group/trigger flex min-w-0 flex-1 items-center gap-3 py-3 pr-4 pl-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
                <span className="w-32 shrink-0 text-sm font-medium @md:w-56">{resourceName(resource)}</span>

                <span className="min-w-0 flex-1 text-sm text-foreground/80">
                  {allSelected ? t`All ${groupIds.length}` : t`${selectedCount} of ${groupIds.length}`}
                  {/* Stands out once the group gives something */}
                  {notLimitedLabel ? (
                    <span className={selectedCount > 0 ? "text-warning-foreground" : "text-muted-foreground"}> · {notLimitedLabel}</span>
                  ) : null}
                  {lockedCount > 0 ? (
                    <span className="text-muted-foreground">
                      {" "}
                      · {lockedCount === selectedCount ? t`via ${lockingRoles.join(", ")}` : t`${lockedCount} via ${lockingRoles.join(", ")}`}
                    </span>
                  ) : null}
                  {added > 0 ? <span className="text-warning-foreground"> · {t`${added} added`}</span> : null}
                  {removed > 0 ? <span className="text-warning-foreground"> · {t`${removed} removed`}</span> : null}
                </span>

                <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform group-data-panel-open/trigger:rotate-90" />
              </CollapsibleTrigger>
            </div>

            <CollapsibleContent className="flex flex-col gap-3 pr-4 pb-3.5 pl-11">
              {group.map((permission) => {
                const id = `${idPrefix}-${permission.id}`;
                const locked = isLocked(permission.id);
                const checked = locked || selectedIds.includes(permission.id);
                const change = changeOf(permission.id);

                return (
                  <div className="flex items-start gap-3" key={permission.id}>
                    <div className="flex h-5 items-center">
                      <Checkbox
                        checked={checked}
                        disabled={disabled || locked}
                        id={id}
                        onCheckedChange={() =>
                          onChange(checked ? selectedIds.filter((selected) => selected !== permission.id) : [...selectedIds, permission.id])
                        }
                      />
                    </div>

                    <label className="flex min-w-0 flex-col gap-0.5" htmlFor={id}>
                      <span className="text-sm font-medium">
                        {t(permission.name)}
                        {notLimitedLabels[permission.id] ? (
                          <span className={cn("font-normal", checked ? "text-warning-foreground" : "text-muted-foreground")}>
                            {" "}
                            · {notLimitedLabels[permission.id]}
                          </span>
                        ) : null}
                        {locked ? (
                          <span className="font-normal text-muted-foreground">
                            {" "}
                            · {t`via ${rolesGiving(permission.id).join(", ")}`}
                          </span>
                        ) : null}
                        {change ? (
                          <span className="font-normal text-warning-foreground">
                            {" "}
                            · {change === "added" ? t`added` : t`removed`}
                          </span>
                        ) : null}
                      </span>

                      {permission.description ? (
                        <span className="text-xs text-muted-foreground">{t(permission.description)}</span>
                      ) : null}
                    </label>
                  </div>
                );
              })}
            </CollapsibleContent>
          </Collapsible>
        );
      })}
    </div>
  );
};

/** Managing the team reaches further than every other permission, so it is chosen apart from the list. */
export const MANAGE_TEAM_PERMISSION = "core.team.manage";

type ManageTeamProps = {
  checked: boolean;
  disabled?: boolean;
  /** Whether it is saved now, so the row can mark a change. Leave out where nothing is saved yet. */
  initiallyChecked?: boolean;
  idPrefix: string;
  onChange: (checked: boolean) => void;
  /**
   * The member is the team's only manager, and whether the page is their own. A team always
   * keeps a manager, so this can't be unticked until someone else has it.
   */
  onlyManager?: "other" | "self";
  /** Who gets it: "member" warns about a person, "key" about anyone holding the key. */
  subject: "key" | "member";
};

/** The Manage team permission, with what it allows and a warning about how far it reaches. */
export const ManageTeamPermission: FunctionComponent<ManageTeamProps> = ({
  checked,
  disabled = false,
  initiallyChecked,
  idPrefix,
  onChange,
  onlyManager,
  subject,
}) => {
  const { t } = useTranslation();
  const id = `${idPrefix}-${MANAGE_TEAM_PERMISSION}`;
  const locked = Boolean(onlyManager) && checked;
  const changed = initiallyChecked !== undefined && initiallyChecked !== checked;

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-start gap-3 rounded-lg border px-4 py-3">
        <div className="flex h-5 items-center">
          <Checkbox checked={checked} disabled={disabled || locked} id={id} onCheckedChange={(value) => onChange(value === true)} />
        </div>

        <label className="flex min-w-0 flex-1 flex-col gap-0.5" htmlFor={id}>
          <span className="text-sm font-medium">
            {t`Manage team`}
            {changed ? <span className="font-normal text-warning-foreground"> · {checked ? t`added` : t`removed`}</span> : null}
          </span>

          <span className="text-xs text-muted-foreground">
            {t`Invite and remove people, and change anyone's permissions, including their own`}
          </span>
        </label>

        {locked ? (
          <span className="flex shrink-0 items-center gap-1 text-sm text-muted-foreground">
            <Lock aria-hidden className="size-3.5" />
            {t`Only manager`}
          </span>
        ) : (
          <span className="shrink-0 text-sm text-warning-foreground">{t`Full control`}</span>
        )}
      </div>

      {locked ? (
        <Alert>
          <Info />

          <AlertTitle>{onlyManager === "self" ? t`You're the only team manager` : t`The only team manager`}</AlertTitle>

          <AlertDescription>
            {onlyManager === "self"
              ? t`A team always keeps a manager, so you can't untick this or leave the team. Give Manage team to another member first.`
              : t`A team always keeps a manager, so this can't be unticked and the member can't be removed. Give Manage team to another member first.`}
          </AlertDescription>
        </Alert>
      ) : (
      <Alert variant="warning">
        <AlertTriangle />

        {subject === "member" ? (
          <>
            <AlertTitle>{t`Only for people you'd trust with the whole team`}</AlertTitle>

            <AlertDescription>
              {t`A team manager can give themselves every permission on this page, invite accounts of their own and remove you.`}
            </AlertDescription>
          </>
        ) : (
          <>
            <AlertTitle>{t`Only when a system has to run the team`}</AlertTitle>

            <AlertDescription>
              {t`Anyone with this key's secret can invite accounts of their own, change everyone's permissions and remove you.`}
            </AlertDescription>
          </>
        )}
      </Alert>
      )}
    </div>
  );
};

/**
 * What a set of permissions covers, in a few words for a list: "Everything",
 * "Everything but Billing", or the groups it reaches, such as "Companies, Documents +3".
 * Global permissions it holds follow by name, such as "Everything + Support".
 */
export const usePermissionSummary = () => {
  const { language, t } = useTranslation();

  const summarizeTeam = (allPermissions: GroupedPermission[], selectedIds: string[]) => {
    // Managing the team is marked on its own wherever a set is summarized, so the words leave it out
    const managesTeam = selectedIds.includes(MANAGE_TEAM_PERMISSION);
    const canManageTeam = allPermissions.some((permission) => permission.id === MANAGE_TEAM_PERMISSION);
    const permissions = allPermissions.filter((permission) => permission.id !== MANAGE_TEAM_PERMISSION);
    const held = permissions.filter((permission) => selectedIds.includes(permission.id));
    if (held.length === 0) {
      return managesTeam ? t`Only managing the team` : t`Nothing`;
    }

    if (held.length === permissions.length) {
      return managesTeam || !canManageTeam ? t`Everything` : t`Everything but managing the team`;
    }

    const resourceName = (resource: string) => (resource ? t(resource) : t`Other`);
    const resources = [...new Set(permissions.map((permission) => permission.resource ?? ""))];
    const heldIn = (resource: string) =>
      permissions.filter((permission) => (permission.resource ?? "") === resource && selectedIds.includes(permission.id)).length;
    const sizeOf = (resource: string) => permissions.filter((permission) => (permission.resource ?? "") === resource).length;
    const byName = (a: string, b: string) => resourceName(a).localeCompare(resourceName(b), language);
    const untouched = resources.filter((resource) => heldIn(resource) === 0).toSorted(byName);
    const partial = resources.filter((resource) => heldIn(resource) > 0 && heldIn(resource) < sizeOf(resource));

    // Nearly everything reads best as what is left out
    if (partial.length === 0 && untouched.length <= 2) {
      return t`Everything but ${untouched.map(resourceName).join(", ")}`;
    }

    // Groups it fully covers come first, then the ones it reaches in part
    const reached = resources
      .filter((resource) => heldIn(resource) > 0)
      .toSorted((a, b) => Number(partial.includes(a)) - Number(partial.includes(b)) || byName(a, b))
      .map(resourceName);

    return reached.length > 2 ? `${reached.slice(0, 2).join(", ")} +${reached.length - 2}` : reached.join(", ");
  };

  return (allPermissions: GroupedPermission[], selectedIds: string[]) => {
    // A global permission reaches beyond the team, so "Everything" is about the team's permissions alone
    const teamPermissions = allPermissions.filter((permission) => permission.scope !== "global");
    const globalNames = allPermissions
      .filter((permission) => permission.scope === "global" && selectedIds.includes(permission.id))
      .map((permission) => t(permission.name));
    if (globalNames.length === 0) {
      return summarizeTeam(teamPermissions, selectedIds);
    }

    const holdsTeamPermission = teamPermissions.some((permission) => selectedIds.includes(permission.id));

    return holdsTeamPermission
      ? `${summarizeTeam(teamPermissions, selectedIds)} + ${globalNames.join(", ")}`
      : globalNames.join(", ");
  };
};

/**
 * A set of permissions to read, not to change: a summary, then every group
 * with each of its permissions, marked as held or not.
 */
export const PermissionOverview: FunctionComponent<{ permissions: GroupedPermission[]; selectedIds: string[] }> = ({
  permissions,
  selectedIds,
}) => {
  const { language, t } = useTranslation();
  const summarize = usePermissionSummary();
  const resourceName = (resource: string) => (resource ? t(resource) : t`Other`);
  const resources = [...new Set(permissions.map((permission) => permission.resource ?? ""))].toSorted(
    (a, b) => Number(a === "") - Number(b === "") || resourceName(a).localeCompare(resourceName(b), language)
  );
  // Counted like the pages that set them: managing the team is named on its own, not in the count.
  const countedPermissions = permissions.filter((permission) => permission.id !== MANAGE_TEAM_PERMISSION);
  const heldCount = countedPermissions.filter((permission) => selectedIds.includes(permission.id)).length;

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm">
        <span className="font-medium">{summarize(permissions, selectedIds)}</span>
        <span className="text-muted-foreground"> · {t`${heldCount} of ${countedPermissions.length}`}</span>
        {selectedIds.includes(MANAGE_TEAM_PERMISSION) && (
          <span className="text-warning-foreground"> · {t`manages the team`}</span>
        )}
      </p>

      <div className="flex flex-col gap-4">
        {resources.map((resource) => {
          const group = permissions
            .filter((permission) => (permission.resource ?? "") === resource)
            .toSorted((a, b) => actionRank(a.id) - actionRank(b.id));
          const held = group.filter((permission) => selectedIds.includes(permission.id)).length;
          const headingId = `permission-overview-${resource || "other"}`;

          return (
            <section aria-labelledby={headingId} className="flex flex-col gap-1.5" key={resource}>
              <div className="flex items-baseline justify-between gap-3">
                <h3 className="text-sm font-medium" id={headingId}>
                  {resourceName(resource)}
                </h3>
                <span className="text-xs text-muted-foreground">
                  {held === group.length ? t`All ${group.length}` : t`${held} of ${group.length}`}
                </span>
              </div>

              <ul className="flex flex-col gap-1">
                {group.map((permission) => {
                  const isHeld = selectedIds.includes(permission.id);
                  const isManageTeam = permission.id === MANAGE_TEAM_PERMISSION;

                  return (
                    <li
                      className={cn(
                        "flex items-start gap-2 text-sm",
                        !isHeld && "text-muted-foreground",
                        isHeld && isManageTeam && "text-warning-foreground"
                      )}
                      key={permission.id}
                      title={permission.description ? t(permission.description) : undefined}
                    >
                      {isHeld ? (
                        <Check aria-hidden className="mt-0.5 size-3.5 shrink-0 text-primary" />
                      ) : (
                        <Minus aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                      )}
                      <span>
                        {t(permission.name)}
                        <span className="sr-only">{isHeld ? t`, given` : t`, not given`}</span>
                      </span>
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </div>
    </div>
  );
};
