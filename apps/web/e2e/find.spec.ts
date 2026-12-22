import { randomUUID } from "node:crypto";
import { z } from "zod";
import { expect, nativeRows, test } from "./local-worker-fixtures.ts";
test("finds a numbered bottle and maintains a missing drinking window", async ({
  page,
  request,
  localCatalogue,
}, testInfo) => {
  const { siteId, firstLocationId, secondLocationId } = localCatalogue;
  const headers = { "x-dev-user": "local-browser" };
  const year = new Date().getUTCFullYear();
  const add = async (data: Record<string, unknown>) => {
    const response = await request.post("/api/additions/bottles", {
      headers,
      data: { siteId, operationId: randomUUID(), ...data },
    });
    expect(response.status(), await response.text()).toBe(201);
  };
  const wine = {
    wineryName: "Grey Hill",
    designation: "Reserve",
    vintageYear: 2020,
    grapeVarieties: ["Shiraz"],
  };
  await add({
    wine: { ...wine, drinkToYear: year + 1 },
    quantity: 4,
    allocation: {
      splits: [
        { quantity: 2, storageLocationId: firstLocationId },
        {
          quantity: 1,
          storageLocationId: secondLocationId,
          positionHint: "Back row",
          bottle: { bottleNumber: "GH17" },
        },
        { quantity: 1, storageLocationId: firstLocationId, reservedFor: "Dinner" },
      ],
    },
  });
  await add({
    wine: { ...wine, vintageYear: 2022 },
    quantity: 3,
    storageLocationId: secondLocationId,
  });
  const shot = async (name: string) => {
    await page.screenshot({ path: testInfo.outputPath(name + ".png") });
  };
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto("/");
  const search = page.getByRole("textbox", { name: "Search bottles" });
  const cards = page.getByRole("article");
  await expect(cards).toHaveCount(2);
  await search.fill("grey 2020");
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText("4 bottles");
  await expect(cards.locator(".wine-stock li").filter({ hasText: "Second shelf" })).toContainText(
    "Bottle GH17",
  );
  await expect(cards.getByText("Bottle GH17")).toBeInViewport({ ratio: 1 });
  await shot("01-find");
  await search.fill("GH17");
  await expect(cards).toContainText("1 bottle");
  await expect(cards).toContainText("Back row");
  await expect(cards.getByText("Bottle GH17")).toBeInViewport({ ratio: 1 });
  await expect(cards.getByRole("button", { name: /Drink one/u })).toHaveCount(0);
  await shot("02-mark");
  const marked = z
    .string()
    .parse(
      nativeRows("select id from bottles where site_id=? and bottle_number='GH17'", siteId)[0]?.[
        "id"
      ],
    );
  const move = async (id: string, storageLocationId: string, positionHint?: string) => {
    const result = await request.patch("/api/bottles", {
      headers,
      data: { id, storageLocationId, positionHint },
    });
    expect(result.status(), await result.text()).toBe(200);
  };
  const reparent = await request.patch("/api/storage-locations/" + firstLocationId, {
    headers,
    data: { parentId: secondLocationId },
  });
  expect(reparent.status(), await reparent.text()).toBe(200);
  await move(marked, firstLocationId, "Bay 8");
  await cards.getByRole("button", { name: "View details" }).click();
  const overview = page.locator(".bottle-overview");
  await expect(overview).toContainText("Second shelf / First rack");
  await expect(overview).toContainText("Bay 8");
  await expect(overview).toContainText("Bottle GH17");
  await move(marked, secondLocationId, "Back row");
  const restore = await request.patch("/api/storage-locations/" + firstLocationId, {
    headers,
    data: { parentId: null },
  });
  expect(restore.status(), await restore.text()).toBe(200);
  await page.goto("/");
  await page.getByRole("button", { name: "Drink queue 3", exact: true }).click();
  await expect(cards).toContainText("3 bottles");
  const drink = cards.getByRole("button", { name: /Drink one.*First rack/u });
  await expect(drink).toBeInViewport({ ratio: 1 });
  await shot("03-queue");
  const ordinary = z
    .string()
    .parse(
      nativeRows(
        "select b.id from bottles b join wine_vintages w on w.id=b.wine_vintage_id where b.site_id=? and w.vintage_year=2020 and b.reserved_for is null and b.bottle_number is null",
        siteId,
      )[0]?.["id"],
    );
  await move(ordinary, secondLocationId);
  const stale = page.waitForResponse("**/api/stock");
  await drink.click();
  expect((await stale).status()).toBe(409);
  const consumed = () =>
    nativeRows("select id from bottles where site_id=? and status='consumed'", siteId);
  expect(consumed()).toEqual([]);
  await page.reload();
  await cards.getByText("Drink from…").click();
  const second = cards.getByRole("button", { name: /Drink one.*Second shelf/u });
  await expect(cards).toContainText("1 individually marked");
  await expect(second).toBeInViewport({ ratio: 1 });
  await expect(drink).toBeInViewport({ ratio: 1 });
  await shot("04-sources");
  await second.click();
  const undo = page.getByRole("button", { name: "Undo", exact: true });
  await expect(undo).toBeVisible();
  expect(consumed()).toEqual([{ id: ordinary }]);
  await undo.click();
  await expect.poll(consumed).toEqual([]);
  await expect(page.getByText("Undone.")).toBeVisible();
  await page.getByRole("button", { name: "Dismiss", exact: true }).click();
  await page.getByRole("button", { name: "Review missing windows" }).click();
  await expect(cards).toContainText("2022");
  const setWindow = cards.getByRole("button", { name: "Set window" });
  await expect(setWindow).toBeInViewport({ ratio: 1 });
  await shot("05-missing");
  await setWindow.click();
  const dialog = page.getByRole("dialog", { name: "Drinking window" });
  await expect(dialog).toContainText("3 linked bottles");
  const from = dialog.getByRole("textbox", { name: "Drink from" });
  const to = dialog.getByRole("textbox", { name: "Drink to" });
  const save = dialog.getByRole("button", { name: "Save window" });
  await from.fill(String(year));
  await to.fill(String(year - 1));
  await expect(save).toBeDisabled();
  await expect(dialog.getByRole("alert")).toContainText("end year");
  await to.fill(String(year + 1));
  await to.blur();
  await expect(dialog.locator(".window-preview")).toContainText("Drink soon");
  await expect(save).toBeInViewport({ ratio: 1 });
  await shot("06-window");
  const saving = page.waitForResponse("**/api/wines/drinking-window");
  await save.click();
  const response = await saving;
  expect(response.status(), await response.text()).toBe(200);
  await expect(dialog).toHaveCount(0);
  await expect(cards).toHaveCount(0);
  await page.goBack();
  await expect(cards).toHaveCount(2);
  await expect(page.getByText("6 bottles across 2 wines")).toBeVisible();
  expect(
    nativeRows(
      "select vintage_year,drink_from_year,drink_to_year from wine_vintages where site_id=? order by vintage_year",
      siteId,
    ),
  ).toEqual([
    { vintage_year: 2020, drink_from_year: null, drink_to_year: year + 1 },
    { vintage_year: 2022, drink_from_year: year, drink_to_year: year + 1 },
  ]);
});

