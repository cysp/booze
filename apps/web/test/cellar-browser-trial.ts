import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chromium, expect, webkit, type Page, type Request } from "@playwright/test";
import { z } from "zod";
import { createRequire } from "node:module";
import type engineType from "axe-core";
declare const axe: typeof engineType;
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
export async function accessible(page: Page): Promise<void> {
  await page.addScriptTag({ path: createRequire(import.meta.url).resolve("axe-core/axe.min.js") });
  const issues = await page.evaluate(async () => {
    const engine = axe;
    return (await engine.run()).violations.map((v) => [v.id, v.nodes.map((n) => n.target)]);
  });
  assert.deepEqual(issues, []);
  assert.equal(await page.locator("html").evaluate((el) => el.scrollWidth <= el.clientWidth), true);
}
type Rows = (query: string) => unknown[];
export async function exerciseBrowser(
  port: number,
  owner: string,
  rows: Rows,
  withoutReader: boolean,
): Promise<void> {
  const browser = process.argv.includes("--webkit")
    ? await webkit.launch()
    : await chromium.launch({ channel: "chrome" });
  const context = await browser.newContext({
    baseURL: "http://127.0.0.1:" + port,
    extraHTTPHeaders: { "x-dev-user": owner },
    viewport: { width: 375, height: 812 },
    isMobile: true,
    hasTouch: true,
    permissions: [],
  });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  page.on("pageerror", (err) => {
    process.stderr.write(err.message + "\n");
  });
  try {
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Stock", exact: true })).toBeVisible();
    const label = {
      name: "label.png",
      mimeType: "image/png",
      buffer: await page.locator("h1").screenshot(),
    };
    if (withoutReader) {
      await button(page, "Add bottles").click();
      await page.getByLabel("Quantity", { exact: true }).fill("6");
      const {
        evidenceIds: [photo],
      } = await dropUploadReply(page, label);
      await page.reload();
      await button(page, "Retry upload").click();
      await expect(page.locator(".status")).toContainText("Recognition unavailable");
      await keepPhotos(page);
      await expect(button(page, "Add 6 bottles")).toBeDisabled();
      await page
        .getByRole("combobox", { name: "Identity" })
        .selectOption({ label: "Unidentified" });
      await page.getByRole("checkbox", { name: /Link these photos/u }).check();
      await button(page, "Add 6 bottles").click();
      await expect(page.locator(".status")).toHaveText("Added 6 · Unplaced");
      assert.deepEqual(rows("SELECT COUNT(*) n FROM cellar_bottles WHERE beverage_id IS NULL"), [
        { n: 6 },
      ]);
      assert.deepEqual(
        rows("SELECT id FROM cellar_evidence WHERE source='photo' AND ready_at IS NOT NULL"),
        [{ id: photo }],
      );
      await assignSix(await context.newPage(), rows);
      assert.deepEqual(rows("SELECT id FROM cellar_evidence WHERE source='reading'"), []);
      process.stdout.write(
        "Verified upload recovery and manual identification without recognition.\n",
      );
      return;
    }
    await clickFind(page);
    await accessible(page);
    assert.equal(
      await page.evaluate<string>("navigator.permissions.query({name:'camera'}).then(p=>p.state)"),
      "denied",
    );
    const click = async (name: string) => {
      await button(page, name).click();
    };
    const field = (name: string) =>
      ["Location", "Identity"].includes(name)
        ? page.getByRole("combobox", { name, exact: true })
        : page.getByLabel(name, { exact: true });
    await button(page, "Locations").focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("h1")).toBeFocused();
    await field("New location").fill("Garage");
    await click("Create location");
    await expect(button(page, "Garage 0 bottles")).toBeVisible();
    await accessible(page);
    await click("Rename Garage");
    await expect(field("Location name")).toHaveValue("Garage");
    await field("Location name").fill("Rack A");
    await click("Rename");
    await expect(page.locator(".status")).toHaveText("Saved.");
    await click("Add bottles");
    await field("Location").selectOption({ label: "Rack A" });
    await field("Quantity").fill("2");
    await field("Search catalogue").fill("never a name");
    await field("Identity").selectOption("new");
    await expect(field("Description")).toHaveValue("never a name");
    await field("Description").fill("Producer Reserve");
    await field("Vintage or NV").fill("2020");
    await field("Size (mL)").fill("750");
    await page.reload();
    await expect(field("Quantity")).toHaveValue("2");
    await page.route(
      "**/api/cellar",
      async (route) => {
        const res = await route.fetch();
        assert.equal(res.status(), 200, await res.text());
        await route.abort();
      },
      { times: 1 },
    );
    await click("Add 2 bottles");
    await expect(page.locator(".status")).toContainText("Could not confirm");
    const original = rows("select id from cellar_bottles order by id");
    assert.equal(original.length, 2);
    await page.reload();
    await click("Recover save");
    await expect(page.locator(".status")).toHaveText("Added 2 · Rack A");
    assert.deepEqual(rows("select id from cellar_bottles order by id"), original);
    await expect(field("Quantity")).toHaveValue("1");
    await expect(field("Location").locator("option:checked")).toHaveText("Rack A");
    await expect(field("Identity")).toHaveValue("");
    await field("Identity").selectOption("new");
    await field("Description").fill("Unfinished addition");
    const repeat = async () => {
      await click("Stock");
      await page.getByRole("button", { name: /Producer Reserve 2020/u }).click();
      await click("Add more");
    };
    await repeat();
    await expect(button(page, "Keep draft")).toBeFocused();
    await click("Keep draft");
    await click("Add bottles");
    await expect(field("Description")).toHaveValue("Unfinished addition");
    await repeat();
    await click("Replace draft");
    await expect(field("Description")).toHaveCount(0);
    await expect(field("Size (mL)")).toHaveValue("750");
    await click("Add 1 bottle");
    await expect(page.locator(".status")).toHaveText("Added 1 · Rack A");
    await click("View bottles");
    await expect(page.getByRole("heading", { name: "1 bottle", exact: true })).toBeVisible();
    await click("Add bottles");
    assert.deepEqual(
      rows("select count(distinct id) n,count(distinct beverage_id) v from cellar_bottles"),
      [{ n: 3, v: 1 }],
    );
    await field("Quantity").fill("6");
    const {
      evidenceIds: [initialId],
    } = await dropUploadReply(page, label);
    const originals = () =>
      rows(
        "select id from cellar_evidence where source='photo' and ready_at is not null order by id",
      );
    const retained = rows(
      "SELECT id FROM cellar_evidence WHERE source='lookup' AND ready_at IS NOT NULL",
    );
    assert.deepEqual(retained, [{ id: initialId }]);
    await page.reload();
    await expect(button(page, "Retry upload")).toBeEnabled();
    await expect(button(page, "Find a bottle")).toBeDisabled();
    await click("Stock");
    await page.getByRole("button", { name: /Producer Reserve 2020/u }).click();
    await click("Add more");
    await expect(page.locator(".status")).toContainText("Retry or cancel");
    await expect(field("Quantity")).toHaveValue("6");
    await click("Retry upload");
    await expect(button(page, "Choose existing")).toBeVisible();
    await expect(button(page, "Add 6 bottles")).toBeDisabled();
    await field("Identity").selectOption({ label: "Unidentified" });
    await page.getByRole("checkbox", { name: /Link these photos/u }).check();
    await keepPhotos(page);
    assert.deepEqual(originals(), retained);
    await click("Add 6 bottles");
    await expect(page.locator(".status")).toHaveText("Added 6 · Rack A");
    assert.deepEqual(rows("select count(*) n from cellar_bottles where beverage_id is null"), [
      { n: 6 },
    ]);
    const old = await context.newPage();
    await old.goto("/");
    for (const route of [
      "/api/bottles",
      "/api/bottle-captures",
      "/api/additions/bottles",
      "/api/additions/bottle-captures",
      "/api/stock",
      "/api/receipts",
      "/api/storage-locations",
      "/mcp",
    ]) {
      const rejection = await old.evaluate(async (target) => {
        const response = await fetch(target, { method: "POST" });
        return { status: response.status, text: await response.text() };
      }, route);
      assert.equal(rejection.status, route === "/mcp" ? 404 : 410);
      if (route !== "/mcp") assert.match(rejection.text, /Reload the cellar/u);
    }
    await old.close();
    await reviewStock(page, rows, label);
    const desktopContext = await browser.newContext({
      baseURL: "http://127.0.0.1:" + port,
      extraHTTPHeaders: { "x-dev-user": owner },
      colorScheme: "dark",
      viewport: { width: 1200, height: 830 },
    });
    const desktop = await desktopContext.newPage();
    desktop.setDefaultTimeout(6500);
    await delayed(desktop, rows, label);
    await timeReview(await context.newPage(), rows);
    await guideVintage(await context.newPage(), rows);
    await reviewChoices(await context.newPage(), rows, label);
    await draftSizes(await context.newPage(), rows, label);
    await mixedShelf(await context.newPage(), rows);
    const recovery = await context.newPage();
    await recovery.goto("/");
    await button(recovery, "Add bottles").click();
    const {
      evidenceIds: [recoveredId],
    } = await dropUploadReply(recovery, label);
    const published = rows(
      "select id FROM cellar_evidence where source in ('photo','lookup') order by id",
    );
    await recovery.clock.setFixedTime(Date.now() + 25 * 60 * 60 * 1000);
    await recovery.reload();
    await button(recovery, "Retry upload").click();
    await keepPhotos(recovery);
    await expect(button(recovery, "Retry upload")).toHaveCount(0);
    await button(recovery, "Photos").click();
    const recovered = recovery.locator(".review").filter({
      has: recovery.locator('img[src$="evidenceId=' + recoveredId + '"]'),
    });
    await expect(recovered).toContainText("No stock recorded");
    const times = await Promise.all(
      (await recovery.locator(".review time").all()).map(async (time) =>
        Date.parse((await time.getAttribute("datetime")) ?? ""),
      ),
    );
    assert.ok(times.length >= 2 && times.every((time) => Number.isFinite(time)));
    assert.deepEqual(
      times,
      times.toSorted((a, b) => b - a),
    );
    await recovered.locator("summary").click();
    await expect(recovered.locator("img")).not.toHaveJSProperty("naturalWidth", 0);
    assert.deepEqual(
      rows("select id FROM cellar_evidence where source in ('photo','lookup') order by id"),
      published,
    );
    process.stdout.write(
      "Verified browser recovery, Add more, six unidentified, keyboard, axe and legacy exclusion.\n",
    );
  } catch (error) {
    process.stderr.write((await page.locator("body").innerText()).slice(0, 1200) + "\n");
    throw error;
  } finally {
    await browser.close();
  }
}
async function clickFind(page: Page) {
  await button(page, "Find by photo").click();
  await expect(
    page.getByRole("heading", { name: "Find a bottle", exact: true, level: 1 }),
  ).toBeVisible();
  await expect(page.getByLabel("Read label")).toHaveAttribute("capture", "environment");
  await button(page, "Back to adding").click();
}
type Label = { name: string; mimeType: string; buffer: Buffer };
export async function dropUploadReply(
  page: Page,
  label: Label | Label[],
): Promise<{ captureId: string; evidenceIds: string[] }> {
  // Let the engine send native multipart bytes. WebKit's intercepted
  // request omits the file data when replayed through route.fetch().
  await page.evaluate(() => {
    // oxlint-disable-next-line typescript/unbound-method -- Forward the original response as the receiver below.
    const read: (this: Response) => Promise<unknown> = Response.prototype.json;
    Response.prototype.json = async function (this: Response) {
      if (!this.url.endsWith("/api/cellar/media")) return read.call(this);
      Response.prototype.json = read;
      // Drain the no-store response so Playwright can inspect the upload receipt.
      // The application still sees only the simulated failure.
      await this.arrayBuffer();
      throw new TypeError("Lost upload response");
    };
  });
  const published = page.waitForResponse("**/api/cellar/media");
  await page.getByLabel("Choose photos").setInputFiles(label);
  const response = await published;
  assert.equal(response.status(), 200, await response.text());
  await expect(button(page, "Retry upload")).toBeEnabled();
  return z
    .object({ captureId: z.uuid(), evidenceIds: z.array(z.uuid()).nonempty() })
    .parse(await response.json());
}
async function keepPhotos(page: Page) {
  await button(page, "Keep these photos").click();
  await expect(button(page, "Keep these photos")).toHaveCount(0);
}
async function reviewStock(
  page: Page,
  rows: Rows,
  label: { name: string; mimeType: string; buffer: Buffer },
) {
  await button(page, "Photos").click();
  await button(page, "Identify 6 recorded").click();
  await button(page, "Choose existing").click();
  const selected = page.getByRole("checkbox");
  await selected.nth(0).check();
  await selected.nth(4).check();
  const chosen = [
    await selected.nth(0).inputValue(),
    await selected.nth(4).inputValue(),
  ].toSorted();
  const existing = rows("select id from cellar_bottles where beverage_id is not null order by id");
  await button(page, "Identify 2 bottles").click();
  await expect(page.locator(".status")).toHaveText("Identified 2");
  assert.deepEqual(rows("select count(*) n,count(beverage_id) known from cellar_bottles"), [
    { n: 9, known: 5 },
  ]);
  assert.deepEqual(
    rows("select id from cellar_bottles where beverage_id is not null order by id"),
    [...existing, ...chosen.map((id) => ({ id }))].toSorted((a, b) =>
      JSON.stringify(a).localeCompare(JSON.stringify(b)),
    ),
  );
  await page.setViewportSize({ width: 1220, height: 880 });
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.getByLabel("Choose photos")).toBeEnabled();
  await page.getByLabel("Choose photos").setInputFiles([label, { ...label, name: "second.png" }]);
  await expect(page.getByText(/Year obscured/u)).toBeVisible();
  await accessible(page);
  await mixed(page, rows, label);
  await maintain(page, rows);
  await interrupted(page, rows, label);
}
async function mixed(page: Page, rows: Rows, label: Label) {
  const quantities = page.getByLabel("Quantity");
  const started = performance.now();
  await button(page, "Choose existing").click();
  await quantities.first().fill("4");
  await button(page, "Add another group").click();
  await button(page, "Review as new").click();
  await quantities.fill("3");
  // Replace the back view only. The recognised front and the physical count stay fixed.
  const views = () =>
    z
      .tuple([z.uuid(), z.uuid()])
      .parse(
        rows(
          "select value from json_each((select details_json->'$.evidenceIds' from cellar_evidence where source='reading' order by rowid desc limit 1))",
        ).map((row) => z.object({ value: z.uuid() }).parse(row).value),
      );
  const [front, back] = views();
  await page.getByLabel("Retake view 2").setInputFiles(label);
  await expect(button(page, "Continue without citation").first()).toBeVisible();
  const [sameFront, newBack] = views();
  assert.equal(sameFront, front);
  assert.notEqual(newBack, back);
  const add = button(page, "Add 7 bottles");
  await expect(add).toBeDisabled();
  await page.getByRole("button", { name: /Edit group 1 /u }).click();
  await button(page, "Continue without citation").click();
  await expect(add).toBeDisabled();
  await page.getByRole("button", { name: /Edit group 2 /u }).click();
  await page.getByLabel("Description").fill("Estate Red 2019");
  await page.getByRole("button", { name: /Cite Estate Red.*47%.*94%/u }).click();
  await expect(add).toBeEnabled();
  await keepPhotos(page);
  await button(page, "Add another group").click();
  await page.getByRole("combobox", { name: "Identity" }).selectOption("new");
  await page.getByLabel("Description").fill("Tea");
  await quantities.fill("2");
  await button(page, "Add another group").click();
  await quantities.fill("3");
  await expect(button(page, "Add 12 bottles")).toBeDisabled();
  await page.getByRole("combobox", { name: "Identity" }).selectOption({ label: "Unidentified" });
  await page.reload();
  await expect(quantities).toHaveValue("3");
  const confirmed = performance.now();
  await button(page, "Add 12 bottles").click();
  await expect(page.locator(".status")).toHaveText("Added 12 · Rack A");
  assert.deepEqual(
    rows(`select e.value->>'$.region.width' width, count(*) n, count(e.value->>'readingId') cited
      from cellar_operations o, json_each(o.effects_json) e
      where o.revision=(select max(revision) from cellar_operations)
        and e.value->>'type'='bottle' group by width order by width`),
    [
      { width: null, n: 9, cited: 0 },
      { width: 47, n: 3, cited: 3 },
    ],
  );
  process.stdout.write(
    "Mixed fixture " +
      JSON.stringify({
        groups: 4,
        bottles: 12,
        automatedEntryMs: Math.round(confirmed - started),
        saveMs: Math.round(performance.now() - confirmed),
      }) +
      "\n",
  );
  assert.deepEqual(
    rows(
      "select v.name,count(*) n from cellar_bottles b left join cellar_beverages v on b.beverage_id=v.id group by v.name order by v.name",
    ),
    [
      { name: null, n: 7 },
      { name: "Estate Red 2019", n: 3 },
      { name: "Producer Reserve", n: 9 },
      { name: "Tea", n: 2 },
    ],
  );
  assert.deepEqual(rows("select count(*) n from cellar_operations where capture_id is not null"), [
    { n: 0 },
  ]);
  assert.deepEqual(rows("select count(*) n from cellar_annotations"), [{ n: 0 }]);
}
async function maintain(page: Page, rows: Rows) {
  await button(page, "Stock").click();
  await page.getByLabel("Search stock").fill("Tea");
  await page.getByRole("button", { name: /Tea/u }).click();
  await accessible(page);
  const second = button(page, "Rack A · Bottle · 2 of 2");
  const chosen = await second.getAttribute("value");
  assert.ok(chosen !== null);
  await second.focus();
  await page.keyboard.press("Enter");
  const sheet = page.getByRole("dialog");
  await expect(sheet).toContainText("Rack A · Bottle · 2 of 2");
  await accessible(page);
  await page.keyboard.press("Escape");
  await expect(second).toBeFocused();
  await second.click();
  await button(page, "Correct identity").click();
  const identity = page.getByRole("combobox", { name: "Correct identity" });
  await identity.selectOption({ label: "Producer Reserve · 2020" });
  await expect(identity.locator("option:checked")).toHaveText("Producer Reserve · 2020");
  await identity.selectOption({ label: "Tea" });
  await expect(button(page, "Save identity")).toBeDisabled();
  await identity.selectOption({ label: "Producer Reserve · 2020" });
  await expect(button(page, "Drink")).toHaveCount(0);
  await button(page, "Cancel").click();
  await page.getByRole("button", { name: /Tea/u }).click();
  await second.click();
  await button(page, "Reserve").click();
  await page.getByLabel("Reserve for").fill("Dinner");
  await button(page, "Confirm reservation").click();
  await expect(button(page, "Release reservation")).toBeEnabled();
  await expect(button(page, "Drink")).toBeDisabled();
  assert.deepEqual(rows("select id from cellar_bottles where reserved_for is not null"), [
    { id: chosen },
  ]);
  await button(page, "Release reservation").click();
  await button(page, "Confirm release").click();
  await expect(button(page, "Reserve")).toBeVisible();
  await button(page, "Move").click();
  await page.getByRole("combobox", { name: "Destination" }).selectOption("");
  await button(page, "Confirm move").click();
  await expect(page.locator(".status")).toHaveText("Moved 1 bottle.");
  await expect(sheet).toContainText("Unplaced · Bottle");
  await button(page, "Close").click();
  await expect(page.getByRole("button", { name: /Tea/u })).toContainText(
    "Rack A × 1 · Unplaced × 1",
  );
  const moved = button(page, "Unplaced · Bottle");
  await expect(moved).toHaveAttribute("value", chosen);
  await moved.click();
  await button(page, "Show history").click();
  await expect(page.getByRole("listitem")).toHaveText([
    /Catalogue updated · Tea/u,
    /Added to stock · Tea · Rack A/u,
    /Reserved/u,
    /Reservation released/u,
    /Location cleared/u,
  ]);
  await expect(sheet.getByRole("heading", { name: "Tea", exact: true })).toBeInViewport();
  await expect(sheet.getByText("Unplaced · Bottle")).toBeInViewport();
  await accessible(page);
  await button(page, "Drink").click();
  await expect(sheet).toHaveCount(0);
  await expect(page.locator(".status")).toHaveText("Consumed 1 bottle.");
  await expect(button(page, "Undo")).toBeInViewport();
  const departures = () =>
    rows("select id from cellar_bottles where status='consumed' and reserved_for is null");
  assert.deepEqual(departures(), [{ id: chosen }]);
  await button(page, "Undo").click();
  await expect(page.locator(".status")).toHaveText("Restored to stock.");
  assert.deepEqual(departures(), []);
  await page.getByRole("button", { name: /Tea/u }).click();
  await expect(moved).toHaveAttribute("value", chosen);
  await moved.click();
  await button(page, "Drink").click();
  await expect(page.locator(".status")).toHaveText("Consumed 1 bottle.");
  assert.deepEqual(departures(), [{ id: chosen }]);
  await button(page, "Photos").click();
  const review = page.locator(".review").filter({ hasText: "9 recorded" });
  await review.locator("summary").first().click();
  const impact = page.waitForResponse("**/media?photoId=*");
  await button(page, "Remove photo").click();
  const response = await impact;
  assert.equal(response.status(), 200, await response.text());
  const { readingIds } = z
    .object({ readingIds: z.array(z.uuid()).length(2) })
    .parse(await response.json());
  await expect(review.getByRole("alert")).toContainText("2 linked readings");
  for (const id of readingIds) await expect(review.getByText("Reading " + id)).toBeVisible();
  await button(page, "Confirm permanent removal").click();
  await expect(review.getByText(/File removed/u)).toBeVisible();
  assert.deepEqual(
    rows(
      "select id from cellar_evidence where source='reading' and withdrawn_at is not null and details_json->>'result' is null order by id",
    ),
    readingIds.toSorted().map((id) => ({ id })),
  );
  assert.deepEqual(rows("select count(*) n from cellar_bottles"), [{ n: 21 }]);
}
async function interrupted(
  page: Page,
  rows: Rows,
  label: { name: string; mimeType: string; buffer: Buffer },
) {
  await button(page, "Add bottles").click();
  await page.context().setOffline(true);
  await page.getByLabel("Choose photos").setInputFiles(label);
  await expect(button(page, "Retry upload")).toBeEnabled();
  await page.context().setOffline(false);
  await page.reload();
  await button(page, "Retry upload").click();
  await expect(button(page, "Choose existing")).toBeVisible();
  assert.deepEqual(
    rows(
      "select json_extract(details_json,'$.digest') digest,json_extract(details_json,'$.contentType') mime from cellar_evidence where source='photo' order by rowid desc limit 1",
    ),
    [{ digest: createHash("sha256").update(label.buffer).digest("hex"), mime: label.mimeType }],
  );
  await keepPhotos(page);
  await page.getByLabel("Size (mL)").fill("375");
  await expect(button(page, "Add 1 bottle")).toBeDisabled();
  await page.reload();
  await expect(page.getByLabel("Size (mL)")).toHaveValue("375");
  assert.deepEqual(rows("select count(*) n from cellar_bottles"), [{ n: 21 }]);
  const other = await page.context().newPage();
  await other.goto("/");
  await button(other, "Photos").click();
  await button(other, "Review addition").click();
  await expect(other.getByLabel("Size (mL)")).toHaveValue("");
  await expect(button(page, "Choose existing")).toBeVisible();
  await expect(button(other, "Choose existing")).toBeVisible();
  for (const tab of [page, other]) {
    await expect(tab.getByRole("combobox", { name: "Identity" })).toHaveValue("");
    await tab.getByRole("combobox", { name: "Identity" }).selectOption({ label: "Unidentified" });
    await tab.getByRole("checkbox", { name: /Link these photos/u }).check();
  }
  await other.getByLabel("Quantity").fill("2");
  await Promise.all([button(page, "Add 1 bottle").click(), button(other, "Add 2 bottles").click()]);
  for (const tab of [page, other])
    await expect(tab.locator(".status")).toHaveText(/Added [12] · |Nothing saved/u);
  const [winner, loser] = (await page.locator(".status").innerText()).startsWith("Added")
    ? [page, other]
    : [other, page];
  await expect(loser.locator(".status")).toContainText("Nothing saved");
  await expect(loser.getByText(/Photos already linked/u)).toBeVisible();
  const actual = winner === page ? 1 : 2;
  assert.deepEqual(rows("select count(*) n from cellar_bottles where volume_ml=375"), [
    { n: winner === page ? 1 : 0 },
  ]);
  assert.deepEqual(rows("select count(*) n from cellar_bottles"), [{ n: 21 + actual }]);
  const linkedIds = async (tab: Page) => {
    await button(tab, "View bottles").click();
    await expect(
      tab.getByRole("heading", { name: actual === 1 ? "1 bottle" : "2 bottles", exact: true }),
    ).toBeVisible();
    const ids = [];
    for (const row of await tab.locator(".stock-summary").all()) {
      await row.click();
      await tab.getByText("Technical details", { exact: true }).click();
      ids.push(await tab.getByText(/Bottle ID ·/u).innerText());
      await button(tab, "Close").click();
    }
    await button(tab, "Add bottles").click();
    return ids.toSorted((a, b) => a.localeCompare(b));
  };
  const committed = await linkedIds(winner);
  assert.equal(committed.length, actual);
  assert.deepEqual(
    rows(
      "select distinct e.value->>'id' id from cellar_operations o,json_each(o.effects_json) e where o.revision=(select max(revision) from cellar_operations) and e.value->>'captureId' is not null order by 1",
    ).map((r) => z.object({ id: z.string() }).parse(r).id),
    committed.map((id) => id.replace("Bottle ID · ", "")),
  );
  if (page === loser) {
    await button(page, "Next bottle").click();
    await button(page, "Replace draft").click();
  }
  await other.close();
  await button(page, "Find a bottle").click();
  await page.getByLabel("Choose photos").setInputFiles(label);
  await button(page, "Search stock").click();
  await expect(page.getByRole("heading", { name: "9 bottles" })).toBeVisible();
  await button(page, "Add bottles").click();
  await button(page, "Dismiss lookup").click();
  const [lookup] = rows(
    "select capture_id id from cellar_evidence where source='lookup' order by rowid desc limit 1",
  );
  const lookupId = z.object({ id: z.uuid() }).parse(lookup).id;
  const linked = await page.context().newPage();
  await linked.goto("/?captureId=" + lookupId);
  await expect(button(linked, "Keep these photos")).toBeVisible();
  await expect(button(linked, "Search stock")).toBeVisible();
  await expect(button(linked, "Use for addition")).toBeVisible();
  await button(linked, "Dismiss lookup").click();
  await linked.close();
  assert.deepEqual(
    rows(
      "select count(*) n from cellar_evidence where source='lookup' and capture_id='" +
        lookupId +
        "'",
    ),
    [{ n: 1 }],
  );
}
async function delayed(
  page: Page,
  rows: Rows,
  label: { name: string; mimeType: string; buffer: Buffer },
) {
  await page.goto("/");
  await button(page, "Add bottles").click();
  const hold = Promise.withResolvers<boolean>();
  let arrived = false;
  let delivered = false;
  await page.route(
    "**/media?readingId=*",
    async (route) => {
      const response = await route.fetch();
      arrived = true;
      await hold.promise;
      await route.fulfill({ response });
      delivered = true;
    },
    { times: 1 },
  );
  const search = page.getByLabel("Search catalogue");
  try {
    await page.getByLabel("Choose photos").setInputFiles(label);
    await expect(page.getByText(/Reading label…/u)).toBeVisible();
    await expect.poll(() => arrived).toBe(true);
    await page.getByRole("combobox", { name: "Identity" }).selectOption({ label: "Tea" });
    await button(page, "Add 1 bottle").click();
    await expect(page.locator(".status")).toHaveText("Added 1 · Unplaced");
    await search.fill("Next bottle");
  } finally {
    hold.resolve(true);
  }
  await expect.poll(() => delivered).toBe(true);
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("Next bottle");
  await expect(page.getByText("On the label")).toHaveCount(0);
  assert.deepEqual(
    rows(
      "select count(*) n from cellar_bottles b join cellar_beverages v on v.id=b.beverage_id where v.name='Tea'",
    ),
    [{ n: 3 }],
  );
  await accessible(page);
  const recorded = () => rows("select id from cellar_evidence where source='reading' order by id");
  await page.getByLabel("Keep photo only").setInputFiles(label);
  await expect(button(page, "Read these photos")).toBeVisible();
  const before = recorded().length;
  await page.route(
    "**/api/cellar/media",
    async (route) => {
      if (route.request().headers()["content-type"] === "application/json") {
        const response = await route.fetch();
        assert.equal(response.status(), 200);
        await route.abort();
      } else await route.continue();
    },
    { times: 1 },
  );
  await button(page, "Read these photos").click();
  await expect(page.locator(".status")).toContainText("Could not confirm");
  const saved = recorded();
  assert.equal(saved.length, before + 1);
  await page.route(
    "**/media?readingId=*",
    async (route) => {
      await route.abort();
    },
    { times: 1 },
  );
  // The exact review recovers the committed launch without another POST.
  const launches: string[] = [];
  const observe = (request: Request) => {
    if (request.method() === "POST" && request.url().endsWith("/api/cellar/media"))
      launches.push(request.url());
  };
  page.on("request", observe);
  await page.reload();
  await button(page, "Reconnect to reading").click();
  await expect(button(page, "Choose existing")).toBeVisible();
  page.off("request", observe);
  assert.deepEqual(launches, []);
  assert.deepEqual(recorded(), saved);
  await button(page, "Stock").click();
  await button(page, "Add bottles").click();
  await expect(search).toHaveValue("Next bottle");
  await button(page, "Next bottle").click();
  await button(page, "Keep draft").click();
  await expect(search).toHaveValue("Next bottle");
  await button(page, "Next bottle").click();
  await button(page, "Replace draft").click();
  await expect(search).toHaveValue("");
  await conflictingEdit(page, rows, label);
  await page.setExtraHTTPHeaders({ "x-dev-user": "stranger" });
  await page.reload();
  await expect(page.getByRole("status")).toContainText("Cellar unavailable");
  await expect(page.getByRole("textbox")).toHaveCount(0);
}
async function holdRequest(page: Page, pattern: string, interact: () => Promise<void>) {
  const hold = Promise.withResolvers<boolean>();
  await page.route(
    pattern,
    async (route) => {
      await hold.promise;
      await route.continue();
    },
    { times: 1 },
  );
  try {
    await interact();
  } finally {
    hold.resolve(true);
  }
}

