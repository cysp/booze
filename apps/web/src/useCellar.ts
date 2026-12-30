import { bottleSummary } from "../shared/cellar-bottle.ts";
import {
  catalogueDisplay,
  locationNames,
  type CatalogueDisplay,
} from "../shared/cellar-catalogue.ts";
import { stockCounts } from "./cellar-stock.ts";
import { confirmCommand, describeReceipt } from "./cellar-receipt.ts";
import { maximumActions, writeReceipt, type CellarAction } from "../shared/cellar-change.ts";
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
  type Submission,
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

async function workspaceResponse(
  request: typeof fetch,
  query = "",
  signal?: AbortSignal,
): Promise<unknown> {
  const response = await request(api + "?workspace=1" + (query && "&" + query), {
    cache: "no-store",
    signal: signal ?? null,
  });
  if (!response.ok) throw new Error("Cellar unavailable.");
  return response.json();
}
export async function inventory(
  request: typeof fetch,
  query = "",
  signal?: AbortSignal,
): Promise<Workspace> {
  const body = await workspaceResponse(request, query, signal);
  if (query === reviewsQuery || query === "photos=1") return snapshot.parse(body);
  const base = stockSnapshot.parse(body);
  return { ...base, data: { ...base.data, evidence: [], readings: [] } };
}

const photoLinks = snapshot.extend({
  data: z.object({
    evidence: z.array(
      snapshot.shape.data.shape.evidence.element.pick({ id: true, bottleIds: true }),
    ),
  }),
});
async function loadLinks(request: typeof fetch, query: string, signal: AbortSignal) {
  return photoLinks.parse(await workspaceResponse(request, query, signal));
}
type ViewContext = Pick<Cellar, "workspace" | "request"> &
  Partial<Pick<Cellar, "revision" | "refresh">>;
type ViewHeader = Pick<Workspace, "scope" | "revision" | "readOnly">;
export function sameWorkspace(
  workspace: Workspace,
  next: ViewHeader,
  revision = workspace.revision,
): boolean {
  return (
    next.scope === workspace.scope &&
    next.readOnly === workspace.readOnly &&
    next.revision === revision
  );
}
type View<T> = { data?: T; failed: boolean; retry: () => void };
export function useWorkspaceView(
  cellar: ViewContext,
  query: string | undefined,
): View<Workspace["data"]> {
  return useView(cellar, query, inventory);
}
export function useCaptureReview(cellar: Cellar): {
  loading: boolean;
  failed: boolean;
  corrections: CaptureContext["corrections"] | undefined;
} {
  const { draft, capture, restoreReview } = cellar;
  const known = capture?.captureId === draft.captureId;
  const requested =
    known ||
    cellar.pending ||
    cellar.refreshRequired ||
    cellar.stale ||
    (draft.upload && draft.upload.competing?.reviewed !== true)
      ? undefined
      : draft.captureId;
  const context = useView(cellar, requested, loadReview);
  useLayoutEffect(() => {
    if (context.data) restoreReview(context.data);
  }, [context.data, restoreReview]);
  const loading = requested !== undefined && !context.failed;
  return { loading, failed: context.failed, corrections: known ? capture?.corrections : undefined };
}
export function usePhotoLinks(
  cellar: Cellar,
  query: string | undefined,
): View<z.infer<typeof photoLinks>["data"]> {
  return useView(cellar, query, loadLinks);
}

