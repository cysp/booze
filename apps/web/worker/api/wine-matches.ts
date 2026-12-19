import { wineVintages, type BoozeDatabase } from "@chikachow/booze-db";
import { and, asc, desc, eq, or, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { hasWineIdentity, vintageLabel, wineVintageStatus } from "../../shared/wine-identity.ts";
import {
  wineMatchFields,
  wineMatchLimit,
  type WineMatch,
  type WineMatchesQuery,
} from "../../shared/wine-matches.ts";
import { authorisedWineQuery, readGrapeVarieties, wineColumns } from "./catalogue-projections.ts";

// SQLite equality gives 1 for evidence, 0 for conflict and NULL for a missing
// fact. As in catalogue search, lower() folds ASCII and keeps other text literal.
type Comparison = SQL<number | null>;

function compareText(stored: SQLWrapper, draft: string | null | undefined): Comparison {
  if (draft === undefined || draft === null || draft === "") return sql`null`;
  return sql`nullif(lower(trim(${stored})), '') = lower(${draft})`;
}

function grapeSet(grapes: SQLWrapper | string): SQL {
  return sql`(select nullif(json_group_array(distinct lower(trim(value)) order by lower(trim(value))), '[]')
    from json_each(${grapes}))`;
}

function compareGrapes(stored: SQLWrapper, draft: readonly string[] | undefined): Comparison {
  if (draft === undefined || draft.length === 0) return sql`null`;
  return sql`${grapeSet(stored)} = ${grapeSet(JSON.stringify(draft))}`;
}

export async function findWineMatches({
  database,
  userId,
  input: { siteId, wine },
}: {
  readonly database: BoozeDatabase;
  readonly userId: string;
  readonly input: WineMatchesQuery;
}): Promise<readonly WineMatch[]> {
  if (!hasWineIdentity(wine)) return [];

  const candidates = authorisedWineQuery({
    database,
    userId,
    where: eq(wineVintages.siteId, siteId),
    columns: {
      wineVintageId: wineVintages.id,
      siteId: wineColumns.siteId,
      displayName: wineColumns.displayName,
      wineryName: wineColumns.wineryName,
      brandName: wineColumns.brandName,
      designation: wineColumns.designation,
      appellation: wineColumns.appellation,
      grapeVarieties: wineColumns.grapeVarieties,
      region: wineColumns.region,
      vintageYear: wineColumns.vintageYear,
      vintageLabel: wineColumns.vintageLabel,
      vintageStatus: wineColumns.vintageStatus,
    },
  }).as("candidates");
  const stored = candidates.resource;
  const vintage: Comparison =
    wineVintageStatus(wine) === "unknown"
      ? sql`null`
      : sql`nullif(${stored.vintageLabel}, 'Unknown') = ${vintageLabel(wine)}`;
  const evidence = database
    .select({
      wine: stored,
      fields: {
        wineryName: compareText(stored.wineryName, wine.wineryName).as("same_winery"),
        brandName: compareText(stored.brandName, wine.brandName).as("same_brand"),
        designation: compareText(stored.designation, wine.designation).as("same_designation"),
        grapeVarieties: compareGrapes(stored.grapeVarieties, wine.grapeVarieties).as("same_grapes"),
        appellation: compareText(stored.appellation, wine.appellation).as("same_appellation"),
        vintage: vintage.as("same_vintage"),
      },
    })
    .from(candidates)
    .as("evidence");
  // Require positive evidence for both parts of a wine identity and reject
  // explicit disagreements. Rank across the whole readable site before LIMIT.
  const { fields } = evidence;
  const comparisons = Object.values(fields);
  const score = sql.join(
    comparisons.map((field) => sql`coalesce(${field}, 0)`),
    sql` + `,
  );
  const rows = await database
    .select()
    .from(evidence)
    .where(
      and(
        or(fields.wineryName, fields.brandName),
        or(fields.designation, fields.grapeVarieties, fields.appellation),
        ...comparisons.map((field) => sql`(${field}) is not 0`),
      ),
    )
    .orderBy(desc(score), desc(fields.vintage), asc(evidence.wine.wineVintageId))
    .limit(wineMatchLimit);
  return rows.map((row) => ({
    ...row.wine,
    grapeVarieties: readGrapeVarieties(row.wine.grapeVarieties),
    matchedFields: wineMatchFields.filter((field) => row.fields[field] === 1),
  }));
}
