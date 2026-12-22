import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Page } from "@playwright/test";
import { z } from "zod";

import { expect, nativeRows, test } from "./local-worker-fixtures.ts";

const labelPhoto = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGO4c+cOAAUsApUYk4oFAAAAAElFTkSuQmCC",
  "base64",
);

const additionSchema = z.object({
  data: z.object({ bottleIds: z.array(z.string()), wineVintageId: z.string() }),
});
const operationSchema = z.object({ operationId: z.string() });

async function fillAddition(page: Page, siteName: string, quantity: number): Promise<void> {
  await page.goto("/");
  await page.getByRole("button", { exact: true, name: "Add bottles" }).click();
  await page.getByRole("button", { name: "Enter wine details" }).click();
  const dialog = page.getByRole("dialog", { exact: true, name: "Add bottle" });
  await dialog.getByRole("combobox", { name: "Bottle location" }).click();
  await page.getByRole("option", { exact: true, name: `${siteName} / First rack` }).click();
  await dialog.getByRole("textbox", { exact: true, name: "Winery" }).fill("Browser Winery");
  await dialog
    .getByRole("textbox", { exact: true, name: "Designation (optional)" })
    .fill("Native integration Shiraz");
  await dialog.locator("input[name='quantity']").fill(String(quantity));
  await dialog.getByText("Bottle identifiers and notes", { exact: true }).click();
  await dialog.getByRole("textbox", { name: "Position note" }).fill("Initial row");
  await dialog.getByRole("textbox", { name: "Bottle notes" }).fill("Bought for the native flow");
}

function bottleRows(siteId: string) {
  return nativeRows(
    `SELECT b.id, b.wine_vintage_id, b.status, l.storage_location_id, l.position_hint
     FROM bottles b LEFT JOIN bottle_locations l ON l.bottle_id = b.id
     WHERE b.site_id = ? ORDER BY b.id`,
    siteId,
  );
}

test("finds a bottle by its award in the browser and MCP", async ({
  page,
  request,
  localCatalogue,
}) => {
  const query = "etoile Regional Trophy shelf";
  const add = async (designation: string, awards: { awardName: string; awardLevel: string }[]) => {
    const response = await request.post("/api/additions/bottles", {
      headers: { "x-dev-user": "local-browser" },
      data: {
        operationId: crypto.randomUUID(),
        siteId: localCatalogue.siteId,
        storageLocationId: localCatalogue.secondLocationId,
        wine: { wineryName: "E\u0301toile", designation },
        awards,
      },
    });
    expect(response.status(), await response.text()).toBe(201);
    return additionSchema.parse(await response.json()).data.bottleIds;
  };
  const [winner] = await add("Reserve", [{ awardName: "Regional Trophy", awardLevel: "Gold" }]);
  await add("Estate Shiraz", []);

  await page.goto("/");
  const cards = page.locator(".bottle-card");
  await expect(cards).toHaveCount(2);
  await page.getByRole("textbox", { name: "Search bottles" }).fill(query);
  await expect(page).toHaveURL((url) => url.searchParams.get("q") === query);
  await expect(cards).toHaveCount(1);
  await expect(cards).toHaveAttribute("data-inventory-bottle-ids", winner ?? "");

  const mcp = new Client({ name: "bottle-search-browser-test", version: "1" });
  try {
    await mcp.connect(
      new StreamableHTTPClientTransport(new URL("/mcp", page.url()), {
        requestInit: { headers: { "x-dev-user": "local-browser" } },
      }),
    );
    const found = await mcp.callTool({ name: "cellar.search_bottles", arguments: { query } });
    expect(found.isError, JSON.stringify(found.content)).not.toBe(true);
    expect(found.structuredContent).toMatchObject({
      bottles: [{ bottleId: winner }],
      returnedCount: 1,
    });
  } finally {
    await mcp.close();
  }
});

