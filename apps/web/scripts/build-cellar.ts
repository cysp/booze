import path from "node:path";
import { build, type InlineConfig } from "vite";

const web = path.resolve(import.meta.dirname, "..");

// Only the loopback harness deliberately builds without a Clerk key.
export function browser(publishableKey: string | null): InlineConfig {
  if (publishableKey !== null && !/^pk_(?:test|live)_[\w-]+$/u.test(publishableKey)) {
    throw new Error("Set VITE_CLERK_PUBLISHABLE_KEY to a Clerk publishable key.");
  }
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
