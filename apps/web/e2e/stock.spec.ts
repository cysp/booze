import { expect, nativeRows, test } from "./local-worker-fixtures.ts";

test("receives a delivery into two racks, puts stock away and reverses a drink on the exact bottle", async ({
  page,
  localCatalogue,
}, testInfo) => {
  const { siteId, siteName, firstLocationId, secondLocationId } = localCatalogue;
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto("/");
  const add = page.getByRole("button", { name: "Add bottle", exact: true });
  await add.click();
  await page.getByRole("menuitem", { name: /Start a delivery/u }).click();
  await page.getByText("Delivery details", { exact: true }).click();
  await page.getByRole("textbox", { name: "Supplier" }).fill("Estate store");
  await page.locator('input[type="date"]').fill("2026-01-19");
  await add.click();
  await page.getByRole("menuitem", { name: /Find or enter/u }).click();
  const dialog = page.getByRole("dialog", { name: "Add bottle", exact: true });
  await dialog.getByRole("combobox", { name: "Bottle location" }).click();
  await page.getByRole("option", { name: siteName + " / First rack", exact: true }).click();
  await dialog.getByRole("textbox", { name: "Winery", exact: true }).fill("CréeK");
  await dialog.getByRole("textbox", { name: "Designation (optional)", exact: true }).fill("Shiraz");
  await dialog.locator("input[name='quantity']").fill("6");
  await dialog.getByRole("button", { name: "Split quantity" }).click();
  const split = dialog.getByRole("region", { name: "Split 1" });
  await split.getByRole("textbox", { name: "Split quantity" }).fill("2");
  await split.getByRole("combobox", { name: "Destination" }).click();
  await page.getByRole("option", { name: /No specific location/u }).click();
  await split.getByRole("checkbox", { name: "Needs putting away" }).click();
  await dialog.getByRole("button", { name: "Save bottle", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const delivery = page.getByRole("region", { name: "Current delivery" });
  await expect(delivery).toContainText("6 added");
  await page.reload();
  await expect(delivery).toContainText("2 to put away");
  const rows = () =>
    nativeRows(
      "select b.id,b.status,b.reserved_for,b.needs_put_away,l.storage_location_id from bottles b left join bottle_locations l on b.id=l.bottle_id where b.site_id=? order by b.id",
      siteId,
    );
  expect(
    nativeRows("select distinct supplier,acquired_at from bottles where site_id=?", siteId),
  ).toEqual([{ supplier: "Estate store", acquired_at: "2026-01-19" }]);
  expect(rows().filter((row) => row["storage_location_id"] === firstLocationId)).toHaveLength(4);
  await delivery.getByRole("button", { name: "Finish delivery" }).click();
  await expect(page.getByRole("button", { name: "Drink one" })).toHaveCount(0);
  await page.getByRole("button", { name: /Needs putting away/u }).click();
  const card = page.locator(".bottle-card");
  await expect(card).toContainText("2 bottles");
  await card.getByText("Manage stock", { exact: true }).click();
  await card.getByRole("button", { name: "Move", exact: true }).click();
  await card.getByRole("checkbox", { name: /All 2/u }).click();
  await card.getByRole("combobox", { name: "Move to" }).click();
  await page.getByRole("option", { name: /Second shelf/u }).click();
  await card.getByRole("button", { name: "Move 2 bottles" }).click();
  await expect(card).toHaveCount(0);
  expect(rows().filter((row) => row["storage_location_id"] === secondLocationId)).toHaveLength(2);
  await page.goto("/");
  await expect(card).toContainText("6 bottles");
  await page.screenshot({ path: testInfo.outputPath("mixed-stock.png") });
  await page.getByRole("button", { name: /^Filters/u }).click();
  await page.getByRole("combobox", { name: "Location", exact: true }).click();
  await page.getByRole("option", { name: /Second shelf/u }).click();
  await expect(card).toContainText("2 bottles");
  await page.goto("/");
  await expect(card).toContainText("6 bottles");
  await page.getByRole("textbox", { name: "Search bottles" }).fill("creek shiraz SHELF");
  await expect(card).toContainText("2 bottles");
  const original = rows();
  const drink = card.getByRole("button", { name: "Drink one", exact: true });
  await drink.click();
  const undo = page.getByRole("button", { name: "Undo", exact: true });
  await expect(undo).toBeVisible();
  const consumed = rows().filter((row) => row["status"] === "consumed");
  expect(consumed).toHaveLength(1);
  expect(consumed[0]?.["storage_location_id"]).toBe(secondLocationId);
  await undo.click();
  await expect(card).toContainText("2 bottles");
  expect(rows()).toEqual(original);
});

test("protects reserved bottles, records discrepancies without guessing and moves a whole rack", async ({
  page,
  request,
  localCatalogue,
}, testInfo) => {
  const { siteId, firstLocationId, secondLocationId } = localCatalogue;
  const rows = () =>
    nativeRows(
      "select b.id,b.status,b.reserved_for,l.storage_location_id from bottles b left join bottle_locations l on b.id=l.bottle_id where b.site_id=? order by b.id",
      siteId,
    );
  const response = await request.post("/api/additions/bottles", {
    headers: { "x-dev-user": "local-browser" },
    data: {
      operationId: crypto.randomUUID(),
      siteId,
      quantity: 3,
      wine: { wineryName: "Dawn", designation: "Festival", drinkFromYear: 2020, drinkToYear: 2030 },
      allocation: {
        splits: [
          { quantity: 2, storageLocationId: firstLocationId },
          { quantity: 1, storageLocationId: firstLocationId, reservedFor: "Birthday" },
        ],
      },
    },
  });
  expect(response.status(), await response.text()).toBe(201);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  const card = page.locator(".bottle-card");
  await expect(card).toContainText("1 reserved");
  const original = rows();
  await page.screenshot({ path: testInfo.outputPath("reserved-stock.png") });
  await page.getByRole("button", { name: "Drink queue 2" }).click();
  await expect(card).toContainText("2 bottles");
  await expect(card).not.toContainText("1 reserved");
  await page.goto("/");
  await card.getByText("Manage stock", { exact: true }).click();
  await card.getByRole("button", { name: "Report discrepancy" }).click();
  await card.getByRole("textbox", { name: "Counted bottles" }).fill("2");
  await card.getByRole("textbox", { name: "Note (optional)" }).fill("Check the kitchen");
  await card.getByRole("button", { name: "Save discrepancy report" }).click();
  await expect(page.getByText(/Report saved/u)).toBeVisible();
  expect(rows()).toEqual(original);
  await page.reload();
  await page.getByRole("button", { name: "Cellar tools" }).click();
  await page.getByRole("menuitem", { name: "My stock changes" }).click();
  const activity = page.getByRole("dialog", { name: "My stock changes" });
  await expect(activity).toContainText("Check the kitchen");
  await activity.getByRole("button", { name: "Close report" }).click();
  await expect(page.getByText(/Undone|Closed/u)).toBeVisible();
  expect(rows()).toEqual(original);
  await page.getByRole("radio", { name: "By location" }).click();
  await page.getByRole("button", { name: "Move entire rack" }).click();
  await page.getByRole("combobox", { name: "Move rack contents to" }).click();
  await page.getByRole("option", { name: /Second shelf/u }).click();
  await page.getByRole("button", { name: "Move all 3, including marked" }).click();
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toBeVisible();
  expect(rows()).toEqual(
    original.map((row) => ({ ...row, storage_location_id: secondLocationId })),
  );
  await page.reload();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(rows).toEqual(original);
  const reserved = card.filter({ hasText: "Birthday" });
  await reserved.getByRole("button", { name: "View details" }).click();
  const details = page.getByRole("dialog", { name: "Bottle details" });
  const history = details.locator(".bottle-history");
  await history.getByText("Bottle history").click();
  await expect(history).toContainText("Split allocation · 1 of 3 bottles · First rack");
  await expect(history).toContainText("Reserved · Birthday");
  await expect(history).toContainText("Event date unknown");
  await expect(history.locator("li strong")).toHaveText(["Rack move undone", "Moved with rack"]);
  await expect(history.locator("li").first()).toContainText(/Second shelf.*→ First rack/u);
  await expect(history).not.toContainText("Check the kitchen");
  await history.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("phone-history.png") });
  await details.getByText("Manage stock").click();
  await details.getByRole("button", { name: "Remove", exact: true }).click();
  await details.getByRole("combobox", { name: "Removal reason" }).click();
  await page.getByRole("option", { name: "Given away" }).click();
  await details.getByLabel("Removed on (optional)").fill("2026-01-20");
  await details.getByRole("button", { name: "Remove 1 bottle" }).click();
  await expect(details).toHaveCount(0);
  await expect.poll(() => rows().filter((row) => row["status"] === "given_away")).toHaveLength(1);
  await page.goto("/");
  await page.getByRole("button", { name: /^Filters/u }).click();
  await page.getByRole("radio", { name: "Removed", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Removed bottles" })).toBeVisible();
  await page.reload();
  await expect(card).toContainText("Removed");
  await card.getByRole("button", { name: "View details" }).click();
  await history.getByText("Bottle history").click();
  await expect(history.locator("li").first()).toContainText("Removed · Given away");
  await expect(history.locator("li").first()).toContainText("20 Jan 2026 · Entered");
  await expect(details.getByRole("button", { name: "Mark consumed" })).toHaveCount(0);
});

test("keeps the selected source while loading the ninth size and moves exactly those two", async ({
  page,
  request,
  localCatalogue,
}) => {
  const { siteId, firstLocationId, secondLocationId } = localCatalogue;
  const result = await request.post("/api/additions/bottles", {
    headers: { "x-dev-user": "local-browser" },
    data: {
      operationId: crypto.randomUUID(),
      siteId,
      quantity: 9,
      wine: { wineryName: "Valley", designation: "Vertical" },
      bottle: { volumeMl: 375 },
      allocation: {
        splits: [
          { quantity: 1, storageLocationId: firstLocationId },
          ...[500, 700, 750, 1000, 1500, 3000, 4500, 6000].map((volumeMl) => ({
            quantity: 1,
            storageLocationId: firstLocationId,
            bottle: { volumeMl },
          })),
        ],
      },
    },
  });
  expect(result.status(), await result.text()).toBe(201);
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto("/");
  const card = page.getByRole("article");
  await card.getByText("Manage stock", { exact: true }).click();
  await card.getByRole("button", { name: "Move", exact: true }).click();
  const first = card.getByRole("checkbox", { name: /375 ml/u });
  const last = card.getByRole("checkbox", { name: /6000 ml/u });
  await first.check();
  await expect(last).toHaveCount(0);
  await card.getByRole("button", { name: "Show more locations and sizes" }).click();
  await last.check();
  await expect(first).toBeChecked();
  await card.getByRole("combobox", { name: "Move to" }).click();
  await page.getByRole("option", { name: /Second shelf/u }).click();
  await card.getByRole("button", { name: "Move 2 bottles" }).click();
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toBeVisible();
  expect(
    nativeRows(
      "SELECT b.volume_ml FROM bottles b JOIN bottle_locations l ON b.id=l.bottle_id WHERE b.site_id=? AND l.storage_location_id=? ORDER BY b.volume_ml",
      siteId,
      secondLocationId,
    ),
  ).toEqual([{ volume_ml: 375 }, { volume_ml: 6000 }]);
});