test("persists physical bottle additions, moves, consumed history and restore through the local Worker", async ({
  page,
  localCatalogue,
}, testInfo) => {
  const { firstLocationId, secondLocationId, siteId, siteName } = localCatalogue;
  await fillAddition(page, siteName, 3);
  const addedResponse = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/additions/bottles" &&
      response.request().method() === "POST",
  );
  await page.getByRole("button", { exact: true, name: "Save bottle" }).click();
  const response = await addedResponse;
  expect(response.status()).toBe(201);
  const { bottleIds, wineVintageId } = additionSchema.parse(await response.json()).data;
  expect(new Set(bottleIds).size).toBe(3);
  const originalRows = bottleRows(siteId);
  expect(originalRows).toEqual(
    bottleIds.toSorted().map((id) => ({
      id,
      position_hint: "Initial row",
      status: "in_stock",
      storage_location_id: firstLocationId,
      wine_vintage_id: wineVintageId,
    })),
  );

  await page.reload();
  await expect(page.getByText("3 bottles", { exact: true }).last()).toBeVisible();
  await page.getByText("Choose a bottle", { exact: true }).click();
  const targetId = bottleIds[0] ?? "";
  await page
    .getByRole("listitem")
    .filter({ hasText: `Bottle ID: ${targetId}` })
    .getByRole("button", { name: /^View details for bottle /u })
    .click();
  let detail = page.getByRole("dialog", { exact: true, name: "Bottle details" });
  await expect(detail.getByText("Bought for the native flow", { exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("desktop-bottle-details.png") });
  await detail.getByRole("button", { exact: true, name: "Move" }).click();
  const move = page.getByRole("dialog", { exact: true, name: "Move bottle" });
  await move.getByRole("combobox", { name: "Bottle location" }).click();
  await page.getByRole("option", { exact: true, name: `${siteName} / Second shelf` }).click();
  await move.getByRole("textbox", { name: "Position note" }).fill("Target slot");
  await move.getByRole("button", { exact: true, name: "Move bottle" }).click();
  detail = page.getByRole("dialog", { exact: true, name: "Bottle details" });
  await expect(detail.getByText("Target slot", { exact: true })).toBeVisible();
  expect(bottleRows(siteId)).toEqual(
    originalRows.map((row) =>
      row["id"] === targetId
        ? { ...row, position_hint: "Target slot", storage_location_id: secondLocationId }
        : row,
    ),
  );

  await detail.getByRole("button", { exact: true, name: "Close" }).click();
  const moved = page.getByRole("listitem").filter({ hasText: "Target slot" }).getByRole("button");
  await expect(moved).toBeFocused();
  await moved.click();
  await expect(detail.getByText(targetId, { exact: true })).toBeVisible();
  await detail.getByRole("button", { exact: true, name: "Mark consumed" }).click();
  const consume = page.getByRole("dialog", { exact: true, name: "Mark consumed" });
  await expect(consume).toContainText(targetId);
  await expect(consume).toContainText("Second shelf / Target slot");
  await consume.getByLabel("Consumed on (optional)").fill("2026-01-22");
  await consume.getByRole("button", { exact: true, name: "Mark consumed" }).click();
  await expect(detail).toBeHidden();
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toBeVisible();
  expect(bottleRows(siteId).filter((row) => row["status"] === "consumed")).toEqual([
    {
      id: targetId,
      position_hint: "Target slot",
      status: "consumed",
      storage_location_id: secondLocationId,
      wine_vintage_id: wineVintageId,
    },
  ]);
  await page.getByRole("radio", { exact: true, name: "Consumed" }).click();
  await expect(page).toHaveURL(/status=consumed/u);
  await page.reload();
  await expect(page.locator(".bottle-card")).toHaveCount(1);
  await page.screenshot({ path: testInfo.outputPath("desktop-consumed-history.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: /Filters/u }).click();
  await expect(page.getByRole("radio", { exact: true, name: "Consumed" })).toBeChecked();
  await page.screenshot({ path: testInfo.outputPath("phone-consumed-history.png") });
  await page.getByRole("button", { exact: true, name: "View details" }).click();
  detail = page.getByRole("dialog", { exact: true, name: "Bottle details" });
  await expect(detail.getByText("Target slot", { exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("phone-bottle-details.png") });
  const history = detail.locator(".bottle-history");
  await history.getByText("Bottle history").click();
  await expect(history.locator("li").first()).toContainText("22 Jan 2026 · Entered");
  await expect(history.locator("li").first()).not.toContainText("Selected by quantity");
  await expect(history.locator("li").last()).toContainText("Target slot");
  await detail.getByRole("button", { exact: true, name: "Restore to inventory" }).click();
  const restore = page.getByRole("dialog", { exact: true, name: "Restore to inventory" });
  await expect(restore).toContainText(targetId);
  await expect(restore).toContainText("Second shelf / Target slot");
  await restore.getByRole("button", { exact: true, name: "Restore to inventory" }).click();
  await expect(detail.getByText("In stock", { exact: true })).toBeVisible();
  await detail.getByRole("button", { exact: true, name: "Close" }).click();
  await expect(page.locator(".bottle-card")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Consumed bottles", exact: true })).toBeFocused();
  await page.getByRole("radio", { exact: true, name: "In stock" }).click();
  await expect(page.getByText("3 bottles", { exact: true }).last()).toBeVisible();
  expect(bottleRows(siteId)).toEqual(
    originalRows.map((row) =>
      row["id"] === targetId
        ? { ...row, position_hint: "Target slot", storage_location_id: secondLocationId }
        : row,
    ),
  );
});

test("retries a lost addition acknowledgement with the committed native D1 receipt exactly once", async ({
  page,
  localCatalogue,
}) => {
  const { siteId, siteName } = localCatalogue;
  const payloads: string[] = [];
  const results: z.infer<typeof additionSchema>["data"][] = [];
  await page.route("**/api/additions/bottles", async (route) => {
    if (route.request().method() !== "POST") {
      await route.continue();
      return;
    }
    payloads.push(route.request().postData() ?? "");
    const response = await route.fetch();
    expect(response.status(), await response.text()).toBe(201);
    results.push(additionSchema.parse(await response.json()).data);
    if (payloads.length === 1) await route.abort("failed");
    else await route.fulfill({ response });
  });
  await fillAddition(page, siteName, 2);
  const dialog = page.getByRole("dialog", { exact: true, name: "Add bottle" });
  await dialog.getByRole("button", { exact: true, name: "Save bottle" }).click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(dialog.getByRole("textbox", { name: "Bottle notes" })).toHaveValue(
    "Bought for the native flow",
  );
  expect(payloads).toHaveLength(1);
  const firstCommit = bottleRows(siteId);
  expect(firstCommit).toHaveLength(2);
  const receiptBeforeRetry = nativeRows(
    "SELECT operation_id, result_json FROM addition_receipts WHERE site_id = ? AND kind = 'bottles'",
    siteId,
  );
  expect(receiptBeforeRetry).toHaveLength(1);
  expect(receiptBeforeRetry[0]?.["operation_id"]).toBe(
    operationSchema.parse(JSON.parse(payloads[0] ?? "")).operationId,
  );
  expect(JSON.parse(String(receiptBeforeRetry[0]?.["result_json"]))).toMatchObject(
    results[0] ?? {},
  );

  await dialog.getByRole("button", { exact: true, name: "Save bottle" }).click();
  await expect(dialog).not.toBeVisible();
  expect(payloads).toHaveLength(2);
  expect(payloads[1]).toBe(payloads[0]);
  expect(results[1]).toEqual(results[0]);
  expect(bottleRows(siteId)).toEqual(firstCommit);
  expect(
    nativeRows(
      "SELECT operation_id, result_json FROM addition_receipts WHERE site_id = ? AND kind = 'bottles'",
      siteId,
    ),
  ).toEqual(receiptBeforeRetry);
  await page.reload();
  await expect(page.getByText("2 bottles", { exact: true }).last()).toBeVisible();
});

test("reviews a photo capture before committing the corrected bottles through the local Worker", async ({
  page,
  localCatalogue,
}, testInfo) => {
  test.setTimeout(60_000);
  const { firstLocationId, siteId, siteName } = localCatalogue;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.getByRole("button", { exact: true, name: "Add bottles" }).click();
  await page.getByRole("button", { name: "Start a delivery" }).click();
  await page.getByText("Delivery details", { exact: true }).click();
  await page.getByRole("textbox", { name: "Supplier" }).fill("Estate cellar door");
  await page.getByRole("combobox", { name: "Bottle location" }).click();
  await page.getByRole("option", { exact: true, name: `${siteName} / First rack` }).click();
  await page.locator("input[name='quantity']").fill("3");
  await page.locator("#capture-bottle-photos").setInputFiles({
    buffer: labelPhoto,
    mimeType: "image/png",
    name: "label.png",
  });

  const [submission] = await Promise.all([
    page.waitForResponse("**/api/additions/bottle-captures"),
    page.getByRole("button", { exact: true, name: "Send photos for review" }).click(),
  ]);
  expect(submission.status(), await submission.text()).toBe(201);
  const { captureId } = z
    .object({ data: z.object({ captureId: z.string() }) })
    .parse(await submission.json()).data;
  await expect(page.getByRole("button", { name: "Review capture" })).toBeVisible({
    timeout: 15_000,
  });
  await page.getByRole("button", { name: "Review capture" }).click();
  const producer = page.getByRole("textbox", { exact: true, name: "Producer / winery" });
  await expect(producer).toHaveValue("Producer");
  const link = page.getByRole("link", { name: "Open original photo label.png" });
  const originalUrl = z.string().parse(await link.getAttribute("href"));
  const original = await page.request.get(originalUrl);
  expect(original.status()).toBe(200);
  expect(await original.body()).toEqual(labelPhoto);
  expect(bottleRows(siteId)).toEqual([]);

  const designation = page.getByRole("textbox", { name: /Wine name \/ designation/u });
  await expect(designation).toHaveValue("X".repeat(181));
  await designation.fill("Estate Reserve");
  await producer.fill("Corrected producer");
  const [saved] = await Promise.all([
    page.waitForResponse("**/api/bottle-captures/review"),
    page.getByRole("button", { exact: true, name: "Save corrections" }).click(),
  ]);
  expect(saved.status(), await saved.text()).toBe(200);
  expect(bottleRows(siteId)).toEqual([]);
  const mcp = new Client({ name: "capture-review-browser-test", version: "1" });
  try {
    await mcp.connect(
      new StreamableHTTPClientTransport(new URL("/mcp", page.url()), {
        requestInit: { headers: { "x-dev-user": "local-browser" } },
      }),
    );
    expect((await mcp.listTools()).tools.map((tool) => tool.name)).toEqual(
      expect.arrayContaining([
        "cellar.add_bottles",
        "cellar.restore_bottle",
        "cellar.list_captures",
        "cellar.get_capture_review",
        "cellar.save_capture_review",
      ]),
    );
    const read = await mcp.callTool({
      name: "cellar.get_capture_review",
      arguments: { captureId },
    });
    const { confirmationUrl, reviewRevision } = z
      .object({ confirmationUrl: z.url(), reviewRevision: z.number() })
      .parse(read.structuredContent);
    const corrected = await mcp.callTool({
      name: "cellar.save_capture_review",
      arguments: {
        captureId,
        expectedRevision: reviewRevision,
        candidate: { bottle: { notes: "Gift" } },
      },
    });
    expect(corrected.isError, JSON.stringify(corrected.content)).not.toBe(true);
    await page.goto(confirmationUrl);
    await expect(
      page.getByText(/link was created for revision 1.*current revision is 2/iu),
    ).toBeVisible();
    await expect(producer).toHaveValue("Corrected producer");
    await expect(page.getByRole("textbox", { name: "Bottle size (ml)" })).toHaveValue("1500");
    expect(bottleRows(siteId)).toEqual([]);
  } finally {
    await mcp.close();
  }
  await page.getByRole("textbox", { name: "Quantity to add" }).fill("2");
  await expect(page.getByText(/Bottle number and bottle notes apply to the first/u)).toBeVisible();
  const [confirmation] = await Promise.all([
    page.waitForResponse("**/api/bottle-captures/import"),
    page.getByRole("button", { exact: true, name: "Add bottles as new wine" }).click(),
  ]);
  expect(confirmation.status(), await confirmation.text()).toBe(200);
  const { bottleIds } = additionSchema.parse(await confirmation.json()).data;
  expect(new Set(bottleIds).size).toBe(2);
  expect(
    nativeRows(
      `SELECT b.id,b.supplier,w.name AS producer, l.storage_location_id, b.status, b.volume_ml, b.lot_code, b.notes, v.designation
       FROM bottles b JOIN wine_vintages v ON v.id = b.wine_vintage_id
       JOIN wineries w ON w.id = v.winery_id JOIN bottle_locations l ON l.bottle_id = b.id
       WHERE b.site_id = ? ORDER BY b.id`,
      siteId,
    ),
  ).toEqual(
    bottleIds.toSorted().map((id) => ({
      id,
      supplier: "Estate cellar door",
      producer: "Corrected producer",
      designation: "Estate Reserve",
      notes: id === bottleIds[0] ? "Gift" : null,
      volume_ml: 1500,
      lot_code: "L17",
      status: "in_stock",
      storage_location_id: firstLocationId,
    })),
  );

  async function openAddedBottle(index: number): Promise<void> {
    await page.getByText("View added bottles", { exact: true }).click();
    const trigger = page.getByRole("button", { name: `View details for bottle ${index + 1}` });
    await trigger.click();
    const detail = page.getByRole("dialog", { name: "Bottle details" });
    await expect(
      detail.getByText(z.string().parse(bottleIds[index]), { exact: true }),
    ).toBeVisible();
    await detail.getByRole("button", { name: "Close", exact: true }).click();
    await expect(trigger).toBeFocused();
  }
  await openAddedBottle(1);
  await page.getByRole("link", { name: "All captures" }).click();
  await expect(page.getByRole("heading", { name: "All captures" })).toBeFocused();
  await page.getByRole("button", { name: "View capture details" }).click();
  await openAddedBottle(0);

  const requests: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/bottle-capture-image")
      requests.push(request.postData() ?? "");
  });
  await page.goto("/");
  const preview = page.getByRole("button", { name: /View label photos/u });
  await expect(preview).toBeVisible();
  await expect.poll(() => requests.length).toBeGreaterThan(0);
  expect(requests.every((body) => new URLSearchParams(body).get("preview") === "1")).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("label-card.png") });
  await preview.click();
  await expect(page.getByText("Confirmed at import")).toBeVisible();
  await page.getByRole("button", { name: /Hide label photos/u }).click();
  await page.getByRole("button", { name: "Choose a bottle" }).click();
  await page.getByRole("button", { name: "View details for bottle 1" }).click();
  const dialog = page.getByRole("dialog", { name: "Bottle details" });
  await dialog.getByText("Label photos and review").click();
  const reading = dialog
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: "Label reading" }) })
    .last();
  await expect(reading.getByText("Producer", { exact: true })).toBeVisible();
  const accepted = dialog
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: "Confirmed at import" }) })
    .last();
  await expect(accepted.getByText("Corrected producer", { exact: true })).toBeVisible();
  await expect(accepted.getByText("Estate Reserve", { exact: true })).toBeVisible();
  await reading.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("label-review.png") });
  const [image] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/bottle-capture-image") &&
        response.request().postData()?.includes("original=1") === true,
    ),
    dialog.getByRole("button", { name: "Open original photo label.png" }).click(),
  ]);
  expect(await image.body()).toEqual(labelPhoto);
});

