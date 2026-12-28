import { describeReceipt } from "./cellar-receipt.ts";
import { maximumActions, writeReceipt } from "../shared/cellar-change.ts";
import { uploadReceipt } from "../shared/cellar-capture.ts";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { z } from "zod";
import {
  deletePhotos,
  loadPhotos,
  PhotoSelectionUnavailable,
  savePhotos,
} from "./capture-photo-store.ts";
import {
  fresh,
  hasDraft,
  catalogueDisplay,
  type CatalogueDisplay,
  restore,
  resumed,
  reopen,
  reviewedViews,
  withoutPhotos,
  snapshot,
  stockSnapshot,
  type Draft,
  type Session,
  type Workspace,
  type Write,
} from "./cellar-intake.ts";

export const api = "/api/cellar";
export const media = api + "/media";
export function json(body: object): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
}
export const reviewsQuery = "availability=all&photos=1";

export async function inventory(
  request: typeof fetch,
  query = "",
  signal?: AbortSignal,
): Promise<Workspace> {
  const response = await request(api + "?workspace=1" + (query && "&" + query), {
    cache: "no-store",
    signal: signal ?? null,
  });
  if (!response.ok) throw new Error("Cellar unavailable.");
  const body: unknown = await response.json();
  if (query === reviewsQuery || query === "photos=1")
    return { ...snapshot.parse(body), photosLoaded: true };
  const base = stockSnapshot.parse(body);
  return { ...base, data: { ...base.data, evidence: [], readings: [], annotations: [] } };
}

// Keep optional views local to their consumer. A late response for a previous
// selection or inventory revision must never replace the current selection.
export function useWorkspaceView(
  {
    workspace,
    request,
    revision = workspace.revision,
    refresh,
  }: Pick<Cellar, "workspace" | "request"> & Partial<Pick<Cellar, "revision" | "refresh">>,
  query: string | undefined,
  selection = "",
): { data?: Workspace["data"]; failed: boolean; retry: () => void } {
  const [attempt, setAttempt] = useState(0);
  const [view, setView] = useState<{
    workspace: Workspace;
    query: string;
    selection: string;
    changed?: boolean;
    data?: Workspace["data"];
  }>();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function open(params: string) {
      const key = { workspace, query: params, selection };
      try {
        const next = await inventory(request, params, signal);
        if (signal.aborted) return;
        if (
          next.scope !== workspace.scope ||
          next.revision !== revision ||
          next.readOnly !== workspace.readOnly
        )
          setView({ ...key, changed: true });
        else setView({ ...key, data: next.data });
      } catch {
        if (!signal.aborted) setView(key);
      }
    }
    if (query === undefined) setView(undefined);
    else void open(query);
    return () => {
      controller.abort();
    };
  }, [workspace, request, query, selection, revision, attempt]);
  function retry() {
    if (view?.changed === true) {
      if (refresh) void refresh();
      else window.location.reload();
      return;
    }
    setView(undefined);
    setAttempt((n) => n + 1);
  }
  if (view?.workspace !== workspace || view.query !== query || view.selection !== selection)
    return { failed: false, retry };
  return view.data ? { data: view.data, failed: false, retry } : { failed: true, retry };
}

const rejection = z.object({
  error: z.string(),
  limit: z.string().optional(),
  index: z.int().nonnegative().optional(),
  member: z.int().nonnegative().optional(),
  winner: z
    .object({
      operationId: z.string(),
      bottleIds: z.array(z.string()),
      createdCount: z.int(),
    })
    .optional(),
});

function limitMessage(limit: string | undefined) {
  switch (limit ?? "") {
    case "actions":
      return (
        "Use at most " + maximumActions + " changes, including each bottle, new beverage and note."
      );
    case "mutations":
      return "Use at most " + maximumActions + " changes, including links to notes.";
    case "effectBytes":
      return "The history for these changes is too large. Try fewer bottles or shorter notes.";
    case "receiptBytes":
      return "The receipt would be too large. Select fewer bottles.";
    default:
      return "These changes are too large to save together. Try fewer bottles or shorter notes.";
  }
}

