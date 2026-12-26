import { uploadReceipt } from "../shared/cellar-capture.ts";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { z } from "zod";
import {
  deletePhotos,
  loadPhotos,
  PhotoSelectionUnavailable,
  savePhotos,
} from "./capture-photo-store.ts";
import {
  fresh,
  catalogueDisplay,
  type CatalogueDisplay,
  restore,
  resumed,
  reopen,
  reviewedViews,
  snapshot,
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
export async function inventory(request: typeof fetch): Promise<Workspace> {
  const response = await request(api + "?workspace=1", { cache: "no-store" });
  if (!response.ok) throw new Error("Cellar unavailable.");
  return snapshot.parse(await response.json());
}
const receipt = z.object({
  changed: z.int(),
  revision: z.string(),
  created: z.array(z.object({ id: z.string(), type: z.string() })),
});
const rejection = z.object({
  error: z.string(),
  winner: z.object({ bottleIds: z.array(z.string()) }).optional(),
});

const launch = z.object({ readingId: z.uuid() });
export async function loadReview(
  request: typeof fetch,
  captureId: string,
  signal?: AbortSignal,
): Promise<{ revision: string; result: z.infer<typeof resumed> }> {
  const response = await request(media + "?captureId=" + captureId, {
    cache: "no-store",
    signal: signal ?? null,
  });
  if (!response.ok) throw new Error("Review unavailable");
  const body = z.object({ revision: z.string(), result: resumed }).parse(await response.json());
  if (body.result.captureId !== captureId) throw new Error("Different capture");
  return body;
}
export function useCellar(initial: Workspace, request: typeof fetch): Cellar {
  const key = "booze:cellar:1:" + initial.scope;
  const [workspace, setWorkspace] = useState(initial);
  const catalogue = useMemo(
    () => catalogueDisplay(workspace.data.beverages),
    [workspace.data.beverages],
  );
  const [session, setSession] = useState(() => restore(initial, key));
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
  function recordOutcome(next: Session, summary: string, bottleIds: string[]) {
    // Sign-in can fail on the refresh after a definitive reply. Keep the
    // result with the owner-scoped draft until the next interaction.
    persist(next, { message: summary, ids: bottleIds });
    setMessage(summary);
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
  async function reload() {
    requireActive();
    const next = await inventory(request);
    if (next.scope !== initial.scope) throw new Error("Wrong owner");
    setWorkspace(next);
    return next;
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
    } catch {
      setMessage("Refresh failed. Your edits are still here.");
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
        recordOutcome(
          {
            ...session,
            pending: undefined,
            draft: reset ? { ...draft, refreshRequired: true } : draft,
          },
          winner
            ? "Already added elsewhere. Recorded " +
                winner.bottleIds.length +
                ". This tab requested " +
                requestedBottles(write) +
                ". Check the winning IDs. Your edits were not saved."
            : error === "stale"
              ? "The cellar changed. Review your selection again."
              : "Nothing saved. Check your selection and evidence.",
          winner?.bottleIds ?? [],
        );
        if (reset) await refreshRejected();
        else await reload();
        return;
      }
      const ack = receipt.parse(await response.json());
      const bottles = ack.created.filter((c) => c.type === "bottle").map((c) => c.id);
      const result =
        bottles.length > 0
          ? "Added " + bottles.length + (bottles.length === 1 ? " bottle." : " bottles.")
          : ack.changed === 0
            ? "No changes."
            : "Saved.";
      recordOutcome(
        {
          revision: session.revision === write.expectedRevision ? ack.revision : session.revision,
          draft: reset ? fresh(draft.location) : draft,
        },
        result,
        bottles,
      );

      try {
        await reload();
      } catch {
        setMessage(result + " Reload to refresh the cellar.");
      }
    });
  }
  async function photos(next: Draft, files?: File[]) {
    if (lock.current || pending || transfer.current) return;
    if (next.upload) {
      const upload = next.upload;
      const { id, extend, mode, localId = id } = upload;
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
          next.find && response.status === 400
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
              "x-cellar-purpose": next.find ? "find" : "retain",
              ...(mode === undefined
                ? {}
                : {
                    "x-cellar-plan": JSON.stringify({
                      mode,
                      append: extend && next.captureId !== undefined,
                      version: next.version ?? null,
                    }),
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
        const version = ack.selection ? ack.evidenceIds[0] : undefined;
        persist({
          ...current.current,
          draft: {
            ...current.current.draft,
            upload: undefined,
            captureId: ack.captureId,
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
        setMessage(
          readingId === undefined && mode !== "keep"
            ? "Photos saved. Recognition unavailable. Enter details manually."
            : next.find
              ? "Temporary lookup."
              : "Photos saved.",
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
      if (next.launch !== undefined) {
        persist({ ...current.current, draft: next });
        requireActive();
        const response = await request(
          media,
          json({
            requestId: next.launch,
            evidenceIds: next.evidenceIds,
            recogniseLabels: true,
            ...(next.version === undefined
              ? {}
              : { version: next.version, predecessor: next.predecessor ?? null }),
          }),
        );
        if (!response.ok) {
          setMessage("Check the latest photo review before retrying.");
          return;
        }
        const { readingId } = launch.parse(await response.json());
        persist({
          ...current.current,
          draft: { ...current.current.draft, readingId, launch: undefined, predecessor: undefined },
        });
      }
    });
  }
  async function decide(body: object, next: Draft) {
    await run(async () => {
      const response = await request(media, json(body));
      if (!response.ok) {
        setMessage("Check the latest photos and readings before trying again.");
        await reload();
        return;
      }
      persist({ ...session, draft: next });
      await reload();
      setMessage("Evidence updated.");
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
    ids: session.outcome?.ids ?? [],
    refreshRequired,
    message,
    edit,
    review,
    photos,
    submit,
    decide,
    request,
    setMessage,
    stale: session.revision !== workspace.revision,
    refresh: async (): Promise<void> =>
      run(async () => {
        if (refreshRequired) await refreshRejected();
        else await reload();
      }),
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
  ids: string[];
  message: string;
  stale: boolean;
  refreshRequired: boolean;
  edit: (draft: Draft) => void;
  review: () => void;
  photos: (next: Draft, files?: File[]) => Promise<void>;
  submit: (write: Write, reset: boolean) => Promise<void>;
  decide: (body: object, next: Draft) => Promise<void>;
  request: typeof fetch;
  setMessage: (text: string) => void;
  refresh: () => Promise<void>;
};

async function discard(id: string) {
  try {
    await deletePhotos(id);
  } catch {
    /* recovered by expiry */
  }
}

function requestedBottles(write: Write) {
  if ("actions" in write)
    return write.actions.filter((a) => a.kind === "create" && a.type === "bottle").length;
  let count = 0;
  if (write.intake.proposal.intent === "add")
    for (const group of write.intake.proposal.groups)
      for (const b of group.bottles) count += b.quantity;
  return count;
}
