import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";

export type DatabaseSnapshot = {
  schema: { type: string; name: string; sql: string }[];
  tables: Record<string, string[]>;
};

export const quoteIdentifier = (name: string): string => '"' + name.replaceAll('"', '""') + '"';

export function insertRow(table: string, columns: string[]): string {
  const names = columns.map((column) => quoteIdentifier(column)).join(",");
  const parameters = columns.map(() => "?").join(",");
  return `INSERT INTO ${quoteIdentifier(table)} (${names}) VALUES (${parameters})`;
}

const value = z.union([
  z.string(),
  z.number().refine((n) => !Number.isInteger(n) || Number.isSafeInteger(n)),
  z.null(),
  z.array(z.int().min(0).max(255)).transform((bytes) => Uint8Array.from(bytes)),
]);
const record = z.record(z.string(), value);

// Only use the trusted schema and rows read directly from the frozen database.
// SQL dump escaping can conflate real line breaks with literal backslash sequences.
export function saveDatabaseCopy(source: DatabaseSnapshot, file: string): void {
  const tables = source.schema.filter((row) => row.type === "table");
  const objects = [...tables, ...source.schema.filter((row) => row.type === "index")];
  assert.equal(objects.length, source.schema.length, "Unexpected schema object");
  const names = [...tables.map((t) => t.name), "sqlite_sequence"];
  assert.deepEqual(Object.keys(source.tables).toSorted(), names.toSorted());
  writeFileSync(file, "", { flag: "wx", mode: 0o600 });
  const db = new DatabaseSync(file, { enableForeignKeyConstraints: false });
  try {
    db.exec("BEGIN");
    for (const item of objects) db.exec(item.sql);
    for (const name of names) {
      if (name === "sqlite_sequence") db.exec("DELETE FROM sqlite_sequence");
      const records = source.tables[name];
      assert.ok(records);
      for (const line of records) {
        const row = record.parse(JSON.parse(line));
        db.prepare(insertRow(name, Object.keys(row))).run(...Object.values(row));
      }
    }
    assert.equal(db.prepare("PRAGMA foreign_key_check").all().length, 0);
    assert.equal(db.prepare("PRAGMA integrity_check").get()?.["integrity_check"], "ok");
    db.exec("COMMIT");
  } finally {
    db.close();
  }
}
