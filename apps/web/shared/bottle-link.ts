import { z } from "zod";
import { entityIdSchema } from "./entity-id.ts";

export const maximumLinkedBottles = 32;
const maximumUrlLength = 1800;
const selection = z
  .array(entityIdSchema)
  .nonempty()
  .max(maximumLinkedBottles)
  .refine((ids) => new Set(ids).size === ids.length);

// JSON preserves opaque IDs, including commas, spaces and Unicode. A truncated
// list loses its closing bracket and cannot silently become a shorter selection.
export function bottleUrl(origin: string, ids: string[]): string | null {
  if (!selection.safeParse(ids).success) return null;
  const url = new URL("/", origin);
  url.searchParams.set("bottles", JSON.stringify(ids));
  return url.href.length <= maximumUrlLength ? url.href : null;
}

export function linkedBottles(url: URL): string[] | null | undefined {
  const values = url.searchParams.getAll("bottles");
  const [raw] = values;
  if (raw === undefined) return undefined;
  if (values.length !== 1 || raw.length > maximumUrlLength || url.searchParams.has("captureId"))
    return null;
  try {
    const ids = selection.parse(JSON.parse(raw));
    return bottleUrl(url.origin, ids) === null ? null : ids;
  } catch {
    return null;
  }
}
