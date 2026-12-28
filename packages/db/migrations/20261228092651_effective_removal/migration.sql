ALTER TABLE `cellar_bottles` ADD `removal_json` text;
--> statement-breakpoint
-- Old effects carry removal on the transition itself. Later edits can repeat
-- the entire bottle without a removal. Rank transitions before validating the
-- facts so a restore or an unknown later departure supersedes an older one.
WITH changes AS (
  SELECT o.site_id, o.revision, e.value ->> '$.id' AS id,
         json_type(e.value, '$.before') = 'null' AS registration,
         e.value ->> '$.before.status' AS prior_status,
         e.value ->> '$.after.status' AS status,
         e.value ->> '$.removal.outcome' AS outcome,
         e.value ->> '$.removal.occurredOn' AS occurred_on,
         json_type(e.value, '$.removal.occurredOn') AS date_type,
         json_type(e.value, '$.removal') AS removal_type
  FROM cellar_operations AS o, json_each(o.effects_json) AS e
  WHERE e.type = 'object' AND e.value ->> '$.type' = 'bottle'
), transitions AS (
  SELECT *, row_number() OVER history AS ordinal,
         lead(revision) OVER history AS previous_revision,
         lead(status) OVER history AS previous_status
  FROM changes
  WHERE registration OR prior_status IS NOT status OR removal_type IS NOT NULL
  WINDOW history AS (PARTITION BY site_id, id ORDER BY revision DESC)
)
UPDATE cellar_bottles AS b
SET removal_json = CASE WHEN t.date_type IS NULL THEN json_object('outcome', t.outcome)
                        ELSE json_object('outcome', t.outcome, 'occurredOn', t.occurred_on) END
FROM transitions AS t
WHERE b.site_id = t.site_id AND b.id = t.id AND b.status = t.status AND t.ordinal = 1
  AND (t.registration OR t.prior_status = 'inStock')
  AND (t.previous_revision IS NULL OR
       (t.previous_revision < t.revision AND t.previous_status = t.prior_status))
  AND ((b.status = 'consumed' AND t.outcome = 'consumed') OR
       (b.status = 'removed' AND t.outcome IN ('gift', 'sale', 'loss', 'breakage')))
  AND (t.date_type IS NULL OR
       (t.date_type = 'text' AND t.occurred_on = date(t.occurred_on, '+0 days')
        AND t.occurred_on >= coalesce(b.details_json ->> '$.arrivedOn', '')));
