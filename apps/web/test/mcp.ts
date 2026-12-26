import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { z } from "zod";
const reply = z.object({
  content: z.array(z.unknown()),
  structuredContent: z.unknown().optional(),
  isError: z.boolean().optional(),
});

// Each call starts a new MCP session. No browser cookies or Codex installation.
async function session<T>(url: URL, user: string, run: (client: Client) => Promise<T>): Promise<T> {
  assert.equal(url.origin, "http://127.0.0.1:" + url.port);

  const client = new Client({ name: "cellar-test", version: "1" });
  try {
    await client.connect(
      new StreamableHTTPClientTransport(url, { requestInit: { headers: { "x-dev-user": user } } }),
    );
    return await run(client);
  } finally {
    await client.close();
  }
}

export async function mcpCall(
  url: URL,
  user: string,
  name: string,
  args: object,
): Promise<z.infer<typeof reply>> {
  return session(url, user, async (client) =>
    reply.parse(await client.callTool({ name, arguments: { ...args } })),
  );
}

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
export async function checkDiscovery(url: URL, user: string): Promise<void> {
  const result = await session(url, user, async (client) => client.listTools());
  const inputs = Object.fromEntries(result.tools.map((t) => [t.name, t.inputSchema]));
  assert.deepEqual(Object.keys(inputs).toSorted(), [
    "cellar.import_photos",
    "cellar.keep_photos",
    "cellar.read",
    "cellar.recognise",
    "cellar.view_photo",
    "cellar.write",
  ]);
  assert.doesNotMatch(JSON.stringify(inputs["cellar.read"]), /"preview"/u);
  const write = inputs["cellar.write"];
  assert.deepEqual(Object.keys(write?.properties ?? {}).toSorted(), [
    "actions",
    "captureId",
    "expectedRevision",
    "requestId",
  ]);
  assert.doesNotMatch(JSON.stringify(write), /"instruction"/u);
  process.stdout.write(
    "SDK discovery bytes " +
      JSON.stringify({
        result: bytes(result),
        readInput: bytes(inputs["cellar.read"]),
        writeInput: bytes(inputs["cellar.write"]),
      }) +
      "\n",
  );
}
