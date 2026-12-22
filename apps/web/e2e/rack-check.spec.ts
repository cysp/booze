import { z } from "zod";
import { expect, nativeRows, test } from "./local-worker-fixtures.ts";

test("counts a mixed rack across visits and confirms only a reviewed bottle after a move", async ({
  page,
  request,
  localCatalogue,
}, testInfo) => {
  test.setTimeout(60_000);
  const { siteId, firstLocationId, secondLocationId } = localCatalogue;
  const headers = { "x-dev-user": "local-browser" };
  const addition = await request.post("/api/additions/bottles", {
    headers,
    data: {
      siteId,
      operationId: crypto.randomUUID(),
      quantity: 5,
      wine: { wineryName: "North Hill", designation: "Chenin Blanc", vintageYear: 2022 },
      allocation: {
        splits: [
          { quantity: 3, storageLocationId: firstLocationId },
          { quantity: 1, storageLocationId: firstLocationId, bottle: { volumeMl: 1500 } },
          {
            quantity: 1,
            storageLocationId: secondLocationId,
            bottle: { bottleNumber: "17", notes: "Blue seal" },
          },
        ],
      },
    },
  });
  expect(addition.status(), await addition.text()).toBe(201);
  const rows = () =>
    nativeRows(
      "select b.id,b.volume_ml,b.status,b.stock_revision,b.bottle_number,l.storage_location_id from bottles b join bottle_locations l on l.bottle_id=b.id where b.site_id=? order by b.id",
      siteId,
    );
  const before = rows();
  const ordinary = z
    .string()
    .parse(
      before.find((b) => b["volume_ml"] === 750 && b["storage_location_id"] === firstLocationId)?.[
        "id"
      ],
    );
  const changes = () =>
    nativeRows("select operation_id from stock_operations where site_id=?", siteId);
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto("/");
  await page.getByRole("radio", { name: "By location" }).click();
  await page
    .locator(".nested-group")
    .filter({ has: page.getByRole("heading", { name: "First rack" }) })
    .getByRole("button", { name: "Check rack" })
    .click();
  const rack = page.getByRole("dialog", { name: "Check a rack" });
  const group = rack.getByRole("region", { name: /Chenin Blanc.*750 ml/u });
  await expect(group).toContainText("3 listed");
  await page.screenshot({ path: testInfo.outputPath("count.png") });
  await group.getByLabel("Seen", { exact: true }).fill("3");
  await rack.getByRole("button", { name: "Saw all 1" }).click();
  await rack.getByText("Found something else?").click();
  await rack.getByLabel("Label or markings").fill("Faded neck label");
  await rack.getByRole("button", { name: "Record observation" }).click();
  await rack.getByRole("button", { name: "Pause" }).click();
  await expect(rack).toHaveCount(0);
  expect(rows()).toEqual(before);
  expect(changes()).toHaveLength(0);
  const moved = await request.post("/api/stock", {
    headers,
    data: {
      siteId,
      operationId: crypto.randomUUID(),
      filters: {},
      lines: [{ id: ordinary, stockRevision: 0 }],
      action: { kind: "move", storageLocationId: secondLocationId },
    },
  });
  expect(moved.status(), await moved.text()).toBe(200);
  const current = rows();
  await page.reload();
  await page.getByRole("button", { name: "Cellar tools" }).click();
  await page.getByRole("menuitem", { name: "Check a rack" }).click();
  await rack.getByRole("combobox", { name: "Location to check" }).click();
  await page.getByRole("option", { name: /First rack.*Paused/u }).click();
  await rack.getByRole("button", { name: "Resume count" }).click();
  await expect(group).toContainText("1 left");
  await expect(group).toContainText("1 extra");
  await expect(rack).toContainText("Faded neck label");
  await rack.getByText("Found something else?").click();
  await rack.getByRole("textbox", { name: /Search other locations/u }).fill("Blue seal");
  await rack.getByRole("button", { name: "Check markings" }).click();
  await expect(rack).toContainText("Blue seal");
  await rack.getByRole("button", { name: "Include in count" }).click();
  await rack.getByRole("button", { name: "Review count" }).click();
  await expect(group).toContainText("1 misplaced");
  await expect(group).toContainText("3 seen");
  await page.screenshot({ path: testInfo.outputPath("review.png") });
  await group.getByRole("button", { name: "Move here" }).click();
  expect(rows()).toEqual(current);
  expect(changes()).toHaveLength(1);
  await page.route(
    "**/api/stock",
    async (route) => {
      const result = await route.fetch();
      expect(result.status(), await result.text()).toBe(200);
      await route.abort("failed");
    },
    { times: 1 },
  );
  await group.getByRole("button", { name: "Confirm move" }).click();
  await rack.getByRole("button", { name: "Retry stock change" }).click();
  await expect(group).toContainText("Matches");
  await expect(rack).toContainText("2 matched · 0 unchecked");
  expect(changes()).toHaveLength(2);
  const restored = rows();
  expect(restored.find((b) => b["bottle_number"] === "17")?.["storage_location_id"]).toBe(
    firstLocationId,
  );
  expect(restored.find((b) => b["id"] === ordinary)?.["storage_location_id"]).toBe(
    secondLocationId,
  );
  expect(restored.every((b) => b["status"] === "in_stock")).toBe(true);
  await rack.getByRole("button", { name: "Finish and clear count" }).click();
  await rack.getByRole("button", { name: "Clear count", exact: true }).click();
  await expect(rack).toHaveCount(0);
});

