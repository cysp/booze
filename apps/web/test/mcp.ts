import assert from "node:assert/strict";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { z } from "zod";
const reply = z.object({
  content: z.array(z.unknown()),
  structuredContent: z.unknown().optional(),
  isError: z.boolean().optional(),
});

// Start a fresh client each time so cached negotiation cannot hide a fallback.
async function session<T>(
  url: URL,
  user: string,
  mode: "auto" | "legacy",
  method: "tools/list" | "tools/call",
  run: (client: Client) => Promise<T>,
): Promise<T> {
  assert.equal(url.origin, "http://127.0.0.1:" + url.port);

  const client = new Client(
    { name: "cellar-test", version: "1" },
    { versionNegotiation: { mode } },
  );
  const methods: (string | null)[] = [];
  try {
    await client.connect(
      new StreamableHTTPClientTransport(url, {
        requestInit: { headers: { "x-dev-user": user } },
        fetch: async (target, init) => {
          methods.push(new Headers(init?.headers).get("Mcp-Method"));
          return fetch(target, init);
        },
      }),
    );
    assert.equal(
      client.getNegotiatedProtocolVersion(),
      mode === "auto" ? "2026-07-28" : "2025-11-25",
    );
    const result = await run(client);
    if (mode === "auto") assert.deepEqual(methods, ["server/discover", method]);
    return result;
  } finally {
    await client.close();
  }
}

export async function mcpCall(
  url: URL,
  user: string,
  name: string,
  args: object,
  mode: "auto" | "legacy" = "auto",
): Promise<z.infer<typeof reply>> {
  return session(url, user, mode, "tools/call", async (client) =>
    reply.parse(await client.callTool({ name, arguments: { ...args } })),
  );
}

async function discover(client: Client) {
  return { instructions: client.getInstructions(), result: await client.listTools() };
}

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
export async function checkDiscovery(url: URL, user: string): Promise<void> {
  const { instructions, result } = await session(url, user, "auto", "tools/list", discover);
  const legacy = await session(url, user, "legacy", "tools/list", discover);
  assert.equal(instructions, legacy.instructions);
  assert.deepEqual(result.tools, legacy.result.tools);
  const inputs = Object.fromEntries(result.tools.map((t) => [t.name, t.inputSchema]));
  const writes = [
    "cellar.annotate",
    "cellar.change_bottles",
    "cellar.edit_beverages",
    "cellar.edit_locations",
    "cellar.register_bottles",
    "cellar.repair_beverages",
  ];
  assert.deepEqual(
    Object.keys(inputs).toSorted(),
    [
      ...writes,
      "cellar.import_photos",
      "cellar.keep_photos",
      "cellar.read",
      "cellar.recognise",
      "cellar.view_photo",
    ].toSorted(),
  );
  assert.doesNotMatch(JSON.stringify(inputs["cellar.read"]), /"preview"|"actions"/u);
  // Approximate the structure Codex 0.180 renders after removing constraints.
  // Leave headroom under its 5,000-byte default. Recheck both real clients
  // when this trips, since the renderer also has a separate type budget.
  const constraints = new Set([
    "$schema",
    "pattern",
    "format",
    "minLength",
    "maxLength",
    "maximum",
    "minimum",
    "exclusiveMinimum",
    "maxItems",
  ]);
  for (const [name, schema] of Object.entries(inputs)) {
    const structure = JSON.stringify(schema, (key, value: unknown) =>
      constraints.has(key) ? undefined : value,
    );
    assert.ok(Buffer.byteLength(structure) <= 4500, name + " needs a fresh Codex rendering check");
  }
  for (const name of writes) {
    const write = inputs[name];
    assert.equal(write?.["additionalProperties"], false);
    assert.ok(
      write?.required?.includes("requestId") === true &&
        write.required.includes("expectedRevision"),
    );
    assert.doesNotMatch(JSON.stringify(write), /"instruction"|"created"|"netContent"/u);
  }
  process.stdout.write(
    "SDK discovery bytes " +
      JSON.stringify({
        result: bytes(result),
        inputs: Object.fromEntries(
          Object.entries(inputs).map(([key, value]) => [key, bytes(value)]),
        ),
      }) +
      "\n",
  );
}
