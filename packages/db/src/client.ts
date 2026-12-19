import { drizzle } from "drizzle-orm/d1";
import type { AnyD1Database, DrizzleD1Database } from "drizzle-orm/d1";

export type BoozeDatabase = DrizzleD1Database;

export function createD1Client(database: AnyD1Database): BoozeDatabase {
  return drizzle(database);
}
