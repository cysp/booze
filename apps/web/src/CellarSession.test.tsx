import { render } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, it, vi } from "vitest";
import { CellarSession } from "./CellarSession.tsx";

const clerk = vi.hoisted(() => ({
  session: { id: "a", getToken: vi.fn<() => Promise<string>>() },
}));
const browser = vi.hoisted(() =>
  vi.fn<({ request }: { request: typeof fetch }) => null>(() => null),
);
vi.mock("./CellarBrowser.tsx", () => ({ CellarBrowser: browser }));
vi.mock("@clerk/react", () => ({
  ClerkProvider: ({ children }: { children: ReactNode }): ReactNode => children,
  Show: ({ children, when }: { children: ReactNode; when: string }): ReactNode =>
    when === "signed-in" ? children : null,
  ClerkLoading: () => null,
  ClerkFailed: () => null,
  RedirectToSignIn: () => null,
  UserButton: () => null,
  useClerk: () => clerk,
  useAuth: () => ({ userId: "owner", sessionId: clerk.session.id }),
}));

it("refreshes the bearer for each request and drops uploads that outlive the initiating session", async () => {
  const send = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response());
  try {
    render(<CellarSession publishableKey="fixture" />);
    const request = browser.mock.lastCall?.[0].request;
    if (!request) throw new Error("No session");
    for (const token of ["one", "two"]) {
      clerk.session.getToken.mockResolvedValueOnce(token);
      await request("/api/cellar/media", {
        method: "POST",
        headers: { "x-cellar-request-id": "upload" },
      });
      const init = send.mock.lastCall?.[1];
      expect(init?.mode).toBe("same-origin");
      expect(init?.redirect).toBe("error");
      expect(Object.fromEntries(new Headers(init?.headers))).toEqual({
        authorization: "Bearer " + token,
        "x-cellar-request-id": "upload",
      });
    }
    const pending = Promise.withResolvers<string>();
    clerk.session.getToken.mockReturnValueOnce(pending.promise);
    const upload = request("/api/cellar/media", { method: "POST" });
    Reflect.set(clerk, "session", null);
    pending.resolve("stale");
    await expect(upload).rejects.toThrow("session");
    await expect(request("/api/cellar")).rejects.toThrow("session");

    expect(send).toHaveBeenCalledTimes(2);
  } finally {
    send.mockRestore();
  }
});
