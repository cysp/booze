import { siteMemberships, users, type BoozeDatabase } from "@chikachow/booze-db";
import { createClerkClient } from "@clerk/backend";
import { TokenVerificationErrorReason } from "@clerk/backend/errors";
import { eq, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";

export type ClerkConfig = {
  CLERK_SECRET_KEY?: string;
  CLERK_PUBLISHABLE_KEY?: string;
  CLERK_OAUTH_ISSUER?: string;
  CLERK_OAUTH_CLIENT_IDS?: string[];
};

export function isLoopback(url: URL): boolean {
  return url.hostname === "localhost" || url.hostname === "127.0.0.1";
}

// Only a development instance can use a loopback origin. Never infer a hosted
// audience or authorised party from an arbitrary Host or forwarded header.
export function clerkForRequest(
  url: URL,
  env: ClerkConfig,
): { secretKey: string; publishableKey: string; issuer: string } {
  const {
    CLERK_SECRET_KEY: secretKey,
    CLERK_PUBLISHABLE_KEY: publishableKey,
    CLERK_OAUTH_ISSUER: issuer,
  } = env;
  if (
    secretKey === undefined ||
    publishableKey === undefined ||
    issuer === undefined ||
    issuer.trim() === ""
  )
    throw new HTTPException(503);
  const live = publishableKey.startsWith("pk_live_");
  if (
    (!live && !publishableKey.startsWith("pk_test_")) ||
    !secretKey.startsWith(live ? "sk_live_" : "sk_test_")
  )
    throw new HTTPException(503);
  if (live ? url.origin !== "https://booze.chikachow.org" : !isLoopback(url)) {
    throw new HTTPException(403);
  }
  return { secretKey, publishableKey, issuer };
}

export function bearerToken(headers: Headers): string | null {
  return /^Bearer +([A-Za-z0-9._~+/-]+=*)$/iu.exec(headers.get("authorization") ?? "")?.[1] ?? null;
}

// Only forward the selected token. A cookie must never authenticate a write
// or override an explicit Authorization header, even if the header is invalid.
export async function verifiedClerkUserId(request: Request, env: ClerkConfig): Promise<string> {
  const url = new URL(request.url);
  const { headers } = request;
  if ((env.CLERK_SECRET_KEY ?? "") === "" && isLoopback(url)) {
    const header = headers.get("x-dev-user");
    const user =
      header !== null && header !== ""
        ? header
        : cookieValue(headers.get("cookie"), "booze_dev_user");
    if (user !== null) return "dev:" + user;
  }
  const { secretKey, publishableKey, issuer } = clerkForRequest(url, env);
  const token = sessionToken(request);
  if (token === null) throw new HTTPException(401, { message: "Authentication required" });

  let state;
  try {
    const clerk = createClerkClient({ secretKey, publishableKey, telemetry: { disabled: true } });
    state = await clerk.authenticateRequest(
      new Request(url.origin, {
        headers: { authorization: "Bearer " + token },
      }),
      { acceptsToken: "session_token", issuer, authorizedParties: [url.origin] },
    );
  } catch {
    throw new HTTPException(503, { message: "Authentication service unavailable" });
  }
  if (
    state.reason === "unexpected-error" ||
    state.reason === TokenVerificationErrorReason.RemoteJWKFailedToLoad ||
    state.reason === TokenVerificationErrorReason.InvalidSecretKey
  ) {
    throw new HTTPException(503, { message: "Authentication service unavailable" });
  }
  const auth = state.toAuth();
  if (
    auth?.isAuthenticated !== true ||
    !auth.sessionId ||
    !auth.userId ||
    (auth.sessionStatus !== null && auth.sessionStatus !== "active")
  ) {
    throw new HTTPException(401, { message: "Authentication required" });
  }
  // Direct browser access excludes both impersonation and Clerk agent sessions.
  if (auth.sessionClaims.act !== undefined || auth.sessionClaims["agt"] !== undefined)
    throw new HTTPException(403);
  return auth.userId;
}

function sessionToken({ headers, method }: Request): string | null {
  if (headers.has("authorization")) return bearerToken(headers);
  if (method !== "GET" && method !== "HEAD") return null;
  const fetchSite = headers.get("sec-fetch-site");
  if (fetchSite !== null && fetchSite !== "none" && fetchSite !== "same-origin") return null;
  return cookieValue(headers.get("cookie"), "__session");
}

function cookieValue(cookieHeader: string | null, name: string): string | null {
  if (cookieHeader === null) {
    return null;
  }

  for (const cookie of cookieHeader.split(";")) {
    const separatorIndex = cookie.indexOf("=");
    if (separatorIndex === -1) {
      continue;
    }

    const cookieName = cookie.slice(0, separatorIndex).trim();
    if (cookieName !== name) {
      continue;
    }

    const value = cookie.slice(separatorIndex + 1).trim();
    return value === "" ? null : value;
  }

  return null;
}

export type PersonalCellar = {
  readonly userId: string;
  readonly siteId: string;
  readonly subject: string;
};

// This scalar query returns NULL if the site becomes shared, changes owner
// or the verified subject no longer identifies its sole member.
function personalOwner(siteId: string, subject: string) {
  return sql`(select m.user_id from site_memberships m join users u on u.id=m.user_id
    where m.site_id=${siteId} and m.role='owner' and u.clerk_user_id=${subject}
      and (select count(*) from site_memberships where site_id=${siteId})=1)`;
}

function currentCellarOwner(scope: PersonalCellar): SQL {
  return sql`${personalOwner(scope.siteId, scope.subject)} = ${scope.userId}`;
}

// Always pair the row's scope with current authority, including for replay and media.
export function inPersonalCellar(scope: PersonalCellar, siteId: SQLWrapper): SQL {
  return sql`(${siteId} = ${scope.siteId} and ${currentCellarOwner(scope)})`;
}

// A denied insert fails NOT NULL before
// conflict handling. A valid membership is left untouched.
export function cellarPermissionGuard(
  database: BoozeDatabase,
  scope: PersonalCellar,
  condition: SQL = sql`1`,
): Parameters<BoozeDatabase["batch"]>[0][number] & { toSQL(): { sql: string; params: unknown[] } } {
  return database
    .insert(siteMemberships)
    .values({
      siteId: scope.siteId,
      userId: scope.userId,
      role: sql`case when ${currentCellarOwner(scope)} and ${condition} then 'owner' end`,
    })
    .onConflictDoNothing({ target: [siteMemberships.siteId, siteMemberships.userId] });
}

export async function requirePersonalCellar(
  database: BoozeDatabase,
  subject: string,
  config: { CELLAR_OWNER_SUBJECT?: string; CELLAR_SITE_ID?: string },
): Promise<PersonalCellar> {
  const { CELLAR_OWNER_SUBJECT: owner, CELLAR_SITE_ID: siteId } = config;
  if (owner === undefined || owner === "" || siteId === undefined || siteId === "") {
    throw new HTTPException(503);
  }
  if (subject !== owner) throw new HTTPException(403);
  const member = await database
    .select({ userId: users.id })
    .from(users)
    .where(eq(users.id, personalOwner(siteId, subject)))
    .get();
  if (!member) throw new HTTPException(403);
  return { userId: member.userId, siteId, subject };
}
