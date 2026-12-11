import { Checkbox } from "@core/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@core/components/ui/collapsible";
import { useTranslation } from "@core/hooks/use-translation";
import { cn } from "@core/lib/utils";
import { Alert, AlertDescription, AlertTitle } from "@core/components/ui/alert";
import { AlertTriangle, ChevronRight } from "lucide-react";
import type { FunctionComponent } from "react";

export type GroupedPermission = { description?: string; id: string; name: string; resource?: string };

type Props = {
  disabled?: boolean;
  idPrefix: string;
  /** What is saved now, so the list can mark what the selection adds and removes. */
  initialIds?: string[];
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
  onChange,
  permissions,
  selectedIds,
}) => {
  const { language, t } = useTranslation();

  if (permissions.length === 0) {
    return <p className="text-sm text-muted-foreground">{t`No permissions are available to manage.`}</p>;
  }

  // Alphabetical by name in the user's language, with permissions without a resource last
  const resourceName = (resource: string) => (resource ? t(resource) : t`Other`);
  const resources = [...new Set(permissions.map((permission) => permission.resource ?? ""))].toSorted(
    (a, b) => Number(a === "") - Number(b === "") || resourceName(a).localeCompare(resourceName(b), language)
  );
  const changeOf = (permissionId: string) => {
    if (!initialIds) return null;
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
        const selectedCount = groupIds.filter((id) => selectedIds.includes(id)).length;
        const allSelected = selectedCount === groupIds.length;
        const added = groupIds.filter((id) => changeOf(id) === "added").length;
        const removed = groupIds.filter((id) => changeOf(id) === "removed").length;
        const groupId = `${idPrefix}-${resource || "other"}`;

        return (
          <Collapsible className="border-b last:border-b-0" key={resource}>
            <div className="flex items-center gap-3 px-4 py-3">
              <Checkbox
                aria-label={resourceName(resource)}
                checked={allSelected}
                disabled={disabled}
                id={groupId}
                indeterminate={!allSelected && selectedCount > 0}
                onCheckedChange={() =>
                  onChange(
                    allSelected
                      ? selectedIds.filter((id) => !groupIds.includes(id))
                      : [...new Set([...selectedIds, ...groupIds])]
                  )
                }
              />

              <CollapsibleTrigger className="group/trigger flex min-w-0 flex-1 items-center gap-3 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <span className="w-32 shrink-0 text-sm font-medium @md:w-56">{resourceName(resource)}</span>

                <span className="min-w-0 flex-1 text-sm text-foreground/80">
                  {allSelected ? t`All ${groupIds.length}` : t`${selectedCount} of ${groupIds.length}`}
                  {added > 0 ? <span className="text-warning-foreground"> · {t`${added} added`}</span> : null}
                  {removed > 0 ? <span className="text-warning-foreground"> · {t`${removed} removed`}</span> : null}
                </span>

                <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform group-data-panel-open/trigger:rotate-90" />
              </CollapsibleTrigger>
            </div>

            <CollapsibleContent className="flex flex-col gap-3 pr-4 pb-3.5 pl-11">
              {group.map((permission) => {
                const id = `${idPrefix}-${permission.id}`;
                const checked = selectedIds.includes(permission.id);
                const change = changeOf(permission.id);

                return (
                  <div className="flex items-start gap-3" key={permission.id}>
                    <div className="flex h-5 items-center">
                      <Checkbox
                        checked={checked}
                        disabled={disabled}
                        id={id}
                        onCheckedChange={() =>
                          onChange(checked ? selectedIds.filter((selected) => selected !== permission.id) : [...selectedIds, permission.id])
                        }
                      />
                    </div>

                    <label className={cn("flex min-w-0 flex-col gap-0.5", !disabled && "cursor-pointer")} htmlFor={id}>
                      <span className="text-sm font-medium">
                        {t(permission.name)}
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
  subject,
}) => {
  const { t } = useTranslation();
  const id = `${idPrefix}-${MANAGE_TEAM_PERMISSION}`;
  const changed = initiallyChecked !== undefined && initiallyChecked !== checked;

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-start gap-3 rounded-lg border px-4 py-3">
        <div className="flex h-5 items-center">
          <Checkbox checked={checked} disabled={disabled} id={id} onCheckedChange={(value) => onChange(value === true)} />
        </div>

        <label className={cn("flex min-w-0 flex-1 flex-col gap-0.5", !disabled && "cursor-pointer")} htmlFor={id}>
          <span className="text-sm font-medium">
            {t`Manage team`}
            {changed ? <span className="font-normal text-warning-foreground"> · {checked ? t`added` : t`removed`}</span> : null}
          </span>

          <span className="text-xs text-muted-foreground">
            {t`Invite and remove people, and change anyone's permissions, including their own`}
          </span>
        </label>

        <span className="shrink-0 text-sm text-warning-foreground">{t`Full control`}</span>
      </div>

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
    </div>
  );
};