test("a filtered wine reviews all linked stock and keeps dates through a competing edit", async ({
  page,
  request,
  localCatalogue,
}) => {
  const { siteId, firstLocationId, secondLocationId } = localCatalogue;
  const headers = { "x-dev-user": "local-browser" };
  const added = await request.post("/api/additions/bottles", {
    headers,
    data: {
      siteId,
      operationId: randomUUID(),
      wine: { wineryName: "Green Vale", designation: "Red", drinkFromYear: 2021 },
      quantity: 3,
      allocation: {
        splits: [
          { quantity: 1, storageLocationId: firstLocationId },
          { quantity: 2, storageLocationId: secondLocationId },
        ],
      },
    },
  });
  expect(added.status(), await added.text()).toBe(201);
  const { id, wine } = z
    .object({ id: z.string(), wine: z.string() })
    .parse(nativeRows("select id,wine_vintage_id wine from bottles where site_id=?", siteId)[0]);
  await page.goto("/");
  await page.getByRole("textbox", { name: "Search bottles" }).fill("First rack");
  const card = page.getByRole("article");
  await expect(card).toContainText("1 bottle");
  await card.getByRole("button", { name: "Edit window" }).click();
  const dialog = page.getByRole("dialog", { name: "Drinking window" });
  await expect(dialog).toContainText("3 linked bottles");
  const from = dialog.getByRole("textbox", { name: "Drink from" });
  await from.fill("2030");
  const edit = await request.patch("/api/bottles", {
    headers,
    data: {
      id,
      wineEditScope: "shared",
      expectedWineVintageId: wine,
      expectedAffectedBottleCount: 3,
      wine: { drinkFromYear: null, drinkToYear: 2042, region: "Hunter" },
    },
  });
  expect(edit.status(), await edit.text()).toBe(200);
  const save = dialog.getByRole("button", { name: "Save window" });
  await save.click();
  await expect(dialog.getByRole("alert")).toContainText("Through 2042");
  await expect(dialog.getByRole("alert")).toContainText("Region");
  await expect(dialog.getByRole("alert")).toContainText("Hunter");
  await expect(from).toHaveValue("2030");
  await expect(save).toBeDisabled();
  await dialog.getByRole("button", { name: "Keep my dates for this wine" }).click();
  const dates = () =>
    nativeRows("select drink_from_year,drink_to_year from wine_vintages where id=?", wine);
  expect(dates()).toEqual([{ drink_from_year: null, drink_to_year: 2042 }]);
  await save.click();
  await expect(dialog).toHaveCount(0);
  expect(dates()).toEqual([{ drink_from_year: 2030, drink_to_year: null }]);
  await card.getByRole("button", { name: "Edit window" }).click();
  await from.clear();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await dialog.getByRole("button", { name: "Keep editing" }).click();
  await save.click();
  await expect(card.getByRole("button", { name: "Set window" })).toBeVisible();
  expect(dates()).toEqual([{ drink_from_year: null, drink_to_year: null }]);
});

