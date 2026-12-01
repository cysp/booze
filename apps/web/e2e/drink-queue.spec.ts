import { randomUUID } from "node:crypto";
import { z } from "zod";
import { expect, nativeRows, test } from "./local-worker-fixtures.ts";

test("opens the whole drink queue and locates a physical bottle on its second page", async ({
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
  await page.getByRole("button", { name: "Show drink queue (51 bottles)", exact: true }).click();
  await expect(page).toHaveURL(/\/\?drink=queue$/u);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Drink queue", exact: true })).toBeVisible();
  await expect(page.getByText("Showing 50 of 51 matching bottles", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Load more" }).click();
  await expect(page.getByText("Showing 51 of 51 matching bottles", { exact: true })).toBeVisible();
  const card = page.getByRole("article").filter({ hasText: target.position_hint });
  await card.getByText("Choose a bottle to view details").click();
  await card.getByRole("listitem").filter({ hasText: target.id }).getByRole("button").click();
  const detail = page.getByRole("dialog", { name: "Bottle details" });
  await expect(detail.getByText(target.id, { exact: true })).toBeVisible();
  await expect(detail.getByText(target.position_hint, { exact: true })).toBeVisible();
  await expect(detail.getByText("First rack", { exact: true })).toBeVisible();
  await detail.getByRole("button", { name: "Close", exact: true }).click();
  await page.goBack();
  await expect(page).toHaveURL(/area=management&status=consumed&q=unrelated&siteId=elsewhere/u);
});