async function conflictingEdit(
  page: Page,
  rows: Rows,
  label: { name: string; mimeType: string; buffer: Buffer },
) {
  const before = rows("select id from cellar_bottles order by id");
  const second = {
    name: "other.png",
    mimeType: "image/png",
    buffer: await page.locator("header").screenshot(),
  };
  await page.getByLabel("Choose photos").setInputFiles([second, label]);
  await expect(page.getByText(/Year obscured/u)).toBeVisible();
  await page.getByLabel("Quantity").fill("3");
  await page.getByRole("combobox", { name: "Identity" }).selectOption({ label: "Unidentified" });
  await page.getByLabel("Size (mL)").fill("500");
  const other = await page.context().newPage();
  await other.goto("/");
  await button(other, "Locations").click();
  await other.getByLabel("New location").fill("Spare shelf");
  await button(other, "Create location").click();
  await expect(button(other, "Spare shelf 0 bottles")).toBeVisible();
  await other.close();
  await holdRequest(page, "**/media?captureId=*", async () => {
    await button(page, "Add 3 bottles").click();
    await expect(page.locator(".status")).toContainText("cellar changed");
    await expect(page.getByLabel("Size (mL)")).toBeDisabled();
    await expect(page.getByRole("combobox", { name: "Location", exact: true })).toBeDisabled();
  });
  await expect(button(page, "Add 3 bottles")).toBeEnabled();
  await expect(page.getByLabel("Size (mL)")).toHaveValue("500");
  assert.deepEqual(rows("select id from cellar_bottles order by id"), before);
}