test("replays interrupted photo intake after reload and restores review edits without adding stock", async ({
  page,
  localCatalogue,
}) => {
  const { siteId } = localCatalogue;
  const capturesInD1 = () =>
    nativeRows("SELECT id, quantity FROM bottle_captures WHERE site_id = ?", siteId);
  const received: string[] = [];
  await page.route("**/api/additions/bottle-captures", async (route) => {
    const response = await route.fetch();
    expect(response.ok(), await response.text()).toBe(true);
    received.push(
      z.object({ data: z.object({ captureId: z.string() }) }).parse(await response.json()).data
        .captureId,
    );
    if (received.length === 1) await route.abort("failed");
    else await route.fulfill({ response });
  });
  await page.goto("/?area=captures");
  const description = page.getByRole("textbox", { name: "Label or bottle note" });
  await description.fill("Mixed case · faded label");
  await page.locator("input[name=quantity]").fill("4");
  await page
    .locator("#capture-bottle-photos")
    .setInputFiles({ buffer: labelPhoto, mimeType: "image/png", name: "label.png" });
  const submit = page.getByRole("button", { exact: true, name: "Send photos for review" });
  await submit.click();
  await expect(page.getByRole("button", { name: "Start another capture" })).toBeVisible();
  expect(capturesInD1()).toEqual([{ id: received[0], quantity: 4 }]);
  await expect(page.locator("input[name=quantity]")).toBeDisabled();
  await expect(page.getByRole("button", { name: "Take photo" })).toBeDisabled();
  await page.reload();
  await expect(page.getByRole("list", { name: "Selected bottle photos" })).toContainText(
    "label.png",
  );
  await expect(page.locator("input[name=quantity]")).toHaveValue("4");
  await expect(page.locator("input[name=quantity]")).toBeDisabled();
  await expect(description).toHaveValue("Mixed case · faded label");
  await expect(description).toBeDisabled();
  expect(received).toHaveLength(1);
  await submit.click();
  await expect(page.getByRole("list", { name: "Selected bottle photos" })).toHaveCount(0);
  expect(received).toEqual([received[0], received[0]]);
  expect(capturesInD1()).toEqual([{ id: received[0], quantity: 4 }]);
  const review = page.getByRole("button", { name: "Review capture", exact: true });
  await expect(review).toBeVisible({ timeout: 15000 });
  await review.click();
  await expect(page.getByText(/Note from intake.*Mixed case · faded label/u)).toBeVisible();
  await expect(description).toHaveValue("");
  const producer = page.getByRole("textbox", { name: "Producer / winery", exact: true });
  await producer.fill("Local correction");
  await page.reload();
  await expect(producer).toHaveValue("Local correction");
  await expect(page.getByRole("list", { name: "Selected bottle photos" })).toHaveCount(0);
  expect(bottleRows(siteId)).toEqual([]);
  await page.getByRole("button", { name: "Discard unsaved corrections" }).click();
  await page.reload();
  await review.click();
  await expect(producer).toHaveValue("Producer");
});

test("resumes a lost manual addition then repeats the wine in three taps, preserving physical identity", async ({
  page,
  localCatalogue,
}, testInfo) => {
  const { siteId, siteName } = localCatalogue;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route(
    "**/api/additions/bottles",
    async (route) => {
      const response = await route.fetch();
      expect(response.status(), await response.text()).toBe(201);
      await route.abort("failed");
    },
    { times: 1 },
  );
  await fillAddition(page, siteName, 1);
  const save = page.getByRole("button", { exact: true, name: "Save bottle" });
  await save.click();
  await expect(page.getByRole("dialog").getByRole("alert")).toBeVisible();
  const first = bottleRows(siteId);
  expect(first).toHaveLength(1);
  await page.reload();
  await page.getByRole("button", { name: "Resume bottle draft" }).click();
  await page.getByRole("button", { exact: true, name: "Resume draft" }).click();
  await save.click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(bottleRows(siteId)).toEqual(first);
  await page.getByRole("button", { name: "View details", exact: true }).click();
  await page.getByRole("button", { name: "Add more of this wine" }).click();
  await expect(save).toBeVisible();
  await expect(save).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: testInfo.outputPath("phone-repeat.png") });
  await save.click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const after = bottleRows(siteId);
  expect(after).toHaveLength(2);
  const added = after.find((row) => row["id"] !== first[0]?.["id"]);
  expect(added).toMatchObject({
    position_hint: null,
    storage_location_id: localCatalogue.firstLocationId,
    wine_vintage_id: first[0]?.["wine_vintage_id"],
  });
  expect(nativeRows("SELECT notes FROM bottles WHERE id = ?", String(added?.["id"]))).toEqual([
    { notes: null },
  ]);
});

