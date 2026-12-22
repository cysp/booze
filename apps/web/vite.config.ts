// oxlint-disable import/no-default-export -- Vite discovers configuration through the default export.
import { cloudflare } from "@cloudflare/vite-plugin";
import { env } from "node:process";
import { defineConfig } from "vite";
import { browser } from "./scripts/build-cellar.ts";

export default defineConfig({
  ...browser(env["VITE_CLERK_PUBLISHABLE_KEY"] ?? ""),
  plugins: [
    cloudflare({ remoteBindings: false }),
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
