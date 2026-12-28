import type { WriteReceipt } from "../shared/cellar-change.ts";
import { readdirSync, readFileSync } from "node:fs";
import type { TestContext } from "node:test";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

export function migratedDatabase(): DatabaseSync {
  const database = new DatabaseSync(":memory:");
  database.exec("PRAGMA foreign_keys = ON");
  const migrationsDirectory = new URL("../../../packages/db/migrations/", import.meta.url);
  for (const filename of readdirSync(migrationsDirectory, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".sql"))
    .toSorted()) {
    const migration = readFileSync(new URL(filename, migrationsDirectory), "utf8");
    for (const statement of migration.split("--> statement-breakpoint")) {
      if (statement.trim() !== "") {
        database.exec(statement);
      }
    }
  }
  return database;
}

export function seededCellar(t: TestContext): DatabaseSync {
  const db = migratedDatabase();
  t.after(() => {
    db.close();
  });
  db.exec(readFileSync(new URL("../test/cellar.sql", import.meta.url), "utf8"));
  return db;
}

class SqliteD1Statement {
  private readonly database: DatabaseSync;
  private readonly parameters: readonly SQLInputValue[];
  private readonly query: string;

  public constructor(
    database: DatabaseSync,
    query: string,
    parameters: readonly SQLInputValue[] = [],
  ) {
    this.database = database;
    this.parameters = parameters;
    this.query = query;
  }

  public bind(...parameters: SQLInputValue[]): SqliteD1Statement {
    return new SqliteD1Statement(this.database, this.query, parameters);
  }

  public async all(): Promise<{
    readonly results: readonly Record<string, SQLInputValue>[];
  }> {
    return {
      results: this.database.prepare(this.query).all(...this.parameters),
    };
  }

  public async raw(): Promise<readonly (readonly unknown[])[]> {
    const statement = this.database.prepare(this.query);
    statement.setReturnArrays(true);
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- node:sqlite types do not reflect setReturnArrays(true).
    return statement.all(...this.parameters) as unknown as readonly (readonly unknown[])[];
  }

  public async run(): Promise<D1Result> {
    return this.execute();
  }

  public execute(): D1Result {
    const changesBefore = this.database.prepare("SELECT total_changes() AS count").get()?.["count"];
    const results = this.database.prepare(this.query).all(...this.parameters);
    const changesAfter = this.database.prepare("SELECT total_changes() AS count").get()?.["count"];
    /* oxlint-disable typescript/no-unsafe-type-assertion -- Minimal test-only D1 metadata. */
    return {
      success: true,
      results,
      meta: { changes: Number(changesAfter) - Number(changesBefore) },
    } as unknown as D1Result;
    /* oxlint-enable typescript/no-unsafe-type-assertion */
  }
}

export function asD1(database: DatabaseSync): D1Database {
  const adapter = {
    // The single SQLite connection already sees every write in this session.
    withSession() {
      return this;
    },
    prepare(query: string): D1PreparedStatement {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Test adapter implements used D1 methods.
      return new SqliteD1Statement(database, query) as unknown as D1PreparedStatement;
    },
    async batch(statements: readonly D1PreparedStatement[]): Promise<readonly D1Result[]> {
      database.exec("BEGIN");
      try {
        const results = [];
        for (const statement of statements) {
          if (!(statement instanceof SqliteD1Statement)) {
            throw new TypeError("Expected a SQLite-backed D1 statement");
          }
          results.push(statement.execute());
        }
        database.exec("COMMIT");
        return results;
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    },
  };
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Test adapter implements used D1 methods.
  return adapter as unknown as D1Database;
}

export function createdIds(receipt: WriteReceipt): string[] {
  return receipt.results.flatMap((result) => ("created" in result ? result.created : []));
}
