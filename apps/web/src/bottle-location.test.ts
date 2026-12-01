import { describe, expect, it } from "vitest";

import {
  bottleLocationOptions,
  bottleLocationValue,
  resolveBottleLocation,
} from "./bottle-location.ts";
import { locationsFixture, sitesFixture } from "./test/catalogue-fixtures.ts";

describe("bottle location selection", () => {
  it("round-trips typed site and location values", () => {
    const site = sitesFixture[0];
    const location = locationsFixture[0];
    expect(site).toBeDefined();
    expect(location).toBeDefined();
    if (site === undefined || location === undefined) {
      return;
    }

    expect(resolveBottleLocation(`site:${site.id}`, sitesFixture, locationsFixture)).toEqual({
      location: "",
      site: site.name,
      siteId: site.id,
      storageLocationId: "",
    });
    expect(bottleLocationValue(location.siteId, location.id, sitesFixture, locationsFixture)).toBe(
      `location:${location.id}`,
    );
  });

  it("fails closed for an unknown or malformed value", () => {
    expect(resolveBottleLocation("arbitrary", sitesFixture, locationsFixture)).toEqual({
      location: "",
      site: "",
      siteId: "",
      storageLocationId: "",
    });
  });

  it("only offers and resolves destinations in the supplied writable sites", () => {
    const sites = sitesFixture.filter((site) => site.id === "site-owner");
    const value = "location:location-shared";
    expect(
      bottleLocationOptions(sites, locationsFixture).map((option) => option.value),
    ).not.toContain(value);
    expect(bottleLocationValue("site-editor", "location-shared", sites, locationsFixture)).toBe("");
    expect(resolveBottleLocation(value, sites, locationsFixture)).toEqual({
      location: "",
      site: "",
      siteId: "",
      storageLocationId: "",
    });
  });

  it("builds explicit site and location options", () => {
    const options = bottleLocationOptions(sitesFixture, locationsFixture);
    expect(options.some((option) => option.value.startsWith("site:"))).toBe(true);
    expect(options.some((option) => option.value.startsWith("location:"))).toBe(true);
  });
});