test("compares identical labels by record and protects a shared correction from a competing save", async ({
  page,
  request,
  localCatalogue,
}, testInfo) => {
  const { siteId, siteName } = localCatalogue;
  const headers = { "x-dev-user": "local-browser" };
  const seed = await request.post("/api/additions/bottles", {
    headers,
    data: {
      operationId: crypto.randomUUID(),
      siteId,
      wine: {
        wineryName: "Browser Winery",
        designation: "Native integration Shiraz",
        notes: "Stored tasting note",
      },
    },
  });
  expect(seed.status(), await seed.text()).toBe(201);
  const original = additionSchema.parse(await seed.json()).data;
  await page.setViewportSize({ width: 390, height: 844 });
  await fillAddition(page, siteName, 1);
  const possible = page.getByRole("region", { name: "Possible matches" });
  await expect(possible).toContainText(original.wineVintageId);
  await possible.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("phone-matches.png") });
  const save = page.getByRole("button", { exact: true, name: "Save bottle" });
  await save.click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const separate = bottleRows(siteId);
  expect(new Set(separate.map((row) => row["wine_vintage_id"])).size).toBe(2);
  await fillAddition(page, siteName, 1);
  const options = possible.getByRole("button", { name: /^Use this wine/u });
  await expect(options).toHaveCount(2);
  for (const compare of await possible.getByText("Compare stock and evidence").all())
    await compare.click();
  const withEvidence = possible.getByRole("listitem").filter({ hasText: "Stored tasting note" });
  await expect(withEvidence).toContainText("1 in stock");
  await withEvidence.getByRole("button", { name: /Use this wine/u }).click();
  await expect(page.getByRole("region", { name: "Selected wine details" })).toContainText(
    original.wineVintageId,
  );
  expect(bottleRows(siteId)).toHaveLength(2);
  await save.click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const related = bottleRows(siteId).filter(
    (row) => row["wine_vintage_id"] === original.wineVintageId,
  );
  expect(related).toHaveLength(2);
  await page.getByText("Choose a bottle", { exact: true }).click();
  const id = original.bottleIds[0] ?? "";
  await page
    .getByRole("listitem")
    .filter({ hasText: "No storage location" })
    .getByRole("button", { name: /^View details for bottle /u })
    .click();
  await expect(page.getByText("Stored tasting note", { exact: true })).toBeVisible();
  await page.getByText("Manage bottle", { exact: true }).click();
  await page.getByRole("button", { name: "Correct shared wine", exact: true }).click();
  const designation = page.getByRole("textbox", { name: "Designation (optional)" });
  await designation.fill("My new name");
  await expect(page.getByRole("region", { name: "Your shared corrections" })).toContainText(
    "2 linked bottles",
  );
  const edited = await request.patch("/api/bottles", {
    headers,
    data: {
      id,
      wineEditScope: "shared",
      expectedWineVintageId: original.wineVintageId,
      expectedAffectedBottleCount: 2,
      wine: { designation: "Saved elsewhere" },
    },
  });
  expect(edited.ok(), await edited.text()).toBe(true);
  const correction = page.getByRole("button", { name: "Save wine corrections" });
  const saving = page.waitForResponse((response) => response.request().method() === "PATCH");
  await correction.click();
  expect((await saving).status()).toBe(409);
  const changes = page.getByRole("region", { name: "Changes since you opened this bottle" });
  await expect(changes).toContainText("Native integration Shiraz → Saved elsewhere");
  await expect(designation).toHaveValue("My new name");
  await expect(correction).toBeDisabled();
  await changes.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("phone-conflict.png") });
  await changes.getByRole("radio", { name: /Mine.*My new name/u }).click();
  const apply = changes.getByRole("button", { name: "Update draft" });
  await apply.click();
  await expect(changes).toHaveCount(0);
  await expect(designation).toHaveValue("My new name");
  const third = await request.patch("/api/bottles", {
    headers,
    data: {
      id,
      wineEditScope: "shared",
      expectedWineVintageId: original.wineVintageId,
      expectedAffectedBottleCount: 2,
      wine: { designation: "Third edit", notes: "Keep this note" },
    },
  });
  expect(third.ok(), await third.text()).toBe(true);
  const again = page.waitForResponse((r) => r.request().method() === "PATCH");
  await correction.click();
  expect((await again).status()).toBe(409);
  await expect(changes).toContainText("Saved elsewhere → Third edit");
  await expect(apply).toBeDisabled();
  await changes.getByRole("radio", { name: /Mine.*My new name/u }).click();
  await apply.click();
  await expect(designation).toHaveValue("My new name");
  const commit = page.waitForResponse((r) => r.request().method() === "PATCH");
  await correction.click();
  const response = await commit;
  expect(response.status()).toBe(200);
  expect(response.request().postDataJSON()).toMatchObject({
    expected: { designation: "Third edit" },
    wine: { designation: "My new name" },
  });
  await expect(
    page.getByText("My new name", { exact: true }).filter({ visible: true }),
  ).toBeVisible();
  expect(
    nativeRows(
      "SELECT designation, notes FROM wine_vintages WHERE site_id = ? ORDER BY designation",
      siteId,
    ),
  ).toEqual([
    { designation: "My new name", notes: "Keep this note" },
    { designation: "Native integration Shiraz", notes: null },
  ]);
});

test("a changed selected wine unlocks the addition and preserves the physical draft", async ({
  page,
  request,
  localCatalogue,
}) => {
  const { siteId, siteName } = localCatalogue;
  const headers = { "x-dev-user": "local-browser" };
  const seed = await request.post("/api/additions/bottles", {
    headers,
    data: {
      operationId: crypto.randomUUID(),
      siteId,
      wine: {
        wineryName: "Browser Winery",
        designation: "Native integration Shiraz",
        grapeVarieties: ["Shiraz"],
        appellation: "Barossa",
      },
    },
  });
  expect(seed.status(), await seed.text()).toBe(201);
  const { bottleIds, wineVintageId } = additionSchema.parse(await seed.json()).data;
  await fillAddition(page, siteName, 1);
  await page.getByRole("button", { name: /^Use this wine/u }).click();
  const changed = await request.patch("/api/bottles", {
    headers,
    data: {
      id: bottleIds[0],
      wineEditScope: "shared",
      expectedWineVintageId: wineVintageId,
      expectedAffectedBottleCount: 1,
      wine: { appellation: "McLaren Vale" },
    },
  });
  expect(changed.ok(), await changed.text()).toBe(true);
  const save = page.getByRole("button", { exact: true, name: "Save bottle" });
  const result = page.waitForResponse((response) =>
    response.url().endsWith("/api/additions/bottles"),
  );
  await save.click();
  expect((await result).status()).toBe(422);
  expect(bottleRows(siteId)).toHaveLength(1);
  await page.getByRole("button", { name: "Change wine" }).click();
  await expect(page.getByRole("textbox", { name: "Bottle notes" })).toHaveValue(
    "Bought for the native flow",
  );
  await expect(page.getByRole("region", { name: "Possible matches" })).toContainText(
    "McLaren Vale",
  );
  await page.getByRole("button", { name: /^Use this wine/u }).click();
  await save.click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(bottleRows(siteId)).toHaveLength(2);
});

