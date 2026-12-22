import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";

import { readRequestBytes } from "../api/request-body.ts";

const CLERK_OAUTH_TOKEN_VERIFY_URL =
  "https://api.clerk.com/v1/oauth_applications/access_tokens/verify";
const missingAccessToken = z.object({
  errors: z.tuple([z.object({ code: z.literal("oauth_access_token_not_found") })]),
});

type ClerkConfig = { CLERK_OAUTH_ISSUER?: string; CLERK_SECRET_KEY?: string };

export function createMcpRoutes<Env extends ClerkConfig>(
  open: (env: Env, subject: string, url: URL) => Promise<McpServer>,
): Hono<{ Bindings: Env }> {
  // The personal cellar only needs a stable subject and a renewable grant.
  const scopes = ["openid", "offline_access"];
  const routes = new Hono<{ Bindings: Env }>();
  routes
    .get("/.well-known/oauth-protected-resource", (context) => {
      const metadata = protectedResourceMetadata({
        scopes,
        issuer: context.env.CLERK_OAUTH_ISSUER,
        requestUrl: new URL(context.req.url),
      });
      return context.json(metadata);
    })
    .options("/mcp", () => new Response(null, { headers: mcpCorsHeaders(), status: 204 }))
    .all("/mcp", async (context) => {
      const requestUrl = new URL(context.req.url);
      const subject = await authenticateMcpUser(
        context.req.raw,
        context.env.CLERK_SECRET_KEY,
        requestUrl.origin + "/mcp",
      );
      if (subject === null) return unauthorizedMcpResponse(requestUrl, scopes);

      const server = await open(context.env, subject, requestUrl);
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
      const response = await transport.handleRequest(request);
      return addMcpHeaders(response);
    });
  return routes;
}

async function authenticateMcpUser(
  request: Request,
  secretKey: string | undefined,
  audience: string,
): Promise<string | null> {
  const { headers } = request;
  const devUser = headers.get("x-dev-user");
  const isLocalhost =
    new URL(request.url).hostname === "localhost" || new URL(request.url).hostname === "127.0.0.1";

  if (
    (secretKey === undefined || secretKey === "") &&
    isLocalhost &&
    devUser !== null &&
    devUser !== ""
  ) {
    return `dev:${devUser}`;
  }

  if (secretKey === undefined || secretKey === "") {
    throw new HTTPException(503, { message: "Clerk is not configured" });
  }

  const token = bearerToken(headers);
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
    if ([400, 401, 403].includes(response.status)) return null;
    if (response.status === 404 && missingAccessToken.safeParse(await response.json()).success)
      return null;
    if (!response.ok) throw new Error("Token verification service failed");
    body = await response.json();
  } catch (cause) {
    throw new HTTPException(503, { cause, message: "Authentication service unavailable" });
  }
  return clerkOAuthSubject(body, audience);
}

export function clerkOAuthSubject(body: unknown, audience: string): string | null {
  if (typeof body !== "object" || body === null) {
    return null;
  }
  if (!("aud" in body) || !Array.isArray(body.aud) || !body.aud.includes(audience)) {
    return null;
  }

  if ("subject" in body && typeof body.subject === "string" && body.subject !== "") {
    return body.subject;
  }

  if ("sub" in body && typeof body.sub === "string" && body.sub !== "") {
    return body.sub;
  }

  if ("user_id" in body && typeof body.user_id === "string" && body.user_id !== "") {
    return body.user_id;
  }

  return null;
}

function protectedResourceMetadata({
  issuer,
  scopes,
  requestUrl,
}: {
  readonly scopes: readonly string[];
  readonly issuer: string | undefined;
  readonly requestUrl: URL;
}): Record<string, unknown> {
  if (issuer === undefined || issuer.trim() === "") {
    throw new HTTPException(503, { message: "CLERK_OAUTH_ISSUER is not configured" });
  }

  return {
    resource: `${requestUrl.origin}/mcp`,
    resource_name: "Booze MCP",
    authorization_servers: [issuer.trim().replace(/\/+$/u, "")],
    bearer_methods_supported: ["header"],
    scopes_supported: scopes,
  };
}

function unauthorizedMcpResponse(requestUrl: URL, scopes: readonly string[]): Response {
  return new Response("Authentication required", {
    headers: {
      ...mcpCorsHeaders(),
      "www-authenticate": `Bearer resource_metadata="${requestUrl.origin}/.well-known/oauth-protected-resource", scope="${scopes.join(" ")}"`,
    },
    status: 401,
  });
}

function addMcpHeaders(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(mcpCorsHeaders())) {
    headers.set(name, value);
  }
  return new Response(response.body, {
    headers,
    status: response.status,
    statusText: response.statusText,
  });
}

function mcpCorsHeaders(): Record<string, string> {
  return {
    "access-control-allow-headers":
      "Authorization, Content-Type, Last-Event-ID, mcp-protocol-version, mcp-session-id, x-dev-user",
    "access-control-allow-methods": "DELETE, GET, OPTIONS, POST",
    "access-control-allow-origin": "*",
    "access-control-expose-headers": "mcp-protocol-version, mcp-session-id, WWW-Authenticate",
  };
}

function bearerToken(headers: Headers): string | null {
  const authorizationHeader = headers.get("authorization");
  const token =
    authorizationHeader !== null && authorizationHeader.startsWith("Bearer ")
      ? authorizationHeader.slice("Bearer ".length)
      : null;
  return token === null || token === "" ? null : token;
}