async function reviewChoices(
  page: Page,
  rows: Rows,
  label: { name: string; mimeType: string; buffer: Buffer },
) {
  await page.goto("/");
  await button(page, "Add bottles").click();
  const identity = page.getByRole("combobox", { name: "Identity" });
  const picker = page.getByLabel("Choose photos");
  const add = button(page, "Add 1 bottle");
  await holdRequest(page, "**/media?readingId=*", async () => {
    await picker.setInputFiles(label);
    await expect(page.getByText(/Reading label…/u)).toBeVisible();
    await expect(add).toBeDisabled();
    await identity.selectOption({ label: "Unidentified" });
  });
  await expect(page.getByText("On the label")).toBeVisible();
  await expect(button(page, "Choose existing")).toHaveCount(0);
  await expect(identity.locator("option:checked")).toHaveText("Unidentified");
  await add.click();
  await expect(page.locator(".status")).toHaveText("Added 1 · Unplaced");
  assert.deepEqual(rows("select beverage_id from cellar_bottles order by rowid desc limit 1"), [
    { beverage_id: null },
  ]);

  await expect(picker).toBeEnabled();
  await picker.setInputFiles(label);
  await expect(button(page, "Choose existing")).toBeVisible();
  await expect(add).toBeDisabled();
  await page.reload();
  await expect(identity).toHaveValue("");
  await button(page, "Choose existing").click();
  await page.getByText("Photos, retakes and transcription").click();
  await expect(page.getByText(/Recognition sends the selected views/u)).toBeVisible();
  const retake = page.getByLabel("Retake");
  await expect(retake).toBeVisible();
  const four = [label, label, label, label];
  await retake.setInputFiles([...four, label]);
  await expect(page.locator(".status")).toContainText("Use up to four views");
  await page.context().setOffline(true);
  try {
    await retake.setInputFiles(four);
    await button(page, "Cancel upload").click();
  } finally {
    await page.context().setOffline(false);
  }
  await expect(page.getByText(/Reading image 1/u)).toBeVisible();
  await expect(add).toBeEnabled();
  await retake.setInputFiles(four);
  await expect(button(page, "Continue without citation")).toBeVisible();
  await expect(add).toBeDisabled();
  await button(page, "Continue without citation").click();
  await expect(add).toBeEnabled();
  await page.close();
}