test("browses a whole case across pages and repeats the selected size and rack", async ({
  page,
  request,
  localCatalogue,
}, testInfo) => {
  const { siteId, firstLocationId, secondLocationId } = localCatalogue;
  const headers = { "x-dev-user": "local-browser" };
  let wineId: string | undefined;
  const originalIds = new Set<string>();
  const notedIds: string[] = [];
  for (const [storageLocationId, volumeMl, quantity] of [
    [firstLocationId, 750, 24],
    [firstLocationId, 750, 24],
    [firstLocationId, 750, 3],
    [secondLocationId, 1500, 1],
  ] as const) {
    const result = await request.post("/api/additions/bottles", {
      headers,
      data: {
        operationId: crypto.randomUUID(),
        siteId,
        storageLocationId,
        quantity,
        positionHint: "Old position",
        bottle: { volumeMl, notes: "Old notes" },
        ...(wineId === undefined
          ? { wine: { wineryName: "Home estate", designation: "Long paddock" } }
          : { wineVintageId: wineId }),
      },
    });
    expect(result.status(), await result.text()).toBe(201);
    const receipt = additionSchema.parse(await result.json()).data;
    wineId = receipt.wineVintageId;
    for (const id of receipt.bottleIds) originalIds.add(id);
    const first = receipt.bottleIds[0];
    if (first !== undefined) notedIds.push(first);
  }
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto("/");
  const card = page.getByRole("article");
  await expect(card).toHaveCount(1);
  await expect(card).toContainText("52 bottles");
  await expect(card).toContainText("51 × 750ml");
  await expect(card).toContainText("1 × 1500ml");
  await expect(card.getByText("Choose a bottle", { exact: true })).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: testInfo.outputPath("phone-stock.png") });
  await card.getByText("Add more", { exact: true }).click();
  await card.getByRole("button", { name: /Second shelf .*1500ml/u }).click();
  const save = page.getByRole("button", { name: "Save bottle", exact: true });
  await expect(save).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: testInfo.outputPath("repeat-form.png") });
  await save.click();
  await expect(card).toContainText("53 bottles");
  expect(originalIds.size).toBe(52);
  expect(
    nativeRows(
      "SELECT id FROM bottles WHERE site_id=? AND notes='Old notes' ORDER BY id",
      siteId,
    ).map((row) => row["id"]),
  ).toEqual(notedIds.toSorted());
  const repeated = nativeRows(
    "SELECT b.id,b.wine_vintage_id,b.volume_ml,b.notes,l.storage_location_id,l.position_hint FROM bottles b JOIN bottle_locations l ON b.id=l.bottle_id WHERE b.site_id=?",
    siteId,
  ).filter((row) => !originalIds.has(String(row["id"])));
  expect(repeated).toEqual([
    {
      id: expect.any(String),
      notes: null,
      wine_vintage_id: wineId,
      volume_ml: 1500,
      storage_location_id: secondLocationId,
      position_hint: null,
    },
  ]);
  await page.goto("/?storageLocationId=" + encodeURIComponent(firstLocationId));
  await expect(card).toContainText("51 bottles");
  await expect(card).not.toContainText("Second shelf");
  await card.getByText("Choose a bottle", { exact: true }).click();
  await card.getByRole("button", { name: "Load more" }).click();
  const last = card.getByRole("button", { name: "View details for bottle 51" });
  await expect(last).toBeFocused();
  await last.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("First rack");
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(last).toBeFocused();
  await page.setViewportSize({ width: 360, height: 780 });
  await card.getByRole("button", { name: "Add more", exact: true }).click();
  await expect(dialog.getByText(wineId ?? "", { exact: true })).toBeVisible();
  await expect(save).toBeInViewport({ ratio: 1 });
  await save.click();
  await expect(card).toContainText("52 bottles");
  expect(
    nativeRows(
      "SELECT count(*) AS n FROM bottles b JOIN bottle_locations l ON b.id=l.bottle_id WHERE b.site_id=? AND b.volume_ml=750 AND l.storage_location_id=? AND b.notes IS NULL AND l.position_hint IS NULL",
      siteId,
      firstLocationId,
    ),
  ).toEqual([{ n: 1 }]);
});

test("retires a confirmed intake before a slow catalogue refresh", async ({
  page,
  localCatalogue,
}) => {
  const { siteId, siteName } = localCatalogue;
  await fillAddition(page, siteName, 3);
  const release = Promise.withResolvers<null>();
  const reading = Promise.withResolvers<null>();
  await page.route(
    "**/api/catalogue-summary",
    async (route) => {
      reading.resolve(null);
      await release.promise;
      await route.continue();
    },
    { times: 1 },
  );
  try {
    await page.getByRole("button", { name: "Save bottle", exact: true }).click();
    await reading.promise;
    await expect(page.getByRole("heading", { name: "Inventory", exact: true })).toBeVisible();
    expect(bottleRows(siteId)).toHaveLength(3);
    await page.getByRole("button", { name: "Add bottles", exact: true }).click();
    await expect(page.locator("input[name=quantity]")).toHaveValue("1");
  } finally {
    release.resolve(null);
  }
  await expect(page.getByRole("heading", { name: "Add bottles", exact: true })).toBeVisible();
});

