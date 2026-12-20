import { render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it } from "vitest";
import { LocationScopePicker } from "./LocationScopePicker.tsx";
import { locationsFixture, sitesFixture } from "./test/catalogue-fixtures.ts";
import { useCatalogueUrlState } from "./useCatalogueUrlState.ts";

afterEach(() => {
  window.history.replaceState(null, "", "/");
});

it("distinguishes a site from a rack with the same path and keeps a missing scope clearable", async () => {
  const user = userEvent.setup();
  const home = sitesFixture[0];
  if (!home) throw new Error("Missing home fixture");
  const sites = [
    home,
    { ...home, id: "same", name: "Home cellar / Left rack" },
    { ...home, id: "all", name: "All locations" },
  ];
  function Picker({ missing = false }: { readonly missing?: boolean }) {
    const controls = useCatalogueUrlState();
    return (
      <LocationScopePicker
        sites={sites}
        locations={missing ? [] : locationsFixture}
        total={3}
        controls={controls}
      />
    );
  }
  const { rerender } = render(<Picker />);
  const select = screen.getByRole("combobox", { name: "Location" });
  const labels = screen.getAllByRole("option").map((o) => o.textContent);
  expect(new Set(labels).size).toBe(labels.length);
  await user.selectOptions(
    select,
    screen.getByRole("option", { name: /Left rack.*location-left/u }),
  );
  expect(window.location.search).toContain("storageLocationId=location-left");
  expect(window.location.search).toContain("includeNested=true");
  rerender(<Picker missing />);
  expect(select).toHaveDisplayValue("Location unavailable");
  await user.selectOptions(
    select,
    screen.getByRole("option", { name: "All locations · 3 in stock" }),
  );
  expect(window.location.search).toBe("");
});
