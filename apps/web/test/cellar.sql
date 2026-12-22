INSERT INTO users (id,clerk_user_id) VALUES ('person','dev:Alice'), ('foreign','dev:alice');
INSERT INTO sites (id,name) VALUES ('personal','Home'),('other','Home');
INSERT INTO site_memberships (site_id,user_id,role) VALUES ('personal','person','owner'),('other','foreign','owner');
INSERT INTO cellar_locations (site_id,id,name) VALUES
 ('personal','garage','Garage'),('personal',' garage/棚 ','Garage rack A'),('personal','empty','Empty rack'),
 ('other','garage','PRIVATE room'),('other','else','PRIVATE place');
INSERT INTO cellar_beverages (site_id,id,name) VALUES ('personal','wine','Test red');
INSERT INTO cellar_bottles (site_id,id,location_id,beverage_id,reserved_for,volume_ml,position,bottle_number) VALUES
 ('personal','one','garage','wine','PRIVATE dinner',750,NULL,NULL),
 ('personal','two',' garage/棚 ',NULL,NULL,NULL,NULL,NULL),
 ('personal','three',NULL,NULL,NULL,NULL,NULL,NULL),
 ('personal','four',NULL,NULL,NULL,NULL,'rear',NULL),
 ('personal','five',NULL,NULL,NULL,NULL,NULL,'17'),
 ('other','one','garage',NULL,'PRIVATE other',NULL,NULL,NULL),
 ('other','foreign',NULL,NULL,NULL,NULL,NULL,NULL);
INSERT INTO cellar_annotations (site_id,id,author,kind,body_json,withdrawn_at) VALUES
 ('personal','old','Alice','note','{"text":"PRIVATE withdrawn"}',CURRENT_TIMESTAMP),
 ('personal','opening','Alice','observation','{"opened":true}',NULL),
 ('personal','window','Alice','assessment','{"drinkingWindow":{"fromYear":null,"toYear":2026},"text":"PRIVATE tasting"}',NULL),
 ('other','other-note','Bob','note','{"text":"PRIVATE foreign"}',NULL);
INSERT INTO cellar_annotation_targets (site_id,annotation_id,ordinal,bottle_id,beverage_id) VALUES
 ('personal','old',0,'two',NULL),('personal','opening',0,'three',NULL),('personal','window',0,NULL,'wine'),
 ('other','other-note',0,'one',NULL);
INSERT INTO cellar_operations (site_id,id,user_id,client,request_fingerprint,input_fingerprint,base_revision,revision,effects_json) VALUES
 ('personal','change','person','http','PRIVATE retry','PRIVATE input',0,1,
  '[{"type":"bottle","id":"one","before":{"reservedFor":null},"after":{"reservedFor":"PRIVATE dinner"}}]'),
 ('personal','no-op','person','mcp','PRIVATE empty','PRIVATE input',1,NULL,NULL),
 ('other','foreign','foreign','mcp','PRIVATE retry','PRIVATE input',0,1,
  '[{"type":"bottle","id":"foreign","before":null,"after":{}}]');
