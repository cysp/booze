import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type ReactElement,
  type SetStateAction,
} from "react";
import type { CaptureSummary } from "../shared/capture-read-resources.ts";
import type { ReviewAllocation } from "./allocation-draft.ts";
import type { ReviewDraft } from "./CaptureReview.tsx";
import type { CaptureSubmitResult } from "./CaptureView.tsx";
import type { CaptureFormState } from "./inventory-model.ts";
import { purgeExpiredPhotos } from "./capture-photo-store.ts";
import {
  hasCaptureDraft,
  recoverPhotos,
  recoverReviews,
  persistPhotos,
  persistReviews,
  type ReviewEdit,
} from "./capture-recovery.ts";

type PhotoSelection = {
  readonly message?: string | null;
  readonly reselect?: boolean;
  readonly files: readonly File[];
  readonly result: CaptureSubmitResult | null;
  readonly submittedSiteId?: string;
  readonly pending?: readonly File[];
};

type CaptureDraftState = {
  readonly correctionId?: string | undefined;
  readonly restoring: boolean;
  readonly recoveryMessage: string | null;
  readonly photos: PhotoSelection;
  readonly setPhotos: Dispatch<SetStateAction<PhotoSelection>>;
  readonly reviews: ReadonlyMap<string, ReviewEdit>;
  readonly setReviews: Dispatch<SetStateAction<ReadonlyMap<string, ReviewEdit>>>;
};

const CaptureDraftContext = createContext<CaptureDraftState | null>(null);

function useDraftState(): CaptureDraftState {
  const drafts = useContext(CaptureDraftContext);
  if (drafts === null) throw new Error("Missing capture draft owner");
  return drafts;
}

function dirty(edit: ReviewEdit): boolean {
  return edit.draft !== edit.savedDraft || edit.allocation !== undefined;
}

// One owner per signed-in workspace. Object URLs and authorised detail reads
// still belong to the visible view. Restore only after a successful site read.
export function CaptureDrafts({
  correctionId,
  recovery,
  siteId,
  writableSiteIds,
  children,
}: {
  readonly correctionId?: string | undefined;
  readonly recovery?: {
    readonly scope: string;
    readonly form: CaptureFormState;
    readonly setForm: (form: CaptureFormState) => void;
    readonly sitesReady: boolean;
    readonly edited?: boolean;
    readonly reviewing?: boolean;
  };
  readonly siteId: string;
  readonly writableSiteIds: ReadonlySet<string>;
  readonly children: ReactElement;
}): ReactElement {
  const { scope, form, setForm, sitesReady, edited = false, reviewing = false } = recovery ?? {};
  const [restoring, setRestoring] = useState(() => scope !== undefined && hasCaptureDraft(scope));
  const reviewsUnavailable = useRef(false);
  const [reviewWarning, setReviewWarning] = useState<string | null>(null);
  const [photos, setPhotos] = useState<PhotoSelection>({ files: [], result: null });
  const [reviews, setReviews] = useState<ReadonlyMap<string, ReviewEdit>>(new Map());
  useLayoutEffect(() => {
    if (siteId !== "" && !writableSiteIds.has(siteId)) setPhotos({ files: [], result: null });
    setReviews((current) => {
      const retained = new Map(current);
      for (const [id, edit] of current)
        if (!writableSiteIds.has(edit.summary.siteId)) retained.delete(id);
      return retained.size === current.size ? current : retained;
    });
  }, [siteId, writableSiteIds]);

  useEffect(() => {
    if (scope !== undefined) void purgeExpiredPhotos();
  }, [scope]);

  useLayoutEffect(() => {
    let active = true;
    if (restoring && sitesReady === true && scope !== undefined && setForm)
      void (async () => {
        const selection = await recoverPhotos(scope, writableSiteIds);
        try {
          const edits = await recoverReviews(scope, writableSiteIds);
          if (active) setReviews(edits);
        } catch {
          if (active) {
            reviewsUnavailable.current = true;
            setReviewWarning("Corrections could not be restored. Reload to retry.");
          }
        }
        if (!active) return;
        if (selection) {
          setForm(selection.form);
          setPhotos({
            files: selection.files,
            submittedSiteId: selection.form.siteId,
            reselect: selection.reselect,
            result:
              selection.operationId === undefined
                ? null
                : {
                    kind: "pending",
                    retryOperationId: selection.operationId,
                    message:
                      "The last upload was not confirmed. Retry with the same photos and details.",
                  },
            message:
              selection.files.length > 0
                ? "Photos and details restored. Check the details before submitting."
                : selection.reselect
                  ? "Photos could not be restored. Reselect the original photos to retry."
                  : null,
          });
        }
        setRestoring(false);
      })();
    return () => {
      active = false;
    };
  }, [restoring, scope, setForm, sitesReady, writableSiteIds]);

  useLayoutEffect(() => {
    if (restoring || scope === undefined || sitesReady !== true || reviewsUnavailable.current)
      return;
    setReviewWarning(
      persistReviews(scope, reviews)
        ? null
        : "Corrections are only in memory. Save them before reloading.",
    );
  }, [restoring, reviews, scope, sitesReady]);

  useLayoutEffect(() => {
    if (
      restoring ||
      scope === undefined ||
      sitesReady !== true ||
      reviewing ||
      !form ||
      photos.pending !== undefined
    )
      return;
    void (async () => {
      const saved = await persistPhotos(
        scope,
        form,
        photos.files,
        retryId(photos.result),
        photos.reselect,
        edited,
      );
      if (!saved)
        setPhotos((current) =>
          current.files === photos.files
            ? {
                ...current,
                message:
                  photos.files.length > 0
                    ? "Photos are only in memory. Keep this page open until the upload is confirmed."
                    : "These details are only available until the page reloads.",
              }
            : current,
        );
    })();
  }, [
    edited,
    reviewing,
    form,
    photos.files,
    photos.pending,
    photos.result,
    photos.reselect,
    restoring,
    scope,
    sitesReady,
  ]);

  const recoveryMessage = photos.message ?? null;
  const hasEdits =
    edited || photos.files.length > 0 || [...reviews.values()].some((edit) => dirty(edit));
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    if (hasEdits) window.addEventListener("beforeunload", warn);
    return () => {
      window.removeEventListener("beforeunload", warn);
    };
  }, [hasEdits]);
  return (
    <CaptureDraftContext
      value={{ correctionId, photos, setPhotos, reviews, setReviews, restoring, recoveryMessage }}
    >
      {reviewWarning === null ? null : <p role="alert">{reviewWarning}</p>}
      {children}
    </CaptureDraftContext>
  );
}