test("accounts for a numbered bottle before marking one ordinary bottle missing and undoing it", async ({
  page,
  request,
  localCatalogue,
}) => {
  const { siteId, firstLocationId } = localCatalogue;
  const added = await request.post("/api/additions/bottles", {
    headers: { "x-dev-user": "local-browser" },
    data: {
      siteId,
      operationId: crypto.randomUUID(),
      quantity: 2,
      wine: { wineryName: "South Hill", designation: "Riesling", vintageYear: 2023 },
      allocation: {
        splits: [
          { quantity: 1, storageLocationId: firstLocationId },
          {
            quantity: 1,
            storageLocationId: firstLocationId,
            bottle: { bottleNumber: "493", notes: "Gift" },
          },
        ],
      },
    },
  });
  expect(added.status(), await added.text()).toBe(201);
  const statuses = () =>
    nativeRows(
      "select status,bottle_number from bottles where site_id=? order by bottle_number",
      siteId,
    );
  const original = statuses();
  await page.goto("/");
  await page.getByRole("radio", { name: "By location" }).click();
  await page.getByRole("button", { name: "Check rack", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Check a rack" });
  await dialog.getByText(/Identify a bottle/u).click();
  await dialog.locator(".rack-identity").filter({ hasText: "Gift" }).getByText("Seen here").click();
  await dialog.getByRole("button", { name: "Review count" }).click();
  await dialog.getByText("Investigate shortage").click();
  await dialog.getByRole("button", { name: "Mark one interchangeable bottle missing" }).click();
  expect(statuses()).toEqual(original);
  await dialog.getByRole("button", { name: "Confirm missing" }).click();
  await expect(dialog).toContainText("1 matched");
  expect(statuses()).toEqual([
    { status: "missing", bottle_number: null },
    { status: "in_stock", bottle_number: "493" },
  ]);
  await dialog.getByRole("button", { name: "Undo" }).click();
  await expect(dialog).toContainText("1 missing");
  expect(statuses()).toEqual(original);
});

test("pauses a shortage to correct a receipt and resumes the original observations", async ({
  page,
  request,
  localCatalogue,
}) => {
  const { siteId, firstLocationId } = localCatalogue;
  const added = await request.post("/api/additions/bottles", {
    headers: { "x-dev-user": "local-browser" },
    data: {
      siteId,
      operationId: crypto.randomUUID(),
      quantity: 2,
      storageLocationId: firstLocationId,
      wine: { wineryName: "South Hill", designation: "Riesling" },
      bottle: { bottleNumber: "493", notes: "Gift" },
    },
  });
  expect(added.ok(), await added.text()).toBe(true);
  await page.goto("/");
  await page.getByRole("radio", { name: "By location" }).click();
  const check = page.getByRole("button", { name: "Check rack", exact: true });
  await check.click();
  const rack = page.getByRole("dialog", { name: "Check a rack" });
  await rack.getByText(/Identify a bottle/u).click();
  await rack.locator(".rack-identity").filter({ hasText: "Gift" }).getByText("Seen here").click();
  await rack.getByRole("button", { name: "Review count" }).click();
  await rack.getByText("Investigate shortage").click();
  await rack.getByRole("button", { name: "Pause and check receipts" }).click();
  await page.getByRole("button", { name: /South Hill.*Riesling/u }).click();
  const receipt = page.getByRole("dialog", { name: "Review receipt" });
  await receipt.getByRole("textbox", { name: "How many did you receive?" }).fill("1");
  await expect(receipt.getByRole("checkbox")).toHaveCount(1);
  await receipt.getByRole("checkbox").check();
  await receipt.getByRole("button", { name: "Void 1 record" }).click();
  await expect(page.getByText(/Receipt corrected · 1 received · 1 in stock/u)).toBeVisible();
  await page.getByRole("button", { name: "Resume count" }).click();
  await expect(rack).toContainText("1 seen · 1 listed");
  await rack.getByRole("button", { name: "Review count" }).click();
  await expect(rack).toContainText("1 matched");
  expect(
    nativeRows("select bottle_number from bottles where status='in_stock' and site_id=?", siteId),
  ).toEqual([{ bottle_number: "493" }]);
});
