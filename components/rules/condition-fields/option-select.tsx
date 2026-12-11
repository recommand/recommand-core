import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@core/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@core/components/ui/popover";
import { useTranslation } from "@core/hooks/use-translation";
import { cn } from "@core/lib/utils";
import { CheckIcon, ChevronDownIcon } from "lucide-react";
import { useRef, useState } from "react";
import type { ConditionPickerOption } from "./types";

/** From this many options on, the list gets a search field. */
const SEARCH_FROM = 8;

/**
 * Picks one value of a condition from a list. It looks like the selects
 * beside it and opens below its trigger; a long list, such as the companies of
 * a team, can be searched.
 */
export function OptionSelect({
  value,
  options,
  onChange,
  placeholder,
  searchPlaceholder,
  "aria-label": ariaLabel,
}: {
  value: string | undefined;
  options: ConditionPickerOption[];
  onChange: (value: string) => void;
  placeholder: string;
  searchPlaceholder?: string;
  "aria-label"?: string;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const selected = options.find((option) => option.value === value);
  const searchable = options.length >= SEARCH_FROM;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            role="combobox"
            aria-expanded={open}
            aria-label={ariaLabel}
            className={cn(
              "flex h-control w-full items-center justify-between gap-2 rounded-lg border border-input bg-background px-3 text-sm whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
              selected ? "text-foreground" : "text-placeholder"
            )}
          />
        }
      >
        <span className="truncate">{selected ? selected.label : placeholder}</span>
        <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground" />
      </PopoverTrigger>
      <PopoverContent
        className="w-(--anchor-width) min-w-56 p-0"
        align="start"
        // Without a search field, the list itself takes the arrow keys.
        initialFocus={searchable ? true : listRef}
      >
        <Command ref={listRef} tabIndex={-1} className="outline-none">
          {searchable && <CommandInput placeholder={searchPlaceholder ?? t`Search...`} className="h-9" />}
          <CommandList>
            <CommandEmpty>{t`No options found.`}</CommandEmpty>
            <CommandGroup>
              {options.map((option) => (
                <CommandItem
                  key={option.value}
                  value={option.value}
                  keywords={[option.label]}
                  onSelect={() => {
                    onChange(option.value);
                    setOpen(false);
                  }}
                >
                  <span className="flex-1 truncate">{option.label}</span>
                  <CheckIcon
                    className={cn("size-4 shrink-0", option.value === value ? "opacity-100" : "opacity-0")}
                  />
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
