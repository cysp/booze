import { Selector } from "@astryxdesign/core/Selector";
import { useMemo, type ReactElement } from "react";

import {
  bottleLocationOptions,
  bottleLocationValue,
  resolveBottleLocation,
  type BottleLocationAssignment,
} from "./bottle-location.ts";
import type { LocationItem, SiteItem } from "./inventory-model.ts";

type BottleLocationPickerProps = {
  readonly idPrefix: string;
  readonly locations: readonly LocationItem[];
  readonly selectedSiteId: string;
  readonly selectedStorageLocationId: string;
  readonly sites: readonly SiteItem[];
  readonly disabledSite?: boolean | undefined;
  readonly onChange: (selection: BottleLocationAssignment) => void;
};

export function BottleLocationPicker({
  disabledSite = false,
  idPrefix,
  locations,
  selectedSiteId,
  selectedStorageLocationId,
  sites,
  onChange,
}: BottleLocationPickerProps): ReactElement {
  const selectedSite = sites.find((site) => site.id === selectedSiteId);
  const selectedStorageLocation = locations.find(
    (location) => location.siteId === selectedSite?.id && location.id === selectedStorageLocationId,
  );
  const selectedValue = bottleLocationValue(
    selectedSiteId,
    selectedStorageLocationId,
    sites,
    locations,
  );
  const options = useMemo(
    () =>
      bottleLocationOptions(
        disabledSite && selectedSite !== undefined ? [selectedSite] : sites,
        locations,
      ),
    [disabledSite, locations, selectedSite, sites],
  );

  return (
    <Selector
      htmlName={`${idPrefix}.storageLocation`}
      isRequired
      description={
        selectedStorageLocation === undefined
          ? "Choose the site, or the most specific known place."
          : selectedStorageLocation.locationType
      }
      {...(sites.length === 0
        ? { disabledMessage: "Create a site before assigning a bottle location." }
        : {})}
      isDisabled={sites.length === 0}
      label="Bottle location"
      renderValue={(option) => <span className="bottle-destination">{option.label}</span>}
      options={options}
      placeholder={
        sites.length === 0
          ? "Create a site first"
          : selectedStorageLocationId === ""
            ? "Choose site or location"
            : "Saved location unavailable"
      }
      value={selectedValue}
      onChange={(value: string) => {
        onChange(resolveBottleLocation(value, sites, locations));
      }}
    />
  );
}
