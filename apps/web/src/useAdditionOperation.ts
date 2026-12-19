import { useLayoutEffect, useRef } from "react";
import { additionFingerprint, additionOperationIdSchema } from "../shared/addition-operation.ts";

type PendingAddition = { readonly fingerprint: string; readonly operationId: string };

export class PendingAdditionChangedError extends Error {
  public constructor() {
    super(
      "An earlier addition is still unconfirmed. Retry its original details or check the saved catalogue. Cancel this addition before deliberately starting another.",
    );
  }
}

function storageKey(kind: "bottles" | "capture", scope: string, siteId: string): string {
  return `booze:addition:v1:${kind}:${encodeURIComponent(scope)}:${encodeURIComponent(siteId)}`;
}

export function storedAdditionId(
  kind: "bottles" | "capture",
  scope: string,
  siteId: string,
): string | undefined {
  return readPending(storageKey(kind, scope, siteId))?.operationId;
}

// Keep the receipt identity separate from editable drafts. A retry must
// reproduce the original request, including the bytes of every photo.
export function useAdditionOperation(
  kind: "bottles" | "capture",
  scope: string,
): {
  readonly operationId: (
    siteId: string,
    input: unknown,
    onPersistenceFailure?: () => void,
    expectedOperationId?: string,
  ) => Promise<string>;
  readonly clear: (siteId: string, discardDraft?: () => void) => void;
} {
  const pending = useRef(new Map<string, PendingAddition>());
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  async function operationId(
    siteId: string,
    input: unknown,
    onPersistenceFailure?: () => void,
    expectedOperationId?: string,
  ): Promise<string> {
    const key = storageKey(kind, scope, siteId);
    const fingerprint = await additionFingerprint(input);
    if (!active.current) throw new Error("The addition workspace closed.");
    const current = pending.current.get(key) ?? readPending(key);
    if (expectedOperationId !== undefined && current?.operationId !== expectedOperationId)
      throw new PendingAdditionChangedError();
    if (current !== undefined && current.fingerprint !== fingerprint)
      throw new PendingAdditionChangedError();
    const value = current ?? { fingerprint, operationId: crypto.randomUUID() };
    pending.current.set(key, value);
    try {
      sessionStorage.setItem(key, JSON.stringify(value));
    } catch {
      // An anonymous restored draft could be submitted twice after a lost acknowledgement.
      onPersistenceFailure?.();
    }
    return value.operationId;
  }

  function clear(siteId: string, discardDraft?: () => void): void {
    // A former workspace may acknowledge a request after a new one resumed it.
    if (!active.current) return;
    discardDraft?.();
    const key = storageKey(kind, scope, siteId);
    try {
      sessionStorage.removeItem(key);
    } catch {
      /* No persistent entry is available. */
    }
    pending.current.delete(key);
  }

  return { operationId, clear };
}

function readPending(key: string): PendingAddition | undefined {
  try {
    const stored: unknown = JSON.parse(sessionStorage.getItem(key) ?? "null");
    if (
      typeof stored !== "object" ||
      stored === null ||
      !("fingerprint" in stored) ||
      !("operationId" in stored)
    )
      return undefined;
    if (typeof stored.fingerprint !== "string" || !/^[a-f0-9]{64}$/u.test(stored.fingerprint))
      return undefined;
    const operationId = additionOperationIdSchema.safeParse(stored.operationId);
    return operationId.success
      ? { fingerprint: stored.fingerprint, operationId: operationId.data }
      : undefined;
  } catch {
    return undefined;
  }
}
