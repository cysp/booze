import { randomUUID } from "node:crypto";
import { z } from "zod";
import { expect, nativeRows, test } from "./local-worker-fixtures.ts";

test("prioritises the whole drink queue and locates an individual bottle", async ({
  page,
  request,
  localCatalogue,
}) => {
  const { siteId, firstLocationId } = localCatalogue;
  const headers = { "x-dev-user": "local-browser" };
  const year = new Date().getUTCFullYear();
  for (const [designation, quantity, drinkFromYear, drinkToYear] of [
    ["Ready", 24, year, null],
    ["Soon", 24, null, year + 1],
    ["Past", 4, null, year - 1],
    ["Hold", 1, year + 4, null],
    ["Unknown", 1, null, null],
  ] as const) {
    const response = await request.post("/api/additions/bottles", {
      headers,
      data: {
        operationId: randomUUID(),
        siteId,
        storageLocationId: firstLocationId,
        positionHint: `${designation} row`,
        quantity,
        wine: { wineryName: "Queue winery", designation, drinkFromYear, drinkToYear },
      },
    });
    expect(response.status(), await response.text()).toBe(201);
    if (designation === "Past") {
      const { data } = z
        .object({ data: z.object({ bottleIds: z.array(z.string()) }) })
        .parse(await response.json());
      const consumed = await request.patch(`/api/bottles/${data.bottleIds[0]}`, {
        headers,
        data: { status: "consumed" },
      });
      expect(consumed.status(), await consumed.text()).toBe(200);
    }
  }
  const [lastBottle] = nativeRows(
    `SELECT b.id, l.position_hint FROM bottles b
     JOIN wine_vintages w ON w.id = b.wine_vintage_id
     JOIN bottle_locations l ON l.bottle_id = b.id
     WHERE b.site_id = ? AND b.status = 'in_stock' AND w.designation IN ('Ready', 'Soon', 'Past')
     ORDER BY b.created_at ASC, b.id DESC LIMIT 1`,
    siteId,
  );
  const target = z.object({ id: z.string(), position_hint: z.string() }).parse(lastBottle);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/?area=management&status=consumed&q=unrelated&siteId=elsewhere");
  await page.getByRole("button", { name: "Drink queue 51", exact: true }).click();
  await expect(page).toHaveURL(/\/\?drink=queue$/u);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Drink queue", exact: true })).toBeVisible();
  await expect(page.getByText("51 bottles across 3 wines")).toBeVisible();
  const cards = page.getByRole("article");
  await expect(cards).toHaveCount(3);
  await expect(cards.nth(0)).toContainText("Past window");
  await expect(cards.nth(1)).toContainText("Drink soon");
  await expect(cards.nth(2)).toContainText("Drink now");
  await expect(cards.nth(0)).toContainText("First rack");
  const card = page
    .getByRole("article")
    .filter({ hasText: target.position_hint.replace(" row", "") });
  await card.getByText("Choose a bottle").click();
  await card.getByRole("listitem").filter({ hasText: target.id }).getByRole("button").click();
  const detail = page.getByRole("dialog", { name: "Bottle details" });
  await expect(detail.getByText(target.id, { exact: true })).toBeVisible();
  await expect(detail.getByText(target.position_hint, { exact: true })).toBeVisible();
  await expect(detail.getByText("First rack", { exact: true })).toBeVisible();
  await detail.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await page.getByRole("button", { name: "Review missing windows" }).click();
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText("Unknown");
  await page.goBack();
  await expect(cards).toHaveCount(3);
  await page.goBack();
  await expect(page).toHaveURL(/area=management&status=consumed&q=unrelated&siteId=elsewhere/u);
});
