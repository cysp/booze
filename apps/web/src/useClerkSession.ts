import { useAuth, useClerk } from "@clerk/react";
import { useCallback } from "react";
export function useClerkSession(): {
  userId: string | null | undefined;
  sessionId: string | null | undefined;
  getAuthHeaders: () => Promise<Record<string, string>>;
} {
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

  return { sessionId, userId, getAuthHeaders };
}
