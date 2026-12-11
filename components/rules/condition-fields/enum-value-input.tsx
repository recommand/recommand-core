import { Checkbox } from "@core/components/ui/checkbox";
import { Label } from "@core/components/ui/label";
import { useId } from "react";
import { useTranslation } from "@core/hooks/use-translation";
import { OptionSelect } from "./option-select";
import type { ConditionValueInputProps } from "./types";

export function EnumValueInput({
  field,
  operator,
  value,
  onChange,
}: ConditionValueInputProps) {
  const { t } = useTranslation();
  const inputIdPrefix = useId();
  const options = field.enumOptions ?? (field.enumValues ?? []).map((option) => ({
    value: option,
    label: option,
  }));
  const selectedValues = Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];

  if (operator === "in" || operator === "notIn") {
    return (
      <div className="grid gap-2 rounded-md border p-3">
        {options.map((option) => {
          const checked = selectedValues.includes(option.value);
          const checkboxId = `${inputIdPrefix}-${option.value}`;
          return (
            <div key={option.value} className="flex items-center gap-2 text-sm">
              <Checkbox
                id={checkboxId}
                checked={checked}
                onCheckedChange={(nextChecked) => {
                  const nextValues = nextChecked
                    ? [...selectedValues, option.value]
                    : selectedValues.filter((entry) => entry !== option.value);
                  onChange(nextValues);
                }}
              />
              <Label htmlFor={checkboxId}>{option.label}</Label>
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <OptionSelect
      aria-label={field.label}
      value={typeof value === "string" ? value : undefined}
      options={options}
      onChange={onChange}
      placeholder={t`Select value`}
    />
  );
}
