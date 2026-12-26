import assert from "node:assert/strict";
import test from "node:test";
import { env as processEnv } from "node:process";
import { generateKeyPairSync, sign } from "node:crypto";
import { createD1Client } from "@chikachow/booze-db";

import { cellarPermissionGuard, requirePersonalCellar, verifiedClerkUserId } from "./api/auth.ts";
import { asD1, migratedDatabase } from "./d1-support.ts";
import { cellarRoutes } from "./routes/cellar.ts";
const app = cellarRoutes(async () => assert.fail("unexpected program"));
using raw = migratedDatabase();
raw.exec(`INSERT INTO users(id,clerk_user_id) VALUES ('person','user_A'),('dev','dev:alice');
INSERT INTO sites(id,name) VALUES ('home','Home'),('local','Local');
INSERT INTO site_memberships(site_id,user_id,role) VALUES ('home','person','owner'),('local','dev','owner');
INSERT INTO cellar_locations(site_id,id,name) VALUES ('home','garage','Garage');`);
const DB = asD1(raw);

const url = "https://booze.chikachow.org/mcp";
const credentials = {
  DB,
  CELLAR_SITE_ID: "home",
  CELLAR_OWNER_SUBJECT: "user_A",
  CLERK_SECRET_KEY: "sk_live_fixture",
  CLERK_PUBLISHABLE_KEY: "pk_live_" + btoa("clerk.booze.chikachow.org$"),
  CLERK_OAUTH_CLIENT_IDS: ["chatgpt", "codex"],
  CLERK_OAUTH_ISSUER: "https://clerk.booze.chikachow.org",
};

const grant = {
  client_id: "chatgpt",
  expired: false,
  revoked: false,
  subject: "user_A",
  aud: [url],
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

await test("bearer auth accepts scheme casing and spaces but never forwards combined credentials", async (t) => {
  const verify = t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    assert.equal(init.body, JSON.stringify({ access_token: "case.Sensitive" }));
    return Response.json(grant);
  });
  assert.equal((await request({ authorization: "bearer   case.Sensitive" })).status, 200);
  for (const authorization of ["Bearer a, Bearer b", "Bearer a b", "Other case.Sensitive"])
    assert.equal((await request({ authorization })).status, 401);
  assert.equal(verify.mock.callCount(), 1);
});

await test("the MCP route verifies resource and exact owner again on each request", async (t) => {
  const metadata = await app.request(
    "https://booze.chikachow.org/.well-known/oauth-protected-resource",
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
    'Bearer resource_metadata="https://booze.chikachow.org/.well-known/oauth-protected-resource", scope="openid offline_access"',
  );
  const auth = { authorization: "Bearer synthetic" };
  let response = Response.json(grant);
  const verify = t.mock.method(globalThis, "fetch", async () => response);
  const allowed = await request(auth);
  assert.equal(allowed.status, 200);
  assert.match(await allowed.text(), /cellar\.read/u);
  response = Response.json(grant);
  const read = await request(auth, url, credentials, { dataset: "locations", id: "garage" });
  assert.equal(read.status, 200);
  assert.match(await read.text(), /"name":"Garage"/u);
  response = Response.json({ active: false });
  assert.equal(
    (await request(auth, url, credentials, { dataset: "locations", id: "garage" })).status,
    401,
  );
  response = Response.json({ ...grant, subject: "user_a" });
  assert.equal((await request(auth)).status, 403);
  response = Response.json({ ...grant, aud: ["https://other.example/mcp"] });
  assert.equal((await request(auth)).status, 401);
  response = Response.json({ ...grant, aud: undefined });
  assert.equal((await request(auth)).status, 401);
  response = new Response(null, { status: 500 });
  assert.equal((await request(auth)).status, 503);
  assert.equal(verify.mock.callCount(), 7);
});

await test("only a missing grant prompts sign-in on a Clerk 404 and server credential failures stay unavailable", async (t) => {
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
    Response.json(
      { errors: [{ code: "clerk_key_invalid", message: "secret detail" }] },
      { status: 401 },
    ),
    new Response(null, { status: 403 }),
    new Response("Not Found", { status: 404 }),
    Response.json({ errors: [{ code: "oauth_access_token_not_found" }] }, { status: 500 }),
  ]) {
    const unavailable = await request(auth);
    assert.equal(unavailable.status, 503);
    assert.equal(unavailable.headers.get("www-authenticate"), null);
  }
});