// Measure the local interaction path only. The fixture always says Producer
// Reserve, so the last photo deliberately needs a manual correction.
async function timeReview(page: Page, rows: Rows) {
  const labels = await page.context().newPage();
  await labels.setContent("<h1>Producer Reserve 2020</h1><h2>Tea</h2>");
  const photos = await Promise.all(
    ["h1", "h2"].map(async (tag) => ({
      name: "label.png",
      mimeType: "image/png",
      buffer: await labels.locator(tag).screenshot(),
    })),
  );
  await labels.close();
  await page.goto("/");
  await button(page, "Add bottles").click();
  const picker = page.getByLabel("Choose photos");
  await expect(picker).toBeAttached();
  const runs = [];
  for (let i = 0; i < 6; i += 1) {
    const correction = i === 5;
    const input = photos[correction ? 1 : 0];
    assert.ok(input);
    const before = rows("select id from cellar_bottles").length;
    await expect(picker).toBeEnabled();
    const start = performance.now();
    await picker.setInputFiles(input);
    const choose = button(page, "Choose existing");
    await expect(choose).toBeVisible();
    const reviewMs = Math.round(performance.now() - start);
    await expect(page.getByText("In your catalogue · Producer Reserve · 2020")).toBeVisible();
    await expect(button(page, "Add 1 bottle")).toBeDisabled();
    await choose.click();
    if (correction) {
      const identity = page.getByRole("combobox", { name: "Identity" });
      await expect(identity.locator("option:checked")).toHaveText("Producer Reserve · 2020");
      await identity.selectOption({ label: "Tea" });
    }
    await button(page, "Add 1 bottle").click();
    await expect(page.locator(".status")).toHaveText("Added 1 · Unplaced");
    const savedMs = Math.round(performance.now() - start);
    assert.equal(rows("select id from cellar_bottles").length, before + 1);
    assert.deepEqual(
      rows(
        "select v.name from cellar_bottles b join cellar_beverages v on v.id=b.beverage_id order by b.rowid desc limit 1",
      ),
      [{ name: correction ? "Tea" : "Producer Reserve" }],
    );
    runs.push({ reviewMs, savedMs, identityEdits: Number(correction) });
  }
  process.stdout.write("Local fixture timings from file selection " + JSON.stringify(runs) + "\n");
}