function retryId(result: CaptureSubmitResult | null): string | undefined {
  return result?.kind === "pending" || result?.kind === "failed"
    ? result.retryOperationId
    : undefined;
}

export function useCapturePhotos(siteId: string): {
  readonly expectedOperationId: string | undefined;
  readonly retryUnchanged: boolean;
  readonly reselect: boolean;
  readonly files: readonly File[];
  readonly result: CaptureSubmitResult | null;
  readonly restoring: boolean;
  readonly recoveryMessage: string | null;
  readonly select: (files: readonly File[]) => void;
  readonly remove: (file: File) => void;
  readonly clearResult: () => void;
  readonly submit: (
    upload: (files: readonly File[]) => Promise<CaptureSubmitResult>,
  ) => Promise<void>;
} {
  const { photos, setPhotos, restoring, recoveryMessage } = useDraftState();
  const { files, result, pending } = photos;
  const expectedOperationId = retryId(result);
  const retryUnchanged = result?.kind === "pending" || expectedOperationId !== undefined;
  return {
    files,
    retryUnchanged,
    expectedOperationId,
    reselect: photos.reselect === true,
    restoring,
    recoveryMessage,
    result: photos.submittedSiteId === siteId ? result : null,
    select(next: readonly File[]) {
      setPhotos((current) => ({
        ...current,
        message: null,
        files: next,
        reselect: current.reselect === true && retryId(current.result) !== undefined,
        result: current.result?.kind === "submitted" ? null : current.result,
      }));
    },
    remove(file: File) {
      setPhotos((current) => ({
        ...current,
        message: null,
        files: current.files.filter((candidate) => candidate !== file),
      }));
    },
    clearResult() {
      setPhotos((current) => ({
        ...current,
        result: null,
        reselect: false,
        files: [...current.files],
        message: null,
      }));
    },
    async submit(upload: (files: readonly File[]) => Promise<CaptureSubmitResult>) {
      if (pending !== undefined) return;
      setPhotos({ files, pending: files, result: null });
      let submitted: CaptureSubmitResult;
      try {
        submitted = await upload(files);
      } catch {
        submitted = {
          kind: "failed",
          retryOperationId: expectedOperationId,
          message: "The submission could not be confirmed. Retry with the same photos and details.",
        };
      }
      setPhotos((current) => {
        if (current.pending !== files) return current;
        const saved = submitted.kind === "submitted" || submitted.kind === "saved_with_error";
        return {
          files: saved ? current.files.filter((file) => !files.includes(file)) : current.files,
          reselect:
            photos.reselect === true &&
            submitted.kind === "failed" &&
            retryId(submitted) !== undefined,
          result: submitted,
          submittedSiteId: siteId,
        };
      });
    },
  };
}

