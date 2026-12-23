import assert from "node:assert/strict";
import test from "node:test";
import { browser } from "./build-cellar.ts";
import { clerkBindings } from "./clerk-config.ts";

void test("the browser and Worker share one scoped Clerk instance and explicit client IDs", () => {
  const key = "pk_live_" + btoa("clerk.booze.chikachow.org$");
  for (const publishableKey of [key, key.replace(/[=]+$/u, "")]) {
    const bindings = clerkBindings(publishableKey, "chatgpt, codex");
    assert.deepEqual(bindings, {
      CLERK_OAUTH_ISSUER: "https://clerk.booze.chikachow.org",
      CLERK_PUBLISHABLE_KEY: publishableKey,
      CLERK_OAUTH_CLIENT_IDS: ["chatgpt", "codex"],
    });
    assert.equal(
      browser(bindings.CLERK_PUBLISHABLE_KEY).define?.[
        "import.meta.env.VITE_CLERK_PUBLISHABLE_KEY"
      ],
      JSON.stringify(publishableKey),
    );
  }
  for (const ids of ["", " ", "chatgpt,", "*", "unapproved client"])
    assert.throws(() => clerkBindings(key, ids), /CLIENT_IDS/u);
  for (const invalid of [
    "",
    "sk_live_example",
    "pk_test_nonsense",
    key + "\n",
    "pk_live_" + btoa("clerk.other.example$"),
  ]) {
    assert.throws(() => clerkBindings(invalid, "codex"), /Clerk/u);
    assert.throws(() => browser(invalid), /Clerk/u);
  }
});
