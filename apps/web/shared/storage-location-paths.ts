import type { StorageLocationResource } from "./catalogue-resources.ts";

export function storageLocationPaths(locations: readonly StorageLocationResource[]): readonly {
  readonly location: StorageLocationResource;
  readonly path: string;
  readonly subtreeBottleCount: number;
}[] {
  const byId = new Map(locations.map((location) => [location.id, location]));
  const counts = new Map<string, number>();
  const paths = locations.map((location) => {
    const parts = [location.name];
    const seen = new Set([location.id]);
    let parentId = location.parentId;
    while (parentId !== null && !seen.has(parentId)) {
      const parent = byId.get(parentId);
      if (parent === undefined || parent.siteId !== location.siteId) break;
      parts.push(parent.name);
      seen.add(parent.id);
      parentId = parent.parentId;
    }
    for (const id of seen) counts.set(id, (counts.get(id) ?? 0) + location.bottleCount);
    return { location, path: parts.toReversed().join(" / ") };
  });
  return paths.map((row) => ({ ...row, subtreeBottleCount: counts.get(row.location.id) ?? 0 }));
}
