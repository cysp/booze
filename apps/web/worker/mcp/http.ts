import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { Hono, type Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";

import { bearerToken, clerkForRequest, isLoopback, type ClerkConfig } from "../api/auth.ts";
import { readRequestBytes } from "../api/request-body.ts";

const CLERK_OAUTH_TOKEN_VERIFY_URL =
  "https://api.clerk.com/v1/oauth_applications/access_tokens/verify";
const missingAccessToken = z.object({
  errors: z.tuple([z.object({ code: z.literal("oauth_access_token_not_found") })]),
});

const accessToken = z.object({
  active: z.literal(true).optional(),
  act: z.unknown().optional(),
  client_id: z.string().min(1),
  subject: z.string().min(1),
  aud: z.array(z.string()),
  revoked: z.literal(false),
  expired: z.literal(false),
});
const scopes = ["openid", "offline_access"];

function mcpConfig(url: URL, env: ClerkConfig) {
  const { issuer, secretKey } = clerkForRequest(url, env);
  const clients = env.CLERK_OAUTH_CLIENT_IDS;
  if (!Array.isArray(clients) || clients.length === 0) throw new HTTPException(503);
  return { issuer, secretKey, clients };
}

export function createMcpRoutes<Env extends ClerkConfig>(
  open: (context: Context<{ Bindings: Env }>, subject: string, url: URL) => Promise<McpServer>,
): Hono<{ Bindings: Env }> {
  const routes = new Hono<{ Bindings: Env }>();
  routes
    .get("/.well-known/oauth-protected-resource", (context) => {
      const url = new URL(context.req.url);
      const { issuer } = mcpConfig(url, context.env);
      return context.json({
        resource: url.origin + "/mcp",
        resource_name: "Booze MCP",
        authorization_servers: [issuer],
        bearer_methods_supported: ["header"],
        scopes_supported: scopes,
      });
    })
    .all("/mcp", async (context) => {
      const requestUrl = new URL(context.req.url);
      const origin = context.req.header("origin");
      if (origin !== undefined && origin !== requestUrl.origin) throw new HTTPException(403);
      if (context.req.method === "OPTIONS") return new Response(null, { status: 204 });
      const subject = await authenticateMcpUser(context.req.raw, context.env, requestUrl);
      if (subject === null) return unauthorizedMcpResponse(requestUrl);

      const server = await open(context, subject, requestUrl);
      // Each request gets a fresh server. There is no connection on which
      // to announce a change of tools after a release or maintenance switch.
      server.server.registerCapabilities({ tools: { listChanged: false } });
      const transport = new WebStandardStreamableHTTPServerTransport({
        enableJsonResponse: true,
      });
      await server.connect(transport);
      const request =
        context.req.raw.body === null
          ? context.req.raw
          : new Request(context.req.raw, {
              method: context.req.method,
              body: (await readRequestBytes(context.req.raw)).buffer,
            });
      return transport.handleRequest(request);
    });
  return routes;
}

async function authenticateMcpUser(
  request: Request,
  env: ClerkConfig,
  url: URL,
): Promise<string | null> {
  const devUser = request.headers.get("x-dev-user");
  if ((env.CLERK_SECRET_KEY ?? "") === "" && isLoopback(url) && devUser !== null && devUser !== "")
    return "dev:" + devUser;
  const { secretKey, clients } = mcpConfig(url, env);
  const token = bearerToken(request.headers);
  if (token === null) {
    return null;
  }

  let response: Response;
  let body: unknown;
  try {
    response = await fetch(CLERK_OAUTH_TOKEN_VERIFY_URL, {
      body: JSON.stringify({ access_token: token }),
      headers: {
        authorization: `Bearer ${secretKey}`,
        "content-type": "application/json",
      },
      method: "POST",
    });
    // A BAPI 401 rejects the Worker secret. Reconnecting cannot fix it.
    if (response.status === 400) return null;
    if (response.status === 404 && missingAccessToken.safeParse(await response.json()).success)
      return null;
    if (!response.ok) throw new Error("Token verification service failed");
    body = await response.json();
  } catch (cause) {
    throw new HTTPException(503, { cause, message: "Authentication service unavailable" });
  }
  const grant = accessToken.safeParse(body);
  if (!grant.success || !grant.data.aud.includes(url.origin + "/mcp")) return null;
  if (grant.data.act !== undefined || !clients.includes(grant.data.client_id))
    throw new HTTPException(403);
  return grant.data.subject;
}

function unauthorizedMcpResponse(requestUrl: URL): Response {
  return new Response("Authentication required", {
    headers: {
      "www-authenticate": `Bearer resource_metadata="${requestUrl.origin}/.well-known/oauth-protected-resource", scope="${scopes.join(" ")}"`,
    },
    status: 401,
  });
}
