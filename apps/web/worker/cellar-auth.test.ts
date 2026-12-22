import assert from "node:assert/strict";
import test from "node:test";
import { createD1Client } from "@chikachow/booze-db";

import { cellarPermissionGuard, requirePersonalCellar, verifiedClerkUserId } from "./api/auth.ts";
import { asD1, migratedDatabase } from "./d1-support.ts";
import { clerkOAuthSubject } from "./mcp/http.ts";
import { cellarRoutes } from "./routes/cellar.ts";
const app = cellarRoutes(async () => assert.fail("unexpected program"));
using raw = migratedDatabase();
raw.exec(`INSERT INTO users(id,clerk_user_id) VALUES ('person','user_A'),('dev','dev:alice');
INSERT INTO sites(id,name) VALUES ('home','Home'),('local','Local');
INSERT INTO site_memberships(site_id,user_id,role) VALUES ('home','person','owner'),('local','dev','owner');
INSERT INTO cellar_locations(site_id,id,name) VALUES ('home','garage','Garage');`);
const DB = asD1(raw);

const url = "https://trial.example/mcp";
const credentials = {
  DB,
  CELLAR_SITE_ID: "home",
  CELLAR_OWNER_SUBJECT: "user_A",
  CLERK_SECRET_KEY: "test-only",
  CLERK_OAUTH_ISSUER: "https://clerk.example",
};

async function request(
  headers: Record<string, string>,
  endpoint = url,
  env: object = credentials,
  args?: object,
) {
  return app.request(
    endpoint,
    {
      method: "POST",
      headers: {
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        ...headers,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        ...(args
          ? {
              method: "tools/call",
              params: { name: "cellar.read", arguments: args },
            }
          : { method: "tools/list", params: {} }),
      }),
    },
    env,
  );
}

await test("the MCP route verifies resource and exact owner again on each request", async (t) => {
  const metadata = await app.request(
    "https://trial.example/.well-known/oauth-protected-resource",
    {},
    credentials,
  );
  assert.equal(metadata.status, 200);
  assert.deepEqual(await metadata.json(), {
    resource: url,
    resource_name: "Booze MCP",
    authorization_servers: [credentials.CLERK_OAUTH_ISSUER],
    bearer_methods_supported: ["header"],
    scopes_supported: ["openid", "offline_access"],
  });
  const missing = await request({ "x-dev-user": "user_A", cookie: "__session=wrong" });
  assert.equal(missing.status, 401);
  assert.equal(
    missing.headers.get("www-authenticate"),
    'Bearer resource_metadata="https://trial.example/.well-known/oauth-protected-resource", scope="openid offline_access"',
  );
  const auth = { authorization: "Bearer synthetic" };
  let response = Response.json({ subject: "user_A", aud: [url] });
  const verify = t.mock.method(globalThis, "fetch", async () => response);
  const allowed = await request(auth);
  assert.equal(allowed.status, 200);
  assert.match(await allowed.text(), /cellar\.read/u);
  response = Response.json({ subject: "user_A", aud: [url] });
  const read = await request(auth, url, credentials, { dataset: "locations", id: "garage" });
  assert.equal(read.status, 200);
  assert.match(await read.text(), /"name":"Garage"/u);
  response = new Response(null, { status: 401 });
  assert.equal(
    (await request(auth, url, credentials, { dataset: "locations", id: "garage" })).status,
    401,
  );
  response = Response.json({ subject: "user_a", aud: [url] });
  assert.equal((await request(auth)).status, 403);
  response = Response.json({ subject: "user_A", aud: ["https://other.example/mcp"] });
  assert.equal((await request(auth)).status, 401);
  response = Response.json({ subject: "user_A" });
  assert.equal((await request(auth)).status, 401);
  response = new Response(null, { status: 500 });
  assert.equal((await request(auth)).status, 503);
  assert.equal(verify.mock.callCount(), 7);
});

await test("only Clerk's missing access token response turns a 404 into a sign-in challenge", async (t) => {
  const auth = { authorization: "Bearer synthetic-invalid" };
  let response = Response.json(
    { errors: [{ code: "oauth_access_token_not_found", message: "provider detail" }] },
    { status: 404 },
  );
  t.mock.method(globalThis, "fetch", async () => response);
  const rejected = await request(auth);
  assert.equal(rejected.status, 401);
  assert.equal(
    rejected.headers.get("www-authenticate"),
    (await request({})).headers.get("www-authenticate"),
  );
  assert.equal(await rejected.text(), "Authentication required");

  for (response of [
    Response.json({ errors: [{ code: "route_not_found" }] }, { status: 404 }),
    new Response("Not Found", { status: 404 }),
    Response.json({ errors: [{ code: "oauth_access_token_not_found" }] }, { status: 500 }),
  ]) {
    const unavailable = await request(auth);
    assert.equal(unavailable.status, 503);
    assert.equal(unavailable.headers.get("www-authenticate"), null);
  }
});

