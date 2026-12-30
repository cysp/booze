import {
  ClerkFailed,
  ClerkLoading,
  ClerkProvider,
  RedirectToSignIn,
  Show,
  SignOutButton,
  UserButton,
} from "@clerk/react";
import { useCallback, useState } from "react";
import { useClerkSession } from "./useClerkSession.ts";
import { bottleUrl, linkedBottles } from "../shared/bottle-link.ts";
import { CellarBrowser } from "./CellarBrowser.tsx";

function bottleReturnUrl() {
  const ids = linkedBottles(new URL(location.href));
  return ids ? bottleUrl(location.origin, ids) : null;
}

function PersonalCellar() {
  const { sessionId, userId, getToken } = useClerkSession();
  if (typeof sessionId !== "string" || typeof userId !== "string")
    return <p role="status">Checking sign-in…</p>;
  return <SignedInCellar key={sessionId} getToken={getToken} />;
}

function SignedInCellar({ getToken }: { getToken: () => Promise<string | null> }) {
  const [denied, setDenied] = useState<401 | 403>();
  const request = useCallback<typeof fetch>(
    async (input, init) => {
      const headers = new Headers(init?.headers);
      const token = await getToken();
      if (token === null || token === "") {
        setDenied(401);
        throw new Error("No Clerk session token available");
      }
      headers.set("authorization", "Bearer " + token);
      const response = await fetch(input, {
        ...init,
        headers,
        mode: "same-origin",
        redirect: "error",
      });
      if (response.status === 401 || response.status === 403) {
        // Never interpret an auth error body as a definitive write rejection.
        setDenied(response.status);
        throw new Error("Cellar access denied");
      }
      return response;
    },
    [getToken],
  );
  if (denied)
    return (
      <main className="personal">
        <h1>
          {denied === 403 ? "This account cannot open the cellar" : "Sign-in could not be verified"}
        </h1>
        <p role="alert">
          {denied === 403
            ? "Check that you signed in with the owner’s email address."
            : "Try again or sign in again from the cellar’s own address."}
        </p>
        <p>Keep this tab open to recover any pending save.</p>
        <div className="actions">
          <button
            onClick={() => {
              setDenied(undefined);
            }}
          >
            Try again
          </button>
          <SignOutButton redirectUrl={bottleReturnUrl() ?? location.origin}>
            <button className="primary">
              {denied === 403 ? "Switch account" : "Sign out and sign in again"}
            </button>
          </SignOutButton>
        </div>
      </main>
    );
  return (
    <>
      <UserButton />
      <CellarBrowser request={request} />
    </>
  );
}

export function CellarSession({ publishableKey }: { publishableKey: string }): React.ReactElement {
  const redirectUrl = bottleReturnUrl();
  return (
    <ClerkProvider publishableKey={publishableKey}>
      <ClerkLoading>
        <p className="personal" role="status">
          Loading sign-in…
        </p>
      </ClerkLoading>
      <ClerkFailed>
        <main className="personal">
          <h1>Sign-in unavailable</h1>
          <p role="alert">Check your connection and try again.</p>
          <button
            onClick={() => {
              location.reload();
            }}
          >
            Reload
          </button>
        </main>
      </ClerkFailed>
      <Show when="signed-out">
        <p className="personal" role="status">
          Opening sign-in…
        </p>
        {redirectUrl === null ? (
          <RedirectToSignIn />
        ) : (
          <RedirectToSignIn redirectUrl={redirectUrl} />
        )}
      </Show>
      <Show when="signed-in">
        <PersonalCellar />
      </Show>
    </ClerkProvider>
  );
}