async function guideVintage(page: Page, rows: Rows) {
  await page.setViewportSize({ width: 360, height: 780 });
  const labels = await page.context().newPage();
  await labels.setContent(
    '<div style="width:313px;height:94px">Farm Red</div><div style="width:314px;height:94px">Farm Red 2020</div>',
  );
  const front = {
    name: "front.png",
    mimeType: "image/png",
    buffer: await labels.locator("div").first().screenshot(),
  };
  const angle = {
    ...front,
    name: "angle.png",
    buffer: await labels.locator("div").last().screenshot(),
  };
  await labels.close();
  await page.goto("/");
  await button(page, "Add bottles").click();
  const identity = page.getByRole("combobox", { name: "Identity" });
  for (const year of ["2020", "2021"]) {
    if (year === "2020") {
      await page.getByLabel("Choose photos").setInputFiles(angle);
      await button(page, "Review as new").click();
      await expect(page.getByLabel("Description")).toHaveValue("Farm Red");
      await expect(page.getByLabel("Vintage or NV")).toHaveValue("2020");
      await expect(button(page, "Review as new")).toHaveCount(0);
    } else {
      await identity.selectOption("new");
      await page.getByLabel("Description").fill("Farm Red");
      await page.getByLabel("Vintage or NV").fill(year);
    }
    await button(page, "Add 1 bottle").click();
    await expect(page.locator(".status")).toHaveText("Added 1 · Unplaced");
    await expect(identity).toHaveValue("");
    // The receipt precedes the catalogue refresh. setInputFiles can
    // otherwise fire on a disabled fieldset, unlike the owner's picker.
    await expect(page.getByLabel("Choose photos")).toBeEnabled();
  }
  const inputs = () =>
    rows(
      "select json_array_length(details_json,'$.evidenceIds') n from cellar_evidence where source='reading' order by rowid",
    );
  const start = inputs().length;
  let transfers = 0;
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      request.headers()["content-type"]?.startsWith("multipart/") === true
    )
      transfers += 1;
  });
  const quantity = page.getByLabel("Quantity");
  await holdRequest(page, "**/api/cellar/media", async () => {
    await page.getByLabel("Choose photos").setInputFiles(front);
    await expect(page.getByAltText("Uploading view 1")).toBeVisible();
    await quantity.fill("6");
  });
  const released = performance.now();
  await expect(page.getByLabel("Vintage or NV")).toBeVisible();
  await expect(page.getByText("Farm Red · 2021", { exact: true }).first()).toBeAttached();
  const questionMs = Math.round(performance.now() - released);
  await expect(page.getByLabel("Vintage or NV")).toBeInViewport();
  await expect(quantity).toBeFocused();
  await expect(quantity).toBeInViewport({ ratio: 1 });
  await expect(identity).toHaveValue("");
  await accessible(page);
  await page.getByLabel("Photograph the year").setInputFiles([]);
  assert.deepEqual(inputs().slice(start), [{ n: 1 }]);
  const followUp = performance.now();
  await page.getByLabel("Photograph the year").setInputFiles(angle);
  await expect(button(page, "Choose existing")).toBeVisible();
  const jointMs = Math.round(performance.now() - followUp);
  const direct = button(page, "Add 6 bottles");
  await expect(direct).toBeDisabled();
  await expect(quantity).toHaveValue("6");
  assert.ok(
    await quantity.evaluate((el) => {
      const { x, y, width, height } = el.getBoundingClientRect();
      return document.elementFromPoint(x + width / 2, y + height / 2) === el;
    }),
  );
  const confirmed = performance.now();
  await button(page, "Choose existing").click();
  await direct.click();
  await expect(page.locator(".status")).toHaveText("Added 6 · Unplaced");
  await expect(page.locator(".status")).toBeFocused();
  await expect(page.locator(".status")).toBeInViewport();
  await expect(button(page, "View bottles")).toBeInViewport();
  await expect(page.getByLabel("Read label", { exact: true })).toBeInViewport();
  process.stdout.write(
    "Ambiguous fixture " +
      JSON.stringify({
        questionMs,
        jointMs,
        saveMs: Math.round(performance.now() - confirmed),
        transfers,
      }) +
      "\n",
  );
  assert.equal(transfers, 2);
  assert.deepEqual(inputs().slice(start), [{ n: 1 }, { n: 2 }]);
  assert.deepEqual(
    rows(
      "select json_extract(v.details_json,'$.vintage') year,count(*) n from cellar_bottles b join cellar_beverages v on b.beverage_id=v.id where v.name='Farm Red' group by year order by year",
    ),
    [
      { year: 2020, n: 7 },
      { year: 2021, n: 1 },
    ],
  );
  await expect(page.getByLabel("Choose photos")).toBeEnabled();
  await page.getByLabel("Choose photos").setInputFiles(front);
  await page.getByLabel("Vintage or NV").fill("2021");
  await expect(identity).toHaveValue("");
  await expect(identity.getByRole("option", { name: /2020/u })).toHaveCount(0);
  await identity.selectOption({ label: "Farm Red · 2021" });
  await expect(identity.locator("option:checked")).toHaveText("Farm Red · 2021");
  assert.deepEqual(inputs().slice(start), [{ n: 1 }, { n: 2 }, { n: 1 }]);
  await button(page, "Add 1 bottle").click();
  await expect(page.locator(".status")).toHaveText("Added 1 · Unplaced");
  await identity.selectOption("new");
  await expect(button(page, "Add 1 bottle")).toBeDisabled();
  await expect(page.getByText("Describe the new beverage.")).toBeVisible();
  process.stdout.write(
    "Verified 360px guided vintage, quantity and focus during upload, cancellation, one front and one joint reading and manual answer without rereading.\n",
  );
  await page.close();
}

