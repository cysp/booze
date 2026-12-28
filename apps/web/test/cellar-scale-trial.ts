import assert from "node:assert/strict";
import { createD1Client } from "@chikachow/booze-db";
import { asD1 } from "../worker/d1-support.ts";
import { cellarReader } from "../worker/cellar-reader.ts";
import { programInput } from "../worker/cellar-sandbox.ts";
import { gunzipSync } from "node:zlib";
import { exportOwner } from "../scripts/cellar-transfer/export.ts";
import { readExport } from "../scripts/cellar-transfer/format.ts";
import { multipartBucket } from "../worker/multipart-support.ts";
import { mcpCall } from "./mcp.ts";

// Independent oracle below comes from the source sequence, never the projection.
export async function seedScale(
  db: Parameters<typeof asD1>[0],
  subject: string,
  directory: string,
): Promise<void> {
  db.exec(`with recursive seq(n) as (select 1 union all select n+1 from seq where n<400)
    insert into cellar_beverages(site_id,id,name)
    select 'home',lower(hex(randomblob(16))),'Red '||n from seq;
    with recursive seq(n) as (select 1 union all select n+1 from seq where n<2400)
    insert into cellar_bottles(site_id,id,beverage_id,volume_ml,details_json,reserved_for)
    select 'home',printf('5db1803b-8d56-4c71-9eb5-%012d',n),w.id,case when n%3!=0 then 375 end,
      json_object('lot',hex(randomblob(8))),case when n%10=0 then 'PRIVATE' end
    from seq join cellar_beverages w on w.site_id='home' and w.name='Red '||(((n-1)/6)+1);
    with stock as (select *, (row_number() over(order by id)-1) n from cellar_bottles where site_id='home')
    insert into cellar_operations(site_id,id,user_id,client,request_fingerprint,input_fingerprint,base_revision,revision,effects_json)
    select 'home','batch-'||(n/32),'person','import','batch-'||(n/32),'import',n/32,n/32+1,
      json_group_array(json_object('type','bottle','id',id,'index',n%32,'before',null,'after',
        json_object('beverageId',beverage_id,'status',status,'volumeMl',volume_ml,'reservedFor',reserved_for,
          'details',json(details_json),'locationId',location_id,'position',position,'bottleNumber',bottle_number)) order by id)
    from stock group by n/32`);
  const scope = { siteId: "home", subject, userId: "person" };
  const read = cellarReader(createD1Client(asD1(db)), scope);
  const { data } = await read(["bottles", "beverages", "operations"]);
  const lots = db
    .prepare(
      "select id, json_extract(details_json,'$.lot') lot from cellar_bottles where site_id='home' order by id",
    )
    .all();
  assert.deepEqual(
    data.bottles?.map((b) => [b.id, b.details?.lot]),
    lots.map((row) => [row["id"], row["lot"]]),
  );
  const { body } = await programInput(data);
  assert.equal(gunzipSync(body).toString(), JSON.stringify(data));
  assert.equal(
    (await read(["bottles"], "5db1803b-8d56-4c71-9eb5-000000002400")).data.bottles?.length,
    1,
  );
  await exportOwner(db, scope, multipartBucket().bucket, directory);
  const { bottles, beverages, operations } = readExport(directory).data;
  assert.deepEqual(data, { bottles, beverages, operations });
  process.stdout.write(
    JSON.stringify({
      jsonBytes: new TextEncoder().encode(JSON.stringify(data)).length,
      wireBytes: body.length,
    }) + "\n",
  );
}
const auditScale = `({currentStock:bottles,beverages,operations})=>{
 const entries = new Map(operations.flatMap(op=>op.changes.map(c=>[c.id,c.after])));
 const releases = new Map(beverages.map(v=>[v.id,v]));
 return {
   unique: new Set(bottles.map(b=>b.id)).size,
   matched:bottles.every((b,i)=>b.id==='5db1803b-8d56-4c71-9eb5-'+String(i+1).padStart(12,'0')
     && !("bottleIds" in releases.get(b.beverageId))
     && releases.get(b.beverageId).name==='Red '+(1+Math.floor(i/6))
     && entries.get(b.id).beverageId===b.beverageId && entries.get(b.id).details.lot===b.details.lot
     && b.status==='inStock'
     && b.volumeMl===((i+1)%3===0?null:375) && b.reserved===((i+1)%10===0)
     && entries.get(b.id).volumeMl===b.volumeMl && entries.get(b.id).reserved===b.reserved),
   knownMl:bottles.reduce((sum,b)=>sum+(b.volumeMl??0),0),
   unknown:bottles.filter(b=>b.volumeMl===null).length,
   protected:bottles.filter(b=>b.reserved).length,
   private:JSON.stringify({operations,bottles,beverages}).includes("PRIVATE")
 };
}`;
export async function exerciseScale(
  port: number,
  owner: string,
  db: Pick<D1Database, "prepare" | "batch">,
): Promise<void> {
  const url = new URL("http://127.0.0.1:" + port + "/mcp");
  const reply = await mcpCall(url, owner, "cellar.read", {
    datasets: ["currentStock", "beverages", "operations"],
    code: auditScale,
  });
  assert.ok(reply.structuredContent !== undefined, JSON.stringify(reply.content));
  assert.partialDeepStrictEqual(reply.structuredContent, {
    revision: "batch-74",

    result: {
      unique: 2400,
      matched: true,
      knownMl: 600000,
      unknown: 800,
      protected: 240,
      private: false,
    },
  });
  const id = "5db1803b-8d56-4c71-9eb5-000000002400";
  const response = await fetch(new URL("/api/cellar?bottleId=" + id, url), {
    headers: { "x-dev-user": owner },
  });
  assert.equal(response.status, 200);
  assert.partialDeepStrictEqual(await response.json(), {
    revision: "batch-74",
    entries: [{ change: { id, after: { reserved: true, volumeMl: null } } }],
  });
  process.stdout.write(
    "Verified 2400 stock IDs, volumes, reservations, 400 releases, lots, history and browser timeline.\n",
  );

  // Age the same isolated fixture only after checking its original export and history.
  await db.batch([
    db.prepare(
      "update cellar_bottles set status='consumed',reserved_for=null where id > '5db1803b-8d56-4c71-9eb5-000000000005'",
    ),
    db.prepare(`with recursive seq(n) as (select 1 union all select n+1 from seq where n<1697)
      insert into cellar_bottles(site_id,id,status) select 'home','past-'||n,'removed' from seq`),
  ]);
  const expected = await db
    .prepare("select id from cellar_bottles where site_id='home' and status='inStock' order by id")
    .all<{ id: string }>();
  assert.equal(expected.results.length, 5);
  assert.equal(
    await db
      .prepare("select count(*) from cellar_bottles where status in ('consumed','removed')")
      .first("count(*)"),
    4092,
  );
  const stock = await mcpCall(url, owner, "cellar.read", {
    datasets: ["currentStock"],
    code: "({currentStock}) => currentStock.map(b => b.id)",
  });
  assert.partialDeepStrictEqual(
    stock.structuredContent,
    { result: expected.results.map((row) => row.id) },
    JSON.stringify(stock.content),
  );
}
