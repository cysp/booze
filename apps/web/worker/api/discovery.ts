import { sql, type SQL, type SQLWrapper } from "drizzle-orm";

// Discovery only. Never fold IDs, sort keys, saved facts or match decisions.
function baseLetters(value: string): string {
  let result = "";
  for (const letter of value) {
    if (/[\u0300-\u036F]/u.test(letter)) continue;
    result += /\p{Letter}/u.test(letter)
      ? letter
          .normalize("NFD")
          .replaceAll(/[\u0300-\u036F]/gu, "")
          .normalize("NFC")
          .toLowerCase()
          .replace("ς", "σ")
      : letter;
  }
  return result;
}

// SQLite lower() handles ASCII. Supply the inverse of canonical accent folding
// for Latin, Greek and Cyrillic, plus simple case pairs in other scripts.
function variants(): Map<string, number[]> {
  const groups = new Map<string, number[]>();
  for (const [start, end] of [
    [0x80, 0x52f],
    [0x1e00, 0x1fff],
    [0x2126, 0x212b],
  ] as const) {
    for (let n = start; n <= end; n += 1) {
      const letter = String.fromCodePoint(n);
      const base = baseLetters(letter);
      if (!base || base === letter) continue;
      const letters = groups.get(base) ?? [];
      letters.push(n);
      groups.set(base, letters);
    }
  }
  return groups;
}
const classes = variants();
// SQLite ltrim scans this set from the start. Put frequent characters first.
const asciiByFrequency =
  " etaoinshrdlucmfwypvbgkjqxz0123456789" +
  Array.from({ length: 127 }, (_, i) => String.fromCodePoint(i + 1)).join("");

function substitutions(terms: ReadonlySet<string>): string {
  const map: Record<number, string> = {};
  for (const letter of new Set([...terms].join(""))) {
    for (const n of classes.get(letter) ?? []) map[n] = letter;
    const upper = letter.toUpperCase();
    const code = upper.codePointAt(0);
    if (
      code !== undefined &&
      code > 127 &&
      baseLetters(upper) === letter &&
      String.fromCodePoint(code) === upper
    )
      map[code] = letter;
  }

  return JSON.stringify(map);
}

// One bound list for all terms, applied before pagination, grouping and guarded
// stock writes. A sibling bottle cannot supply a missing term.
export function discover(query: string | undefined, matches: (term: SQL) => SQL): SQL | undefined {
  if (query === undefined || query.trim() === "") return undefined;
  const terms = new Set(
    query
      .trim()
      .split(/\s+/u)
      .map((word) => baseLetters(word)),
  );
  if (terms.has("") || query.includes(String.fromCodePoint(0))) return sql`0`;
  const alphabet = [...new Set([...terms].join(""))].join("");
  // Skip unrelated scripts wholesale on a miss. Broaden the check when a
  // query includes case pairs outside the accent table.
  const foldable = /[^\u0020-\u007E]/u.test(alphabet)
    ? "*[^ -~]*"
    : "*[\u00C0-\u052F\u1E00-\u1FFF\u2126-\u212B]*";
  return sql`not exists(select 1 from json_each(${JSON.stringify([...terms])}) as search_term
    cross join (select ${substitutions(terms)} as letters,${asciiByFrequency + alphabet} as stable,${foldable} as foldable) as alphabet
    where not (${matches(sql`search_term.value`)}))`;
}

// D1 limits LIKE and GLOB patterns to 50 bytes. Keep the query literal with
// instr(). Each pass replaces all occurrences of the first non-ASCII
// character outside the search alphabet. An unrelated letter breaks a word.
export function fieldMatch(fields: readonly SQLWrapper[], term: SQL): SQL {
  return sql`(select case when instr(text_value,${term}) then 1
    when text_value glob alphabet.foldable then (
      with recursive folded(s) as (
        values(text_value) union all
        select replace(s,substr(ltrim(s,alphabet.stable),1,1),
          case when unicode(ltrim(s,alphabet.stable)) between 768 and 879 then ''
            else coalesce(json_extract(alphabet.letters,'$.'||unicode(ltrim(s,alphabet.stable))), ' ') end)
        from folded where ltrim(s,alphabet.stable)<>''
      ) select instr(s,${term}) from folded where ltrim(s,alphabet.stable)='' limit 1
    ) else 0 end from (select lower(concat_ws(' ',${sql.join([...fields], sql`, `)})) as text_value))`;
}
