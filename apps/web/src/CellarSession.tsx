import { ClerkProvider, RedirectToSignIn, Show, UserButton } from "@clerk/react";
import { useCallback } from "react";
import { useClerkSession } from "./useClerkSession.ts";
import { CellarBrowser } from "./CellarBrowser.tsx";

function PersonalCellar() {
  const { sessionId, userId, getAuthHeaders } = useClerkSession();
  const request = useCallback<typeof fetch>(
    async (input, init) => {
      const headers = new Headers(init?.headers);
      const auth = await getAuthHeaders();
      for (const [name, value] of Object.entries(auth)) headers.set(name, value);
      return fetch(input, { ...init, headers, mode: "same-origin", redirect: "error" });
    },
    [getAuthHeaders],
  );
  if (typeof sessionId !== "string" || typeof userId !== "string") return null;
  return (
    <>
      <UserButton />
      <CellarBrowser key={sessionId} request={request} />
    </>
  );
}
export function CellarSession({ publishableKey }: { publishableKey: string }): React.ReactElement {
  return (
    <ClerkProvider publishableKey={publishableKey}>
      <Show when="signed-out">
        <RedirectToSignIn />
      </Show>
      <Show when="signed-in">
        <PersonalCellar />
      </Show>
    </ClerkProvider>
  );
}
