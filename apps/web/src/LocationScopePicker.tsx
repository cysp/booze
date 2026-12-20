import { useMemo, type ReactElement } from "react";
import { CellarIcon } from "./CellarIcon.tsx";
import { siteLabel, type LocationItem, type SiteItem } from "./inventory-model.ts";
import type { CatalogueUrlController, LocationScope } from "./useCatalogueUrlState.ts";

type Choice = {
  readonly label: string;
  readonly count: number;
  readonly scope: LocationScope;
};

function choicesFor(
  sites: readonly SiteItem[],
  locations: readonly LocationItem[],
  total: number,
  exactId: string,
) {
  const choices: Choice[] = [
    {
      label: "All locations",
      count: total,
      scope: { siteIdFilter: "", storageLocationIdFilter: "", includeNested: false },
    },
  ];
  const bySite = Map.groupBy(locations, (location) => location.siteId);
  const parents = new Set(locations.map((location) => location.parentId));
  for (const site of sites) {
    const name = siteLabel(site, sites);
    const siteIdFilter = site.id;
    choices.push({
      label: name,
      count: site.bottleCount,
      scope: { siteIdFilter, storageLocationIdFilter: "", includeNested: false },
    });
    for (const location of bySite.get(site.id) ?? []) {
      const label = name + " / " + location.label;
      const scope = { siteIdFilter, storageLocationIdFilter: location.id, includeNested: true };
      choices.push({ label, count: location.subtreeBottleCount, scope });
      if (parents.has(location.id) || exactId === location.id)
        choices.push({
          label: label + " · Direct only",
          count: location.bottleCount,
          scope: { ...scope, includeNested: false },
        });
    }
  }
  const byLabel = Map.groupBy(choices, (choice) => choice.label);
  return choices.map((choice) => {
    const { scope, label } = choice;
    const id = scope.storageLocationIdFilter || scope.siteIdFilter;
    return {
      ...choice,
      value: JSON.stringify(scope),
      label:
        id !== "" && byLabel.get(label)?.length !== 1
          ? `${label} (${scope.storageLocationIdFilter ? "location" : "site"} ${id})`
          : label,
    };
  });
}

export function LocationScopePicker({
  sites,
  locations,
  total,
  controls,
}: {
  readonly sites: readonly SiteItem[];
  readonly locations: readonly LocationItem[];
  readonly total: number;
  readonly controls: CatalogueUrlController;
}): ReactElement | null {
  const { siteIdFilter, storageLocationIdFilter, includeNested, setLocationScope } = controls;
  const exactId = includeNested ? "" : storageLocationIdFilter;
  const choices = useMemo(
    () => choicesFor(sites, locations, total, exactId),
    [sites, locations, total, exactId],
  );
  const index = choices.findIndex(
    ({ scope }) =>
      scope.storageLocationIdFilter === storageLocationIdFilter &&
      scope.includeNested === includeNested &&
      (scope.siteIdFilter === siteIdFilter ||
        (siteIdFilter === "" && storageLocationIdFilter !== "")),
  );
  const current = choices[index];
  if (index === 0 && sites.length <= 1 && locations.length === 0)
    return controls.drinkStatusFilter === "queue" ? null : (
      <span>
        <strong>{total}</strong> in stock
      </span>
    );
  return (
    <label className="location-scope">
      <CellarIcon name="pin" />
      <span aria-hidden="true">
        {current === undefined ? (
          "Location unavailable"
        ) : (
          <>
            {index === 0 ? null : <span>{current.label} · </span>}
            <strong>{current.count}</strong> in stock
          </>
        )}
      </span>
      <CellarIcon name="chevron" />
      <select
        aria-label="Location"
        value={current?.value ?? ""}
        onChange={(event) => {
          const chosen = choices.find((choice) => choice.value === event.currentTarget.value);
          if (chosen) setLocationScope(chosen.scope);
        }}
      >
        {current === undefined ? (
          <option disabled value="">
            Location unavailable
          </option>
        ) : null}
        {choices.map(({ label, count, value }) => (
          <option key={value} value={value}>
            {label} · {count} in stock
          </option>
        ))}
      </select>
    </label>
  );
}
