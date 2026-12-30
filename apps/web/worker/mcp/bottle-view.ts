import { z } from "zod";
import { bottleUrl } from "../../shared/bottle-link.ts";
import type { CommandReceipt } from "../../shared/cellar-command.ts";
import type { SelectedDatasets } from "../../shared/cellar.ts";
import { cellarYear, tonight, type Choice } from "../../shared/cellar-tonight.ts";
import { maximumResultBytes, ProgramLimit, type CellarReader } from "../cellar-reader.ts";

export function changedBottles(receipt: CommandReceipt | null): string[] {
  return [...new Set(receipt?.results.flatMap((r) => r.bottleIds ?? []))];
}

export const bottleView = {
  viewUrl: z.url().optional(),
  viewError: z.enum(["invalidSelection", "tooLarge"]).optional(),
};

function reply(structuredContent: Record<string, unknown>) {
  return {
    structuredContent,
    content: [{ type: "text" as const, text: JSON.stringify(structuredContent) }],
  };
}
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
const fits = (candidate: object) => bytes(candidate) <= maximumResultBytes;

// Codex uses structuredContent instead of additional text blocks. Keep the
// link on the MCP envelope, outside stored receipts and guest-controlled data.
export function bottleReply(
  content: Record<string, unknown>,
  origin?: string,
  ids?: string[] | null,
): ReturnType<typeof reply> {
  if (origin === undefined || ids === undefined || ids?.length === 0) return reply(content);
  const viewUrl = ids && bottleUrl(origin, ids);
  if (viewUrl !== null && fits({ ...content, viewUrl })) return reply({ ...content, viewUrl });
  // A valid near-limit answer or confirmed save always takes precedence.
  const fallback = { ...content, viewError: ids === null ? "invalidSelection" : "tooLarge" };
  return reply(fits(fallback) ? fallback : content);
}

export function queryBottles(
  data: SelectedDatasets,
  result: unknown,
  code?: string,
): string[] | null | undefined {
  if (code === undefined) return data.bottles?.map((b) => b.id);
  if (result === null || typeof result !== "object" || !("viewBottleIds" in result))
    return undefined;
  const parsed = z.array(z.string()).safeParse(result.viewBottleIds);
  if (!parsed.success) return null;
  const known = new Set(
    [...(data.currentStock ?? []), ...(data.pastStock ?? []), ...(data.bottles ?? [])].map(
      (b) => b.id,
    ),
  );
  return parsed.data.every((id) => known.delete(id)) ? parsed.data : null;
}

// In a compact reply omit whole oversized fields. A shortened title or
// truncated ID could identify a different bottle. Keep all physical IDs.
function compactChoice(choice: Choice) {
  return Object.fromEntries(
    Object.entries(choice).filter(([key, value]) => key === "bottleId" || bytes(value) <= 256),
  );
}

export async function tonightReply(
  read: CellarReader,
  saveLastBottles: boolean | undefined,
  origin?: string,
): Promise<ReturnType<typeof bottleReply>> {
  const { data, revision, asOf } = await read(["bottles", "beverages", "locations", "assessments"]);
  const { bottles, beverages, locations, assessments } = data;
  if (!bottles || !beverages || !locations || !assessments) throw new Error("Incomplete stock");
  const year = cellarYear(new Date(asOf));
  const choices = tonight(
    { bottles, beverages, locations, assessments },
    year,
    saveLastBottles,
  ).slice(0, 3);
  const ids = choices.map((c) => c.bottleId);
  const content = { revision, asOf, result: { year, choices } };
  if (fits(content)) return bottleReply(content, origin, ids);
  const compact = {
    revision,
    asOf,
    result: { year, choices: choices.map((choice) => compactChoice(choice)), detailsOmitted: true },
  };
  if (!fits(compact)) throw new ProgramLimit("resultBytes");
  return bottleReply(compact, origin, ids);
}
