import assert from "node:assert/strict";
import { expect, type Page } from "@playwright/test";
import { z } from "zod";
import { accessible } from "./cellar-browser-trial.ts";
import { mcpCall } from "./mcp.ts";

export async function exerciseTonight(
  url: URL,
  owner: string,
  page: Page,
  db: Pick<D1Database, "prepare" | "batch">,
): Promise<void> {
  await db.batch([
    db.prepare(`INSERT INTO cellar_locations(site_id,id,name) VALUES ('home','rack','Garage')`),
    db.prepare(`INSERT INTO cellar_beverages(site_id,id,name) VALUES
      ('home','a','Arneis'),('home','b','Barolo'),('home','c','Chablis'),('home','d','Dolcetto')`),
    db.prepare(`INSERT INTO cellar_bottles(site_id,id,beverage_id,volume_ml,location_id,reserved_for) VALUES
      ('home','one','a',750,'rack',null),('home','two','a',375,null,null),
      ('home','three','b',750,'rack',null),('home','four','b',750,'rack','dinner'),
      ('home','five','c',750,'rack',null),('home','six','d',750,'rack',null)`),
    db.prepare(`INSERT INTO cellar_annotations(site_id,id,author,kind,body_json) VALUES
      ('home','open','owner','observation','{"opened":true}'),
      ('home','window','owner','assessment',json_object('drinkingWindow',json_object('fromYear',null,'toYear',2099)))`),
    db.prepare(`INSERT INTO cellar_annotation_targets(site_id,annotation_id,ordinal,bottle_id) VALUES
      ('home','open',0,'six'),('home','window',0,'three')`),
  ]);
  async function read(input: object) {
    const reply = await mcpCall(url, owner, "cellar.read", input);
    assert.equal(reply.isError, undefined, JSON.stringify(reply.content));
    const { viewUrl: link } = z.object({ viewUrl: z.url() }).parse(reply.structuredContent);
    assert.deepEqual(reply.content, [
      { type: "text", text: JSON.stringify(reply.structuredContent) },
    ]);
    assert.equal(new URL(link).origin, url.origin);
    return { link, body: reply.structuredContent };
  }
  const picks = await read({ tonight: {} });
  assert.partialDeepStrictEqual(picks.body, {
    result: {
      choices: [
        { bottleId: "six", opened: true, last: "Last bottle" },
        { bottleId: "three", last: "Last available" },
        { bottleId: "one", available: 2 },
      ],
    },
  });
  const original = page.viewportSize();
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(new URL("/", url).href);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const titles = page.locator(".choice-title");
  await button("Tonight").click();
  await expect(titles).toHaveText(["Dolcetto", "Barolo", "Arneis"]);
  await expect(page.getByText(/Already open/u)).toBeVisible();
  await expect(page.getByText(/Window ends in 2099/u)).toBeVisible();
  await accessible(page);
  await page.emulateMedia({ colorScheme: "dark" });
  await page.setViewportSize({ width: 320, height: 700 });
  await accessible(page);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.emulateMedia({ colorScheme: "light" });
  await button("See other choices (1)").click();
  await expect(titles.last()).toHaveText("Chablis");
  await button("Save my last bottles").click();
  await expect(titles).toHaveText(["Barolo", "Arneis"]);
  const selection = await read({
    datasets: ["currentStock"],
    code: '({currentStock})=>({viewBottleIds:["five","one","three"].filter(id=>currentStock.some(b=>b.id===id))})',
  });
  const single = await read({ dataset: "bottles", id: "one" });
  await page.goto(selection.link);
  await expect(titles).toHaveText(["Chablis", "Arneis", "Barolo"]);
  await button("Stock").click();
  await db.batch([
    db.prepare("UPDATE cellar_bottles SET location_id=null,status='consumed' WHERE id='one'"),
    db.prepare("UPDATE cellar_bottles SET reserved_for='private' WHERE id='three'"),
    db.prepare("UPDATE cellar_bottles SET position='Rear' WHERE id='five'"),
  ]);
  await button("View linked bottles").click();
  await expect(titles).toHaveText(["Chablis", "Arneis", "Barolo"]);
  await expect(page.locator(".choice-place")).toHaveText([/Rear/u, /Consumed/u, /Reserved/u]);
  await accessible(page);
  await page.locator(".choice-list button").nth(1).click();
  await expect(page.getByRole("dialog")).toContainText("Linked bottle 2 of 3");
  await expect(page.getByRole("dialog")).toContainText("Bottle ID · one");
  await button("Close").click();
  await page.goto(single.link);
  await expect(page.getByRole("dialog")).toContainText("Consumed");
  await expect(page.getByRole("dialog")).toContainText("Bottle ID · one");
  await expect(button("Drink")).toHaveCount(0);
  await page.goto(picks.link);
  await expect(titles).toHaveText(["Dolcetto", "Barolo", "Arneis"]);
  await expect(page.locator(".choice-place").last()).toHaveText("Consumed");
  if (original) await page.setViewportSize(original);
  await db.batch(
    [
      "cellar_annotation_targets",
      "cellar_annotations",
      "cellar_bottles",
      "cellar_beverages",
      "cellar_locations",
    ].map((table) => db.prepare("DELETE FROM " + table)),
  );
  process.stdout.write(
    "Verified Tonight, changed availability, exact links and phone accessibility.\n",
  );
}