async function draftSizes(
  page: Page,
  rows: Rows,
  label: { name: string; mimeType: string; buffer: Buffer },
) {
  await page.goto("/");
  await button(page, "Add bottles").click();
  const readings = () => rows("select id from cellar_evidence where source='reading' order by id");
  const before = readings();
  const stock = rows("select id from cellar_bottles order by id");
  const identity = page.getByRole("combobox", { name: "Identity" });
  await holdRequest(page, "**/api/cellar/media", async () => {
    await page.getByLabel("Keep photo only").setInputFiles(label);
    await expect(page.getByAltText("Uploading view 1")).toBeVisible();
    await identity.selectOption("new");
    await page.getByLabel("Description").fill("Chosen while uploading");
  });
  await expect(button(page, "Read these photos")).toBeVisible();
  await expect(button(page, "Confirm my choice")).toHaveCount(0);
  await page.getByLabel("Retake").setInputFiles(label);
  await expect(button(page, "Confirm my choice")).toBeVisible();
  await button(page, "Back to search").click();
  await expect(button(page, "Confirm my choice")).toHaveCount(0);
  await keepPhotos(page);
  const { capture } = z
    .object({ capture: z.uuid() })
    .parse(
      rows(
        "select capture_id capture from cellar_evidence where source='photo' order by rowid desc limit 1",
      )[0],
    );
  const other = await page.context().newPage();
  await other.goto("/?captureId=" + capture);
  await other.getByLabel("Retake").setInputFiles(label);
  await keepPhotos(other);
  const winning = await other.getByAltText("Label view 1").getAttribute("src");
  // Also advance the stock revision. The first tab must still recover
  // its competing upload without resending the superseded selection.
  await button(other, "Locations").click();
  await other.getByLabel("New location").fill("Sideboard");
  await button(other, "Create location").click();
  await expect(button(other, "Rename Sideboard")).toBeVisible();
  await other.close();
  await page.getByLabel("Quantity").fill("4");
  await page.getByLabel("Retake").setInputFiles(label);
  await expect(button(page, "Append my photos")).toBeVisible();
  await page.reload();
  await expect(page.getByAltText("Label view 1")).toHaveAttribute("src", winning ?? "");
  await expect(page.getByLabel("Quantity")).toHaveValue("4");
  await button(page, "Append my photos").click();
  await expect(page.getByAltText("Label view 2")).toBeVisible();
  await keepPhotos(page);
  // Another client removes the first view without advancing the selection.
  assert.ok(winning !== null);
  const photoId = new URL(winning, page.url()).searchParams.get("evidenceId");
  const removal = await page.request.post("/api/cellar/media", {
    data: { photoId, action: "removeWithReadings", readingIds: [] },
  });
  assert.equal(removal.status(), 200);
  // Losing the review after a definitive conflict must not resend the files.
  let transfers = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && request.headers()["x-cellar-plan"] !== undefined)
      transfers += 1;
  });
  await page.route("**/media?captureId=*", async (route) => route.fulfill({ status: 503 }), {
    times: 1,
  });
  await page.getByLabel("Add without reading").setInputFiles(label);
  await expect(button(page, "Refresh photos")).toBeEnabled();
  await page.reload();
  await button(page, "Refresh photos").click();
  await expect(button(page, "Replace with my photos")).toBeVisible();
  assert.equal(transfers, 1);
  await expect(button(page, "Append my photos")).toHaveCount(0);
  await page.reload();
  await button(page, "Replace with my photos").click();
  await keepPhotos(page);
  await expect(page.getByAltText("Label view 2")).toHaveCount(0);
  await expect(page.getByLabel("Quantity")).toHaveValue("4");
  await page.getByRole("combobox", { name: "Identity" }).selectOption("new");
  await page.getByLabel("Description").fill("Two sizes");
  await page.getByLabel("Quantity").fill("4");
  await page.getByLabel("Size (mL)").fill("375");
  await button(page, "Add another size").click();
  await page.getByLabel("Quantity").last().fill("2");
  await page.getByLabel("Size (mL)").last().fill("750");
  await button(page, "Next bottle").click();
  await button(page, "Keep draft").click();
  await page.reload();
  assert.deepEqual(rows("select id from cellar_bottles order by id"), stock);
  await expect(page.getByLabel("Description")).toHaveValue("Two sizes");
  await expect(page.getByLabel("Quantity").first()).toHaveValue("4");
  await expect(page.getByLabel("Quantity").last()).toHaveValue("2");
  // A retake on another client leaves the stock revision unchanged.
  const second = await page.context().newPage();
  await second.goto("/?captureId=" + capture);
  await expect(second.getByLabel("Quantity")).toHaveValue("1");
  await second.getByLabel("Retake").setInputFiles(label);
  await keepPhotos(second);
  await second.close();
  await button(page, "Save beverages first").click();
  await expect(page.locator(".status")).toContainText("Beverages saved");
  assert.deepEqual(rows("select id from cellar_bottles order by id"), stock);
  // The prerequisite refresh already discovered the replacement.
  await expect(button(page, "Confirm my choice")).toHaveCount(1);
  await expect(button(page, "Add 6 bottles")).toBeDisabled();
  assert.deepEqual(rows("select id from cellar_bottles order by id"), stock);
  await expect(
    page.getByRole("combobox", { name: "Identity" }).locator("option:checked"),
  ).toHaveText("Two sizes");
  await expect(page.getByLabel("Quantity").last()).toHaveValue("2");
  await button(page, "Confirm my choice").click();
  await button(page, "Add 6 bottles").click();
  await expect(page.locator(".status")).toHaveText("Added 6 · Unplaced");
  assert.deepEqual(
    rows(
      "select count(distinct v.id) releases,sum(b.volume_ml=375) small,sum(b.volume_ml=750) large from cellar_bottles b join cellar_beverages v on b.beverage_id=v.id where v.name='Two sizes'",
    ),
    [{ releases: 1, small: 4, large: 2 }],
  );
  assert.deepEqual(readings(), before);
  await page.close();
}