// Keep optional views local to their consumer. A late response for a previous
// selection or inventory revision must never replace the current selection.
function useView<T>(
  { workspace, request, revision = workspace.revision, refresh }: ViewContext,
  query: string | undefined,
  load: (
    request: typeof fetch,
    query: string,
    signal: AbortSignal,
  ) => Promise<ViewHeader & { data: T }>,
): View<T> {
  const [attempt, setAttempt] = useState(0);
  const [view, setView] = useState<{
    workspace: Workspace;
    query: string;
    changed?: boolean;
    data?: T;
  }>();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function open(params: string) {
      const key = { workspace, query: params };
      try {
        const next = await load(request, params, signal);
        if (signal.aborted) return;
        if (sameWorkspace(workspace, next, revision)) setView({ ...key, data: next.data });
        else setView({ ...key, changed: true });
      } catch {
        if (!signal.aborted) setView(key);
      }
    }
    if (query === undefined) setView(undefined);
    else void open(query);
    return () => {
      controller.abort();
    };
  }, [workspace, request, query, revision, attempt, load]);
  function retry() {
    if (view?.changed === true) {
      if (refresh) void refresh();
      else window.location.reload();
      return;
    }
    setView(undefined);
    setAttempt((n) => n + 1);
  }
  if (view?.workspace !== workspace || view.query !== query) return { failed: false, retry };
  return view.data === undefined
    ? { failed: true, retry }
    : { data: view.data, failed: false, retry };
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

async function rejectedWrite(response: Response) {
  if (response.status >= 500) throw new Error("Unknown result");
  const problem = rejection.parse(await response.json());
  // A generic proxy rejection does not settle an earlier uncertain delivery.
  if (response.status === 413 && (problem.error !== "limit" || problem.limit === undefined))
    throw new Error("Unknown limit");
  return problem;
}

async function staleSelection(response: Response) {
  return (
    response.status === 409 && rejection.safeParse(await response.json()).data?.error === "stale"
  );
}

function limitMessage(limit: string | undefined) {
  switch (limit ?? "") {
    case "actions":
      return (
        "Use at most " + maximumActions + " changes, including each bottle, new beverage and note."
      );
    case "mutations":
      return "Use at most " + maximumActions + " changes, including links to notes.";
    case "requestBytes":
      return "The request is too large. Shorten the description or save fewer changes together.";
    case "effectBytes":
      return "The history for these changes is too large. Try fewer bottles or shorter notes.";
    case "receiptBytes":
      return "The receipt would be too large. Select fewer bottles.";
    default:
      return "These changes are too large to save together. Try fewer bottles or shorter notes.";
  }
}

function isRepeat(write: Submission) {
  return (
    "command" in write &&
    write.command === "register_bottles" &&
    write.arguments.entries.every(
      (e) => "add" in e.action && e.beverage !== null && "id" in e.beverage,
    )
  );
}
// Only keep the editable fields for a rejected stock or location form.
function editableAction(write: Submission): CellarAction | undefined {
  if (!("command" in write)) return write.actions[0];
  if (write.command === "edit_locations") {
    const change = write.arguments.changes[0];
    if (!change) return undefined;
    if ("create" in change) return { kind: "create", type: "location", fields: change.create };
    return {
      kind: "update",
      type: "location",
      id: change.rename.id,
      fields: { name: change.rename.name },
    };
  }
  if (write.command !== "change_bottles") return undefined;
  const first = write.arguments.changes[0];
  if (!first || !("bottleIds" in first.target)) return undefined;
  const { action } = first;
  if (!("set" in action || "restore" in action)) return undefined;
  const fields =
    "restore" in action
      ? action
      : { locationId: action.set.locationId, reservedFor: action.set.reservedFor };
  return { kind: "update", type: "bottle", ids: first.target.bottleIds, fields };
}
export type BottleEdit = { kind: "move" | "reserve"; value: string };

export function rejectedBottle(
  edit: CellarAction | undefined,
): (BottleEdit & { id: string }) | null {
  if (edit?.type !== "bottle" || edit.kind !== "update" || edit.ids.length !== 1) return null;
  const { locationId, reservedFor } = edit.fields;
  const [id] = edit.ids;
  if (id === undefined) return null;
  if (locationId === null || typeof locationId === "string")
    return { id, kind: "move" as const, value: locationId ?? "" };
  if (typeof reservedFor === "string") return { id, kind: "reserve" as const, value: reservedFor };
  return null;
}
function rejectionOutcome(
  problem: z.infer<typeof rejection>,
  action: CellarAction | undefined,
  beveragesSaved: boolean,
): NonNullable<Session["outcome"]> {
  const { error, index, limit, member } = problem;
  if (
    action?.type === "bottle" &&
    action.kind === "update" &&
    action.fields.restore?.corrects !== undefined &&
    action.ids[0] !== undefined
  ) {
    if (error === "stale")
      return {
        message: "The cellar changed. Nothing undone. Check Stock before trying Undo again.",
        ids: [],
        undo: { id: action.ids[0], corrects: action.fields.restore.corrects },
      };
    return { message: "Could not undo this drink. Check the bottle’s history.", ids: [] };
  }
  const messages = [
    beveragesSaved ? "Beverages saved. Bottle changes were not saved." : "Nothing saved.",
  ];
  if (error === "limit") messages.push(limitMessage(limit));
  if (error === "stale") messages.push("The cellar changed. Review your selection again.");
  if (index !== undefined)
    messages.push(
      "Check change " +
        (index + 1) +
        (member === undefined ? "" : ", bottle " + (member + 1)) +
        ".",
    );
  if (messages.length === 1) messages.push("Check your selection and evidence.");
  return { message: messages.join(" "), ids: [] };
}

