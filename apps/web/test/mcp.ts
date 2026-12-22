import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { z } from "zod";
const reply = z.object({
  content: z.array(z.unknown()),
  structuredContent: z.unknown().optional(),
  isError: z.boolean().optional(),
});

// Each group starts a new MCP session. No browser cookies or Codex installation.
export async function mcpCalls(
  url: URL,
  user: string,
  calls: { tool: string; arguments: object }[],
): Promise<z.infer<typeof reply>[]> {
  assert.equal(url.origin, "http://127.0.0.1:" + url.port);

  const client = new Client({ name: "cellar-test", version: "1" });
  try {
    await client.connect(
      new StreamableHTTPClientTransport(url, { requestInit: { headers: { "x-dev-user": user } } }),
    );
    const replies = [];
    for (const call of calls)
      replies.push(
        reply.parse(await client.callTool({ name: call.tool, arguments: { ...call.arguments } })),
      );
    return replies;
  } finally {
    await client.close();
  }
}