test("Back keeps a window draft and rechecking a lost reply refreshes stock without retrying the write", async ({
  page,
  request,
  localCatalogue,
}) => {
  const year = new Date().getUTCFullYear();
  const added = await request.post("/api/additions/bottles", {
    headers: { "x-dev-user": "local-browser" },
    data: {
      siteId: localCatalogue.siteId,
      operationId: randomUUID(),
      wine: { wineryName: "Green Vale", designation: "Red", drinkFromYear: year },
      quantity: 1,
    },
  });
  expect(added.status(), await added.text()).toBe(201);
  await page.goto("/?area=management");
  await page.getByRole("button", { name: "Drink queue 1", exact: true }).click();
  await page.getByRole("button", { name: "Edit window" }).click();
  const dialog = page.getByRole("dialog", { name: "Drinking window" });
  const from = dialog.getByRole("textbox", { name: "Drink from" });
  await from.clear();
  await page.goBack();
  await expect(page).toHaveURL(/area=management/u);
  await expect(from).toHaveValue("");
  await page.goForward();
  await expect(page).toHaveURL(/drink=queue/u);
  await expect(from).toHaveValue("");
  let writes = 0;
  await page.route("**/api/wines/drinking-window", async (route) => {
    writes += 1;
    expect((await route.fetch()).status()).toBe(200);
    await route.abort();
  });
  await dialog.getByRole("button", { name: "Save window" }).click();
  await dialog.getByRole("button", { name: "Reload wine" }).click();
  await dialog.getByRole("button", { name: "Use latest dates" }).click();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("article")).toHaveCount(0);
  await page.getByRole("button", { name: "Review missing windows" }).click();
  await expect(page.getByRole("button", { name: "Set window" })).toBeVisible();
  expect(writes).toBe(1);
});
