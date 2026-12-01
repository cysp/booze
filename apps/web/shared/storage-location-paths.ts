import type { StorageLocationResource } from "./catalogue-resources.ts";

export function storageLocationPaths(
  locations: readonly StorageLocationResource[],
): readonly { readonly location: StorageLocationResource; readonly path: string }[] {
  const byId = new Map(locations.map((location) => [location.id, location]));
  return locations.map((location) => {
    const parts = [location.name];
    const seen = new Set([location.id]);
    let parentId = location.parentId;
    while (parentId !== null && !seen.has(parentId)) {
      const parent = byId.get(parentId);
      if (parent === undefined) break;
      parts.push(parent.name);
      seen.add(parent.id);
      parentId = parent.parentId;
    }
    return { location, path: parts.toReversed().join(" / ") };
  });
}
