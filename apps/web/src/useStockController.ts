import { useLayoutEffect, useRef, useState } from "react";
import { z } from "zod";
import {
  stockCommandSchema,
  stockReceiptSchema,
  type StockAction,
  type StockLine,
} from "../shared/stock-actions.ts";
import { correctionSchema, correctionResult, type ReceiptRack } from "../shared/receiving.ts";
import type { CatalogueOperation } from "./useCatalogue.ts";
import type { AuthHeadersProvider } from "./useReadPage.ts";
import { writeCatalogueJson } from "./writeCatalogueJson.ts";

const requestSchema = z.object({
  command: z.union([stockCommandSchema, correctionSchema]),
  description: z.string(),
  confirmation: z.string().optional(),
  rackId: z.string().optional(),
});
type Request = z.infer<typeof requestSchema>;
type Feedback = {
  readonly message: string;
  readonly rackId?: string;
  readonly siteId?: string;
  readonly receiptId?: string;
  readonly resumeRack?: string;
  readonly failed?: boolean;
  readonly retry?: Request;
  readonly undo?: Request;
};

export type StockController = {
  readonly resumeRack?: (id: string) => void;
  readonly reviewReceipt?: (bottleId?: string, rack?: ReceiptRack) => void;
  readonly correctionId?: string | undefined;
  readonly blocked: boolean;
  readonly filtered: boolean;
  readonly query: string;
  readonly feedback: Feedback | null;
  readonly dismiss: () => void;
  readonly send: (request: Request) => Promise<void>;
  readonly change: (
    siteId: string,
    description: string,
    lines: readonly StockLine[],
    action: StockAction,
    confirmation?: string,
  ) => Promise<void>;
};

const storedFeedback = z.union([
  z.object({ message: z.string(), failed: z.literal(true), retry: requestSchema }),
  z.object({ message: z.string(), undo: requestSchema }),
]);

function restore(key: string): Feedback | null {
  try {
    return storedFeedback.safeParse(JSON.parse(sessionStorage.getItem(key) ?? "null")).data ?? null;
  } catch {
    return null;
  }
}

function persist(key: string, feedback: Feedback | null): void {
  try {
    if (feedback?.retry || feedback?.undo) sessionStorage.setItem(key, JSON.stringify(feedback));
    else sessionStorage.removeItem(key);
  } catch {
    // The mounted workspace still owns Retry and Undo when storage is unavailable.
  }
}

function unconfirmed(request: Request): Feedback {
  return {
    failed: true,
    retry: request,
    message: `Could not confirm ${"undoOf" in request.command ? "Undo" : "the stock change"}. ${request.description}. Retry to check this same request.`,
  };
}

async function submit(request: Request, getAuthHeaders: AuthHeadersProvider): Promise<Feedback> {
  const { command, description } = request;
  const response = await writeCatalogueJson(
    "receiptId" in command ? "/api/receipts/correct" : "/api/stock",
    "POST",
    await getAuthHeaders(),
    command,
  );
  if (!response.ok) return failure(response, request);
  if ("receiptId" in command) {
    const { data } = z.object({ data: correctionResult }).parse(await response.json());
    if (
      data.siteId !== command.siteId ||
      data.operationId !== command.operationId ||
      data.receiptId !== command.receiptId ||
      data.received !== command.received
    )
      return unconfirmed(request);
    return {
      message: `Receipt corrected · ${data.received} received · ${data.inStock} in stock at confirmation.`,
      siteId: data.siteId,
      ...(command.rack ? { resumeRack: command.rack.rackId } : { receiptId: data.receiptId }),
    };
  }
  const { data } = z.object({ data: stockReceiptSchema }).parse(await response.json());
  if (data.operationId !== command.operationId || data.siteId !== command.siteId)
    return unconfirmed(request);
  if ("undoOf" in command) return { message: "Undone." };
  return {
    message:
      command.action.kind === "move" &&
      data.quantity !==
        command.lines.reduce((sum, line) => sum + ("quantity" in line ? line.quantity : 1), 0)
        ? `Moved ${data.quantity} ${data.quantity === 1 ? "bottle" : "bottles"}. The rest were already there.`
        : (request.confirmation ?? "Stock updated."),
    undo: {
      rackId: request.rackId,
      description,
      command: { siteId: data.siteId, operationId: crypto.randomUUID(), undoOf: data.operationId },
    },
  };
}

