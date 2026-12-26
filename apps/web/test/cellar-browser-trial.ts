import assert from "node:assert/strict";
import { chromium, expect, type Page } from "@playwright/test";
import { z } from "zod";
import { createRequire } from "node:module";
import type engineType from "axe-core";
declare const axe: typeof engineType;
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
async function accessible(page: Page) {
  await page.addScriptTag({ path: createRequire(import.meta.url).resolve("axe-core/axe.min.js") });
  const issues = await page.evaluate(async () => {
    const engine = axe;
    return (await engine.run()).violations.map((v) => [v.id, v.nodes.map((n) => n.target)]);
  });
  assert.deepEqual(issues, []);
  assert.equal(await page.locator("html").evaluate((el) => el.scrollWidth <= el.clientWidth), true);
}
type Photo = { name: string; mimeType: string; buffer: Buffer };
type Rows = (query: string) => unknown[];
export async function exerciseBrowser(
  port: number,
  owner: string,
  rows: Rows,
  offline: boolean,
): Promise<void> {
  const browser = await chromium.launch({ channel: "chrome" });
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
    await field("Description").fill("Producer Reserve 2020");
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
    await expect(page.locator(".status")).toHaveText("Added 2 bottles.");
    assert.deepEqual(rows("select id from cellar_bottles order by id"), original);
    await expect(field("Quantity")).toHaveValue("1");
    await expect(field("Location").locator("option:checked")).toHaveText("Rack A");
    await expect(field("Identity")).toHaveValue("");
    await field("Identity").selectOption("new");
    await field("Description").fill("Unfinished addition");
    const repeat = async () => {
      await click("Stock");
      await page.getByRole("button", { name: /Producer Reserve 2020/u }).click();
      await expect(button(page, "Add more")).toHaveCount(0);
      await click("Rack A · Bottle · 2 of 2");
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
    await expect(page.locator(".status")).toHaveText("Added 1 bottle.");
    assert.deepEqual(
      rows("select count(distinct id) n,count(distinct beverage_id) v from cellar_bottles"),
      [{ n: 3, v: 1 }],
    );
    const label = {
      name: "label.png",
      mimeType: "image/png",
      buffer: await page.locator("h1").screenshot(),
    };
    await field("Quantity").fill("6");
    const initialId = await dropUploadReply(page, [label]);
    const originals = () =>
      rows(
        "select id from cellar_evidence where source='photo' and ready_at is not null order by id",
      );
    const retained = originals();
    assert.deepEqual(retained, [{ id: initialId }]);
    await page.reload();
    await expect(button(page, "Retry upload")).toBeEnabled();
    await expect(button(page, "Find a bottle")).toBeDisabled();
    await click("Retry upload");
    if (offline) await expect(page.locator(".status")).toContainText("Recognition unavailable");
    else await expect(button(page, "Choose existing")).toBeVisible();
    assert.deepEqual(originals(), retained);
    await click("Add 6 bottles");
    await expect(page.locator(".status")).toHaveText("Added 6 bottles.");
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
    if (!offline) {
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
    }
    const recovery = await context.newPage();
    await recovery.goto("/");
    await button(recovery, "Add bottles").click();
    const recoveredId = await dropUploadReply(recovery, [label]);
    const published = originals();
    await recovery.clock.setFixedTime(Date.now() + 25 * 60 * 60 * 1000);
    await recovery.reload();
    await button(recovery, "Retry upload").click();
    await expect(recovery.locator(".status")).toContainText("Check Photos");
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
    assert.deepEqual(originals(), published);
    process.stdout.write(
      "Verified browser recovery, Add more, six unidentified, keyboard, axe and legacy exclusion. Reader disabled: " +
        String(offline) +
        "\n",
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
async function dropUploadReply(page: Page, photos: Photo[], picker = "Choose photos") {
  let id: string | undefined;
  await page.route(
    "**/api/cellar/media",
    async (route) => {
      assert.match(route.request().headers()["content-type"] ?? "", /^multipart\/form-data/u);
      const response = await route.fetch();
      assert.equal(response.status(), 200, await response.text());
      id = z
        .object({ evidenceIds: z.array(z.uuid()).length(photos.length) })
        .parse(await response.json()).evidenceIds[0];
      await route.abort();
    },
    { times: 1 },
  );
  await page.getByLabel(picker).setInputFiles(photos);
  await expect(button(page, "Retry upload")).toBeEnabled();
  assert.ok(id !== undefined);
  return id;
}
async function reviewStock(page: Page, rows: Rows, label: Photo) {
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
  await expect(page.locator(".status")).toHaveText("Saved.");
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
  await page.getByLabel("Choose photos").setInputFiles([label, { ...label, name: "second.png" }]);
  await expect(page.getByText(/Year obscured/u)).toBeVisible();
  await accessible(page);
  await mixed(page, rows);
  await maintain(page, rows);
  await interrupted(page, rows, label);
}
async function mixed(page: Page, rows: Rows) {
  const quantities = page.getByLabel("Quantity");
  await button(page, "Choose existing").click();
  await quantities.first().fill("4");
  await button(page, "Review as new").click();
  await quantities.nth(1).fill("3");
  await page.getByLabel("Description").fill("Estate Red 2019");
  await retryReading(page, rows);
  const add = button(page, "Add 7 bottles");
  await expect(add).toBeDisabled();
  await expect(button(page, "Save for later")).toBeDisabled();
  const identity = page.getByRole("combobox", { name: "Identity" }).first();
  await identity.selectOption("");
  await expect(page.getByText(/Choose an identity to cite/u)).toBeVisible();
  await expect(add).toBeDisabled();
  await identity.selectOption({ label: "Producer Reserve 2020" });
  await button(page, "Continue without citation").first().click();
  await expect(add).toBeDisabled();
  await page.getByRole("button", { name: /Cite Estate Red.*47%.*94%/u }).click();
  await expect(add).toBeEnabled();
  await button(page, "Add another group").click();
  await page.getByRole("combobox", { name: "Identity" }).nth(2).selectOption("new");
  await page.getByLabel("Description").nth(1).fill("Tea");
  await quantities.nth(2).fill("2");
  await button(page, "Add another group").click();
  await quantities.nth(3).fill("3");
  await page.getByLabel("Correction or review note").fill("Back label confirms 2019");
  await button(page, "Add 12 bottles").click();
  await expect(page.locator(".status")).toHaveText("Added 12 bottles.");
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
  assert.deepEqual(
    rows(
      "select v.name,count(*) n from cellar_bottles b left join cellar_beverages v on b.beverage_id=v.id group by v.name order by v.name",
    ),
    [
      { name: null, n: 7 },
      { name: "Estate Red 2019", n: 3 },
      { name: "Producer Reserve 2020", n: 9 },
      { name: "Tea", n: 2 },
    ],
  );
  assert.deepEqual(rows("select count(*) n from cellar_operations where capture_id is not null"), [
    { n: 2 },
  ]);
  assert.deepEqual(
    rows(
      "select count(*) n from cellar_annotations where body_json like '%Back label confirms 2019%'",
    ),
    [{ n: 1 }],
  );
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
  await identity.selectOption({ label: "Producer Reserve 2020" });
  await expect(page.getByText("Change to Producer Reserve 2020")).toBeVisible();
  await identity.selectOption({ label: "Tea" });
  await expect(button(page, "Save identity")).toBeDisabled();
  await identity.selectOption({ label: "Producer Reserve 2020" });
  await expect(button(page, "Drink")).toHaveCount(0);
  await button(page, "Cancel").click();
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
  await expect(page.locator(".status")).toHaveText("Saved.");
  await expect(sheet).toContainText("Unplaced · Bottle");
  await button(page, "Close").click();
  await expect(page.getByRole("button", { name: /Tea/u })).toContainText(
    "Rack A × 1 · Unplaced × 1",
  );
  const moved = button(page, "Unplaced · Bottle");
  await expect(moved).toHaveAttribute("value", chosen);
  await moved.click();
  await button(page, "Show history").click();
  await expect(page.getByRole("listitem")).toHaveCount(4);
  await expect(page.getByRole("listitem").last()).toContainText("Location cleared");
  await button(page, "Drink").click();
  await expect(sheet.getByRole("heading", { name: "Tea", exact: true })).toBeInViewport();
  await expect(sheet.getByText("Unplaced · Bottle")).toBeInViewport();
  await expect(button(page, "Confirm consumed")).toBeInViewport();
  await accessible(page);
  await button(page, "Confirm consumed").click();
  await expect(sheet).toHaveCount(0);
  await expect(page.locator(".status")).toHaveText("Saved.");
  assert.deepEqual(
    rows("select id from cellar_bottles where status='consumed' and reserved_for is null"),
    [{ id: chosen }],
  );
  await button(page, "Photos").click();
  const review = page.locator(".review").filter({ hasText: "12 recorded" });
  await review.locator("summary").first().click();
  await review.getByRole("combobox").selectOption("withdraw");
  await button(page, "Confirm withdrawal").click();
  await expect(review.getByText(/Withdrawn/u)).toBeVisible();
  await review.getByText(/Withdrawn/u).click();
  await review.getByRole("combobox").selectOption("removeWithReadings");
  await button(page, "Confirm permanent removal").click();
  await expect(review.getByText(/File removed/u)).toBeVisible();
  assert.deepEqual(rows("select count(*) n from cellar_bottles"), [{ n: 21 }]);
}
async function interrupted(page: Page, rows: Rows, label: Photo) {
  await button(page, "Add bottles").click();
  await page.context().setOffline(true);
  await page.getByLabel("Choose photos").setInputFiles(label);
  await expect(button(page, "Retry upload")).toBeEnabled();
  await page.context().setOffline(false);
  await page.reload();
  await button(page, "Retry upload").click();
  await button(page, "Choose existing").click();
  const four = [label, label, label, label];
  await page.getByLabel("Retake").setInputFiles([...four, label]);
  await expect(page.locator(".status")).toContainText("Use up to four views");
  await dropUploadReply(page, four, "Retake");
  await button(page, "Cancel upload").click();
  await page.reload();
  await expect(page.getByText(/From view 1/u)).toBeVisible();
  await page.getByLabel("Correction or review note").fill("Check vintage again");
  await page.getByText("Investigate later").click();
  await page.getByLabel("Standing instruction for Codex").fill("Check just the edition");
  await button(page, "Save for later").click();
  await expect(page.locator(".status")).toHaveText("Saved.");
  assert.deepEqual(rows("select count(*) n from cellar_bottles"), [{ n: 21 }]);
  assert.deepEqual(
    rows(
      "select json_extract(body_json,'$.text') wording from cellar_annotations where json_extract(body_json,'$.instruction')=1",
    ),
    [{ wording: "Check just the edition" }],
  );
  const other = await page.context().newPage();
  await other.goto("/");
  for (const tab of [page, other]) {
    await button(tab, "Photos").click();
    await button(tab, "Review addition").click();
    await expect(tab.getByText(/Check vintage again/u)).toBeVisible();
  }
  await other.getByLabel("Quantity").fill("2");
  await Promise.all([button(page, "Add 1 bottle").click(), button(other, "Add 2 bottles").click()]);
  for (const tab of [page, other])
    await expect(tab.locator(".status")).toHaveText(/Added [12] bottle|Already added elsewhere/u);
  const [winner, loser] = (await page.locator(".status").innerText()).startsWith("Added")
    ? [page, other]
    : [other, page];
  await expect(loser.locator(".status")).toContainText("Already added elsewhere");
  await expect(loser.getByRole("button", { name: /^Add [12] bottle/u })).toHaveCount(0);
  const actual = winner === page ? 1 : 2;
  assert.deepEqual(rows("select count(*) n from cellar_bottles"), [{ n: 21 + actual }]);
  for (const tab of [winner, loser]) await tab.getByText("Recorded bottle IDs").click();
  const committed = await winner.locator("main > details div").allTextContents();
  assert.equal(committed.length, actual);
  assert.deepEqual(await loser.locator("main > details div").allTextContents(), committed);
  if (page === loser) await button(page, "Next bottle").click();
  await other.close();
  await button(page, "Find a bottle").click();
  await page.getByLabel("Choose photos").setInputFiles(label);
  await button(page, "Search stock").click();
  await expect(page.getByRole("heading", { name: "9 bottles" })).toBeVisible();
  await button(page, "Add bottles").click();
  await button(page, "Dismiss lookup").click();
  assert.deepEqual(rows("select count(*) n from cellar_evidence where source='lookup'"), [
    { n: 1 },
  ]);
}
async function delayed(page: Page, rows: Rows, label: Photo) {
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
    await expect(page.locator(".status")).toHaveText("Added 1 bottle.");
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
  await retryReading(page, rows, label);
  await button(page, "Next bottle").click();
  await expect(search).toHaveValue("");
  await conflictingEdit(page, rows, label);
  await page.setExtraHTTPHeaders({ "x-dev-user": "stranger" });
  await page.reload();
  await expect(page.getByRole("status")).toContainText("Cellar unavailable");
  await expect(page.getByRole("textbox")).toHaveCount(0);
}
const openMixedReview = async (tab: Page) =>
  tab
    .locator(".review")
    .filter({ hasText: "View 2" })
    .filter({ hasText: "No stock recorded" })
    .getByRole("button", { name: "Review addition" })
    .click();

async function retryReading(page: Page, rows: Rows, label?: Photo) {
  const recorded = () => rows("select id from cellar_evidence where source='reading' order by id");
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
    { times: label ? 2 : 1 },
  );
  if (label) await page.getByLabel("Choose photos").setInputFiles(label);
  else await button(page, "Read again").click();
  await expect(page.locator(".status")).toContainText("Could not confirm");
  const saved = recorded();
  assert.equal(saved.length, before + 1);
  await page.reload();
  if (!label) {
    await button(page, "Photos").click();
    await openMixedReview(page);
  }
  await page.route(
    "**/media?readingId=*",
    async (route) => {
      await route.abort();
    },
    { times: 1 },
  );
  await button(page, "Retry recognition").click();
  await button(page, "Reconnect to reading").click();
  await expect(button(page, "Choose existing")).toBeVisible();
  assert.deepEqual(recorded(), saved);
}

async function conflictingEdit(page: Page, rows: Rows, label: Photo) {
  const before = rows("select id from cellar_bottles order by id");
  const second = {
    name: "other.png",
    mimeType: "image/png",
    buffer: await page.locator("header").screenshot(),
  };
  await page.getByLabel("Choose photos").setInputFiles([second, label]);
  await expect(page.getByText(/Year obscured/u)).toBeVisible();
  await button(page, "Choose existing").click();
  await page.getByLabel("Quantity").fill("3");
  const correction = page.getByLabel("Correction or review note");
  await correction.fill("My local correction");
  const other = await page.context().newPage();
  await other.goto("/");
  await button(other, "Photos").click();
  await openMixedReview(other);
  await button(other, "Read again").click();
  await button(other, "Choose existing").click();
  await button(other, "Compare catalogue").click();
  await other
    .getByRole("combobox", { name: "Identity" })
    .nth(1)
    .selectOption({ label: "Estate Red 2019" });
  await other.getByLabel("Correction or review note").fill("Correction from another client");
  await button(other, "Save for later").click();
  await expect(other.locator(".status")).toHaveText("Saved.");
  await other.close();
  assert.deepEqual(
    rows(`select body_json->>'$.evidence.region.image_index' view from cellar_annotations
      where body_json->>'$.evidence.captureId'=(select body_json->>'$.evidence.captureId'
        from cellar_annotations where body_json->>'text'='Correction from another client')
      order by view`),
    [{ view: null }, { view: 1 }, { view: 2 }],
  );
  await page.route("**/api/cellar?workspace=1", async (route) => route.abort(), { times: 2 });
  await button(page, "Add 3 bottles").click();
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await expect(page.locator(".status")).toContainText("cellar changed");
    await expect(button(page, "Add 3 bottles")).toBeDisabled();
    await expect(button(page, "Save for later")).toBeDisabled();
    await expect(button(page, "Choose existing")).toHaveCount(0);
    await expect(correction).toBeEditable();
    if (attempt === 0) await correction.fill("Updated local correction");
    await button(page, "Refresh cellar").click();
  }
  await expect(page.getByText(/Correction from another client/u)).toBeVisible();
  await expect(correction).toHaveValue("Updated local correction");
  await expect(button(page, "Add 3 bottles")).toBeDisabled();
  assert.deepEqual(rows("select id from cellar_bottles order by id"), before);
  await button(page, "I reviewed the latest cellar").click();
  await expect(page.getByText(/no longer current/u)).toBeVisible();
  await expect(button(page, "Add 3 bottles")).toBeDisabled();
  await button(page, "Photos").click();
  await openMixedReview(page);
  await expect(button(page, "Add 3 bottles")).toBeDisabled();
  await page.getByRole("button", { name: /Cite Producer Reserve/u }).click();
  await button(page, "Add 3 bottles").click();
  await expect(page.locator(".status")).toHaveText("Added 3 bottles.");
  assert.deepEqual(
    rows(`select count(*) n from cellar_annotations a, cellar_operations o, json_each(o.effects_json) e
      where a.body_json->>'text'='Updated local correction' and e.value->>'type'='bottle'
      and o.capture_id=a.body_json->>'$.evidence.captureId'
      and e.value->>'readingId'=a.body_json->>'$.evidence.readingId'
      and e.value->'region'=a.body_json->'$.evidence.region'`),
    [{ n: 3 }],
  );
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
    const start = performance.now();
    await picker.setInputFiles(input);
    const choose = button(page, "Choose existing");
    await expect(choose).toBeVisible();
    const reviewMs = Math.round(performance.now() - start);
    await expect(page.getByText("In your catalogue · Producer Reserve 2020")).toBeVisible();
    await choose.click();
    const identity = page.getByRole("combobox", { name: "Identity" });
    await expect(identity.locator("option:checked")).toHaveText("Producer Reserve 2020");
    if (correction) await identity.selectOption({ label: "Tea" });
    await button(page, "Add 1 bottle").click();
    await expect(page.locator(".status")).toHaveText("Added 1 bottle.");
    const savedMs = Math.round(performance.now() - start);
    assert.equal(rows("select id from cellar_bottles").length, before + 1);
    assert.deepEqual(
      rows(
        "select v.name from cellar_bottles b join cellar_beverages v on v.id=b.beverage_id order by b.rowid desc limit 1",
      ),
      [{ name: correction ? "Tea" : "Producer Reserve 2020" }],
    );
    runs.push({ reviewMs, savedMs, identityEdits: Number(correction) });
  }
  process.stdout.write("Local fixture timings from file selection " + JSON.stringify(runs) + "\n");
}
