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
export async function mcpCall(
  url: URL,
  user: string,
  name: string,
  args: object,
): Promise<z.infer<typeof reply>> {
  assert.equal(url.origin, "http://127.0.0.1:" + url.port);

  const client = new Client({ name: "cellar-test", version: "1" });
  try {
    await client.connect(
      new StreamableHTTPClientTransport(url, { requestInit: { headers: { "x-dev-user": user } } }),
    );
    return reply.parse(await client.callTool({ name, arguments: { ...args } }));
  } finally {
    await client.close();
  }
}