const launch = z.object({ readingId: z.uuid() });
class MissingCapture extends Error {}
const browserReview = resumed.extend({
  corrections: z.array(z.object({ id: z.string(), text: z.string() })),
});
type CaptureContext = Pick<z.infer<typeof browserReview>, "captureId" | "corrections">;
export async function loadReview(
  request: typeof fetch,
  captureId: string,
  signal?: AbortSignal,
): Promise<ViewHeader & { data: z.infer<typeof browserReview> }> {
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
  const body = z
    .object({
      scope: z.string(),
      readOnly: z.boolean().optional(),
      revision: z.string().nullable(),
      result: browserReview,
    })
    .parse(await response.json());
  if (body.result.captureId !== captureId) throw new Error("Different capture");
  return { scope: body.scope, readOnly: body.readOnly, revision: body.revision, data: body.result };
}
// Only unfinished choices depend on the revision the owner saw.
function atRevision(session: Session, revision: string | null) {
  return session.revision === revision || session.pending || hasDraft(session.draft)
    ? session
    : { ...session, revision };
}
function selectionSummary(workspace: Workspace) {
  const names = locationNames(workspace.data.locations);
  return (id: string) => {
    const b = workspace.data.bottles.find((bottle) => bottle.id === id);
    return (
      b && {
        text: bottleSummary(b, names.get(b.locationId ?? "") ?? "Unplaced"),
        reserved: b.reserved,
      }
    );
  };
}
function changedChoices({ draft, revision }: Session, original: Workspace, latest: Workspace) {
  const previous = original.revision === revision ? original : undefined;
  const messages = new Set<string>();
  const beforeBottle = previous && selectionSummary(previous);
  const afterBottle = selectionSummary(latest);
  for (const [index, group] of draft.groups.entries()) {
    const id = group.beverage;
    const before = previous?.data.beverages.find((v) => v.id === id);
    const after = latest.data.beverages.find((v) => v.id === id);
    if (!previous && after) messages.add("Group " + (index + 1) + " · Check “" + after.name + "”.");
    if (before && JSON.stringify(before) !== JSON.stringify(after)) {
      messages.add(
        after
          ? "Catalogue entry changed to “" + after.name + "” during refresh."
          : "A selected beverage was removed.",
      );
    }
    for (const bottleId of group.existing?.selected ?? []) {
      const from = beforeBottle?.(bottleId);
      const to = afterBottle(bottleId);
      if (!to || from?.text === to.text) continue;
      const groupLabel = "Group " + (index + 1) + " · ";
      if (from) {
        const event = to.reserved && !from.reserved ? "was reserved" : "changed";
        messages.add(
          groupLabel +
            "Selected bottle " +
            event +
            " during refresh. " +
            from.text +
            " → " +
            to.text,
        );
      } else messages.add(groupLabel + "Check selected bottle · " + to.text);
    }
  }
  return [...messages];
}

