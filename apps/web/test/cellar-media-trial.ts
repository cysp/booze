import { pngs } from "./photos.ts";
import { dropUploadReply } from "./cellar-browser-trial.ts";
import assert from "node:assert/strict";
import { expect, type Page, type Request } from "@playwright/test";
import { z } from "zod";
import { mcpCall } from "./mcp.ts";
import { lookupId, uploadReceipt } from "../shared/cellar-capture.ts";

const inspect = `({evidence,readings})=>({
 evidence:evidence.map(({id,captureId,recordedAt,bottleIds})=>({id,captureId,recordedAt,bottleIds})),
 readings:readings.filter(r=>r.current).map(({id,captureId,current,ready,model,evidenceIds})=>
   ({id,captureId,current,ready,model,evidenceIds}))
})`;
// A fresh client knows only that it wants the last change and its submission.
const recover = `({operations,evidence,currentStock,pastStock})=>{
 const {id,changes}=operations.at(-1);
 const affected=changes.map(({id,type})=>({id,type}));
 const target=affected.find(a=>a.type==="bottle").id;
 const photo=evidence.find(p=>p.bottleIds.includes(target));
 const stock=new Map([...currentStock,...pastStock].map(b=>[b.id,b]));
 return {operation:{id,affected},captureId:photo.captureId,bottles:photo.bottleIds.map(id=>{
   const {beverageId,status}=stock.get(id);
   return {id,beverageId,status};
 })};
}`;
const datasets = ["evidence", "readings"];

