import { HTTPException } from "hono/http-exception";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  freshLookup,
  MAX_CAPTURE_FILES,
  MAX_PHOTO_BYTES,
  uploadReceipt,
} from "../../shared/cellar-capture.ts";
import { readBodyBytes } from "../api/request-body.ts";
import { ChangeError } from "../cellar-effects.ts";
import { downloadedPhoto, stagePhotos, type MediaContext } from "../cellar-media.ts";
import { requireOpen } from "../maintenance.ts";

const input = z.strictObject({
  requestId: z.uuid(),
  purpose: z.enum(["find", "retain"]).default("find"),
  photos: z
    .array(
      z.strictObject({
        file_id: z.string().min(1),
        download_url: z.string().min(1),
        file_name: z.string().optional(),
        mime_type: z.string().optional(),
      }),
    )
    .min(1)
    .max(MAX_CAPTURE_FILES),
  target: z
    .strictObject({
      captureId: z.uuid(),
      version: z.uuid().nullable(),
      action: z.enum(["append", "replace"]),
      replaceId: z.uuid().optional(),
    })
    .optional(),
});

// MCP callers can supply their own arguments. File metadata is not proof
// of origin. Fetch only from the observed OpenAI download host family.
function downloadUrl(value: string) {
  const url = URL.parse(value);
  if (
    !url ||
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    url.hash ||
    !/^sdmntpr[a-z0-9]+\.oaiusercontent\.com$/u.test(url.hostname)
  )
    return null;
  return url;
}

async function download(url: URL, signal: AbortSignal) {
  const response = await fetch(url, { redirect: "manual", signal });
  if (response.status !== 200) throw new ChangeError("unavailable");
  if (Number(response.headers.get("content-length")) > MAX_PHOTO_BYTES)
    throw new ChangeError("limit");
  return downloadedPhoto(await readBodyBytes(response, MAX_PHOTO_BYTES));
}

function rejected(error: string, message?: string) {
  return {
    isError: true,
    content: [{ type: "text" as const, text: JSON.stringify({ error, message }) }],
  };
}
function photoUrls({ requestId, purpose, photos, target }: z.infer<typeof input>) {
  if (
    (target?.replaceId !== undefined &&
      (target.action !== "replace" || target.version === null || photos.length !== 1)) ||
    (target?.action === "append" &&
      (target.version === null || photos.length === MAX_CAPTURE_FILES)) ||
    new Set(photos.map((p) => p.file_id)).size !== photos.length
  )
    return rejected("invalid");
  if (purpose === "find" && !freshLookup(requestId))
    return rejected(
      "invalid",
      "Check the clock and UUIDv7 time. Find accepts requests up to 15 minutes old. Check review.uploadId before starting another lookup.",
    );
  const urls: URL[] = [];
  for (const photo of photos) {
    const url = downloadUrl(photo.download_url);
    if (!url)
      return rejected(
        "invalid",
        "Unsupported file reference. Use the authenticated browser picker.",
      );
    urls.push(url);
  }
  return urls;
}
export function registerPhotoImport(server: McpServer, ctx: MediaContext, limit?: RateLimit): void {
  server.registerTool(
    "cellar.import_photos",
    {
      title: "Import selected photos into Booze",
      description:
        "Import owner-selected native files in order (1–4, 8 MiB each). Use the browser picker if native files are unavailable. Skip clear-label uploads unless asked to keep. Never construct or repeat links. " +
        'Default find is temporary (24h from last new photo). Use a fresh UUIDv7 requestId (15 min). Use purpose:"retain" and a fresh UUID only if authorised to keep the whole selection, including earlier temporary photos. Import alone never recognises labels or changes stock. ' +
        "Omit target for a new capture, including when keeping only the new photos. For follow-ups use the reviewed version. Append only new angles or replace the selection. Retake one angle with replaceId and one new file. With version null only replace the entire selection. Changes supersede the current reading. " +
        "For authorised recognition use selection.ids in order. Top-level evidenceIds cover only this upload. For a known Add with Keep, import together then pass captureId and selection.version directly to cellar.register_bottles as evidence.captureId and evidence.selectionVersion. " +
        "On a lost reply check cellar.read review:{uploadId:requestId}. Reuse a published receipt. On resume review the current capture. A pending or unknown upload can still finish. Retry only the same valid request, ordered files and target. Never restore a withdrawn batch.",
      _meta: { "openai/fileParams": ["photos"] },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: true,
        idempotentHint: true,
      },
      inputSchema: input,
      outputSchema: uploadReceipt,
    },
    async (request, { mcpReq: { signal } }) => {
      const urls = photoUrls(request);
      if (!Array.isArray(urls)) return urls;
      const { requestId, purpose, target } = request;
      const batch = new AbortController();
      try {
        if (limit && !(await limit.limit({ key: "cellar-import" })).success)
          throw new ChangeError("limit");
        const deadline = AbortSignal.any([signal, batch.signal, AbortSignal.timeout(15000)]);
        const files = await Promise.all(urls.map(async (url) => download(url, deadline)));
        await requireOpen(ctx.bucket);
        deadline.throwIfAborted();
        const structuredContent = await stagePhotos(
          ctx,
          requestId,
          files,
          target?.captureId ?? null,
          purpose,
          {
            mode: "skip",
            append: target?.action === "append",
            version: target?.version ?? null,
            replaceId: target?.replaceId,
          },
          { origin: "codex" },
        );
        return {
          structuredContent,
          content: [{ type: "text", text: JSON.stringify(structuredContent) }],
        };
      } catch (cause) {
        // Never include upstream errors, signed links or file metadata in replies.
        batch.abort();
        const error =
          cause instanceof ChangeError
            ? cause.message
            : cause instanceof HTTPException && cause.status === 413
              ? "limit"
              : "unavailable";
        return rejected(error);
      }
    },
  );
}
