// Keep the proof in this process. Only the manifest crosses the MCP boundary.
import { randomBytes } from "node:crypto";
import { open } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { z } from "zod";
import { contentDigest } from "../shared/addition-operation.ts";
import {
  approval,
  capturePlan,
  lookupId,
  MAX_PHOTO_BYTES,
  uploadReceipt,
} from "../shared/cellar-capture.ts";

const target = z.strictObject({
  captureId: z.uuid().nullable(),
  plan: capturePlan,
  purpose: approval.shape.purpose,
  requestId: z.uuid().optional(),
});
const types = new Map([
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".png", "image/png"],
  [".webp", "image/webp"],
  [".heic", "image/heic"],
  [".heif", "image/heif"],
]);
async function readFile(filename: string) {
  const type = types.get(path.extname(filename).toLowerCase());
  if (type === undefined) throw new Error("Unsupported image");
  const file = await open(filename);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size === 0 || stat.size > MAX_PHOTO_BYTES)
      throw new Error("Invalid size");
    const bytes = new Uint8Array(stat.size);
    const { bytesRead } = await file.read(bytes);
    if (bytesRead !== stat.size || (await file.stat()).size !== stat.size)
      throw new Error("File changed");
    return new File([bytes], "view", { type });
  } finally {
    await file.close();
  }
}
const destination = "https://booze.chikachow.org/api/cellar/transfer";
const ack = z.strictObject({ requestId: z.uuid(), expires: z.int() });
export async function prepareUpload(
  input: z.infer<typeof target>,
  files: File[],
): Promise<{
  prepare: z.infer<typeof approval>;
  send: (receipt: unknown, post?: typeof fetch) => Promise<z.infer<typeof uploadReceipt>>;
}> {
  const {
    purpose,
    requestId = purpose === "find" ? lookupId() : crypto.randomUUID(),
    ...options
  } = target.parse(input);
  const proof = randomBytes(32).toString("hex");
  const prepare = approval.parse({
    ...options,
    purpose,
    requestId,
    challenge: await contentDigest(new TextEncoder().encode(proof)),
    files: await Promise.all(
      files.map(async (file) => ({
        contentType: file.type,
        size: file.size,
        digest: await contentDigest(await file.arrayBuffer()),
      })),
    ),
  });
  const body = new FormData();
  for (const file of files) body.append("files", file, "view");
  async function send(receipt: unknown, post: typeof fetch = fetch) {
    const grant = ack.parse(receipt);
    if (grant.requestId !== requestId || grant.expires <= Date.now())
      throw new Error("Missing approval");
    const response = await post(destination, {
      method: "POST",
      redirect: "error",
      credentials: "omit",
      signal: AbortSignal.timeout(Math.min(120000, grant.expires - Date.now())),
      body,
      headers: { "x-cellar-proof": proof, "x-cellar-request-id": requestId },
    });
    if (!response.ok) throw new Error("Transfer not confirmed");
    return uploadReceipt.parse(await response.json());
  }
  return { prepare, send };
}
async function main() {
  const [options, ...paths] = process.argv.slice(2);
  if (options === undefined || paths.length === 0 || paths.length > 4)
    throw new Error("Choose one to four images");
  const input = target.parse(JSON.parse(options));
  const { prepare, send } = await prepareUpload(
    input,
    await Promise.all(paths.map(async (file) => readFile(file))),
  );
  const line = createInterface({ input: process.stdin, output: process.stdout });
  try {
    process.stdout.write(JSON.stringify({ destination, media: { prepare } }) + "\n");
    const answer = await line.question("Paste the approved media receipt or cancel.\n", {
      signal: AbortSignal.timeout(120000),
    });
    if (answer === "cancel") return;
    const receipt = await send(JSON.parse(answer));
    process.stdout.write(JSON.stringify(receipt) + "\n");
  } finally {
    line.close();
  }
}
if (import.meta.main)
  try {
    // oxlint-disable-next-line node/no-top-level-await -- Node ESM command entry.
    await main();
  } catch {
    process.stderr.write("Transfer unconfirmed. Check the upload ID in Booze before retrying.\n");
    process.exitCode = 1;
  }