export function useCellar(initial: Workspace, request: typeof fetch): Cellar {
  const key = "booze:cellar:3:" + initial.scope;
  const [workspace, setWorkspace] = useState(initial);
  const [refreshState, setRefreshState] = useState<"current" | "deferred" | "preparing" | "failed">(
    "current",
  );
  const deferred = refreshState !== "current";
  const preparing = refreshState === "preparing";
  const [capture, setCapture] = useState<CaptureContext>();
  const counts = useMemo(() => stockCounts(workspace.data.bottles), [workspace.data.bottles]);
  const catalogue = useMemo(
    () => catalogueDisplay(workspace.data.beverages),
    [workspace.data.beverages],
  );
  const [session, setSession] = useState(() => atRevision(restore(initial, key), initial.revision));
  const [message, setMessage] = useState(session.outcome?.message ?? "");
  // A changed revision remounts the sheet. Keep this warning scoped to the
  // requested bottle without displacing any save receipt.
  const [changedHistory, setChangedHistory] = useState<string>();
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
  function recordOutcome(
    next: Session,
    outcome: NonNullable<Session["outcome"]>,
    action?: CellarAction,
  ) {
    // Only the targeted sheet may display a stock edit's outcome. Keep a
    // description for Undo before the consumed bottle leaves the workspace.
    if (action?.type === "bottle" && action.kind === "update" && action.ids.length === 1)
      outcome.bottleId = action.ids[0];
    const undo = outcome.undo;
    if (undo) {
      const b = workspace.data.bottles.find((item) => item.id === undo.id);
      if (b) {
        const title = catalogue.get(b.beverageId ?? "")?.title ?? "Unidentified";
        const place = locationNames(workspace.data.locations).get(b.locationId ?? "") ?? "Unplaced";
        undo.label = title + " · " + bottleSummary(b, place);
      }
    }
    // Sign-in can fail on the refresh after a definitive reply. Keep the
    // result with the owner-scoped draft until the next interaction.
    persist(next, outcome);
    setMessage(outcome.message);
  }
  function edit(next: Draft) {
    if ((!lock.current || preparing) && !pending) {
      if (transfer.current && next.upload?.id !== current.current.draft.upload?.id) return;
      if (current.current.outcome && next.refreshRequired !== true) setMessage("");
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
    requireActive();
    if (next.scope !== initial.scope) throw new Error("Wrong owner");
    const updated = atRevision(current.current, next.revision);
    if (updated !== current.current) persist(updated, updated.outcome);
    setCapture(undefined);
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
          (saved.draft.refreshRequired === true && saved.outcome
            ? saved.outcome.message + " "
            : "") +
          "Photos no longer available. Your edits are still here. Check any choices that used those photos.",
        ids: [],
      },
    );
    return true;
  }
  async function currentReview(id: string, refreshed?: Workspace) {
    const body = await loadReview(request, id);
    requireActive();
    // A media conflict can also reveal newer stock. Only carry forward
    // choices we could compare, never an outstanding inventory request.
    const latest = refreshed ?? (body.revision === workspace.revision ? workspace : await reload());
    if (!sameWorkspace(latest, body)) throw new Error("Cellar changed during review");
    const saved = current.current;
    const detail =
      !refreshed && latest !== workspace ? changedChoices(saved, workspace, latest) : [];
    if (
      !refreshed &&
      latest !== workspace &&
      !saved.pending &&
      saved.revision === workspace.revision &&
      detail.length === 0
    )
      persist({ ...saved, revision: latest.revision }, saved.outcome);
    setCapture(body.data);
    return { selection: body.data, detail };
  }
  async function refreshRejected() {
    const rejected = current.current;
    const { captureId } = rejected.draft;
    try {
      const latest = await reload();
      // Record the comparison while the original workspace is still known.
      // A failed photo refresh or a reload must not erase these warnings.
      const detail = changedChoices(rejected, workspace, latest);
      const outcome = rejected.outcome && {
        ...rejected.outcome,
        message: [rejected.outcome.message, ...detail].join(" "),
      };
      if (captureId !== undefined && detail.length > 0) persist(rejected, outcome);
      const next =
        captureId === undefined
          ? rejected.draft
          : reopen(rejected.draft, (await currentReview(captureId, latest)).selection);
      persist(
        { ...rejected, revision: latest.revision, draft: { ...next, refreshRequired: undefined } },
        outcome,
      );
      setMessage(outcome?.message ?? "");
    } catch (error) {
      if (recoverMissing(error, captureId)) return;
      setMessage(
        (current.current.outcome?.message ?? "") + " Refresh failed. Your edits are still here.",
      );
    }
  }
  async function refreshWorkspace() {
    try {
      await reload();
      setMessage(current.current.outcome?.message ?? "");
    } catch {
      setRefreshState("failed");
      const outcome = current.current.outcome;
      setMessage(
        outcome?.revision === undefined
          ? (outcome?.message ?? "") + " Refresh failed. Try again."
          : outcome.message + " · Stock unavailable",
      );
    }
  }
  async function handleRejection(write: Submission, reset: boolean, response: Response) {
    if (!("command" in write) && response.status === 503) {
      setMessage(
        "Earlier save unconfirmed. Wait for the release to finish and recover again. Check Stock and history in another tab before repeating anything.",
      );
      return;
    }
    const problem = await rejectedWrite(response);
    const { error } = problem;
    const action = reset ? undefined : editableAction(write);
    recordOutcome(
      {
        ...session,
        pending: undefined,
        draft: reset && error !== "limit" ? { ...draft, refreshRequired: true } : draft,
      },
      {
        ...rejectionOutcome(problem, action, reset && draft.beveragesSaved === true),
        // Keep only the editable action with the owner-scoped message.
        // A definitive conflict never reuses its previous request key.
        rejectedEdit: error === "stale" ? action : undefined,
      },
      action,
    );
    if (error === "limit") return;
    if (reset) await refreshRejected();
    else await refreshWorkspace();
  }
  async function submit(write: Submission, reset: boolean) {
    if (refreshRequired || (pending && pending.write !== write)) return;
    await run(async () => {
      persist({ ...session, pending: { write, reset } });
      const response = await request(api, json(write));
      if (!response.ok) {
        await handleRejection(write, reset, response);
        return;
      }
      const reply: unknown = await response.json();
      const { outcome, draft: remaining } =
        "command" in write
          ? confirmCommand(write, reply, workspace, draft)
          : {
              outcome: describeReceipt(writeReceipt.parse(reply), write, workspace),
              draft: undefined,
            };
      const expected =
        "command" in write ? write.arguments.expectedRevision : write.expectedRevision;
      if (outcome.revision === undefined) throw new Error("Missing revision");
      recordOutcome(
        {
          revision: reset || session.revision === expected ? outcome.revision : session.revision,
          draft: remaining ?? (reset ? fresh(draft.location) : draft),
        },
        outcome,
        reset ? undefined : editableAction(write),
      );
      if (reset && !pending && isRepeat(write)) {
        setRefreshState("deferred");
        return;
      }
      // Keep quantity, size and text editable while the new catalogue or
      // changed identities load. Dependent choices wait for that snapshot.
      if (reset) setRefreshState("preparing");
      await refreshWorkspace();
    });
  }
  async function photos(next: Draft, files?: File[]) {
    if (lock.current || pending || transfer.current) return;
    if (next.upload) {
      const upload = next.upload;
      const { id, extend, mode, localId = id, replaceId, purpose } = upload;
      const reviewConflict = async (captureId: string, count: number) => {
        const { selection, detail } = await currentReview(captureId);
        if (current.current.draft.upload?.id !== id) return;
        persist({
          ...current.current,
          draft: {
            ...current.current.draft,
            ...reviewedViews(selection),
            upload: { ...upload, competing: { count, reviewed: true } },
          },
        });
        setMessage(
          [
            "Photos changed elsewhere. Your selected files are still on this device.",
            ...detail,
          ].join(" "),
        );
      };
      if (upload.competing) {
        const { count, reviewed } = upload.competing;
        const { captureId } = next;
        if (!reviewed && captureId !== undefined)
          await run(async () => reviewConflict(captureId, count));
        return;
      }
      const rejected = async (response: Response, count: number) => {
        if (next.captureId !== undefined && (await staleSelection(response))) {
          // This transfer was definitively rejected. If review is interrupted,
          // only refresh the selection, never send these files again on retry.
          persist({
            ...current.current,
            draft: {
              ...current.current.draft,
              upload: { ...upload, competing: { count, reviewed: false } },
            },
          });
          await reviewConflict(next.captureId, count);
          return;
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
        // A just-created capture cannot have earlier corrections at this revision.
        // Resume and recovery must still load them.
        if (files && next.captureId === undefined)
          setCapture({ captureId: ack.captureId, corrections: [] });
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
        if (!ack) {
          if (!current.current.draft.upload?.competing) setCapture(undefined);
          return;
        }
        if (current.current.draft.upload?.id !== id) return;
        acknowledge(ack);
      } catch (error) {
        // A lost response can leave a historical receipt. Recheck the live
        // selection once the owner resolves or cancels this upload.
        setCapture(undefined);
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
            captureId: next.captureId,
            requestId: next.launch,
            evidenceIds: next.evidenceIds,
            recogniseLabels: true,
            version: next.version,
            predecessor: next.predecessor ?? null,
          }),
        );
        if (!response.ok) {
          if (next.captureId !== undefined && (await staleSelection(response))) {
            await refreshPhotos(
              { ...next, launch: undefined, predecessor: undefined },
              next.captureId,
            );
          } else setMessage("Check the latest photo review before retrying.");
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
  async function refreshPhotos(local: Draft, captureId: string) {
    const notice = "Check the latest photos and readings before trying again.";
    try {
      const { selection, detail } = await currentReview(captureId);
      recordOutcome(
        { ...current.current, draft: reopen(local, selection) },
        { message: [notice, ...detail].join(" "), ids: [] },
      );
    } catch (error) {
      if (!recoverMissing(error, captureId))
        recordOutcome(
          { ...current.current, draft: { ...local, refreshRequired: true } },
          { message: notice + " Refresh failed.", ids: [] },
        );
    }
  }
  async function decide(body: object, next: Draft) {
    await run(async () => {
      const response = await request(media, json(body));
      if (!response.ok) {
        if ("photoId" in body) {
          await reload();
          setMessage("Check the latest photos and readings before trying again.");
        } else if (draft.captureId !== undefined) await refreshPhotos(draft, draft.captureId);
        return;
      }
      persist({ ...session, draft: next });
      if ("photoId" in body) {
        await reload();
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
    counts,
    catalogue,
    draft,
    pending,
    discardEdit: () => {
      setChangedHistory(undefined);
      const saved = current.current;
      if (saved.outcome?.rejectedEdit)
        persist(saved, { ...saved.outcome, rejectedEdit: undefined });
    },
    busy,
    changedHistory,
    setChangedHistory,
    uploading,
    previews,
    outcome: session.outcome,
    deferred,
    preparing,
    capture,
    setCapture,
    restoreReview: (selection) => {
      const saved = current.current;
      if (saved.pending || saved.draft.captureId !== selection.captureId) return;
      persist({ ...saved, draft: reopen(saved.draft, selection) }, saved.outcome);
      setCapture(selection);
    },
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
    refresh: async (): Promise<void> => run(refreshRequired ? refreshRejected : refreshWorkspace),
  };
}
export type Cellar = {
  workspace: Workspace;
  counts: ReturnType<typeof stockCounts>;
  catalogue: CatalogueDisplay;
  draft: Draft;
  pending: Session["pending"];
  discardEdit: () => void;
  busy: boolean;
  changedHistory: string | undefined;
  setChangedHistory: (id: string | undefined) => void;
  uploading: boolean;
  previews: string[];
  outcome: Session["outcome"];
  deferred: boolean;
  preparing: boolean;
  capture: CaptureContext | undefined;
  setCapture: (capture: CaptureContext) => void;
  restoreReview: (review: z.infer<typeof browserReview>) => void;
  refreshFailed: boolean;
  revision: string | null;
  message: string;
  stale: boolean;
  refreshRequired: boolean;
  edit: (draft: Draft) => void;
  review: () => void;
  recoverMissing: (error: unknown, captureId: string) => boolean;
  photos: (next: Draft, files?: File[]) => Promise<void>;
  submit: (write: Submission, reset: boolean) => Promise<void>;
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