async function assignSix(page: Page, rows: Rows) {
  page.setDefaultTimeout(6000);
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto("/");
  await button(page, "Photos").click();
  const start = performance.now();
  await button(page, "Identify 6 recorded").click();
  const boxes = page.getByRole("checkbox");
  await expect(boxes).toHaveCount(6);
  const openedMs = Math.round(performance.now() - start);
  const ids = await boxes.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("value")));
  const assign = performance.now();
  const names = ids.map((_, i) => "Synthetic release " + (i + 1));
  for (const [i, name] of names.entries()) {
    if (i > 0) await button(page, "Add another group").click();
    await page.getByRole("combobox", { name: "Identity" }).last().selectOption("new");
    await page.getByLabel("Description").last().fill(name);
    await boxes.nth(i).check();
  }
  await expect(boxes).toHaveCount(6);
  await expect(page.locator(".assignments select")).toHaveCount(0);
  await accessible(page);
  const confirmed = performance.now();
  await button(page, "Identify 6 bottles").click();
  await expect(page.locator(".status")).toHaveText("Identified 6");
  const saveMs = Math.round(performance.now() - confirmed);
  assert.deepEqual(
    rows(
      "select b.id,v.name from cellar_bottles b join cellar_beverages v on v.id=b.beverage_id where v.name like 'Synthetic release %' order by v.name",
    ),
    ids.map((id, i) => ({ id, name: names[i] })),
  );
  process.stdout.write(
    "Mixed Identify fixture " +
      JSON.stringify({
        openedMs,
        controls: 6,
        automatedAssignmentMs: Math.round(confirmed - assign),
        saveMs,
      }) +
      "\n",
  );
  await page.close();
}

