import { render, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, it, vi } from "vitest";
import { ClerkApp } from "./ClerkApp.tsx";
import type { AuthHeadersProvider } from "./useReadPage.ts";

const clerk = vi.hoisted(() => ({
  session: { id: "alice", getToken: vi.fn<() => Promise<string>>() },
}));
const catalogue = vi.hoisted(() =>
  vi.fn<(props: { getAuthHeaders: AuthHeadersProvider }) => null>(() => null),
);
vi.mock("./App.tsx", () => ({ Catalogue: catalogue }));
vi.mock("@clerk/react", () => ({
  ClerkProvider: ({ children }: { children: ReactNode }): ReactNode => children,
  Show: ({ children, when }: { children: ReactNode; when: string }): ReactNode =>
    when === "signed-in" ? children : null,
  RedirectToSignIn: () => null,
  UserButton: () => null,
  useClerk: () => clerk,
  useAuth: () => ({
    userId: clerk.session.id,
    sessionId: clerk.session.id,
    getToken: async () => clerk.session.getToken(),
  }),
}));

it("never supplies a new session's credentials to an earlier catalogue operation", async () => {
  const alice = clerk.session;
  alice.getToken.mockResolvedValue("alice-token");
  const view = render(<ClerkApp publishableKey="fixture" />);
  await waitFor(() => {
    expect(catalogue).toHaveBeenCalled();
  });
  const original = catalogue.mock.lastCall?.[0].getAuthHeaders;
  if (!original) throw new Error("Expected a signed-in catalogue");
  await expect(original()).resolves.toEqual({ authorization: "Bearer alice-token" });
  const pending = Promise.withResolvers<string>();
  alice.getToken.mockReturnValueOnce(pending.promise);
  const duringTokenRead = original();
  clerk.session = { id: "bob", getToken: vi.fn(async () => "bob-token") };
  pending.resolve("alice-token");
  const results = await Promise.allSettled([duringTokenRead, original()]);
  expect(results.map((result) => result.status)).toEqual(["rejected", "rejected"]);
  expect(clerk.session.getToken).not.toHaveBeenCalled();
  view.rerender(<ClerkApp publishableKey="fixture" />);
  await expect(catalogue.mock.lastCall?.[0].getAuthHeaders()).resolves.toEqual({
    authorization: "Bearer bob-token",
  });
});
