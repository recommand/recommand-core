import { AsyncButton } from "@core/components/async-button";
import { Button } from "@core/components/ui/button";
import { useTranslation } from "@core/hooks/use-translation";
import type { FunctionComponent } from "react";

type Props = {
  /** The names of the permissions the changes add and remove. */
  added: string[];
  removed: string[];
  disabled?: boolean;
  onDiscard: () => void;
  onSave: () => Promise<void>;
  /** What else the changes do, each as a sentence of its own. */
  otherChanges?: string[];
};

/**
 * The bar under a permission list that is saved as a whole: what the changes
 * do in words, Discard and Save. It sticks to the bottom of the window.
 */
export const PermissionSaveBar: FunctionComponent<Props> = ({
  added,
  removed,
  disabled = false,
  onDiscard,
  onSave,
  otherChanges = [],
}) => {
  const { t } = useTranslation();
  const permissionChangeCount = added.length + removed.length;
  const changeCount = permissionChangeCount + otherChanges.length;

  const permissionSummary =
    permissionChangeCount === 0
      ? null
      : permissionChangeCount > 3
        ? t`${added.length} permissions added and ${removed.length} removed.`
        : added.length > 0 && removed.length > 0
          ? t`Gets ${added.join(", ")} and loses ${removed.join(", ")}.`
          : added.length > 0
            ? t`Gets ${added.join(", ")}.`
            : t`Loses ${removed.join(", ")}.`;
  const summary =
    changeCount === 0 ? t`Nothing changes until you save.` : [permissionSummary, ...otherChanges].filter(Boolean).join(" ");

  return (
    <div className="sticky bottom-0 flex flex-wrap items-center justify-between gap-4 border-t bg-background py-4">
      <p className="max-w-sm text-xs text-muted-foreground">{summary}</p>

      <div className="flex shrink-0 gap-2">
        <Button disabled={changeCount === 0 || disabled} onClick={onDiscard} size="lg" variant="outline">
          {t`Discard`}
        </Button>

        <AsyncButton disabled={changeCount === 0} onClick={onSave} size="lg">
          {/* As wide as its longest label from the start, so Discard next to
              it stays where it is while the count of changes grows. */}
          <span className="grid justify-items-center">
            <span className="col-start-1 row-start-1">
              {changeCount === 0 ? t`Save` : changeCount === 1 ? t`Save 1 change` : t`Save ${changeCount} changes`}
            </span>
            <span aria-hidden className="invisible col-start-1 row-start-1">
              {t`Save ${88} changes`}
            </span>
          </span>
        </AsyncButton>
      </div>
    </div>
  );
};
