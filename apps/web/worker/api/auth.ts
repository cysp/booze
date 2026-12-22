import { siteMemberships, users, type BoozeDatabase } from "@chikachow/booze-db";
import { verifyToken } from "@clerk/backend";
import { eq, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
type Authentication = {
  readonly request: Request;
  readonly headers: Headers;
  readonly secretKey: string | undefined;
};

// Read-only stocktaking must never provision an account as a side effect.
export async function verifiedClerkUserId({
  request,
  headers,
  secretKey,
}: Authentication): Promise<string> {
  const requestUrl = new URL(request.url);
  const devUser = headers.get("x-dev-user");
  const devUserCookie = cookieValue(headers.get("cookie"), "booze_dev_user");
  const developmentUser = devUser !== null && devUser !== "" ? devUser : devUserCookie;
  const isLocalhost = requestUrl.hostname === "localhost" || requestUrl.hostname === "127.0.0.1";

  if (
    (secretKey === undefined || secretKey === "") &&
    isLocalhost &&
    developmentUser !== null &&
    developmentUser !== ""
  ) {
    return `dev:${developmentUser}`;
  }

  if (secretKey === undefined || secretKey === "") {
    throw new HTTPException(503, { message: "Clerk is not configured" });
  }

  const token = tokenForRequest({ headers, request });

  if (token === null) {
    throw new HTTPException(401, { message: "Authentication required" });
  }

  let clerkUserId: string;
  try {
    const payload = await verifyToken(token, { secretKey });
    if (payload.sub === undefined || payload.sub === "") {
      throw new Error("Clerk token did not include a subject");
    }
    clerkUserId = payload.sub;
  } catch {
    throw new HTTPException(401, { message: "Authentication required" });
  }
  return clerkUserId;
}

function tokenForRequest({
  headers,
  request,
}: {
  readonly headers: Headers;
  readonly request: Request;
}): string | null {
  const authorizationHeader = headers.get("authorization");
  const bearerToken =
    authorizationHeader !== null && authorizationHeader.startsWith("Bearer ")
      ? authorizationHeader.slice("Bearer ".length)
      : null;

  if (bearerToken !== null && bearerToken !== "") {
    return bearerToken;
  }

  if (!allowsCookieToken({ headers, request })) {
    return null;
  }

  return cookieValue(headers.get("cookie"), "__session");
}

function allowsCookieToken({
  headers,
  request,
}: {
  readonly headers: Headers;
  readonly request: Request;
}): boolean {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return false;
  }

  const fetchSite = headers.get("sec-fetch-site");
  return fetchSite === null || fetchSite === "none" || fetchSite === "same-origin";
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
): Parameters<BoozeDatabase["batch"]>[0][number] & { toSQL(): { sql: string; params: unknown[] } } {
  return database
    .insert(siteMemberships)
    .values({
      siteId: scope.siteId,
      userId: scope.userId,
      role: sql`case when ${currentCellarOwner(scope)} then 'owner' end`,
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
