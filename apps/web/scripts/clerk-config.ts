import type { ClerkConfig } from "../worker/api/auth.ts";
import { parsePublishableKey } from "@clerk/shared/keys";

export function clerkIssuer(publishableKey: string): string {
  const key = parsePublishableKey(publishableKey);
  if (!key || /\s/u.test(publishableKey) || !/^[a-z0-9.-]+$/u.test(key.frontendApi)) {
    throw new Error("Set VITE_CLERK_PUBLISHABLE_KEY to a Clerk publishable key.");
  }
  const live = key.instanceType === "production";
  if (live && key.frontendApi !== "clerk.booze.chikachow.org") {
    throw new Error("Expected the production Clerk instance for booze.chikachow.org.");
  }
  return "https://" + key.frontendApi;
}

// The Vite plugin writes these public settings into the same release as the browser.
export function clerkBindings(
  publishableKey: string,
  clientIds = "",
): Required<Omit<ClerkConfig, "CLERK_SECRET_KEY">> {
  const issuer = clerkIssuer(publishableKey);
  const clients = clientIds.split(",").map((id) => id.trim());
  if (clients.some((id) => !/^[\w-]+$/u.test(id))) {
    throw new Error("Set CLERK_OAUTH_CLIENT_IDS to comma-separated registered client IDs.");
  }
  return {
    CLERK_PUBLISHABLE_KEY: publishableKey,
    CLERK_OAUTH_ISSUER: issuer,
    CLERK_OAUTH_CLIENT_IDS: clients,
  };
}
