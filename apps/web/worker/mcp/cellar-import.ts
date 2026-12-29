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
import { mediaSignal } from "../cellar-media-api.ts";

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
        'Import owner-selected native files in order (1–4, 8 MiB each). Use the browser picker if native files are unavailable. Skip clear-label uploads unless asked to keep. Never construct or repeat links. Default find is temporary (24h from last new photo). Use a fresh UUIDv7 requestId (15 min). For explicit Keep use purpose:"retain" and a fresh UUID. No recognition or stock change. For authorised recognition use the complete fresh selection.ids, not just the uploaded evidenceIds, directly when recognition is available. For a known Add with Keep, import together then pass the successful receipt’s captureId and selection.version to cellar.register_bottles as evidence.captureId and evidence.selectionVersion on each relevant entry. No review needed for that step. Omit target for new photos. For follow-up use reviewed version (null for unversioned). Append only new angles or replace the selection. Retake one angle with replaceId and its new file. A change supersedes any current reading. On uncertainty check cellar.read review:{uploadId:requestId} before retrying.',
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
    async (request, extra) => {
      const urls = photoUrls(request);
      if (!Array.isArray(urls)) return urls;
      const { requestId, purpose, target } = request;
      const batch = new AbortController();
      try {
        if (limit && !(await limit.limit({ key: "cellar-import" })).success)
          throw new ChangeError("limit");
        const deadline = AbortSignal.any([
          mediaSignal(extra),
          batch.signal,
          AbortSignal.timeout(15000),
        ]);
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