// Every call creates a fresh MCP session. Browser state cannot supply
// the original, the submission ID or the list of affected bottles to recovery.
export async function exerciseMedia(
  page: Page,
  url: URL,
  owner: string,
  rows: (sql: string) => unknown[],
  expire: () => Promise<void>,
): Promise<void> {
  const call = async (tool: string, args: object) => mcpCall(url, owner, tool, args);
  const labels: { name: string; mimeType: string; buffer: Buffer }[] = [];
  for (const label of ["Producer Reserve 2020", "Estate Red · Back lot 17"]) {
    await page.setContent(`<h1>${label}</h1>`);
    labels.push({
      name: "label.png",
      mimeType: "image/png",
      buffer: await page.locator("h1").screenshot(),
    });
  }
  await page.setViewportSize({ width: 360, height: 780 });
  await page.goto(new URL("/", url).href);
  await page.getByRole("button", { name: "Add bottles", exact: true }).click();
  async function recoverUpload(client: Page) {
    let transfers = 0;
    const count = (request: Request) => {
      if (request.headers()["content-type"]?.startsWith("multipart/") === true) transfers += 1;
    };
    client.on("request", count);
    const receipt = await dropUploadReply(client, labels);
    await client.reload();
    await client.getByRole("button", { name: "Retry upload" }).click();
    await expect(client.getByText(/Year obscured/u)).toBeVisible();
    assert.equal(transfers, 1);
    client.off("request", count);
    return receipt;
  }
  const upload = await recoverUpload(page);
  const review = await call("cellar.read", { review: { captureId: upload.captureId } });
  const { revision: beforeClaim, result: selection } = z
    .object({
      revision: z.uuid(),
      result: z.object({
        temporary: z.literal(true),
        version: z.uuid(),
        evidenceIds: z.array(z.uuid()),
        reading: z.object({ id: z.uuid(), status: z.literal("ready") }),
      }),
    })
    .parse(review.structuredContent);
  assert.deepEqual(selection.evidenceIds, upload.evidenceIds);
  const recognised = await call("cellar.recognise", {
    captureId: upload.captureId,
    requestId: crypto.randomUUID(),
    version: selection.version,
    evidenceIds: selection.evidenceIds,
    predecessor: selection.reading.id,
  });
  assert.partialDeepStrictEqual(recognised.structuredContent, {
    captureId: upload.captureId,
    readingId: selection.reading.id,
    result: selection,
  });
  const keep = await call("cellar.keep_photos", {
    captureId: upload.captureId,
    version: selection.version,
    evidenceIds: selection.evidenceIds,
    readingId: selection.reading.id,
  });
  assert.ok(keep.isError !== true, JSON.stringify(keep.content));
  await page.getByLabel("Quantity").fill("6");
  await expect(page.getByRole("button", { name: "Add 6 bottles", exact: true })).toBeDisabled();
  await page.getByRole("combobox", { name: "Identity" }).selectOption({ label: "Unidentified" });
  await page.route(
    "**/api/cellar?workspace=1",
    async (route) => {
      await route.abort();
    },
    { times: 1 },
  );
  await page.getByRole("button", { name: "Add 6 bottles", exact: true }).focus();
  const saved = page.waitForResponse(
    (r) => new URL(r.url()).pathname === "/api/cellar" && r.request().method() === "POST",
  );
  await page.keyboard.press("Enter");
  await expect(page.getByRole("status")).toHaveText("Added 6 · Unplaced · Stock unavailable");
  await expect(page.getByRole("button", { name: "Recover save" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Refresh cellar" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "View bottles" })).toBeVisible();
  const {
    results: [{ created: stock }],
  } = z
    .object({ results: z.tuple([z.object({ created: z.array(z.uuid()) })]) })
    .parse(await (await saved).json());
  for (const id of stock) await expect(page.locator("main")).not.toContainText(id);
  assert.equal(stock.length, 6);
  const browser = page.context().browser();
  assert.ok(browser);
  await page.close();

  // Start the stock lookup without browser IDs. The owner has one submission in this fixture.
  const snapshot = await call("cellar.read", { datasets, code: inspect });
  assert.doesNotMatch(
    JSON.stringify(snapshot),
    /data:image|sites\/|uploadId|requestFingerprint|ownerId/u,
  );
  const { revision, result } = z
    .object({
      revision: z.uuid(),
      result: z.object({
        evidence: z
          .array(
            z.object({
              id: z.uuid(),
              captureId: z.uuid(),
              recordedAt: z.iso.datetime(),
              bottleIds: z.array(z.uuid()),
            }),
          )
          .length(2),
        readings: z.tuple([
          z.object({
            id: z.uuid(),
            captureId: z.uuid(),
            current: z.literal(true),
            ready: z.literal(true),
            model: z.literal("local-fixture"),
            evidenceIds: z.array(z.uuid()).length(2),
          }),
        ]),
      }),
    })
    .parse(snapshot.structuredContent);
  const [{ id: readingId, captureId, evidenceIds }] = result.readings;
  assert.equal(captureId, upload.captureId);
  assert.notEqual(revision, beforeClaim);
  assert.deepEqual(rows("select id from cellar_operations where capture_id='" + captureId + "'"), [
    { id: revision },
  ]);
  assert.equal(readingId, selection.reading.id);
  assert.deepEqual(evidenceIds, selection.evidenceIds);
  assert.deepEqual(
    rows("select id from cellar_evidence where source='photo' order by ordinal"),
    evidenceIds.map((id) => ({ id })),
  );
  for (const [i, photo] of result.evidence.entries()) {
    assert.equal(photo.captureId, captureId);
    assert.deepEqual(photo.bottleIds, stock);
    assert.equal(photo.id, evidenceIds[i]);
    const label = labels[i];
    assert.ok(label);
    for (const size of ["preview", "original"]) {
      const args = { evidenceId: photo.id, size };
      const view = await call("cellar.view_photo", args);
      const metadata: typeof args & { contentType: string; sizeBytes: number } = {
        ...args,
        contentType: "image/png",
        sizeBytes: label.buffer.length,
      };
      assert.deepEqual(view.structuredContent, metadata);
      // This local Worker has no Images binding. Small PNG previews preserve the bytes.
      assert.deepEqual(view.content, [
        { type: "image", mimeType: "image/png", data: label.buffer.toString("base64") },
        { type: "text", text: JSON.stringify(metadata) },
      ]);
    }
  }
  const foreign = await fetch(url, {
    method: "POST",
    headers: {
      "x-dev-user": "other",
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "cellar.view_photo",
        arguments: { evidenceId: evidenceIds[0], size: "preview" },
      },
    }),
  });
  assert.equal(foreign.status, 403);
  assert.doesNotMatch(await foreign.text(), /image|data:|base64/u);
  const loser = await call("cellar.write", {
    captureId,
    requestId: crypto.randomUUID(),
    expectedRevision: beforeClaim,
    actions: [{ kind: "create", type: "bottle", fields: {} }],
  });
  assert.equal(loser.isError, true);
  const error = z.object({ text: z.string() }).parse(loser.content[0]);
  assert.deepEqual(
    z
      .object({
        error: z.literal("captureClaimed"),
        winner: z.object({ operationId: z.literal(revision), bottleIds: z.array(z.uuid()) }),
      })
      .parse(JSON.parse(error.text)).winner.bottleIds,
    stock,
  );
  const identify = (selectionVersion: string) => ({
    requestId: crypto.randomUUID(),
    captureId,
    expectedRevision: revision,
    actions: [
      {
        kind: "create",
        type: "beverage",
        fields: { name: "Producer Reserve", details: { vintage: 2020 } },
      },
      {
        kind: "update",
        type: "bottle",
        ids: stock.slice(0, 2),
        selectionVersion,
        fields: {
          expectedBeverageId: null,
          beverageId: { created: 0 },
          readingId,
        },
      },
    ],
  });
  const mismatch = await call("cellar.write", identify(crypto.randomUUID()));
  assert.equal(mismatch.isError, true);
  const write = identify(selection.version);
  const committed = () =>
    rows(
      "select id from cellar_operations where revision > (select revision from cellar_operations where id='" +
        revision +
        "')",
    );
  assert.deepEqual(committed(), []);

  // Withhold the reply from recovery. A retry could repair a missing write.
  const original = await call("cellar.write", write);
  const [{ id: operationId }] = z.tuple([z.object({ id: z.uuid() })]).parse(committed());
  const [{ id: beverageId }] = z
    .tuple([z.object({ id: z.uuid() })])
    .parse(rows("select id from cellar_beverages where name='Producer Reserve'"));
  const resumed = await call("cellar.read", {
    datasets: ["operations", "evidence", "currentStock", "pastStock"],
    code: recover,
  });
  const recovered = z
    .object({ revision: z.literal(operationId), result: z.unknown() })
    .parse(resumed.structuredContent);
  assert.deepEqual(recovered.result, {
    captureId,
    operation: {
      id: operationId,
      affected: [
        { type: "beverage", id: beverageId },
        ...stock.slice(0, 2).map((id) => ({ type: "bottle", id })),
      ],
    },
    bottles: stock.map((id, i) => ({
      id,
      beverageId: i < 2 ? beverageId : null,
      status: "inStock",
    })),
  });
  const retry = await call("cellar.write", write);
  assert.deepEqual(retry, original);
  assert.deepEqual(committed(), [{ id: operationId }]);
  assert.deepEqual(retry.structuredContent, {
    revision: operationId,
    results: [{ created: [beverageId] }, { updated: [0, 1] }],
  });
  assert.deepEqual(
    rows(
      "select id from cellar_bottles where beverage_id in (select id from cellar_beverages where name='Producer Reserve') order by id",
    ),
    stock
      .slice(0, 2)
      .toSorted()
      .map((id) => ({ id })),
  );
  assert.deepEqual(rows("select count(*) n from cellar_bottles"), [{ n: 47 }]);
  assert.deepEqual(rows("select count(*) n from cellar_operations where capture_id is not null"), [
    { n: 1 },
  ]);
  assert.deepEqual(rows("select id from cellar_evidence where source='reading'"), [
    { id: readingId },
  ]);
  process.stdout.write(
    "Verified one upload through a lost reply, explicit Keep, a failed refresh, one reading and six IDs across clients.\n",
  );

  // Discard the reply. A fresh client recovers both native views by upload ID.
  const requestId = crypto.randomUUID();
  const photos = [1, 0].map((i) => ({
    file_id: "file-" + i,
    download_url: "https://sdmntprfixture.oaiusercontent.com/" + i,
  }));
  const imported = await call("cellar.import_photos", {
    requestId,
    purpose: "retain",
    photos,
  });
  assert.ok(imported.isError !== true, JSON.stringify(imported.content));
  const lookup = await call("cellar.read", { review: { uploadId: requestId } });
  const { result: batch } = z
    .object({
      result: z.object({
        status: z.literal("published"),
        captureId: z.uuid(),
        evidenceIds: z.array(z.uuid()).length(2),
        selection: z.object({ origin: z.literal("codex"), readingId: z.null() }),
      }),
    })
    .parse(lookup.structuredContent);
  for (const [i, evidenceId] of batch.evidenceIds.entries()) {
    const image = await call("cellar.view_photo", { evidenceId, size: "original" });
    const nativeImage = z
      .object({ type: z.literal("image"), data: z.string() })
      .parse(image.content[0]);
    assert.equal(nativeImage.data, pngs[1 - i]);
  }
  assert.deepEqual(committed(), [{ id: operationId }]);
  const [{ id: garage }] = z
    .tuple([z.object({ id: z.uuid() })])
    .parse(rows("select id from cellar_locations where name='Garage'"));
  const tab = await browser.newPage({
    extraHTTPHeaders: { "x-dev-user": owner },
    viewport: { width: 360, height: 780 },
  });
  await tab.goto(new URL("/?captureId=" + batch.captureId, url).href);
  for (const [index, id] of batch.evidenceIds.entries())
    await expect(tab.getByAltText("Label view " + (index + 1))).toHaveAttribute(
      "src",
      new RegExp(id, "u"),
    );
  await expect(tab.getByLabel("Quantity")).toHaveValue("1");
  await tab.getByLabel("Quantity").fill("6");
  await tab
    .getByRole("combobox", { name: "Location", exact: true })
    .selectOption({ label: "Garage" });
  await tab
    .getByRole("combobox", { name: "Identity", exact: true })
    .selectOption({ label: "Producer Reserve · 2020" });
  await tab.getByRole("button", { name: "Add 6 bottles", exact: true }).click();
  await expect(tab.locator(".status")).toHaveText("Added 6 · Garage");

  const after = await call("cellar.read", { review: { captureId: batch.captureId } });
  const {
    result: { bottles },
  } = z
    .object({
      result: z.object({
        reading: z.null(),
        bottles: z.array(z.object({ id: z.uuid(), beverageId: z.literal(beverageId) })).length(6),
      }),
    })
    .parse(after.structuredContent);
  assert.deepEqual(
    rows(
      "select id from cellar_bottles where location_id='" +
        garage +
        "' and beverage_id='" +
        beverageId +
        "' order by id",
    ),
    bottles
      .map((b) => b.id)
      .toSorted()
      .map((id) => ({ id })),
  );
  assert.deepEqual(rows("select count(*) n from cellar_operations where capture_id is not null"), [
    { n: 2 },
  ]);
  assert.deepEqual(rows("select id from cellar_evidence where source='reading'"), [
    { id: readingId },
  ]);
  process.stdout.write(
    "Verified native import, two exact ordered originals, no inference, browser addition of six in Garage and MCP recovery.\n",
  );

  // A separate authorised Find sends the fresh native selection straight to recognition.
  const find = await call("cellar.import_photos", { requestId: lookupId(), photos });
  assert.ok(find.isError !== true, JSON.stringify(find.content));
  const fresh = uploadReceipt.parse(find.structuredContent);
  assert.ok(fresh.selection && fresh.selection.readingId === null);
  const ready = await call("cellar.recognise", {
    captureId: fresh.captureId,
    requestId: crypto.randomUUID(),
    version: fresh.selection.version,
    evidenceIds: fresh.selection.ids,
    predecessor: null,
  });
  assert.ok(ready.isError !== true, JSON.stringify(ready.content));
  const { readingId: findReading } = z
    .object({ readingId: z.uuid() })
    .parse(ready.structuredContent);
  assert.partialDeepStrictEqual(ready.structuredContent, {
    captureId: fresh.captureId,
    result: {
      temporary: true,
      reading: { id: findReading, status: "ready", inputs: fresh.evidenceIds },
    },
  });
  assert.deepEqual(
    rows(
      "select id, json_extract(details_json,'$.model') model from cellar_evidence where source='reading' and capture_id='" +
        fresh.captureId +
        "'",
    ),
    [{ id: findReading, model: "local-fixture" }],
  );
  process.stdout.write(
    "Verified temporary Find with one import, one simulated recognition and no intervening review.\n",
  );

  // Both clients act on the same retake and revision. Deliver Add first,
  // then lose its reply. Identify must learn the winner before browser recovery.
  await tab.goto(new URL("/", url).href);
  await tab.getByRole("button", { name: "Add bottles", exact: true }).click();
  const attempts = () => rows("select inputs from trial_read order by rowid");
  const before = attempts();
  const scan = await recoverUpload(tab);
  const reviewScan = await call("cellar.read", { review: { captureId: scan.captureId } });
  const {
    revision: inspected,
    result: { version },
  } = z
    .object({
      revision: z.uuid(),
      result: z.object({ version: z.uuid(), temporary: z.literal(true) }),
    })
    .parse(reviewScan.structuredContent);
  const retake = await call("cellar.import_photos", {
    requestId: lookupId(),
    photos: photos.slice(0, 1),
    target: {
      captureId: scan.captureId,
      action: "replace",
      version,
      replaceId: scan.evidenceIds[1],
    },
  });
  const { selection: changed } = uploadReceipt.parse(retake.structuredContent);
  assert.ok(changed);
  assert.equal(changed.ids[0], scan.evidenceIds[0]);
  assert.ok(changed.ids[0] !== undefined);
  const newBack = changed.ids[1];
  assert.ok(newBack !== undefined && newBack !== scan.evidenceIds[1]);
  await tab.reload();
  await expect(tab.getByAltText("Label view 1")).toHaveAttribute(
    "src",
    new RegExp(changed.ids[0], "u"),
  );
  await expect(tab.getByAltText("Label view 2")).toHaveAttribute("src", new RegExp(newBack, "u"));
  const identifyRequest = {
    requestId: crypto.randomUUID(),
    expectedRevision: inspected,
    captureId: scan.captureId,
    actions: [
      {
        kind: "update",
        type: "bottle",
        ids: stock.slice(2, 3),
        selectionVersion: changed.version,
        fields: { expectedBeverageId: null, beverageId },
      },
    ],
  };
  await tab.getByLabel("Quantity").fill("6");
  await tab
    .getByRole("combobox", { name: "Identity" })
    .selectOption({ label: "Producer Reserve · 2020" });
  let savedReply: unknown;
  let competing: Awaited<ReturnType<typeof call>> | undefined;
  await tab.route(
    "**/api/cellar",
    async (route) => {
      const reply = await route.fetch();
      savedReply = await reply.json();
      competing = await call("cellar.write", identifyRequest);
      await route.abort();
    },
    { times: 1 },
  );
  await tab.getByRole("button", { name: "Add 6 bottles", exact: true }).click();
  await expect(tab.getByRole("button", { name: "Recover save" })).toBeEnabled();
  const {
    revision: won,
    results: [{ created }],
  } = z
    .object({
      revision: z.uuid(),
      results: z.tuple([z.object({ created: z.array(z.uuid()).length(6) })]),
    })
    .parse(savedReply);
  assert.ok(competing);
  assert.equal(competing.isError, true);
  assert.deepEqual(JSON.parse(z.object({ text: z.string() }).parse(competing.content[0]).text), {
    error: "captureClaimed",
    winner: { operationId: won, createdCount: 6, bottleIds: created },
  });
  const scanEvidence =
    "select source from cellar_evidence where capture_id='" + scan.captureId + "'";
  assert.equal(rows(scanEvidence + " and source='reading'").length, 1);
  await expire();
  assert.deepEqual(rows(scanEvidence), []);
  await tab.reload();
  await expect(tab.getByRole("button", { name: "Recover save" })).toBeEnabled();
  await tab.route("**/api/cellar?workspace=1", async (route) => route.abort(), { times: 1 });
  const replay = tab.waitForResponse("**/api/cellar");
  await tab.getByRole("button", { name: "Recover save" }).click();
  assert.deepEqual(await (await replay).json(), savedReply);
  await expect(tab.getByRole("status")).toHaveText(/Added 6 .*Stock unavailable/u);
  await expect(tab.getByRole("button", { name: "Recover save" })).toHaveCount(0);
  assert.deepEqual(attempts(), [...before, { inputs: 2 }]);
  assert.deepEqual(
    rows("select id from cellar_operations where capture_id='" + scan.captureId + "'"),
    [{ id: won }],
  );
  assert.deepEqual(
    rows("select id from cellar_bottles where beverage_id='" + beverageId + "' order by id"),
    [...stock.slice(0, 2), ...bottles.map((b) => b.id), ...created]
      .toSorted()
      .map((id) => ({ id })),
  );
  assert.deepEqual(rows("select beverage_id from cellar_bottles where id='" + stock[2] + "'"), [
    { beverage_id: null },
  ]);
  await tab.getByRole("button", { name: "Refresh cellar" }).click();
  await tab.getByRole("button", { name: "Stock", exact: true }).click();
  const destination = tab.getByRole("combobox", { name: "Add more" });
  await expect(destination).toBeVisible();
  assert.ok(await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await destination.selectOption({ label: "Garage" });
  await expect(
    tab.getByRole("combobox", { name: "Location", exact: true }).locator("option:checked"),
  ).toHaveText("Garage");
  await tab.close();
  process.stdout.write(
    "Verified one scan across lost upload, MCP retake, racing Identify, lost Add, expiry, replay and unavailable Stock.\n",
  );
}
