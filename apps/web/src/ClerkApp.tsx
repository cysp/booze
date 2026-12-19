import { ClerkProvider, RedirectToSignIn, Show, UserButton, useAuth, useClerk } from "@clerk/react";
import { lazy, useCallback, type ReactElement } from "react";

import { CatalogueLoadBoundary } from "./LazyLoadErrorBoundary.tsx";

const Catalogue = lazy(async () => {
  const module = await import("./App.tsx");
  return { default: module.Catalogue };
});

export function ClerkApp({ publishableKey }: { readonly publishableKey: string }): ReactElement {
  return (
    <ClerkProvider publishableKey={publishableKey}>
      <Show when="signed-out">
        <RedirectToSignIn />
      </Show>
      <Show when="signed-in">
        <ClerkCatalogue />
      </Show>
    </ClerkProvider>
  );
}

function ClerkCatalogue(): ReactElement {
  const { sessionId, userId } = useAuth();
  const clerk = useClerk();
  const getAuthHeaders = useCallback(async (): Promise<Record<string, string>> => {
    // File preparation can outlive the initiating session. Ask only that
    // session for a token and check again after the asynchronous read.
    const session = clerk.session;
    if (!session || session.id !== sessionId) throw new Error("Clerk session changed");
    const token = await session.getToken();
    if (token === null || clerk.session?.id !== sessionId) {
      throw new Error("No Clerk session token available");
    }
    return { authorization: `Bearer ${token}` };
  }, [clerk, sessionId]);

  if (userId === null || userId === undefined) return <></>;
  return (
    <CatalogueLoadBoundary>
      <Catalogue
        additionScope={userId}
        authControl={<UserButton />}
        authMode="clerk"
        getAuthHeaders={getAuthHeaders}
      />
    </CatalogueLoadBoundary>
  );
}