await test("development identities are local to both clients and disabled by a Clerk key", async () => {
  const dev = { "x-dev-user": "alice" };
  const local = "http://127.0.0.1/mcp";
  const env = { DB, CELLAR_SITE_ID: "local", CELLAR_OWNER_SUBJECT: "dev:alice" };
  assert.equal((await request(dev, local, env)).status, 200);
  assert.equal((await request(dev, local)).status, 401);
  assert.equal((await request(dev, url, env)).status, 503);
  const browser = async (endpoint: string, secretKey?: string) => {
    const browserRequest = new Request(endpoint, { headers: dev });
    return verifiedClerkUserId({
      request: browserRequest,
      headers: browserRequest.headers,
      secretKey,
    });
  };
  assert.equal(await browser(local), "dev:alice");
  await assert.rejects(browser(url), { status: 503 });
  await assert.rejects(browser(local, "test-only"), { status: 401 });
});

await test("one configured cellar uses exact existing identities and current sole ownership", async (t) => {
  const db = migratedDatabase();
  t.after(() => {
    db.close();
  });
  db.exec(`
    INSERT INTO users (id, clerk_user_id) VALUES ('legacy/棚', 'dev:Alice'), ('other', 'dev:alice');
    INSERT INTO sites (id, name) VALUES (' home ', 'Garage'), ('home', 'Garage'), ('shared', 'Garage');
    INSERT INTO site_memberships (site_id, user_id, role) VALUES
      (' home ', 'legacy/棚', 'owner'), ('home', 'other', 'owner'),
      ('shared', 'legacy/棚', 'owner'), ('shared', 'other', 'viewer');
    PRAGMA query_only = ON;
  `);
  const database = createD1Client(asD1(db));
  const config = { CELLAR_OWNER_SUBJECT: "dev:Alice", CELLAR_SITE_ID: " home " };
  const browser = new Request("http://localhost/api", { headers: { "x-dev-user": "Alice" } });
  const subject = await verifiedClerkUserId({
    request: browser,
    headers: browser.headers,
    secretKey: undefined,
  });
  const oauth = clerkOAuthSubject({ subject: "dev:Alice", aud: [url] }, url);
  assert.ok(oauth !== null);
  const resolve = async () => requirePersonalCellar(database, oauth, config);
  assert.deepEqual(await requirePersonalCellar(database, subject, config), {
    subject,
    userId: "legacy/棚",
    siteId: " home ",
  });
  assert.deepEqual(await resolve(), { subject, userId: "legacy/棚", siteId: " home " });
  await assert.rejects(requirePersonalCellar(database, "dev:alice", config), { status: 403 });
  await assert.rejects(
    requirePersonalCellar(database, subject, { ...config, CELLAR_OWNER_SUBJECT: "dev:alice" }),
    { status: 403 },
  );
  for (const site of ["missing", "home", "shared"]) {
    await assert.rejects(
      requirePersonalCellar(database, subject, { ...config, CELLAR_SITE_ID: site }),
      { status: 403 },
    );
  }
  for (const incomplete of [{ CELLAR_OWNER_SUBJECT: subject }, { CELLAR_SITE_ID: " home " }]) {
    await assert.rejects(requirePersonalCellar(database, subject, incomplete), { status: 503 });
  }
  const scope = await resolve();
  const guard = cellarPermissionGuard(database, scope);
  db.exec("PRAGMA query_only = OFF");
  await database.batch([guard]);
  const denied = async () => {
    await assert.rejects(resolve(), { status: 403 });
    await assert.rejects(
      database.batch([guard]),
      /NOT NULL constraint failed: site_memberships.role/u,
    );
  };
  db.exec("INSERT INTO site_memberships (site_id,user_id,role) VALUES (' home ','other','owner')");
  await denied();
  db.exec("DELETE FROM site_memberships WHERE site_id = ' home ' AND user_id = 'other'");
  assert.deepEqual(await resolve(), { subject, userId: "legacy/棚", siteId: " home " });
  for (const role of ["editor", "viewer"]) {
    db.prepare("UPDATE site_memberships SET role = ? WHERE site_id = ' home '").run(role);
    await denied();
  }
  db.exec("DELETE FROM site_memberships WHERE site_id = ' home '");
  await denied();
});
