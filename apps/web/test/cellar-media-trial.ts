import assert from "node:assert/strict";
import { expect, type Page } from "@playwright/test";
import { z } from "zod";
import { mcpCalls } from "./mcp.ts";

const inspect = `({evidence,readings})=>({
 evidence:evidence.map(({id,captureId,recordedAt,bottleIds})=>({id,captureId,recordedAt,bottleIds})),
 readings:readings.filter(r=>r.current).map(({id,captureId,current,ready,model,evidenceIds})=>
   ({id,captureId,current,ready,model,evidenceIds}))
})`;
const identify = `({evidence,readings})=>{
 const candidates=readings.filter(r=>r.ready&&r.current);
 if(candidates.length!==1) throw Error();
 const [reading]=candidates;
 const stock=evidence.find(e=>e.captureId===reading.captureId).bottleIds;
 return [{kind:"create",type:"beverage",fields:{name:"Producer Reserve",details:{vintage:2020}}},
 ...stock.slice(0,2).map(id=>({kind:"update",type:"bottle",id,fields:{beverageId:{created:0},readingId:reading.id}}))];
}`;
const duplicate = `()=>[{kind:"create",type:"bottle",fields:{}}]`;
// A fresh client knows only that it wants the last change and its submission.
const recover = `({operations,evidence,bottles})=>{
 const {id,revision,affected}=operations.at(-1);
 const target=affected.find(a=>a.type==="bottle").id;
 const photo=evidence.find(p=>p.bottleIds.includes(target));
 const stock=new Map(bottles.map(b=>[b.id,b]));
 return {operation:{id,revision,affected},captureId:photo.captureId,bottles:photo.bottleIds.map(id=>{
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
): Promise<void> {
  const call = async (tool: string, args: object) => {
    const [r] = await mcpCalls(url, owner, [{ tool, arguments: args }]);
    assert.ok(r);
    return r;
  };
  const labels: { name: string; mimeType: string; buffer: Buffer }[] = [];
  for (const label of ["Producer Reserve 2020", "Estate Red · Back lot 17"]) {
    await page.setContent(`<h1>${label}</h1>`);
    labels.push({
      name: "label.png",
      mimeType: "image/png",
      buffer: await page.locator("h1").screenshot(),
    });
  }
  await page.goto(new URL("/", url).href);
  await page.getByRole("button", { name: "Add bottles", exact: true }).click();
  await page.getByLabel("Choose photos").setInputFiles(labels);
  await expect(page.getByText(/Year obscured/u)).toBeVisible();
  await page.getByLabel("Quantity").fill("6");
  await page.getByRole("button", { name: "Add 6 bottles", exact: true }).click();
  await expect(page.locator(".status")).toHaveText("Added 6 bottles.");
  await page.getByText("Recorded bottle IDs").click();
  const stock = await page.locator("main > details div").allTextContents();
  assert.equal(stock.length, 6);
  await page.close();

  // No browser IDs enter the first read. The owner has one submission in this fixture.
  const snapshot = await call("cellar.read", { datasets, code: inspect });
  assert.doesNotMatch(
    JSON.stringify(snapshot),
    /data:image|sites\/|uploadId|requestFingerprint|ownerId/u,
  );
  const { revision, result } = z
    .object({
      revision: z.literal("r11"),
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
    expectedRevision: "r10",
    datasets: [],
    code: duplicate,
  });
  assert.equal(loser.isError, true);
  const error = z.object({ text: z.string() }).parse(loser.content[0]);
  assert.deepEqual(
    z
      .object({
        error: z.literal("captureClaimed"),
        winner: z.object({ bottleIds: z.array(z.uuid()) }),
      })
      .parse(JSON.parse(error.text)).winner.bottleIds,
    stock,
  );
  const preview = {
    requestId: crypto.randomUUID(),
    expectedRevision: revision,
    datasets,
    code: identify,
  };
  const review = await call("cellar.read", { preview });
  const {
    result: { effectsKey, effects },
  } = z
    .object({
      result: z.object({
        effectsKey: z.string(),
        effects: z.array(z.unknown()).length(3),
      }),
    })
    .parse(review.structuredContent);
  assert.partialDeepStrictEqual(effects, [
    {
      type: "beverage",
      id: { created: 0 },
      after: { name: "Producer Reserve", details: { vintage: 2020 } },
    },
    ...stock.slice(0, 2).map((id) => ({
      type: "bottle",
      id,
      readingId,
      before: { beverageId: null },
      after: { beverageId: { created: 0 } },
    })),
  ]);
  const write = { ...preview, expectedEffects: effectsKey };
  const mismatch = await call("cellar.write", { ...write, expectedEffects: "0".repeat(64) });
  assert.equal(mismatch.isError, true);
  assert.deepEqual(mismatch.content, [{ type: "text", text: '{"error":"reviewChanged"}' }]);
  const committed = () => rows("select id from cellar_operations where revision>=12");
  assert.deepEqual(committed(), []);

  // Withhold the reply from recovery. A retry could repair a missing write.
  const original = await call("cellar.write", write);
  const [{ id: operationId }] = z.tuple([z.object({ id: z.uuid() })]).parse(committed());
  const [{ id: beverageId }] = z
    .tuple([z.object({ id: z.uuid() })])
    .parse(rows("select id from cellar_beverages where name='Producer Reserve'"));
  const resumed = await call("cellar.read", {
    datasets: ["operations", "evidence", "bottles"],
    code: recover,
  });
  const recovered = z
    .object({ revision: z.literal("r12"), result: z.unknown() })
    .parse(resumed.structuredContent);
  assert.deepEqual(recovered.result, {
    captureId,
    operation: {
      id: operationId,
      revision: "r12",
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
    operationId,
    revision: "r12",
    changed: 3,
    created: [{ index: 0, type: "beverage", id: beverageId }],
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
    "Verified ordered photos, one reading, rejected review mismatch and fresh recovery of all six bottle IDs before retry.\n",
  );
}
