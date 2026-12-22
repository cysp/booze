import type { DatabaseSync } from "node:sqlite";
import {
  annotationBody,
  beverageDetails,
  bottleDetails,
  purchase,
} from "../../shared/cellar-facts.ts";
import { z } from "zod";

// Reuse the writer's schemas, including canonical field order. The guarded
// writer compares stored JSON with its projected before-image on the next edit.
function canonical(db: DatabaseSync, table: string, column: string, schema: z.ZodType) {
  const update = db.prepare("update " + table + " set " + column + "=? where id=?");
  for (const row of db
    .prepare("select id," + column + " value from " + table + " where " + column + " is not null")
    .all()) {
    const value = schema.parse(JSON.parse(String(row["value"])));
    update.run(JSON.stringify(value), z.string().parse(row["id"]));
  }
}

export function catalogue(db: DatabaseSync): void {
  db.exec(`
 insert into cellar_locations(site_id,id,name) select site_id,id,name from storage_locations;
 insert into cellar_beverages(site_id,id,name,details_json)
 select v.site_id,v.id,v.display_name,nullif(json_patch('{}',json_object(
 'brand',v.brand_name,'designation',v.designation,'percentageOfAlcoholByVolume',v.alcohol_percent,
 'vintage',case v.vintage_status when 'year' then v.vintage_year when 'non_vintage' then 'NV' end,
 'source',v.source_url,'origin',nullif(concat_ws(', ',v.appellation,v.region,v.country),''),
 'parties',case when w.id is not null then json_array(json_object('role','winery','name',w.name)) end,
 'composition',json(nullif((select json_group_array(json_patch('{}',json_object('variety',g.name,'percentage',c.percentage)) order by g.id)
 from wine_constituents c join grape_varieties g on g.id=c.grape_variety_id where c.wine_vintage_id=v.id),'[]')),
 'classifications',json(nullif((select json_group_array(json_object('vocabulary',key,'term',value))
 from json_each(json_object('wine_type',v.wine_type,'wine_color',v.wine_color,'classification',v.classification)) where value is not null),'[]'))
 )),'{}') from wine_vintages v left join wineries w on w.id=v.winery_id;
 insert into cellar_bottles(site_id,id,beverage_id,location_id,position,bottle_number,volume_ml,reserved_for,status,details_json,purchase_json)
 select b.site_id,b.id,b.wine_vintage_id,l.storage_location_id,l.position_hint,b.bottle_number,nullif(b.volume_ml,750),case when b.status='in_stock' then b.reserved_for end,
 case when status='in_stock' then 'inStock' when status='consumed' then 'consumed' when status='voided' then 'void'
 when status in ('given_away','sold','broken','missing','removed') then 'removed' end,
 nullif(json_patch('{}',json_object('lot',lot_code,'identifiers',case when barcode is not null then
 json_array(json_object('scheme','barcode','scope','tradeItem','value',barcode)) end)),'{}'),
 nullif(json_patch('{}',json_object('seller',supplier,'unitPrice',case when purchase_price>=0 and purchase_currency glob '[A-Z][A-Z][A-Z]'
 then json_object('currency',purchase_currency,'value',cast(purchase_price as text)) end)),'{}')
 from bottles b left join bottle_locations l on b.id=l.bottle_id and b.status='in_stock';`);
  canonical(db, "cellar_beverages", "details_json", beverageDetails);
  canonical(db, "cellar_bottles", "details_json", bottleDetails);
  canonical(db, "cellar_bottles", "purchase_json", purchase);
}

export function annotations(db: DatabaseSync): void {
  const add = db.prepare(
    "insert into cellar_annotations(site_id,id,kind,author,body_json,recorded_at) values(?,?,?,?,?,?)",
  );
  const link = db.prepare(
    "insert into cellar_annotation_targets(site_id,annotation_id,ordinal,bottle_id,beverage_id,location_id) values(?,?,0,?,?,?)",
  );
  const notes = ["bottles", "wine_vintages", "storage_locations"].map(
    (table) =>
      "select site_id,'" +
      table +
      ":'||id id,id subject,created_at,'legacy' author,'note' kind,json_object('text',notes) body from " +
      table +
      " where trim(notes)!=''",
  );
  for (const row of db
    .prepare(
      notes.join(" union all ") +
        `
 union all select v.site_id,'window:'||v.id,v.id,v.created_at,'legacy','assessment',
 json_patch('{}',json_object('text',v.drinking_advice,'drinkingWindow',case when drink_from_year is not null or drink_to_year is not null then
 json_object('fromYear',drink_from_year,'toYear',drink_to_year) end)) from wine_vintages v
 where drink_from_year is not null or drink_to_year is not null or drinking_advice is not null
 union all select r.site_id,'review:'||r.id,r.wine_vintage_id,r.created_at,coalesce(r.created_by_user_id,'legacy'),'assessment',
 json_patch('{}',json_object('rating',json_object('value',r.rating_text,'scale',r.rating_scale),'reviewer',s.name,
 'source',coalesce(r.source_url,s.url,r.provenance),'text',r.notes,'assessedOn',case when date(r.reviewed_at,'+0 days')=r.reviewed_at then r.reviewed_at end))
 from critic_reviews r join review_sources s on s.id=r.review_source_id
 union all select site_id,'award:'||id,wine_vintage_id,created_at,coalesce(created_by_user_id,'legacy'),'assessment',
 json_patch('{}',json_object('award',json_object('competition',award_name,'distinction',award_level,'year',award_year),
 'source',coalesce(source_url,provenance),'text',notes)) from wine_awards`,
    )
    .all()) {
    const {
      site_id: site,
      id,
      kind,
      author,
      body,
      created_at: date,
      subject,
    } = z
      .object({
        site_id: z.string(),
        id: z.string(),
        kind: z.enum(["note", "assessment"]),
        author: z.string(),
        body: z.string(),
        created_at: z.string(),
        subject: z.string(),
      })
      .parse(row);
    const parsed = annotationBody[kind === "note" ? "note" : "assessment"].parse(JSON.parse(body));
    add.run(site, id, kind, author, JSON.stringify(parsed), date);
    const bottle = id.startsWith("bottles:");
    const place = id.startsWith("storage_locations:");
    link.run(
      site,
      id,
      bottle ? subject : null,
      bottle || place ? null : subject,
      place ? subject : null,
    );
  }
}
