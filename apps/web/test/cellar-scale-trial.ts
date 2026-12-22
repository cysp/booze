import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { createD1Client } from "@chikachow/booze-db";
import { asD1 } from "../worker/d1-support.ts";
import { cellarReader } from "../worker/cellar-reader.ts";
import { programInput } from "../worker/cellar-sandbox.ts";
import { convert } from "../scripts/cellar-transfer/convert.ts";
import { multipartBucket } from "../worker/multipart-support.ts";
import { mcpCalls } from "./mcp.ts";

// Independent oracle below comes from the source sequence, never the projection.
export async function seedScale(db: DatabaseSync, subject: string): Promise<void> {
  db.exec(`with recursive seq(n) as (select 1 union all select n+1 from seq where n<400)
    insert into wine_vintages(id,site_id,base_name,display_name,vintage_status,vintage_year,vintage_label)
    select lower(hex(randomblob(16))),'home','Red','Red '||n,'year',2022,'2022' from seq;
    with recursive seq(n) as (select 1 union all select n+1 from seq where n<2400)
    insert into bottles(site_id,id,wine_vintage_id,status,volume_ml,lot_code,reserved_for)
    select 'home', printf('5db1803b-8d56-4c71-9eb5-%012d',n),w.id,'in_stock',case when n%3=0 then 750 else 375 end,hex(randomblob(8)),
      case when n%10=0 then 'PRIVATE' end from seq join wine_vintages w on w.display_name='Red '||(((n-1)/6)+1)`);
  await convert(
    db,
    { siteId: "home", subject },
    multipartBucket().bucket,
    multipartBucket().bucket,
  );
  const { data } = await cellarReader(createD1Client(asD1(db)), {
    siteId: "home",
    subject,
    userId: "person",
  })(["bottles", "beverages", "history"]);
  const { body } = await programInput(data);
  process.stdout.write(
    JSON.stringify({
      jsonBytes: new TextEncoder().encode(JSON.stringify(data)).length,
      wireBytes: body.length,
    }) + "\n",
  );
}
const auditScale = `({bottles,beverages,history})=>{
 const entries = new Map(history.flatMap(op=>op.changes.map(c=>[c.id,c.after])));
 const releases = new Map(beverages.map(v=>[v.id,v]));
 return {
   unique: new Set(bottles.map(b=>b.id)).size,
   matched:bottles.every((b,i)=>b.id==='5db1803b-8d56-4c71-9eb5-'+String(i+1).padStart(12,'0')
     && releases.get(b.beverageId).bottleIds.includes(b.id)
     && releases.get(b.beverageId).name==='Red '+(1+Math.floor(i/6))
     && entries.get(b.id).beverageId===b.beverageId && entries.get(b.id).details.lot===b.details.lot
     && b.status==='inStock'
     && b.volumeMl===((i+1)%3===0?null:375) && b.reserved===((i+1)%10===0)
     && entries.get(b.id).volumeMl===b.volumeMl && entries.get(b.id).reserved===b.reserved),
   knownMl:bottles.reduce((sum,b)=>sum+(b.volumeMl??0),0),
   unknown:bottles.filter(b=>b.volumeMl===null).length,
   protected:bottles.filter(b=>b.reserved).length,
   private:JSON.stringify({history,bottles,beverages}).includes("PRIVATE")
 };
}`;
export async function exerciseScale(port: number, owner: string): Promise<void> {
  const url = new URL("http://127.0.0.1:" + port + "/mcp");
  const [reply] = await mcpCalls(url, owner, [
    {
      tool: "cellar.read",
      arguments: { datasets: ["bottles", "beverages", "history"], code: auditScale },
    },
  ]);
  assert.ok(reply?.structuredContent !== undefined, JSON.stringify(reply?.content));
  assert.partialDeepStrictEqual(reply.structuredContent, {
    revision: "r75",
    coverage: { bottles: 2400, beverages: 400, history: 75 },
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
    revision: "r75",
    entries: [{ change: { id, after: { reserved: true, volumeMl: null } } }],
  });
  process.stdout.write(
    "Verified 2400 stock IDs, volumes, reservations, 400 releases, lots, history and browser timeline.\n",
  );
}
