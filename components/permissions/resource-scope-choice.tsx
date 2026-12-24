import { Checkbox } from "@core/components/ui/checkbox";
import { Input } from "@core/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@core/components/ui/radio-group";
import { useTranslation } from "@core/hooks/use-translation";
import { Loader2 } from "lucide-react";
import type { FunctionComponent } from "react";
import { useState } from "react";

/** A kind of resource a credential can be limited to, with the team's resources of that kind. */
export type ResourceScopeTypeOption = {
  description?: string;
  id: string;
  name: string;
  /** A few words that mark a permission a limit to some of these resources doesn't apply to. */
  notLimitedLabel?: string;
  resources: { id: string; name: string }[];
};

/** Which resources of one kind a credential reaches: all of the team's, or only the ones listed. */
export type ResourceScopeChoice = { resourceIds: string[]; access: "selected" } | { access: "all" };

type Props = {
  choice: ResourceScopeChoice;
  disabled?: boolean;
  idPrefix: string;
  /** While the resources to pick from are still being loaded. */
  loading?: boolean;
  onChange: (choice: ResourceScopeChoice) => void;
  resourceScopeType: ResourceScopeTypeOption;
};

// From this many resources on, the list gets a field to search it
const SEARCH_FROM = 8;

/**
 * Which resources of one kind a credential's permissions reach: all of the team's, or only the ones ticked.
 * It counts for every permission about that kind of resource; the others keep reaching the whole team.
 */
export const ResourceScopeChoiceField: FunctionComponent<Props> = ({
  choice,
  disabled = false,
  idPrefix,
  loading = false,
  onChange,
  resourceScopeType,
}) => {
  const { language, t } = useTranslation();
  const [search, setSearch] = useState("");
  const id = `${idPrefix}-${resourceScopeType.id}`;
  const selectedIds = choice.access === "selected" ? choice.resourceIds : [];
  // A resource the key reaches but the list no longer has stays listed, so it can be seen and taken off
  const resources = [
    ...resourceScopeType.resources,
    ...selectedIds
      .filter((resourceId) => !resourceScopeType.resources.some((resource) => resource.id === resourceId))
      .map((resourceId) => ({ id: resourceId, name: resourceId })),
  ].toSorted((a, b) => a.name.localeCompare(b.name, language));
  const query = search.trim().toLowerCase();
  const shown = query
    ? resources.filter((resource) => resource.name.toLowerCase().includes(query) || resource.id.toLowerCase().includes(query))
    : resources;

  const options: { description: string; label: string; value: ResourceScopeChoice["access"] }[] = [
    { description: t`Also the ones added to the team later.`, label: t`All of them`, value: "all" },
    { description: t`Anything added to the team later is not included.`, label: t`Only the selected ones`, value: "selected" },
  ];

  return (
    <div className="flex flex-col gap-3 rounded-lg border px-4 py-3">
      <RadioGroup
        disabled={disabled}
        onValueChange={(value) =>
          onChange(value === "selected" ? { access: "selected", resourceIds: selectedIds } : { access: "all" })
        }
        value={choice.access}
      >
        {options.map((option) => (
          <label className="flex items-start gap-3" htmlFor={`${id}-${option.value}`} key={option.value}>
            <span className="flex h-5 items-center">
              <RadioGroupItem id={`${id}-${option.value}`} value={option.value} />
            </span>

            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm font-medium">{option.label}</span>
              <span className="text-xs text-muted-foreground">{option.description}</span>
            </span>
          </label>
        ))}
      </RadioGroup>

      {choice.access === "selected" ? (
        <div className="flex flex-col gap-2 border-t pt-3">
          {resources.length >= SEARCH_FROM ? (
            <Input
              aria-label={t`Search`}
              disabled={disabled}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={t`Search`}
              value={search}
            />
          ) : null}

          {loading ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              {t`Loading...`}
            </p>
          ) : resources.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t`There is nothing to select yet.`}</p>
          ) : shown.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t`No results found.`}</p>
          ) : (
            <div className="flex max-h-64 flex-col gap-2 overflow-y-auto py-0.5">
              {shown.map((resource) => {
                const checked = selectedIds.includes(resource.id);

                return (
                  <label
                    className="flex items-start gap-3"
                    htmlFor={`${id}-${resource.id}`}
                    key={resource.id}
                  >
                    <span className="flex h-5 items-center">
                      <Checkbox
                        checked={checked}
                        disabled={disabled}
                        id={`${id}-${resource.id}`}
                        onCheckedChange={() =>
                          onChange({
                            resourceIds: checked ? selectedIds.filter((selected) => selected !== resource.id) : [...selectedIds, resource.id],
                            access: "selected",
                          })
                        }
                      />
                    </span>

                    <span className="flex min-w-0 flex-col">
                      <span className="truncate text-sm">{resource.name}</span>
                      {resource.name === resource.id ? null : (
                        <span className="truncate font-mono text-xs text-muted-foreground">{resource.id}</span>
                      )}
                    </span>
                  </label>
                );
              })}
            </div>
          )}

          {loading ? null : selectedIds.length === 0 && resources.length > 0 ? (
            <p className="text-xs text-warning-foreground">{t`Select at least one.`}</p>
          ) : (
            <p className="text-xs text-muted-foreground">{t`${selectedIds.length} of ${resources.length} selected`}</p>
          )}
        </div>
      ) : null}
    </div>
  );
};

/**
 * What marks each team permission that a limit doesn't apply to, by permission id: the words of
 * every kind of resource the credential is limited for and the permission isn't about. Those
 * permissions keep reaching the whole team, so the lists say so next to them.
 */
export function useNotLimitedLabels() {
  const { t } = useTranslation();

  return (
    permissions: { id: string; resourceScopeType?: string | null; scope?: string }[],
    limitedTypes: Pick<ResourceScopeTypeOption, "id" | "name" | "notLimitedLabel">[]
  ): Record<string, string> =>
    Object.fromEntries(
      permissions
        .filter((permission) => permission.scope === "team")
        .flatMap((permission) => {
          const labels = limitedTypes
            .filter((type) => type.id !== permission.resourceScopeType)
            .map((type) => (type.notLimitedLabel ? t(type.notLimitedLabel) : t`Not restricted by the ${t(type.name)} selection`));

          return labels.length > 0 ? [[permission.id, labels.join(" · ")]] : [];
        })
    );
}

/** A choice in a few words, for a list or a summary. */
export function useResourceScopeChoiceSummary() {
  const { t } = useTranslation();

  return (choice: ResourceScopeChoice, resourceScopeType: Pick<ResourceScopeTypeOption, "resources"> | undefined) => {
    if (choice.access === "all") {
      return t`all`;
    }
    const names = choice.resourceIds.map(
      (resourceId) => resourceScopeType?.resources.find((resource) => resource.id === resourceId)?.name ?? resourceId
    );

    return names.length === 0 ? t`none` : names.length > 2 ? t`${names.length} selected` : names.join(", ");
  };
}
