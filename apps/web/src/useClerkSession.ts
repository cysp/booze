import { useAuth, useClerk } from "@clerk/react";
import { useCallback } from "react";
export function useClerkSession(): {
  userId: string | null | undefined;
  sessionId: string | null | undefined;
  getToken: () => Promise<string | null>;
} {
  const { sessionId, userId } = useAuth();
  const clerk = useClerk();
  const getToken = useCallback(async (): Promise<string | null> => {
    // File preparation can outlive the initiating session. Ask only that
    // session for a token and check again after the asynchronous read.
    const session = clerk.session;
    if (!session || session.id !== sessionId) throw new Error("Clerk session changed");
    const token = await session.getToken();
    if (clerk.session?.id !== sessionId) throw new Error("Clerk session changed");
    return token;
  }, [clerk, sessionId]);

  return { sessionId, userId, getToken };
}