function rejectedMessage(
  { error, limit, index, member, winner }: z.infer<typeof rejection>,
  write: Write,
) {
  if (winner)
    return (
      "Scan already used. Added " +
      winner.createdCount +
      " and identified " +
      (winner.bottleIds.length - winner.createdCount) +
      ". Check the winning IDs. Your edits were not saved."
    );
  const messages = ["Nothing saved."];
  if (error === "limit") messages.push(limitMessage(limit));
  if (error === "stale") messages.push("The cellar changed. Review your selection again.");
  if (index !== undefined) {
    const action = write.actions[index];
    let target = "Check change " + (index + 1);
    if (member !== undefined && action?.type === "bottle" && action.kind === "update") {
      target += ", bottle " + (member + 1);
      const id = action.ids[member];
      if (id !== undefined) target += " (" + id + ")";
    }
    messages.push(target + ".");
  }
  if (messages.length === 1) messages.push("Check your selection and evidence.");
  return messages.join(" ");
}

const launch = z.object({ readingId: z.uuid() });
class MissingCapture extends Error {}
export async function loadReview(
  request: typeof fetch,
  captureId: string,
  signal?: AbortSignal,
): Promise<{ revision: string; result: z.infer<typeof resumed> }> {
  const response = await request(media + "?captureId=" + captureId, {
    cache: "no-store",
    signal: signal ?? null,
  });
  if (
    response.status === 400 &&
    rejection.safeParse(await response.json()).data?.error === "unavailable"
  )
    throw new MissingCapture();
  if (!response.ok) throw new Error("Review unavailable");
  const body = z.object({ revision: z.string(), result: resumed }).parse(await response.json());
  if (body.result.captureId !== captureId) throw new Error("Different capture");
  return body;
}
// Only unfinished choices depend on the revision the owner saw.
function atRevision(session: Session, revision: string) {
  return session.revision === revision || session.pending || hasDraft(session.draft)
    ? session
    : { ...session, revision };
}
export function useCellar(initial: Workspace, request: typeof fetch): Cellar {
  const key = "booze:cellar:2:" + initial.scope;
  const [workspace, setWorkspace] = useState(initial);
  const [refreshState, setRefreshState] = useState<"current" | "deferred" | "failed">("current");
  const deferred = refreshState !== "current";
  const catalogue = useMemo(
    () => catalogueDisplay(workspace.data.beverages),
    [workspace.data.beverages],
  );
  const [session, setSession] = useState(() => atRevision(restore(initial, key), initial.revision));
  const [message, setMessage] = useState(session.outcome?.message ?? "");
  const refreshRequired = session.draft.refreshRequired === true;
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const current = useRef(session);
  const [uploading, setUploading] = useState(false);
  const [previews, setPreviews] = useState<string[]>([]);
  useLayoutEffect(
    () => () => {
      for (const url of previews) URL.revokeObjectURL(url);
    },
    [previews],
  );

  const transfer = useRef(false);
  // An earlier request can finish after sign-in recovery remounts this workspace.
  const active = useRef(true);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const { draft, pending } = session;
  function requireActive() {
    if (!active.current) throw new Error("Cellar session closed");
  }
  function persist(value: Session, outcome?: Session["outcome"]) {
    requireActive();
    const next = { ...value, outcome };
    sessionStorage.setItem(key, JSON.stringify(next));
    current.current = next;
    setSession(next);
  }
  function recordOutcome(next: Session, outcome: NonNullable<Session["outcome"]>) {
    // Sign-in can fail on the refresh after a definitive reply. Keep the
    // result with the owner-scoped draft until the next interaction.
    persist(next, outcome);
    setMessage(outcome.message);
  }
  function edit(next: Draft) {
    if (!lock.current && !pending) {
      if (transfer.current && next.upload?.id !== current.current.draft.upload?.id) return;
      persist(
        { ...current.current, draft: next },
        next.refreshRequired === true ? current.current.outcome : undefined,
      );
    }
  }
  async function run(work: () => Promise<void>) {
    if (lock.current || transfer.current) return;
    lock.current = true;
    setBusy(true);
    setMessage("");
    try {
      await work();
    } catch {
      setMessage("Could not confirm. Check your connection and retry.");
    } finally {
      setBusy(false);
      lock.current = false;
    }
  }
  async function reload(query = "") {
    requireActive();
    const next = await inventory(request, query);
    requireActive();
    if (next.scope !== initial.scope) throw new Error("Wrong owner");
    const updated = atRevision(current.current, next.revision);
    if (updated !== current.current) persist(updated, updated.outcome);
    setWorkspace(next);
    setRefreshState("current");
    return next;
  }
  function recoverMissing(error: unknown, captureId?: string) {
    const saved = current.current;
    if (
      !(error instanceof MissingCapture) ||
      captureId === undefined ||
      saved.draft.captureId !== captureId ||
      saved.draft.claim
    )
      return false;
    // Preserve manual choices and the revision they were based on. Only
    // choices based on the missing photos have to be confirmed again.
    recordOutcome(
      { ...saved, draft: withoutPhotos({ ...saved.draft, refreshRequired: undefined }) },
      {
        message:
          "Photos no longer available. Your edits are still here. Check any choices that used those photos.",
        ids: [],
      },
    );
    return true;
  }
  async function refreshRejected() {
    const rejected = current.current;
    const { captureId } = rejected.draft;
    try {
      const latest = await reload();
      let next = rejected.draft;
      // Stock changes require explicit review. Photo changes alone do not
      // advance the revision, so recover the capture before unlocking Save.
      if (captureId !== undefined && latest.revision === rejected.revision) {
        const body = await loadReview(request, captureId);
        if (body.revision !== latest.revision) throw new Error("Cellar changed during review");
        next = reopen(next, body.result);
      }
      persist({ ...rejected, draft: { ...next, refreshRequired: undefined } }, rejected.outcome);
      setMessage(rejected.outcome?.message ?? "");
    } catch (error) {
      if (recoverMissing(error, captureId)) return;
      setMessage((rejected.outcome?.message ?? "") + " Refresh failed. Your edits are still here.");
    }
  }
  async function refreshWorkspace(query = "") {
    const outcome = current.current.outcome?.message ?? "";
    try {
      await reload(query);
      setMessage(outcome);
    } catch {
      setRefreshState("failed");
      setMessage(outcome + " Refresh failed. Try again.");
    }
  }
  async function submit(write: Write, reset: boolean) {
    if (refreshRequired || (pending && pending.write !== write)) return;
    await run(async () => {
      persist({ ...session, pending: { write, reset } });
      const response = await request(api, json(write));
      if (!response.ok) {
        const result = rejection.safeParse(await response.json());
        if (!result.success || response.status >= 500) throw new Error("Unknown result");
        const { error, winner } = result.data;
        const claim = winner
          ? { operationId: winner.operationId, ids: winner.bottleIds }
          : draft.claim;
        recordOutcome(
          {
            ...session,
            pending: undefined,
            draft: reset && error !== "limit" ? { ...draft, claim, refreshRequired: true } : draft,
          },
          {
            message: rejectedMessage(result.data, write),
            ids: winner?.bottleIds ?? [],
            operationId: winner?.operationId,
          },
        );
        if (error === "limit") return;
        if (reset) await refreshRejected();
        else await refreshWorkspace();
        return;
      }
      const ack = writeReceipt.parse(await response.json());
      const outcome = describeReceipt(
        ack,
        write,
        workspace,
        catalogue,
        refreshState === "deferred" && !pending,
      );
      recordOutcome(
        {
          revision: session.revision === write.expectedRevision ? ack.revision : session.revision,
          draft: reset ? fresh(draft.location) : draft,
        },
        outcome,
      );
      // A repeat needs only the catalogue, locations and committed revision.
      // Don't refresh the stock list until the owner actually opens it.
      if (
        reset &&
        !pending &&
        write.actions.every(
          (a) =>
            a.kind === "create" && a.type === "bottle" && typeof a.fields.beverageId === "string",
        )
      ) {
        setRefreshState("deferred");
        return;
      }
      await refreshWorkspace();
    });
  }
  async function photos(next: Draft, files?: File[]) {
    if (lock.current || pending || transfer.current) return;
    if (next.upload) {
      const upload = next.upload;
      const { id, extend, mode, localId = id, replaceId, purpose } = upload;
      if (upload.competing !== undefined) return;
      const rejected = async (response: Response, count: number) => {
        if (
          response.status === 409 &&
          next.captureId !== undefined &&
          rejection.safeParse(await response.json()).data?.error === "stale"
        ) {
          const { result } = await loadReview(request, next.captureId);
          requireActive();
          if (
            (result.requiresSelection ||
              (result.version !== undefined && result.version !== next.version)) &&
            current.current.draft.upload?.id === id
          ) {
            // A withdrawal can invalidate the selection without changing its
            // version. Keep local files until the owner chooses how to proceed.
            persist({
              ...current.current,
              draft: {
                ...current.current.draft,
                ...reviewedViews(result),
                upload: { ...upload, competing: count },
              },
            });
            setMessage("Photos changed elsewhere. Your selected files are still on this device.");
            return;
          }
        }
        setMessage(
          purpose === "find" && response.status === 400
            ? "Check your clock. Start a new search if this upload is over 15 minutes old."
            : response.status === 409
              ? "Photos changed elsewhere. Review the capture before retrying."
              : "Photo upload failed. Retry or choose another image.",
        );
      };
      const deliver = async (): Promise<z.infer<typeof uploadReceipt> | null> => {
        // Resolve uncertain publication before resending any bytes.
        const recovered = files
          ? undefined
          : await request(media + "?uploadId=" + id, { cache: "no-store" });
        if (recovered && !recovered.ok) throw new Error("Receipt unavailable");
        const prior = recovered ? await recovered.json() : null;
        if (z.object({ status: z.literal("withdrawn") }).safeParse(prior).success) {
          setMessage("Photos were withdrawn. Cancel this upload and choose a new photo.");
          return null;
        }
        const stored = uploadReceipt.safeParse(prior);
        let ack;
        if (stored.success) ack = stored.data;
        else {
          const form = new FormData();
          const selectedFiles = files ?? (await loadPhotos(localId));
          for (const file of selectedFiles) form.append("files", file);
          if (next.captureId !== undefined) form.append("captureId", next.captureId);
          requireActive();
          const response = await request(media, {
            method: "POST",
            body: form,
            headers: {
              "x-cellar-request-id": id,
              "x-cellar-purpose": purpose,
              "x-cellar-plan": JSON.stringify({
                mode,
                append: extend && next.captureId !== undefined,
                replaceId,
                version: next.version ?? null,
              }),
            },
          });
          if (!response.ok) {
            await rejected(response, selectedFiles.length);
            return null;
          }
          ack = uploadReceipt.parse(await response.json());
        }
        return ack;
      };
      const acknowledge = (ack: z.infer<typeof uploadReceipt>) => {
        const readingId = ack.selection?.readingId ?? undefined;
        const version = ack.selection?.version;
        persist({
          ...current.current,
          draft: {
            ...current.current.draft,
            upload: undefined,
            captureId: ack.captureId,
            temporary: purpose === "find",
            requiresSelection: undefined,
            evidenceIds:
              ack.selection?.ids ??
              (extend ? [...next.evidenceIds, ...ack.evidenceIds] : ack.evidenceIds),
            version,
            groups: current.current.draft.groups.map((g) =>
              g.previewUpload === id
                ? { ...g, previewUpload: undefined, selectionVersion: version }
                : g,
            ),
            readingId,
            launch: undefined,
            predecessor: undefined,
          },
        });
        const status = purpose === "find" ? "Temporary photos." : "Photos saved.";
        setMessage(
          readingId === undefined && mode === "read"
            ? status + " Recognition unavailable. Enter details manually."
            : status,
        );

        void discard(localId);
      };
      transfer.current = true;
      setUploading(true);
      setMessage("Uploading photos…");
      try {
        persist({ ...current.current, draft: next });
        if (files) {
          setPreviews(files.map((file) => URL.createObjectURL(file)));
          await savePhotos(id, files);
        }
        requireActive();
        const ack = await deliver();
        if (!ack) return;
        if (current.current.draft.upload?.id !== id) return;
        acknowledge(ack);
      } catch (error) {
        if (error instanceof PhotoSelectionUnavailable) {
          setMessage(
            "Local photos unavailable. Retry to check the upload receipt or cancel to choose again.",
          );
        } else setMessage("Could not confirm. Check your connection and retry.");
      } finally {
        transfer.current = false;
        setUploading(false);
        setPreviews([]);
      }
      return;
    }
    await run(async () => {
      if (next.launch !== undefined && next.version !== undefined) {
        persist({ ...current.current, draft: next });
        requireActive();
        const response = await request(
          media,
          json({
            requestId: next.launch,
            evidenceIds: next.evidenceIds,
            recogniseLabels: true,
            version: next.version,
            predecessor: next.predecessor ?? null,
          }),
        );
        if (!response.ok) {
          setMessage("Check the latest photo review before retrying.");
          return;
        }
        const { readingId } = launch.parse(await response.json());
        persist({
          ...current.current,
          draft: {
            ...current.current.draft,
            readingId,
            temporary: true,
            launch: undefined,
            predecessor: undefined,
          },
        });
      }
    });
  }
  async function decide(body: object, next: Draft) {
    await run(async () => {
      const response = await request(media, json(body));
      if (!response.ok) {
        setMessage("Check the latest photos and readings before trying again.");
        if ("photoId" in body) await reload(reviewsQuery);
        else if (draft.captureId !== undefined) {
          const latest = await loadReview(request, draft.captureId);
          persist({ ...session, draft: reopen(draft, latest.result) });
        }
        return;
      }
      persist({ ...session, draft: next });
      if ("photoId" in body) {
        await reload(reviewsQuery);
        setMessage("Evidence updated.");
      } else setMessage("Photos saved.");
    });
  }
  function review() {
    persist({ ...session, revision: workspace.revision });
    setMessage("");
  }
  return {
    workspace,
    catalogue,
    draft,
    pending,
    busy,
    uploading,
    previews,
    outcome: session.outcome,
    deferred,
    revision: deferred ? session.revision : workspace.revision,
    refreshRequired,
    message,
    edit,
    review,
    recoverMissing,
    photos,
    submit,
    decide,
    request,
    setMessage,
    stale: !deferred && session.revision !== workspace.revision,
    refreshFailed: refreshState === "failed",
    refresh: async (query = ""): Promise<void> =>
      run(refreshRequired ? refreshRejected : async () => refreshWorkspace(query)),
  };
}
export type Cellar = {
  workspace: Workspace;
  catalogue: CatalogueDisplay;
  draft: Draft;
  pending: Session["pending"];
  busy: boolean;
  uploading: boolean;
  previews: string[];
  outcome: Session["outcome"];
  deferred: boolean;
  refreshFailed: boolean;
  revision: string;
  message: string;
  stale: boolean;
  refreshRequired: boolean;
  edit: (draft: Draft) => void;
  review: () => void;
  recoverMissing: (error: unknown, captureId: string) => boolean;
  photos: (next: Draft, files?: File[]) => Promise<void>;
  submit: (write: Write, reset: boolean) => Promise<void>;
  decide: (body: object, next: Draft) => Promise<void>;
  request: typeof fetch;
  setMessage: (text: string) => void;
  refresh: (query?: string) => Promise<void>;
};

async function discard(id: string) {
  try {
    await deletePhotos(id);
  } catch {
    /* recovered by expiry */
  }
}
