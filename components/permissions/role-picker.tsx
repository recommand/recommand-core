import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@core/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@core/components/ui/popover";
import { useTranslation } from "@core/hooks/use-translation";
import { cn } from "@core/lib/utils";
import { Check, ChevronsUpDown } from "lucide-react";
import { useState } from "react";

export type PickableRole = { description: string; id: string; name: string; permissionIds: string[] };

/**
 * Chooses any number of a team's roles in one field. The list opens on demand and can be searched,
 * so the field takes the same room for five roles as for fifty. The field keeps its height and the
 * list stays below it, so nothing moves while roles are ticked.
 */
export function RolePicker({
  disabled = false,
  id,
  onChange,
  roles,
  value,
}: {
  disabled?: boolean;
  id?: string;
  onChange: (roleIds: string[]) => void;
  roles: PickableRole[];
  value: string[];
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const selected = roles.filter((role) => value.includes(role.id));

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            aria-expanded={open}
            className="flex h-control w-full items-center justify-between gap-2 rounded-lg border border-input bg-background px-3 text-left text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-50"
            disabled={disabled}
            id={id}
            role="combobox"
            type="button"
          />
        }
      >
        {selected.length === 0 ? (
          <span className="text-placeholder">{t`No role`}</span>
        ) : (
          <span className="flex min-w-0 items-center gap-2">
            <span className="truncate">{selected.map((role) => role.name).join(", ")}</span>
            {selected.length > 1 ? (
              <span className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 text-xs font-medium tabular-nums">{selected.length}</span>
            ) : null}
          </span>
        )}
        <ChevronsUpDown className="size-4 shrink-0 text-muted-foreground" />
      </PopoverTrigger>

      <PopoverContent
        align="start"
        className="w-(--anchor-width) min-w-64 p-0"
        collisionAvoidance={{ fallbackAxisSide: "none", side: "none" }}
      >
        <Command>
          <CommandInput className="h-9" placeholder={t`Search roles`} />
          {/* As tall as fits below the field, so the search field above it always stays in view */}
          <CommandList className="max-h-[max(9rem,min(300px,calc(var(--available-height)-3rem)))]">
            <CommandEmpty>{t`No role by that name.`}</CommandEmpty>
            <CommandGroup>
              {roles.map((role) => {
                const checked = value.includes(role.id);

                return (
                  <CommandItem
                    aria-checked={checked}
                    className="items-start"
                    key={role.id}
                    keywords={[role.description]}
                    onSelect={() => onChange(checked ? value.filter((selectedId) => selectedId !== role.id) : [...value, role.id])}
                    value={role.name}
                  >
                    <span
                      className={cn(
                        "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-sm border",
                        checked ? "border-primary bg-primary" : "border-input bg-background"
                      )}
                    >
                      {checked && <Check className="size-3 text-primary-foreground" />}
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="flex items-baseline justify-between gap-3">
                        <span className="truncate font-medium">{role.name}</span>
                        <span className="shrink-0 text-xs text-muted-foreground">
                          {role.permissionIds.length === 1 ? t`1 permission` : t`${role.permissionIds.length} permissions`}
                        </span>
                      </span>
                      {role.description && <span className="line-clamp-2 text-xs text-muted-foreground">{role.description}</span>}
                    </span>
                  </CommandItem>
                );
              })}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