async function mixedShelf(page: Page, rows: Rows) {
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto("/");
  await button(page, "Locations").click();
  for (const name of ["Garage", "Fridge"]) {
    await page.getByLabel("New location").fill(name);
    await button(page, "Create location").click();
    await expect(button(page, name + " 0 bottles")).toBeVisible();
  }
  const inventory = () =>
    z
      .array(
        z.object({
          id: z.string(),
          location: z.string().nullable(),
          size: z.number().nullable(),
          drink: z.string().nullable(),
        }),
      )
      .parse(
        rows(
          "select b.id,l.name location,b.volume_ml size,v.name drink from cellar_bottles b left join cellar_locations l on b.location_id=l.id left join cellar_beverages v on b.beverage_id=v.id order by b.id",
        ),
      );
  const before = inventory();
  const operations = () => rows("select id from cellar_operations").length;
  const initial = operations();
  const start = performance.now();
  await button(page, "Add bottles").click();
  const identity = page.getByRole("combobox", { name: "Identity" });
  const quantity = page.getByLabel("Quantity");
  const size = page.getByLabel("Size (mL)");
  const place = page.getByRole("combobox", { name: "Location", exact: true });
  await place.selectOption({ label: "Garage" });
  await page.getByLabel("Search catalogue").fill("Shelf red");
  await button(page, "Describe “Shelf red” as new").click();
  await quantity.fill("4");
  await size.fill("375");
  await button(page, "Identify existing bottles").click();
  const boxes = page.getByRole("checkbox");
  const chosen: string[] = [];
  for (const box of [boxes.nth(0), boxes.nth(1)]) {
    await box.check();
    chosen.push(await box.inputValue());
  }
  await button(page, "Add another group").click();
  await expect(size).toHaveValue("");
  const exception = page.getByLabel("Location for these bottles");
  await expect(exception.locator("option:checked")).toHaveText("Garage");
  await identity.selectOption({ label: "Tea" });
  await quantity.fill("2");
  await size.fill("750");
  await exception.selectOption({ label: "Fridge" });
  await page.getByLabel("Set all").selectOption({ label: "Garage" });
  await expect(exception.locator("option:checked")).toHaveText("Garage");
  await exception.selectOption({ label: "Fridge" });
  await button(page, "Add another group").click();
  await expect(button(page, "Save beverages first")).toBeDisabled();
  await page.reload();
  await expect(button(page, "Save beverages first")).toBeDisabled();
  assert.deepEqual(inventory(), before);
  await button(page, "Remove group").click();
  await expect(exception.locator("option:checked")).toHaveText("Fridge");
  await accessible(page);
  const save = performance.now();
  await button(page, "Save beverages first").click();
  await expect(page.locator(".status")).toContainText("Beverages saved");
  assert.deepEqual(inventory(), before);
  assert.equal(operations(), initial + 1);
  await page.reload();
  await button(page, "Add 6 and identify 2").click();
  await expect(page.locator(".status")).toHaveText("Added 6 · Identified 2");
  const acknowledged = performance.now();
  await expect(place.locator("option:checked")).toHaveText("Garage");
  await expect(size).toHaveValue("");
  await expect(quantity).toHaveValue("1");
  await expect(identity.getByRole("option", { name: "Shelf red" })).toBeAttached();
  const ready = performance.now();
  const after = inventory();
  assert.equal(operations(), initial + 2);
  const additions = after.filter((row) => !before.some((old) => old.id === row.id));
  assert.equal(additions.length, 6);
  assert.equal(
    additions.filter(
      (row) => row.location === "Garage" && row.size === 375 && row.drink === "Shelf red",
    ).length,
    4,
  );
  assert.equal(
    additions.filter((row) => row.location === "Fridge" && row.size === 750 && row.drink === "Tea")
      .length,
    2,
  );
  assert.deepEqual(
    after.filter((row) => !additions.includes(row)),
    before.map((old) => (chosen.includes(old.id) ? { ...old, drink: "Shelf red" } : old)),
  );
  await expect(button(page, "View identified bottles")).toBeEnabled();
  await button(page, "View added bottles").click();
  await expect(page.getByRole("heading", { name: "6 bottles", exact: true })).toBeVisible();
  await button(page, "Add bottles").click();
  await identity.selectOption({ label: "Shelf red" });
  await button(page, "Add 1 bottle").click();
  await expect(page.locator(".status")).toHaveText("Added 1 · Garage");
  assert.equal(operations(), initial + 3);
  assert.equal(inventory().length, after.length + 1);
  process.stdout.write(
    "Mixed shelf fixture " +
      JSON.stringify({
        entryMs: Math.round(save - start),
        saveMs: Math.round(acknowledged - save),
        nextEntryAfterReceiptMs: Math.round(ready - acknowledged),
        newBottles: 6,
        identified: chosen.length,
      }) +
      "\n",
  );
  await page.close();
}