// The workspace is keyed by actor. A successful change can remove its own opener.
export function useStockController({
  additionScope,
  sitesLoaded,
  getAuthHeaders,
  beginOperation,
  inventoryPath,
  inInventory = true,
  writableSiteIds,
}: {
  readonly additionScope: string;
  readonly sitesLoaded: boolean;
  readonly getAuthHeaders: AuthHeadersProvider;
  readonly beginOperation: () => CatalogueOperation;
  readonly inventoryPath: string;
  readonly inInventory?: boolean;
  readonly writableSiteIds: ReadonlySet<string>;
}): StockController {
  const key = `booze:stock:v1:${encodeURIComponent(additionScope)}`;
  const [notice, setNotice] = useState<Feedback | null>(() => restore(key));
  const [correctionId, setCorrectionId] = useState<string>();
  const [pending, setPending] = useState(false);
  const active = useRef<Request | null>(null);
  const parameters = new URL(
    inInventory ? inventoryPath : "/api/bottles?status=in_stock",
    window.location.origin,
  ).searchParams;
  parameters.delete("limit");
  parameters.delete("pageToken");
  const site = notice?.retry?.command.siteId ?? notice?.undo?.command.siteId ?? notice?.siteId;
  const authorised = site === undefined || writableSiteIds.has(site);
  const feedback = authorised && !pending ? notice : null;

  function display(next: Feedback | null): void {
    persist(key, next);
    setNotice(next);
  }
  useLayoutEffect(() => {
    if (sitesLoaded && !authorised) {
      active.current = null;
      setPending(false);
      display(null);
    }
  }, [sitesLoaded, authorised, key]);
  useLayoutEffect(
    () => () => {
      active.current = null;
    },
    [key],
  );

  async function send(request: Request): Promise<void> {
    if (
      active.current ||
      (feedback?.retry && feedback.retry !== request) ||
      !writableSiteIds.has(request.command.siteId)
    )
      return;
    active.current = request;
    setPending(true);
    // Record the entire command before sending. Reload offers a deliberate retry,
    // even when the original request is an Undo or the visible query has changed.
    display(unconfirmed(request));
    const { completeMutation, setStatus } = beginOperation();
    setStatus("Updating stock…");
    try {
      let result: Feedback;
      try {
        result = await submit(request, getAuthHeaders);
      } catch {
        result = unconfirmed(request);
      }
      if (active.current !== request) return;
      display(
        request.rackId === undefined
          ? result
          : { ...result, rackId: request.rackId, siteId: request.command.siteId },
      );
      if ("receiptId" in request.command && !result.retry)
        setCorrectionId(request.command.operationId);
      if (result.retry) setStatus("");
      else await completeMutation({ refresh: "catalogue", successMessage: "" });
    } finally {
      if (active.current === request) {
        active.current = null;
        setPending(false);
      }
    }
  }

  return {
    feedback,
    correctionId,
    blocked: pending || feedback?.retry !== undefined,
    query: parameters.get("query") ?? "",
    filtered:
      parameters.has("query") || parameters.has("stock") || parameters.get("drinkQueue") === "true",
    send,
    dismiss: () => {
      display(null);
    },
    async change(siteId, description, lines, action, confirmation) {
      if (feedback?.retry) return;
      await send({
        description,
        confirmation,
        command: {
          siteId,
          filters: Object.fromEntries(parameters),
          lines,
          action,
          operationId: crypto.randomUUID(),
        },
      });
    },
  };
}

async function failure(response: Response, request: Request): Promise<Feedback> {
  const { command, description } = request;

  if (response.status === 403 || response.status === 404)
    return { failed: true, message: "Stock or edit access is no longer available." };
  if (response.status === 409)
    return {
      failed: true,
      message:
        "receiptId" in command
          ? "This receipt changed. Review the current bottles before correcting it again."
          : "Stock has changed. Check the latest inventory before trying again. " + description,
    };
  if (response.status === 422) {
    const message = "This selection is too large. Choose fewer bottles and try again.";
    try {
      const problem = z
        .object({ detail: z.string().trim().min(1) })
        .safeParse(await response.json());
      return { failed: true, message: problem.data?.detail ?? message };
    } catch {
      return { failed: true, message };
    }
  }
  if ([400, 413, 415].includes(response.status))
    return { failed: true, message: "Stock was not updated. Check the selection and try again." };
  return unconfirmed(request);
}