test("keeps quantity and rack when the intake has no photos yet", async ({
  page,
  localCatalogue,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Add bottles", exact: true }).click();
  await page.getByRole("combobox", { name: "Bottle location" }).click();
  await page
    .getByRole("option", { name: localCatalogue.siteName + " / First rack", exact: true })
    .click();
  const count = page.locator("input[name=quantity]");
  await count.focus();
  await page.getByRole("button", { name: "6", exact: true }).click();
  await expect(count).toHaveValue("6");
  await page.reload();
  await expect(count).toHaveValue("6");
  await expect(page.getByRole("combobox", { name: "Bottle location" })).toContainText("First rack");
  const review = page.getByRole("button", { name: "Enter wine details" });
  await review.click();
  const dialog = page.getByRole("dialog");
  const notes = dialog.getByRole("textbox", { name: "Bottle notes" });
  await dialog.getByText("Bottle identifiers and notes", { exact: true }).click();
  await notes.fill("temporary");
  await notes.clear();
  await page.reload();
  await expect(count).toHaveValue("6");
  await expect(page.getByRole("button", { name: "Resume bottle draft" })).toHaveCount(0);
  await page
    .locator("#capture-bottle-photos")
    .setInputFiles({ buffer: labelPhoto, mimeType: "image/png", name: "old.png" });
  await page.clock.setFixedTime(new Date(Date.now() + 25 * 60 * 60 * 1000));
  await page.reload();
  await expect(review).toHaveCount(0);
  await page.getByRole("button", { name: "Continue without the missing photos" }).click();
  await review.click();
  await expect(dialog.locator("input[name=quantity]")).toHaveValue("6");
  await dialog.getByRole("textbox", { name: "Winery", exact: true }).fill("Estate");
  await dialog
    .getByRole("textbox", { name: "Designation (optional)", exact: true })
    .fill("Reserve");
  await dialog.getByRole("button", { name: "Save bottle", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await page.reload();
  await page.getByRole("button", { name: "Add bottles", exact: true }).click();
  await expect(count).toHaveValue("1");
  expect(bottleRows(localCatalogue.siteId)).toHaveLength(6);
});

test("keeps a mixed case draft across photo retakes, wine search and both confirmations", async ({
  page,
  request,
  localCatalogue,
}, testInfo) => {
  test.setTimeout(60_000);
  const { siteId, siteName, firstLocationId } = localCatalogue;
  const seed = await request.post("/api/additions/bottles", {
    headers: { "x-dev-user": "local-browser" },
    data: {
      siteId,
      operationId: crypto.randomUUID(),
      wine: { wineryName: "Hills", designation: "Reserve" },
    },
  });
  const { wineVintageId } = additionSchema.parse(await seed.json()).data;
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto("/");
  const add = page.getByRole("button", { name: "Add bottles", exact: true });
  await add.click();
  const intake = page.locator(".capture-form");
  const count = intake.locator("input[name=quantity]");
  const note = intake.getByRole("textbox", { name: "Label or bottle note" });
  const camera = intake.locator('input[capture="environment"]');
  const image = { buffer: labelPhoto, mimeType: "image/png", name: "case.png" };
  await intake.getByRole("combobox", { name: "Bottle location" }).click();
  await page.getByRole("option", { name: siteName + " / First rack" }).click();
  await page.screenshot({ path: testInfo.outputPath("intake.png"), fullPage: true });
  await intake.getByRole("button", { name: "3", exact: true }).click();
  await note.fill("Scuffed front label");
  await camera.setInputFiles(image);
  const chooseWine = async () => {
    await intake.getByRole("textbox", { name: "Search wines" }).fill("Hills");
    await intake.getByRole("button", { name: /Hills Reserve/u }).click();
  };
  await chooseWine();
  await expect(note).toHaveValue("Scuffed front label");
  await intake.getByRole("button", { name: /Remove case.png/u }).click();
  await expect(intake.getByRole("button", { name: "Add 3 bottles · 750 ml" })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("selected.png"), fullPage: true });
  await intake.getByRole("button", { name: "Change size or add details" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Compare stock and evidence")).toBeVisible();
  await expect(dialog.locator("input[name=quantity]")).toHaveValue("3");
  await expect(dialog.getByRole("textbox", { name: "Bottle notes" })).toHaveValue(
    "Scuffed front label",
  );
  await dialog.getByRole("button", { name: "Save bottle", exact: true }).click();
  await page.getByRole("button", { name: "Add another", exact: true }).click();
  await expect(count).toHaveValue("1");
  await expect(note).toHaveValue("");
  expect(
    bottleRows(siteId).filter((row) => row["storage_location_id"] === firstLocationId),
  ).toHaveLength(3);
  await chooseWine();
  await camera.setInputFiles(image);
  await count.fill("3");
  await note.fill("Check back label");
  await intake.getByRole("button", { name: "Send photos for review" }).click();
  const review = page.getByRole("button", { name: "Review capture", exact: true });
  await expect(review).toBeVisible({ timeout: 15000 });
  await review.click();
  await expect(page.getByText(/Note from intake.*Check back label/u)).toBeVisible();
  await expect(page.getByText(/Winery — entered Producer, stored Hills/u)).toBeVisible();
  await expect(page.getByRole("button", { name: "Add bottles to selected wine" })).toHaveCount(0);
  await page.getByRole("button", { name: /Review selected wine · Hills Reserve/u }).click();
  await page.getByRole("button", { name: "Add bottles to selected wine" }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("confirmation.png") });
  await expect(page.getByRole("button", { name: "Add bottles to selected wine" })).toBeVisible();
  expect(bottleRows(siteId)).toHaveLength(4);
  expect(
    nativeRows(
      "SELECT suggested_wine_vintage_id,quantity,storage_location_id FROM bottle_captures WHERE site_id=?",
      siteId,
    ),
  ).toEqual([
    { suggested_wine_vintage_id: wineVintageId, quantity: 3, storage_location_id: firstLocationId },
  ]);
  const [receipt] = await Promise.all([
    page.waitForResponse("**/api/bottle-captures/import"),
    page.getByRole("button", { name: "Add bottles to selected wine" }).click(),
  ]);
  expect(receipt.status(), await receipt.text()).toBe(200);
  const originals = additionSchema.parse(await receipt.json()).data.bottleIds;
  const first = originals[0];
  if (first === undefined) throw new Error("Missing imported bottle");
  expect(
    nativeRows("select id from bottles where site_id=? and notes='Check back label'", siteId),
  ).toEqual([{ id: first }]);
  const final = bottleRows(siteId);
  expect(final).toHaveLength(7);
  expect(
    final.filter(
      (row) =>
        row["storage_location_id"] === firstLocationId && row["wine_vintage_id"] === wineVintageId,
    ),
  ).toHaveLength(6);
  await page.getByRole("button", { name: "Correct quantity" }).click();
  const modal = page.getByRole("dialog", { name: "Review receipt" });
  await modal.getByRole("textbox", { name: "How many did you receive?" }).fill("2");
  await modal.getByRole("button", { name: "Void 1 record" }).click();
  await expect(page.getByText(/Receipt corrected · 2 received · 2 in stock/u)).toBeVisible();
  expect(
    nativeRows("select imported_bottle_ids_json from bottle_captures where site_id=?", siteId),
  ).toEqual([{ imported_bottle_ids_json: JSON.stringify(originals) }]);
  const evidence = await request.post("/api/label-evidence", {
    headers: { "x-dev-user": "local-browser" },
    data: { siteId, wineVintageId, bottleId: first },
  });
  const {
    data: [linked],
  } = z
    .object({
      data: z.array(z.object({ scope: z.string(), quantity: z.number(), captureId: z.string() })),
    })
    .parse(await evidence.json());
  expect(linked).toMatchObject({ scope: "both", quantity: 3 });
  const headers = { "x-dev-user": "local-browser" };
  const deleted = await request.post("/api/bottle-captures/delete", {
    headers,
    data: { id: linked?.captureId },
  });
  expect(deleted.ok(), await deleted.text()).toBe(true);
  const history = await request.post("/api/bottles/history", {
    headers,
    data: { siteId, bottleId: first },
  });
  expect(await history.json()).toMatchObject({
    acquisition: { initial: { storageLocationId: firstLocationId, quantity: 3 } },
  });
  const retained = await request.post("/api/receipts", { headers, data: { bottleId: first } });
  expect(await retained.json()).toMatchObject({
    data: [{ original: 3, corrections: [{ received: 2 }] }],
  });
});

test("corrects a receipt after a lost acknowledgement and reviews exact records", async ({
  page,
  localCatalogue,
}, testInfo) => {
  const { siteId, siteName } = localCatalogue;
  await page.setViewportSize({ width: 360, height: 780 });
  await fillAddition(page, siteName, 12);
  await page.getByRole("dialog").getByRole("textbox", { name: "Position note" }).clear();
  await page.getByRole("button", { name: "Save bottle", exact: true }).click();
  const shortcut = page.getByRole("button", { name: "Correct quantity" });
  await expect(shortcut).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("01-save.png") });
  await shortcut.click();
  const modal = page.getByRole("dialog", { name: "Review receipt" });
  const quantity = modal.getByRole("textbox", { name: "How many did you receive?" });
  await expect(quantity).toHaveValue("12");
  await page.screenshot({ path: testInfo.outputPath("02-review.png") });
  await quantity.fill("6");
  await page.screenshot({ path: testInfo.outputPath("03-preview.png") });
  await expect(modal.getByRole("button", { name: "Void 6 records" })).toBeInViewport({ ratio: 1 });
  await modal.getByText("Review selected records").click();
  await expect(modal.getByRole("checkbox", { checked: true })).toHaveCount(6);
  await expect(modal.getByRole("checkbox").first()).not.toBeChecked();
  await page.screenshot({ path: testInfo.outputPath("03-select.png") });
  const voidButton = modal.getByRole("button", { name: "Void 6 records" });
  await voidButton.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("04-confirm.png") });
  await page.route(
    "**/api/receipts/correct",
    async (route) => {
      const response = await route.fetch();
      expect(response.status(), await response.text()).toBe(200);
      await route.abort("failed");
    },
    { times: 1 },
  );
  await voidButton.click();
  const retry = page.getByRole("button", { name: "Retry stock change" });
  await expect(retry).toBeVisible();
  await page.reload();
  await retry.click();
  await expect(page.getByText(/Receipt corrected · 6 received · 6 in stock/u)).toBeVisible();
  expect(bottleRows(siteId).filter((row) => row["status"] === "in_stock")).toHaveLength(6);
  await page.getByRole("button", { name: "Cellar tools" }).click();
  await page.getByRole("menuitem", { name: "Receipts", exact: true }).click();
  await page.getByRole("button", { name: /6 received · 6 in stock/u }).click();
  await modal.getByText("1 correction", { exact: true }).click();
  await expect(modal).toContainText("12 → 6");
  await page.screenshot({ path: testInfo.outputPath("05-history.png") });
});

