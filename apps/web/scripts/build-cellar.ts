import path from "node:path";
import { build, type InlineConfig } from "vite";
import { clerkIssuer } from "./clerk-config.ts";

const web = path.resolve(import.meta.dirname, "..");

// Only the loopback harness deliberately builds without a Clerk key.
export function browser(publishableKey: string | null): InlineConfig {
  if (publishableKey !== null) clerkIssuer(publishableKey);
  return {
    root: web,
    configFile: false,
    envDir: false,
    envPrefix: [],
    publicDir: false,
    logLevel: "error",
    define: { "import.meta.env.VITE_CLERK_PUBLISHABLE_KEY": JSON.stringify(publishableKey) },
  };
}

export async function buildCellar(outDir: string, publishableKey: string | null): Promise<void> {
  await build({ ...browser(publishableKey), build: { outDir, emptyOutDir: true } });
}
