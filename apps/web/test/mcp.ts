import assert from "node:assert/strict";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { z } from "zod";

// Direct HTTP fixtures construct their own envelopes, independent of the SDK client.
export function modernPost(
  method: string,
  params: object,
  headers: Record<string, string>,
  id = 1,
): RequestInit {
  const version = "2026-07-28";
  return {
    method: "POST",
    headers: {
      ...headers,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "Mcp-Protocol-Version": version,
      "Mcp-Method": method,
      ...("name" in params && typeof params.name === "string" ? { "Mcp-Name": params.name } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": version,
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": { name: "trial", version: "1" },
        },
      },
    }),
  };
}

const reply = z.object({
  content: z.array(z.unknown()),
  structuredContent: z.unknown().optional(),
  isError: z.boolean().optional(),
});

type Negotiation = "auto" | "2025-06-18" | "2025-11-25";

// Start a fresh client each time so cached negotiation cannot hide a fallback.
async function session<T>(
  url: URL,
  user: string,
  version: Negotiation,
  method: "tools/list" | "tools/call",
  run: (client: Client) => Promise<T>,
): Promise<T> {
  assert.equal(url.origin, "http://127.0.0.1:" + url.port);

  const client = new Client(
    { name: "cellar-test", version: "1" },
    version === "auto"
      ? { versionNegotiation: { mode: "auto" } }
      : { versionNegotiation: { mode: "legacy" }, supportedProtocolVersions: [version] },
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
      version === "auto" ? "2026-07-28" : version,
    );
    const result = await run(client);
    if (version === "auto") assert.deepEqual(methods, ["server/discover", method]);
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
  version: Negotiation = "auto",
): Promise<z.infer<typeof reply>> {
  return session(url, user, version, "tools/call", async (client) =>
    reply.parse(await client.callTool({ name, arguments: { ...args } })),
  );
}

async function discover(client: Client) {
  return { instructions: client.getInstructions(), result: await client.listTools() };
}

const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
export async function checkDiscovery(url: URL, user: string): Promise<void> {
  const { instructions, result } = await session(url, user, "auto", "tools/list", discover);
  for (const version of ["2025-06-18", "2025-11-25"] as const) {
    const legacy = await session(url, user, version, "tools/list", discover);
    assert.equal(instructions, legacy.instructions);
    assert.deepEqual(result.tools, legacy.result.tools);
  }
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
