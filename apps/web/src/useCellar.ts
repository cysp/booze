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
const transfer = z.object({ captureId: z.uuid(), evidenceIds: z.array(z.uuid()) });
const launch = z.object({ readingId: z.uuid() });
export function useCellar(initial: Workspace, request: typeof fetch): Cellar {
  const key = "booze:cellar:1:" + initial.scope;
  const [workspace, setWorkspace] = useState(initial);
  const catalogue = useMemo(
    () => catalogueDisplay(workspace.data.beverages),
    [workspace.data.beverages],
  );
  const [session, setSession] = useState(() => restore(initial, key));
  const [message, setMessage] = useState<string>();
  const [refreshError, setRefreshError] = useState<string>();
  const refreshRequired = refreshError !== undefined;
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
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
    setSession(next);
  }
  function edit(next: Draft) {
    if (!lock.current && !pending)
      persist({ ...session, draft: next }, refreshRequired ? session.outcome : undefined);
  }
  async function run(work: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setMessage(undefined);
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
    setRefreshError(undefined);
  }
  async function recordOutcome(
    next: Session,
    summary: string,
    bottleIds: string[],
    rejectedDraft = false,
  ) {
    // Sign-in can fail on the refresh after a definitive reply. Keep the
    // result with the owner-scoped draft until the next interaction.
    persist(next, { message: summary, ids: bottleIds });
    try {
      await reload();
    } catch {
      if (rejectedDraft) setRefreshError(summary + " Refresh failed.");
      else setMessage(summary + " Reload to refresh the cellar.");
    }
  }
  async function submit(write: Write, reset: boolean) {
    if (pending && pending.write !== write) return;
    await run(async () => {
      persist({ ...session, pending: { write, reset } });
      const response = await request(api, json(write));
      if (!response.ok) {
        const result = rejection.safeParse(await response.json());
        if (!result.success || response.status >= 500) throw new Error("Unknown result");
        const { error, winner } = result.data;
        await recordOutcome(
          { ...session, pending: undefined },
          winner
            ? "Already added elsewhere. Recorded " +
                winner.bottleIds.length +
                ". This tab requested " +
                write.actions.filter((a) => a.kind === "create" && a.type === "bottle").length +
                ". Check the winning IDs. Your edits were not saved."
            : error === "stale"
              ? "The cellar changed. Review your selection again."
              : "Nothing saved. Check your selection and evidence.",
          winner?.bottleIds ?? [],
          reset,
        );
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
      await recordOutcome(
        {
          revision: session.revision === write.expectedRevision ? ack.revision : session.revision,
          draft: reset ? fresh(draft.location) : draft,
        },
        result,
        bottles,
      );
    });
  }
  async function photos(next: Draft, files?: File[]) {
    await run(async () => {
      let current = next;
      if (next.upload) {
        const { id, extend } = next.upload;
        if (files) await savePhotos(id, files);
        persist({ ...session, draft: next });
        const form = new FormData();
        try {
          for (const file of files ?? (await loadPhotos(id))) form.append("files", file);
        } catch (error) {
          if (!(error instanceof PhotoSelectionUnavailable)) throw error;
          persist({ ...session, draft: { ...next, upload: undefined } });
          setMessage(
            next.find
              ? "The local photos are unavailable. Choose photos again to search."
              : "The local photos are unavailable. Check Photos for the upload before choosing again.",
          );
          return;
        }
        if (next.captureId !== undefined) form.append("captureId", next.captureId);
        requireActive();
        const response = await request(media, {
          method: "POST",
          headers: { "x-cellar-request-id": id, "x-cellar-purpose": next.find ? "find" : "retain" },
          body: form,
        });
        if (!response.ok) {
          setMessage("Photo upload failed. Retry or choose another image.");
          return;
        }
        const stored = transfer.parse(await response.json());
        current = {
          ...next,
          captureId: stored.captureId,
          evidenceIds: [...(extend ? next.evidenceIds : []), ...stored.evidenceIds],
          readingId: undefined,
          upload: undefined,
          launch: crypto.randomUUID(),
        };
      }
      if (current.launch !== undefined) {
        persist({ ...session, draft: current });
        if (next.upload) await deletePhotos(next.upload.id);
        requireActive();
        const response = await request(
          media,
          json({
            requestId: current.launch,
            evidenceIds: current.evidenceIds,
            recogniseLabels: true,
          }),
        );
        if (response.ok) {
          const { readingId } = launch.parse(await response.json());
          persist({ ...session, draft: { ...current, readingId, launch: undefined } });
        } else
          setMessage(
            "Recognition unavailable. You can still enter details or add unidentified bottles.",
          );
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
    setMessage(undefined);
  }
  return {
    workspace,
    catalogue,
    draft,
    pending,
    busy,
    refreshRequired,
    ids: session.outcome?.ids ?? [],
    message: refreshError ?? message ?? session.outcome?.message ?? "",
    edit,
    review,
    photos,
    submit,
    decide,
    request,
    setMessage,
    stale: session.revision !== workspace.revision,
    refresh: async () => run(reload),
  };
}
export type Cellar = {
  workspace: Workspace;
  catalogue: CatalogueDisplay;
  draft: Draft;
  pending: Session["pending"];
  busy: boolean;
  refreshRequired: boolean;
  ids: string[];
  message: string;
  stale: boolean;
  edit: (draft: Draft) => void;
  review: () => void;
  photos: (next: Draft, files?: File[]) => Promise<void>;
  submit: (write: Write, reset: boolean) => Promise<void>;
  decide: (body: object, next: Draft) => Promise<void>;
  request: typeof fetch;
  setMessage: (text: string) => void;
  refresh: () => Promise<void>;
};