type ReviewStatus = { readonly pending: boolean; readonly dirty: boolean };

export function useCaptureReviews(): {
  readonly correctionId?: string | undefined;
  readonly forgetReview: (id: string) => void;
  readonly resumeReviews: () => ReadonlyMap<string, CaptureSummary>;
  readonly reviewStatus: (id: string) => ReviewStatus;
} {
  const { reviews, setReviews, correctionId } = useDraftState();
  const forgetReview = useCallback(
    (id: string) => {
      setReviews((current) => {
        if (!current.has(id)) return current;
        const next = new Map(current);
        next.delete(id);
        return next;
      });
    },
    [setReviews],
  );
  return {
    correctionId,
    forgetReview,
    resumeReviews: () =>
      new Map(
        [...reviews]
          .filter(([, edit]) => edit.pending || dirty(edit))
          .map(([id, edit]) => [id, edit.summary]),
      ),
    reviewStatus(id: string) {
      const edit = reviews.get(id);
      return { pending: edit?.pending === true, dirty: edit !== undefined && dirty(edit) };
    },
  };
}

type SavedReview = { readonly draft: ReviewDraft; readonly revision: number };

export function useReviewDraft(
  summary: CaptureSummary,
  server: SavedReview,
): SavedReview &
  ReviewStatus & {
    readonly allocation: ReviewAllocation | undefined;
    readonly allocate: (allocation?: ReviewAllocation) => void;
    readonly change: (draft: ReviewDraft) => void;
    readonly discard: () => void;
    readonly begin: () => {
      readonly failed: () => void;
      readonly imported: () => void;
      readonly saved: (confirmed: SavedReview) => void;
    };
  } {
  const { reviews, setReviews } = useDraftState();
  const stored = reviews.get(summary.id);
  // Keep a confirmed edit until a detail read at least as recent catches up.
  const caughtUp =
    stored !== undefined && !stored.pending && !dirty(stored) && stored.revision <= server.revision;
  const edit = caughtUp ? undefined : stored;
  const savedDraft = edit?.savedDraft ?? server.draft;
  const revision = edit?.revision ?? server.revision;
  const draft = edit?.draft ?? savedDraft;

  // An older completion cannot revive work after deletion or loss of access.
  const replace = useCallback(
    (previous: ReviewEdit | undefined, next?: ReviewEdit) => {
      setReviews((current) => {
        if (current.get(summary.id) !== previous) return current;
        const updated = new Map(current);
        if (next) updated.set(summary.id, next);
        else updated.delete(summary.id);
        return updated;
      });
    },
    [summary.id, setReviews],
  );
  useLayoutEffect(() => {
    if (caughtUp) replace(stored);
  }, [caughtUp, replace, stored]);
  const allocation = edit?.allocation;
  const discard = () => {
    if (revision > server.revision)
      replace(edit, {
        summary,
        savedDraft,
        draft: savedDraft,
        revision,
        pending: false,
        allocation,
      });
    else
      replace(
        edit,
        allocation === undefined
          ? undefined
          : { summary, ...server, savedDraft: server.draft, pending: false, allocation },
      );
  };
  return {
    draft,
    revision,
    allocation,
    allocate(next) {
      replace(edit, { summary, draft, savedDraft, revision, pending: false, allocation: next });
    },
    dirty: draft !== savedDraft,
    pending: edit?.pending === true,
    discard,
    change(next: ReviewDraft) {
      if (JSON.stringify(next) === JSON.stringify(savedDraft)) discard();
      else
        replace(edit, { summary, draft: next, savedDraft, revision, pending: false, allocation });
    },
    begin() {
      const request = { summary, draft, savedDraft, revision, pending: true, allocation };
      replace(edit, request);
      return {
        failed() {
          replace(request, edit);
        },
        saved(confirmed: SavedReview) {
          replace(request, {
            summary,
            ...confirmed,
            savedDraft: confirmed.draft,
            pending: false,
            allocation,
          });
        },
        imported() {
          replace(request);
        },
      };
    },
  };
}