test("confirms a searched wine in place and resumes its one receipt after a lost response", async ({
  page,
  request,
  localCatalogue,
}, testInfo) => {
  const { siteId, siteName, firstLocationId } = localCatalogue;
  const headers = { "x-dev-user": "local-browser" };
  const seed = await request.post("/api/additions/bottles", {
    headers,
    data: {
      siteId,
      operationId: crypto.randomUUID(),
      wine: { wineryName: "Hills", designation: "Reserve", appellation: "Barossa" },
    },
  });
  const { wineVintageId, bottleIds } = additionSchema.parse(await seed.json()).data;
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto("/");
  await page.getByRole("button", { name: "Add bottles", exact: true }).click();
  const intake = page.locator(".capture-form");
  const note = intake.getByRole("textbox", { name: "Label or bottle note" });
  await intake.getByRole("combobox", { name: "Bottle location" }).click();
  await page.getByRole("option", { name: siteName + " / First rack" }).click();
  await intake.getByRole("button", { name: "3", exact: true }).click();
  await intake.getByRole("textbox", { name: "Search wines" }).fill("Hills");
  await intake.getByRole("button", { name: /Hills Reserve/u }).click();
  const confirm = intake.getByRole("button", { name: "Add 3 bottles · 750 ml" });
  await expect(confirm).toBeInViewport({ ratio: 1 });
  await note.fill("First only");
  await note.press("Enter");
  const revise = await request.patch("/api/bottles", {
    headers,
    data: {
      id: bottleIds[0],
      wineEditScope: "shared",
      expectedWineVintageId: wineVintageId,
      expectedAffectedBottleCount: 1,
      wine: { appellation: "Eden Valley" },
    },
  });
  expect(revise.ok(), await revise.text()).toBe(true);
  const stale = page.waitForResponse("**/api/additions/bottles");
  await confirm.click();
  expect((await stale).status()).toBe(422);
  expect(bottleRows(siteId)).toHaveLength(1);
  await intake.getByRole("button", { name: "Change wine" }).click();
  await intake.getByRole("button", { name: /Eden Valley/u }).click();
  await expect(note).toHaveValue("First only");
  const sent: string[] = [];
  await page.route("**/api/additions/bottles", async (route) => {
    sent.push(operationSchema.parse(route.request().postDataJSON()).operationId);
    if (sent.length > 1) return route.continue();
    const response = await route.fetch();
    expect(response.status(), await response.text()).toBe(201);
    return route.abort("failed");
  });
  await confirm.click();
  await expect(page.getByRole("button", { name: "Resume bottle draft" })).toBeVisible();
  const saved = bottleRows(siteId);
  expect(saved).toHaveLength(4);
  await page.reload();
  await page.getByRole("button", { name: "Resume bottle draft" }).click();
  await page.getByRole("button", { name: "Resume draft", exact: true }).click();
  await page.getByRole("button", { name: "Save bottle", exact: true }).click();
  await page.getByRole("button", { name: "Add another", exact: true }).click();
  expect(sent).toHaveLength(2);
  expect(sent[1]).toBe(sent[0]);
  expect(bottleRows(siteId)).toEqual(saved);
  expect(
    nativeRows(
      "SELECT count(*) AS n FROM bottles b JOIN bottle_locations l ON b.id=l.bottle_id WHERE b.wine_vintage_id=? AND l.storage_location_id=? AND b.notes='First only'",
      wineVintageId,
      firstLocationId,
    ),
  ).toEqual([{ n: 1 }]);
  await expect(note).toHaveValue("");
  await expect(intake.locator("input[name=quantity]")).toHaveValue("1");
  await expect(intake.getByRole("combobox", { name: "Bottle location" })).toContainText(
    "First rack",
  );
  await intake.getByRole("textbox", { name: "Search wines" }).fill("Hills");
  await intake.getByRole("button", { name: /Eden Valley/u }).click();
  await intake.getByRole("button", { name: "Add 1 bottle · 750 ml" }).click();
  await expect(page.getByRole("button", { name: "Add another" })).toBeVisible();
  expect(bottleRows(siteId)).toHaveLength(5);
  await page.screenshot({ path: testInfo.outputPath("continued.png") });
});

test("compares consecutive wines through saved stock", async ({
  page,
  request,
  localCatalogue,
}, testInfo) => {
  test.setTimeout(60_000);
  const { siteId, siteName } = localCatalogue;
  await page.setViewportSize({ width: 360, height: 780 });
  const seeded = new Map<number, string>();
  for (const [vintageYear, appellation] of [
    [2020, "Eden Valley"],
    [2021, "Barossa"],
  ] as const) {
    const response = await request.post("/api/additions/bottles", {
      headers: { "x-dev-user": "local-browser" },
      data: {
        operationId: crypto.randomUUID(),
        siteId,
        wine: { wineryName: "Hills", designation: "Reserve", vintageYear, appellation },
      },
    });
    expect(response.status()).toBe(201);
    seeded.set(vintageYear, additionSchema.parse(await response.json()).data.wineVintageId);
  }
  await page.goto("/");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  async function snap(step: string) {
    await page.screenshot({ path: testInfo.outputPath(step + ".png") });
  }
  await button("Add bottles").click();
  const intake = page.locator(".capture-form");
  await intake.getByRole("combobox", { name: "Bottle location" }).click();
  await page.getByRole("option", { name: siteName + " / First rack" }).click();
  await intake.getByRole("textbox", { name: "Search wines" }).fill("Hills");
  await intake.getByRole("button", { name: /Eden Valley/u }).click();
  const confirm = button("Add 1 bottle · 750 ml");
  await snap("01-selected");
  await expect(confirm).toBeInViewport({ ratio: 1 });
  await confirm.click();
  await button("Add another").click();
  await button("Enter wine details").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "Winery", exact: true }).fill("North Ridge");
  await dialog.getByRole("textbox", { name: "Designation (optional)", exact: true }).fill("Pinot");
  await dialog.getByRole("textbox", { name: "Vintage year" }).fill("2022");
  await dialog.getByRole("textbox", { name: "Vintage year" }).press("Enter");
  await expect(dialog.getByText("Catalogue title: 2022 North Ridge Pinot")).toBeVisible();
  await expect(button("Save bottle")).toBeInViewport({ ratio: 1 });
  await expect(button("Save bottle")).toBeEnabled();
  await snap("02-manual");
  await button("Save bottle").click();
  await button("Add another").click();
  await page
    .locator("#capture-bottle-photos")
    .setInputFiles({ buffer: labelPhoto, mimeType: "image/png", name: "label.png" });
  await expect(button("Send photos for review")).toBeInViewport({ ratio: 1 });
  await snap("03-photos");
  await button("Send photos for review").click();
  await expect(button("Review latest photos")).toBeInViewport({ ratio: 1 });
  await snap("04-queue");
  await button("Review latest photos").click();
  const producer = page.getByRole("textbox", { name: "Producer / winery", exact: true });
  await expect(producer).toHaveValue("Producer");
  const year = page.getByRole("textbox", { name: "Vintage year", exact: true });
  await expect(year).toHaveValue("2020");
  await expect(producer).toBeInViewport({ ratio: 1 });
  await snap("05-review");
  await page.getByRole("textbox", { name: /Wine name \/ designation/u }).fill("Estate Reserve");
  await year.fill("2019");
  await expect(button("Save corrections")).toBeInViewport({ ratio: 1 });
  await snap("06-corrected");
  await button("Save corrections").click();
  await expect(button("Add bottles as new wine")).toBeEnabled();
  expect(bottleRows(siteId)).toHaveLength(4);
  await expect(button("Add bottles as new wine")).toBeInViewport({ ratio: 1 });
  await snap("07-confirm");
  await button("Add bottles as new wine").click();
  await page.getByText("View added bottles", { exact: true }).waitFor();
  await expect(button("Add another")).toBeInViewport({ ratio: 1 });
  await expect(button("Correct quantity")).toBeInViewport({ ratio: 1 });
  await expect(page.locator(".cellar-status")).toBeFocused();
  await snap("08-received");
  await button("Add another").click();
  await expect(intake.getByRole("textbox", { name: "Search wines" })).toHaveValue("");
  expect(
    bottleRows(siteId).filter((row) => row["wine_vintage_id"] === seeded.get(2020)),
  ).toHaveLength(2);
  expect(
    bottleRows(siteId).filter((row) => row["wine_vintage_id"] === seeded.get(2021)),
  ).toHaveLength(1);
  expect(bottleRows(siteId)).toHaveLength(5);
  const rack = localCatalogue.firstLocationId;
  expect(
    nativeRows(
      `SELECT w.name, v.designation, v.vintage_year, l.storage_location_id, b.volume_ml
       FROM bottles b JOIN wine_vintages v ON v.id = b.wine_vintage_id
       JOIN wineries w ON w.id = v.winery_id JOIN bottle_locations l ON l.bottle_id = b.id
       WHERE b.site_id = ? ORDER BY w.name`,
      siteId,
    ),
  ).toEqual([
    {
      name: "Hills",
      designation: "Reserve",
      vintage_year: 2020,
      storage_location_id: rack,
      volume_ml: 750,
    },
    {
      name: "North Ridge",
      designation: "Pinot",
      vintage_year: 2022,
      storage_location_id: rack,
      volume_ml: 750,
    },
    {
      name: "Producer",
      designation: "Estate Reserve",
      vintage_year: 2019,
      storage_location_id: rack,
      volume_ml: 1500,
    },
  ]);
});

