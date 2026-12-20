import { extraWineNames } from "../shared/capture-review.ts";
import { wineFields, bottleFields } from "./review-fields.ts";

export function facts(
  value: unknown,
  fields: readonly (readonly [string, string])[],
): readonly { readonly label: string; readonly value: string }[] {
  return fields.flatMap(([key, label]) => {
    const display = displayField(objectField(value, key));
    return display.trim() === "" ? [] : [{ label, value: display }];
  });
}
export function displayField(value: unknown): string {
  return typeof value === "number"
    ? String(value)
    : typeof value === "string"
      ? value
      : stringValues(value).join(", ");
}
export function stringValues(value: unknown): readonly string[] {
  return Array.isArray(value)
    ? value.filter((part): part is string => typeof part === "string")
    : [];
}
export function objectField(value: unknown, field: string): unknown {
  return typeof value === "object" && value !== null
    ? Object.getOwnPropertyDescriptor(value, field)?.value
    : undefined;
}
export function hasField(value: unknown, field: string): boolean {
  return typeof value === "object" && value !== null && Object.hasOwn(value, field);
}
export function validationIssues(
  candidate: unknown,
): readonly { readonly path: string; readonly rawValue: string; readonly message: string }[] {
  const issues = objectField(candidate, "validationIssues");
  return Array.isArray(issues)
    ? issues.flatMap((issue) => {
        const path = objectField(issue, "path");
        const rawValue = objectField(issue, "rawValue");
        const message = objectField(issue, "message");
        return typeof path === "string" &&
          typeof rawValue === "string" &&
          typeof message === "string"
          ? [{ path, rawValue, message }]
          : [];
      })
    : [];
}
export function fieldLabel(path: readonly PropertyKey[]): string {
  if (path[1] === "grapeVarieties") return "Grape varieties";
  const fields = path[0] === "bottle" ? bottleFields : [...wineFields, ...extraWineNames];
  return fields.find(([key]) => key === path[1])?.[1] ?? "Wine details";
}
