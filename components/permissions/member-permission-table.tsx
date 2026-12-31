import { useResourceGroups, type GroupedPermission } from "@core/components/permissions/permission-groups";
import { Checkbox } from "@core/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@core/components/ui/collapsible";
import { useTranslation } from "@core/hooks/use-translation";
import { cn } from "@core/lib/utils";
import { Check, ChevronRight } from "lucide-react";

type Props = {
  disabled?: boolean;
  /** The permissions the member's roles give, each with the names of those roles. */
  givenByRoles: Record<string, string[]>;
  /** What is given individually now, so the table can mark what the selection adds and removes. */
  initialIds: string[];
  onChange: (permissionIds: string[]) => void;
  permissions: GroupedPermission[];
  /** What is given individually. */
  selectedIds: string[];
};

// Every row ends with this column, so it lines up without a table around the collapsible groups
const ROLES_COLUMN = "hidden w-44 shrink-0 pr-3 @md:block";

/**
 * What a member can do, with the two ways they can get it side by side: individually, which is
 * ticked here, and from their roles, which is only shown here. A permission can be given both ways,
 * so it can be given individually before a role that gives it is taken away.
 */
export function MemberPermissionTable({ disabled = false, givenByRoles, initialIds, onChange, permissions, selectedIds }: Props) {
  const { t } = useTranslation();
  const groups = useResourceGroups(permissions);
  const rolesGiving = (ids: string[]) => [...new Set(ids.flatMap((id) => givenByRoles[id] ?? []))].join(", ");

  return (
    <div className="@container overflow-hidden rounded-lg border">
      <div className="flex h-table-head items-center border-b pr-8 pl-4 text-table-head text-muted-foreground [text-transform:var(--table-head-transform)]">
        <span className="min-w-0 flex-1">{t`Granted individually`}</span>
        <span className={ROLES_COLUMN}>{t`From roles`}</span>
      </div>

      {groups.map((group) => {
        const ids = group.permissions.map((permission) => permission.id);
        const selectedCount = ids.filter((id) => selectedIds.includes(id)).length;
        const allSelected = selectedCount === ids.length;
        const fromRolesCount = ids.filter((id) => givenByRoles[id]).length;
        const fromRoles = fromRolesCount === ids.length ? t`All ${ids.length}` : t`${fromRolesCount} of ${ids.length}`;
        const added = ids.filter((id) => selectedIds.includes(id) && !initialIds.includes(id)).length;
        const removed = ids.filter((id) => !selectedIds.includes(id) && initialIds.includes(id)).length;

        return (
          <Collapsible className="border-b last:border-b-0" key={group.resource}>
            {/* The padding is the trigger's, so the whole row opens the group, not only its line of text */}
            <div className="flex items-center pl-4">
              <Checkbox
                aria-label={t`${group.name} individually`}
                checked={allSelected}
                disabled={disabled}
                indeterminate={!allSelected && selectedCount > 0}
                onCheckedChange={() =>
                  onChange(allSelected ? selectedIds.filter((id) => !ids.includes(id)) : [...new Set([...selectedIds, ...ids])])
                }
              />

              <CollapsibleTrigger className="group/trigger flex min-w-0 flex-1 items-center py-3 pr-4 pl-3 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
                <span className="flex min-w-0 flex-1 flex-col gap-0.5 pr-3">
                  <span>
                    <span className="mr-2 font-medium">{group.name}</span>
                    <span className="text-muted-foreground">
                      {allSelected ? t`All ${ids.length}` : t`${selectedCount} of ${ids.length}`}
                    </span>
                    {added > 0 ? <span className="text-warning-foreground"> · {t`${added} added`}</span> : null}
                    {removed > 0 ? <span className="text-warning-foreground"> · {t`${removed} removed`}</span> : null}
                  </span>
                  {fromRolesCount > 0 ? (
                    <span className="text-xs text-muted-foreground @md:hidden">
                      {t`From roles`}: {fromRoles}
                    </span>
                  ) : null}
                </span>
                <span className={cn(ROLES_COLUMN, "truncate text-muted-foreground")}>
                  {fromRolesCount > 0 ? (
                    <>
                      {fromRoles}
                      {/* The rows of an open group name the roles themselves */}
                      <span className="group-data-panel-open/trigger:hidden"> · {rolesGiving(ids)}</span>
                    </>
                  ) : null}
                </span>
                <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform group-data-panel-open/trigger:rotate-90" />
              </CollapsibleTrigger>
            </div>

            <CollapsibleContent className="flex flex-col gap-3 pr-8 pb-3.5 pl-11">
              {group.permissions.map((permission) => {
                const id = `member-${permission.id}`;
                const checked = selectedIds.includes(permission.id);
                const roleNames = rolesGiving([permission.id]);

                return (
                  <div className="flex items-start text-sm" key={permission.id}>
                    <div className="mr-3 flex h-5 items-center">
                      <Checkbox
                        checked={checked}
                        disabled={disabled}
                        id={id}
                        onCheckedChange={() =>
                          onChange(checked ? selectedIds.filter((selected) => selected !== permission.id) : [...selectedIds, permission.id])
                        }
                      />
                    </div>

                    <label className="flex min-w-0 flex-1 flex-col gap-0.5 pr-3" htmlFor={id}>
                      <span className="font-medium">
                        {t(permission.name)}
                        {checked !== initialIds.includes(permission.id) ? (
                          <span className="font-normal text-warning-foreground"> · {checked ? t`added` : t`removed`}</span>
                        ) : null}
                      </span>
                      {permission.description ? <span className="text-xs text-muted-foreground">{t(permission.description)}</span> : null}
                      {roleNames ? (
                        <span className="text-xs text-muted-foreground @md:hidden">
                          {t`From roles`}: {roleNames}
                        </span>
                      ) : null}
                    </label>

                    <span className={ROLES_COLUMN}>
                      {roleNames ? (
                        <span className="flex items-center gap-1.5">
                          <Check aria-hidden className="size-3.5 shrink-0 text-primary" />
                          <span className="truncate" title={roleNames}>
                            {roleNames}
                          </span>
                        </span>
                      ) : null}
                    </span>
                  </div>
                );
              })}
            </CollapsibleContent>
          </Collapsible>
        );
      })}
    </div>
  );
}
