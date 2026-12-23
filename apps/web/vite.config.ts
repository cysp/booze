// oxlint-disable import/no-default-export -- Vite discovers configuration through the default export.
import { cloudflare } from "@cloudflare/vite-plugin";
import { env } from "node:process";
import { defineConfig } from "vite";
import { browser } from "./scripts/build-cellar.ts";

import { clerkBindings } from "./scripts/clerk-config.ts";

const clerk = clerkBindings(env["VITE_CLERK_PUBLISHABLE_KEY"] ?? "", env["CLERK_OAUTH_CLIENT_IDS"]);

export default defineConfig({
  ...browser(clerk.CLERK_PUBLISHABLE_KEY),
  plugins: [
    cloudflare({ remoteBindings: false, config: { vars: clerk } }),
    {
      // Never include local Worker credentials in the release artifact.
      name: "exclude-preview-secrets",
      generateBundle: {
        order: "post",
        handler(_options, bundle) {
          delete bundle[".dev.vars"];
        },
      },
    },
  ],
});
