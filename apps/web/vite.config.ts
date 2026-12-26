// oxlint-disable import/no-default-export -- Vite discovers configuration through the default export.
import { cloudflare } from "@cloudflare/vite-plugin";
import { bindings } from "cf/config";
import { env } from "node:process";
import { defineConfig } from "vite";
import { browser } from "./scripts/build-cellar.ts";

import { clerkBindings } from "./scripts/clerk-config.ts";

const clerk = clerkBindings(env["VITE_CLERK_PUBLISHABLE_KEY"] ?? "", env["CLERK_OAUTH_CLIENT_IDS"]);

export default defineConfig({
  ...browser(clerk.CLERK_PUBLISHABLE_KEY),
  plugins: [
    cloudflare({
      remoteBindings: false,
      persistState: { path: ".wrangler/state" },
      config: (config) => ({
        ...config,
        worker: {
          ...config.worker,
          env: {
            ...config.worker.env,
            CLERK_PUBLISHABLE_KEY: bindings.text(clerk.CLERK_PUBLISHABLE_KEY),
            CLERK_OAUTH_ISSUER: bindings.text(clerk.CLERK_OAUTH_ISSUER),
            CLERK_OAUTH_CLIENT_IDS: bindings.json(clerk.CLERK_OAUTH_CLIENT_IDS),
          },
        },
      }),
    }),
  ],
});
