import { Checkbox } from "@core/components/ui/checkbox";
import { useTranslation } from "@core/hooks/use-translation";
import { cn } from "@core/lib/utils";
import { Search } from "lucide-react";
import { useMemo, useState } from "react";

export type ChecklistRole = { description: string; id: string; name: string; permissionIds: string[] };

// From this many roles on, the list gets a search field and scrolls within a fixed height
const LONG_LIST = 8;

/**
 * A team's roles as a list to tick, in the page itself: nothing opens over it, and no row moves
 * while roles are ticked. The roles held when the page opened come first. A long list can be
 * searched and scrolls within a fixed height, so it takes the same room however many roles there are.
 */
export function RoleChecklist({
  disabled = false,
  onChange,
  roles,
  savedValue,
  value,
}: {
  disabled?: boolean;
  onChange: (roleIds: string[]) => void;
  roles: ChecklistRole[];
  /** The roles held before any unsaved change: they come first and a difference from them is marked. */
  savedValue: string[];
  value: string[];
}) {
  const { t } = useTranslation();
  const [search, setSearch] = useState("");
  const isLong = roles.length >= LONG_LIST;
  const ordered = useMemo(
    () => [...roles.filter((role) => savedValue.includes(role.id)), ...roles.filter((role) => !savedValue.includes(role.id))],
    [roles, savedValue]
  );
  const query = search.trim().toLowerCase();
  const visible = ordered.filter(
    (role) => query === "" || role.name.toLowerCase().includes(query) || role.description.toLowerCase().includes(query)
  );

  return (
    <div className="flex flex-col overflow-hidden rounded-lg border">
      {isLong ? (
        <div className="flex items-center gap-2 border-b px-4 focus-within:bg-muted/40">
          <Search aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <input
            aria-label={t`Search roles`}
            className="h-10 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-placeholder"
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t`Search roles`}
            type="text"
            value={search}
          />
          <span className="shrink-0 text-xs text-muted-foreground">{t`${value.length} of ${roles.length} held`}</span>
        </div>
      ) : null}

      <div className={cn("flex flex-col", isLong && "h-80 overflow-y-auto")}>
        {visible.length === 0 ? (
          <p className="px-4 py-6 text-sm text-muted-foreground">{t`No role matches your search.`}</p>
        ) : (
          visible.map((role) => {
            const id = `role-${role.id}`;
            const checked = value.includes(role.id);
            const changed = checked !== savedValue.includes(role.id);

            return (
              <div className="flex items-start gap-3 border-b px-4 py-3 last:border-b-0" key={role.id}>
                <div className="flex h-5 items-center">
                  <Checkbox
                    checked={checked}
                    disabled={disabled}
                    id={id}
                    onCheckedChange={() => onChange(checked ? value.filter((selected) => selected !== role.id) : [...value, role.id])}
                  />
                </div>

                <label className="flex min-w-0 flex-1 cursor-pointer flex-col gap-0.5" htmlFor={id}>
                  <span className="text-sm font-medium">
                    {role.name}
                    {changed ? <span className="font-normal text-warning-foreground"> · {checked ? t`added` : t`removed`}</span> : null}
                  </span>

                  {role.description ? <span className="text-xs text-muted-foreground">{role.description}</span> : null}
                </label>

                <span className="shrink-0 text-sm text-foreground/80">
                  {role.permissionIds.length === 1 ? t`1 permission` : t`${role.permissionIds.length} permissions`}
                </span>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