test("checks a disputed vintage against retained evidence", async ({
  page,
  request,
  localCatalogue,
}, testInfo) => {
  test.setTimeout(60000);
  const { siteId, siteName } = localCatalogue;
  const headers = { "x-dev-user": "local-browser" };
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const shot = async (name: string) =>
    page.screenshot({ path: testInfo.outputPath(name + ".png") });
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto("/");
  await button("Add bottles").click();
  await page.getByRole("combobox", { name: "Bottle location" }).click();
  await page.getByRole("option", { name: siteName + " / First rack" }).click();
  await page.locator("input[name='quantity']").fill("2");
  await page
    .locator("#capture-bottle-photos")
    .setInputFiles({ buffer: labelPhoto, mimeType: "image/png", name: "label.png" });
  await button("Send photos for review").click();
  await button("Review latest photos").click();
  await page.getByRole("textbox", { name: /Wine name \/ designation/u }).fill("Estate Reserve");
  await button("Save corrections").click();
  const [imported] = await Promise.all([
    page.waitForResponse("**/api/bottle-captures/import"),
    button("Add bottles as new wine").click(),
  ]);
  const { wineVintageId, bottleIds } = additionSchema.parse(await imported.json()).data;
  const [id, second] = bottleIds;
  const patch = async (data: Record<string, unknown>) =>
    request.patch("/api/bottles", { headers, data });
  expect((await patch({ id: second, status: "consumed" })).status()).toBe(200);
  expect(
    (
      await patch({
        id,
        wineEditScope: "shared",
        expectedWineVintageId: wineVintageId,
        expectedAffectedBottleCount: 2,
        wine: { vintageYear: 2019 },
      })
    ).status(),
  ).toBe(200);
  await page.goto("/");
  await button("View details").click();
  const dialog = page.getByRole("dialog", { name: "Bottle details" });
  await expect(dialog).toBeVisible();
  await shot("01-bottle");
  if (id === undefined || second === undefined) throw new Error("Expected two bottles");
  const history = dialog.getByText("Wine changes", { exact: true });
  const evidence = () =>
    nativeRows(
      "SELECT c.id,c.review_candidate_json,r.import_candidate_json,r.import_result_json FROM bottle_captures c JOIN bottle_capture_runs r ON c.id=r.capture_id WHERE c.site_id=?",
      siteId,
    );
  const original = evidence();
  expect(original).toHaveLength(1);
  const rows = () =>
    nativeRows(
      "SELECT b.id,b.status,b.wine_vintage_id,w.vintage_year FROM bottles b JOIN wine_vintages w ON w.id=b.wine_vintage_id WHERE b.site_id=? ORDER BY b.id",
      siteId,
    );
  const before = rows();
  await dialog.getByText("Label photos and review").click();
  await expect(button("Review vintage")).toBeVisible();
  await button("Review vintage").scrollIntoViewIfNeeded();
  await shot("02-reading");
  await button("Review vintage").click();
  const decision = page.getByRole("dialog", { name: "Review wine change" });
  await expect(decision).toContainText(second);
  await expect(decision).toContainText("Consumed");
  await expect(button("Correct 2 bottles")).toBeEnabled();
  await shot("03-scope");
  await button("Correct 2 bottles").click();
  await expect(dialog).toBeVisible();
  expect(rows()).toEqual(before.map((row) => ({ ...row, vintage_year: 2020 })));
  await history.click();
  await expect(history.locator("..")).toContainText(String(original[0]?.["id"]));
  await button("Review restoring 2019").scrollIntoViewIfNeeded();
  await shot("04-history");
  await button("Review restoring 2019").click();
  await button("Correct 2 bottles").click();
  await expect(dialog).toBeVisible();
  expect(rows()).toEqual(before);
  const producer = nativeRows(
    "SELECT n.name FROM wineries n JOIN wine_vintages w ON w.winery_id=n.id WHERE w.id=?",
    wineVintageId,
  )[0]?.["name"];
  const duplicate = await request.post("/api/additions/bottles", {
    headers,
    data: {
      operationId: crypto.randomUUID(),
      siteId,
      wine: { wineryName: producer, designation: "Estate Reserve", vintageYear: 2020 },
    },
  });
  expect(duplicate.status(), await duplicate.text()).toBe(201);
  const target = additionSchema.parse(await duplicate.json()).data.wineVintageId;
  const twoWines = rows();
  await button("Review vintage").click();
  const matches = decision.getByRole("region", { name: "Possible matches" });
  await expect(matches).toContainText(target);
  await matches.scrollIntoViewIfNeeded();
  await shot("05-match");
  await matches.getByRole("button", { name: /Review reassignment/u }).click();
  await expect(decision).toContainText(id);
  await expect(decision).toContainText(target);
  expect(rows()).toEqual(twoWines);
  await shot("06-one");
  await button("Reassign only this bottle").click();
  await expect(dialog).toBeVisible();
  expect(rows()).toEqual(
    twoWines.map((row) =>
      row["id"] === id ? { ...row, wine_vintage_id: target, vintage_year: 2020 } : row,
    ),
  );
  await expect(dialog.getByText(/originally added to a different wine/u)).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "Label reading" })).toBeVisible();
  await expect(button("Review vintage")).toHaveCount(0);
  await history.click();
  await button("Review previous wine").click();
  await button("Reassign only this bottle").click();
  await expect(dialog).toBeVisible();
  expect(rows()).toEqual(twoWines);
  expect(evidence()).toEqual(original);

  // A competing correction must leave the proposal visible and require a new choice.
  await button("Review vintage").click();
  await expect(button("Correct 2 bottles")).toBeEnabled();
  expect(
    (
      await patch({
        id,
        wineEditScope: "shared",
        expectedWineVintageId: wineVintageId,
        expectedAffectedBottleCount: 2,
        wine: { vintageYear: 2018 },
      })
    ).status(),
  ).toBe(200);
  await button("Correct 2 bottles").click();
  await expect(decision.getByRole("alert")).toContainText("Vintage now 2018 · Proposed 2020");
  await expect(button("Correct 2 bottles")).toBeDisabled();
  await button("Discard and open latest details").click();
  await expect(dialog).toContainText("2018 Estate Reserve");
  expect(evidence()).toEqual(original);
});