await test("restoring development credentials cannot reopen the hosted cellar", async (t) => {
  const previous = {
    ...credentials,
    CLERK_PUBLISHABLE_KEY: "pk_test_" + btoa("previous.clerk.accounts.dev$"),
    CLERK_SECRET_KEY: "sk_test_previous",
    CLERK_OAUTH_ISSUER: "https://previous.clerk.accounts.dev",
  };
  const verify = t.mock.method(globalThis, "fetch", async () => Response.json(grant));
  const headers = { authorization: "Bearer synthetic" };
  for (const [config, status] of [
    [previous, 403],
    [{ ...credentials, CLERK_SECRET_KEY: previous.CLERK_SECRET_KEY }, 503],
    [{ ...previous, CLERK_SECRET_KEY: credentials.CLERK_SECRET_KEY }, 503],
  ] as const) {
    assert.equal((await request(headers, url, config)).status, status);
    for (const path of ["/api/cellar?workspace=1", "/.well-known/oauth-protected-resource"]) {
      const response = await app.request(new URL(path, url).href, { headers }, config);
      assert.equal(response.status, status);
    }
  }
  assert.equal(verify.mock.callCount(), 0);
});

await test("development identities are local to both clients and disabled by a Clerk key", async () => {
  const dev = { "x-dev-user": "alice" };
  const local = "http://127.0.0.1/mcp";
  const env = { DB, CELLAR_SITE_ID: "local", CELLAR_OWNER_SUBJECT: "dev:alice" };
  assert.equal((await request(dev, local, env)).status, 200);
  const keyed = {
    ...credentials,
    CLERK_SECRET_KEY: "sk_test_fixture",
    CLERK_PUBLISHABLE_KEY: "pk_test_fixture",
  };
  assert.equal((await request(dev, local, keyed)).status, 401);
  assert.equal((await request(dev, local)).status, 403);
  assert.equal((await request(dev, url, env)).status, 503);
  const browser = async (endpoint: string, config = {}) => {
    const browserRequest = new Request(endpoint, { headers: dev });
    return verifiedClerkUserId(browserRequest, config);
  };
  assert.equal(await browser(local), "dev:alice");
  await assert.rejects(browser(url), { status: 503 });
  await assert.rejects(browser(local, keyed), { status: 401 });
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
  const subject = await verifiedClerkUserId(browser, {});
  const resolve = async () => requirePersonalCellar(database, subject, config);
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

await test("only approved clients at this resource can discover the full tool set", async (t) => {
  const auth = { authorization: "Bearer synthetic" };
  let current: unknown = grant;
  const verify = t.mock.method(globalThis, "fetch", async () => Response.json(current));
  for (const origin of ["null", "https://other.example"]) {
    assert.equal((await request({ ...auth, origin })).status, 403);
    assert.equal(
      (await app.request(url, { method: "OPTIONS", headers: { origin } }, credentials)).status,
      403,
    );
  }
  assert.equal((await request(auth, "https://booze.chikachow.workers.dev/mcp")).status, 403);
  assert.equal(
    (await request(auth, url, { ...credentials, CLERK_OAUTH_CLIENT_IDS: [] })).status,
    503,
  );
  assert.equal(verify.mock.callCount(), 0);
  for (const client_id of ["chatgpt", "codex"]) {
    current = { ...grant, client_id };
    const response = await request({ ...auth, origin: new URL(url).origin }, url, {
      ...credentials,
      IMAGE_BUCKET: {},
    });
    assert.equal(response.status, 200);
    const body = await response.text();
    for (const name of ["cellar.read", "cellar.write", "cellar.view_photo", "cellar.import_photos"])
      assert.ok(body.includes('"name":"' + name + '"'));
  }
  for (const act of [{ sub: "other" }, { sub: "user_A", act: { sub: "other" } }, null]) {
    current = { ...grant, act };
    const denied = await request(auth);
    assert.equal(denied.status, 403);
    assert.equal(denied.headers.get("www-authenticate"), null);
  }
  current = { ...grant, client_id: "Codex" };
  assert.equal((await request(auth)).status, 403);
  for (const change of [
    { client_id: undefined },
    { active: false },
    { expired: true },
    { revoked: true },
    { subject: undefined, sub: "user_A" },
  ]) {
    current = { ...grant, ...change };
    assert.equal((await request(auth)).status, 401);
  }
});

const encode = (value: object) =>
  btoa(JSON.stringify(value)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");

await test("Clerk verifies the browser session, issuer and authorised party before owner lookup", async (t) => {
  // Clerk reads the current fetch in test mode. Only the key endpoint is simulated.
  const previous = processEnv["NODE_ENV"];
  processEnv["NODE_ENV"] = "test";
  t.after(() => {
    if (previous === undefined) Reflect.deleteProperty(processEnv, "NODE_ENV");
    else processEnv["NODE_ENV"] = previous;
  });
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const kid = "browser-fixture";
  const key = { ...publicKey.export({ format: "jwk" }), kid, alg: "RS256", use: "sig" };
  const load = t.mock.method(globalThis, "fetch", async () => Response.json({ keys: [key] }));
  const now = Math.floor(Date.now() / 1000);
  const endpoint = new URL("/api/cellar?workspace=1", url);
  // Header categories from the pinned SDK's session and JWT template fixtures.
  function token(changes: object = {}, cat = "cl_B7d4PD111AAA") {
    const claims = {
      iss: credentials.CLERK_OAUTH_ISSUER,
      azp: endpoint.origin,
      sub: "user_A",
      sid: "sess_fixture",
      v: 2,
      sts: "active",
      iat: now,
      nbf: now - 5,
      exp: now + 60,
      ...changes,
    };
    const input = encode({ alg: "RS256", typ: "JWT", kid, cat }) + "." + encode(claims);
    return (
      input +
      "." +
      sign("RSA-SHA256", new TextEncoder().encode(input), privateKey).toString("base64url")
    );
  }
  const get = async (value: string) =>
    app.request(endpoint.href, { headers: { authorization: "Bearer " + value } }, credentials);
  const valid = token();
  const response = await get(valid);
  assert.equal(response.status, 200);
  assert.match(await response.text(), /Garage/u);
  assert.equal(load.mock.callCount(), 1);
  assert.equal((await get(token({ sts: undefined }))).status, 200);
  for (const changes of [
    { azp: undefined },
    { azp: "https://other.example" },
    { iss: "https://other.example" },
    { sid: undefined },
    { sts: "pending" },
    { sts: "ended" },
    { exp: now - 60 },
  ]) {
    assert.equal((await get(token(changes))).status, 401, JSON.stringify(changes));
  }
  assert.equal((await get(token({}, "cl_B7d4PD222AAA"))).status, 401);
  assert.equal((await get(token({ sub: "other" }))).status, 403);
  const cookie = "__session=" + valid;
  const media = new URL("/api/cellar/media?size=preview", url);
  for (const claims of [
    { act: { sub: "admin", sid: "sess_admin", iss: "issuer" } },
    { agt: { id: "agent_fixture", tsk: "task_fixture" } },
    { agt: {} },
  ]) {
    const delegated = token(claims);
    assert.equal((await get(delegated)).status, 403, JSON.stringify(claims));
    await assert.rejects(
      verifiedClerkUserId(
        new Request(media, { headers: { cookie: "__session=" + delegated } }),
        credentials,
      ),
      { status: 403 },
    );
  }
  assert.equal(
    await verifiedClerkUserId(
      new Request(media, { headers: { cookie, "sec-fetch-site": "same-origin" } }),
      credentials,
    ),
    "user_A",
  );
  for (const init of [
    { method: "POST", headers: { cookie } },
    { headers: { cookie, "sec-fetch-site": "cross-site" } },
    { headers: { cookie, authorization: "Bearer invalid" } },
  ]) {
    await assert.rejects(verifiedClerkUserId(new Request(media, init), credentials), {
      status: 401,
    });
  }
  load.mock.mockImplementation(async () => Response.json({ keys: [] }));
  await assert.rejects(
    verifiedClerkUserId(new Request(media, { headers: { cookie } }), {
      ...credentials,
      CLERK_SECRET_KEY: "sk_live_offline",
    }),
    { status: 503 },
  );
});
