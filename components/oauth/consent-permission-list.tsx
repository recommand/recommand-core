import { Checkbox } from "@core/components/ui/checkbox";
import { useTranslation } from "@core/hooks/use-translation";
import { groupPermissions, splitFolded } from "@core/lib/permission-groups";
import { cn } from "@core/lib/utils";
import { ChevronDown, ChevronRight } from "lucide-react";
import type { FunctionComponent } from "react";
import { useState } from "react";

export type ConsentPermission = {
  delegation: string;
  description: string | null;
  id: string;
  name: string;
  resource: string | null;
};

type Props = {
  /**
   * What marks the permissions a limit to some resources doesn't apply to, by permission id,
   * while there is such a limit: it is clear from the list that they keep reaching the whole team.
   */
  notLimitedLabels?: Record<string, string>;
  onChange: (permissionIds: string[]) => void;
  permissions: ConsentPermission[];
  selectedIds: string[];
};

const FOLD_AFTER = 7;

/**
 * What an app can do, one row per resource. A group's checkbox ticks all of it;
 * opening the group chooses per permission. Permissions that start unticked are
 * marked, and their groups come first and are never folded away.
 */
export const ConsentPermissionList: FunctionComponent<Props> = ({ notLimitedLabels = {}, onChange, permissions, selectedIds }) => {
  const { language, t } = useTranslation();
  const [openResources, setOpenResources] = useState<string[]>([]);
  const [showAll, setShowAll] = useState(false);

  const resourceName = (resource: string) => (resource ? t(resource) : t`Other`);
  const groups = groupPermissions(permissions, resourceName, language);
  const { folded, visible } = showAll ? { folded: [], visible: groups } : splitFolded(groups, FOLD_AFTER);

  const toggle = (permissionIds: string[], checked: boolean) =>
    onChange(checked ? [...new Set([...selectedIds, ...permissionIds])] : selectedIds.filter((id) => !permissionIds.includes(id)));

  return (
    <div className="flex flex-col overflow-hidden rounded-md border border-border">
      {visible.map((group, index) => {
        const groupIds = group.permissions.map((permission) => permission.id);
        const selectedCount = groupIds.filter((id) => selectedIds.includes(id)).length;
        const allSelected = selectedCount === groupIds.length;
        // Said on the group's row when it goes for all of the group
        const notLimitedLabel = groupIds.every((id) => notLimitedLabels[id] === notLimitedLabels[groupIds[0]]) ? notLimitedLabels[groupIds[0]] : undefined;
        const isOpen = openResources.includes(group.resource);
        const isLast = index === visible.length - 1 && folded.length === 0;
        const rowId = `consent-group-${group.resource || "other"}`;

        return (
          <div className={cn(!isLast && "border-b border-border")} key={group.resource}>
            {/* The padding is the button's, so the whole row opens the group, not only its line of text */}
            <div className="flex items-center pl-4">
              <Checkbox
                aria-label={resourceName(group.resource)}
                checked={allSelected}
                indeterminate={!allSelected && selectedCount > 0}
                onCheckedChange={() => toggle(groupIds, !allSelected)}
              />

              <button
                aria-controls={rowId}
                aria-expanded={isOpen}
                className="flex min-w-0 grow items-center gap-3 py-3 pr-4 pl-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                onClick={() =>
                  setOpenResources((open) => (isOpen ? open.filter((resource) => resource !== group.resource) : [...open, group.resource]))
                }
                type="button"
              >
                <span className="min-w-0 grow text-sm font-medium text-foreground sm:w-[200px] sm:grow-0 sm:shrink-0">
                  {resourceName(group.resource)}
                </span>

                <span className="min-w-0 grow basis-0 text-[13px] text-foreground/80">
                  {allSelected ? t`All ${groupIds.length}` : t`${selectedCount} of ${groupIds.length}`}
                  {/* Stands out once the group gives something */}
                  {notLimitedLabel ? (
                    <span className={selectedCount > 0 ? "text-warning-foreground" : "text-muted-foreground"}>{` · ${notLimitedLabel}`}</span>
                  ) : null}
                </span>

                <ChevronRight className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", isOpen && "rotate-90")} />
              </button>
            </div>

            {isOpen ? (
              <ul className="flex flex-col gap-3 pt-0.5 pr-4 pb-3 pl-11" id={rowId}>
                {group.permissions.map((permission) => {
                  const checked = selectedIds.includes(permission.id);
                  const id = `consent-${permission.id}`;

                  return (
                    <li className="flex items-start gap-3" key={permission.id}>
                      <span className="flex h-5 shrink-0 items-center">
                        <Checkbox checked={checked} id={id} onCheckedChange={() => toggle([permission.id], !checked)} />
                      </span>

                      <label className="flex grow basis-0 flex-col gap-0.5" htmlFor={id}>
                        <span className="text-[13px] leading-5 font-medium text-foreground">
                          {t(permission.name)}

                          {permission.delegation === "opt_in" ? (
                            <span className="font-normal text-warning-foreground">{` · ${t`Off by default`}`}</span>
                          ) : null}

                          {notLimitedLabels[permission.id] ? (
                            <span className={cn("font-normal", checked ? "text-warning-foreground" : "text-muted-foreground")}>
                              {` · ${notLimitedLabels[permission.id]}`}
                            </span>
                          ) : null}
                        </span>

                        {permission.description ? <span className="text-xs text-muted-foreground">{t(permission.description)}</span> : null}
                      </label>
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </div>
        );
      })}

      {folded.length > 0 ? (
        <button
          className="flex items-center gap-3 bg-muted px-4 py-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => setShowAll(true)}
          type="button"
        >
          <ChevronDown className="size-4 shrink-0 text-muted-foreground" />

          <span className="shrink-0 text-[13px] font-semibold text-primary sm:w-[200px]">{t`${folded.length} more`}</span>

          <span className="min-w-0 grow basis-0 text-[13px] text-muted-foreground">
            {folded.map((group) => resourceName(group.resource)).join(", ")}
          </span>
        </button>
      ) : null}
    </div>
  );
};
