import { z } from "zod";
import { entityIdSchema } from "../../shared/entity-id.ts";
import { HTTPException } from "hono/http-exception";

const maximumJsonBytes = 512 * 1024;

// Enforce the limit while reading, including requests without Content-Length.
// The same bound covers HTTP catalogue writes and MCP JSON-RPC messages.
export async function readRequestBytes(request: Request): Promise<Uint8Array<ArrayBuffer>> {
  return readBodyBytes(request, maximumJsonBytes);
}

export async function readBodyBytes(
  request: Request | Response,
  limit: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body?.getReader();
  if (reader === undefined) return new Uint8Array();
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      const chunk: unknown = part.value;
      if (!(chunk instanceof Uint8Array)) {
        void cancelReader(reader);
        throw new HTTPException(400, { message: "Request body must contain bytes" });
      }
      size += chunk.byteLength;
      if (size > limit) {
        void cancelReader(reader);
        throw new HTTPException(413, {
          message:
            request instanceof Request
              ? "JSON request must not exceed 512 KiB"
              : "Photo exceeds byte limit",
        });
      }
      chunks.push(chunk);
    }
  } finally {
    reader.releaseLock();
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

async function cancelReader(reader: ReadableStreamDefaultReader<unknown>): Promise<void> {
  try {
    await reader.cancel();
  } catch {
    // A rejected body must not mask the bounded-read error, or delay its response.
  }
}

export async function readRequestJson(
  request: Request,
  options?: { readonly allowEmpty: boolean },
): Promise<unknown> {
  const bytes = await readRequestBytes(request);
  if (options?.allowEmpty === true && bytes.length === 0) return {};
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch (cause) {
    throw new HTTPException(400, { cause, message: "Request body must be valid UTF-8 JSON" });
  }
}

export async function readDetailId(request: Request, pathId: string | undefined): Promise<string> {
  if (pathId !== undefined) return pathId;
  return z.object({ id: entityIdSchema }).parse(await readRequestJson(request)).id;
}

export async function readMutationId(
  request: Request,
  pathId: string | undefined,
): Promise<string> {
  if (pathId !== undefined) return pathId;
  return (await readMutation(request)).id;
}

export async function readMutation(request: Request): Promise<{ id: string; patch: unknown }> {
  requireMutationJson(request);
  return readEntityPatch(request);
}

export function requireMutationJson(request: Request): void {
  // These POST routes can mutate cookie-authenticated local development data.
  // Require JSON so another origin cannot submit them as a simple form request.
  if (
    request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() !==
    "application/json"
  ) {
    throw new HTTPException(415, { message: "Use application/json for this mutation" });
  }
}

export async function readEntityPatch(
  request: Request,
  pathId?: string,
): Promise<{ id: string; patch: unknown }> {
  const body = await readRequestJson(request);
  if (pathId !== undefined) return { id: pathId, patch: body };
  const { id, ...patch } = z.looseObject({ id: entityIdSchema }).parse(body);
  return { id, patch };
}

export async function readCaptureFormData(request: Request): Promise<FormData> {
  // Four 8 MiB originals plus bounded room for multipart headers and form fields.
  const maxRequestBytes = 33 * 1024 * 1024;
  if (Number(request.headers.get("content-length")) > maxRequestBytes) {
    throw new HTTPException(413, { message: "Capture upload exceeds 33MB" });
  }
  let size = 0;
  const body = request.body?.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        size += chunk.byteLength;
        if (size > maxRequestBytes) {
          throw new HTTPException(413, { message: "Capture upload exceeds 33MB" });
        }
        controller.enqueue(chunk);
      },
    }),
  );
  try {
    return await new Response(body, { headers: request.headers }).formData();
  } catch (error) {
    if (size > maxRequestBytes) {
      throw new HTTPException(413, { message: "Capture upload exceeds 33MB" });
    }
    if (error instanceof HTTPException) throw error;
    throw new HTTPException(400, { message: "Invalid capture upload form" });
  }
}
