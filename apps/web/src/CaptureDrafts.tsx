import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
  type Dispatch,
  type ReactElement,
  type SetStateAction,
} from "react";
import type { CaptureSummary } from "../shared/capture-read-resources.ts";
import type { ReviewDraft } from "./CaptureReview.tsx";
import type { CaptureSubmitResult } from "./CaptureView.tsx";

type PhotoSelection = {
  readonly files: readonly File[];
  readonly result: CaptureSubmitResult | null;
  readonly submittedSiteId?: string;
  readonly pending?: readonly File[];
};

type ReviewEdit = {
  readonly summary: CaptureSummary;
  readonly draft: ReviewDraft;
  readonly savedDraft: ReviewDraft;
  readonly revision: number;
  readonly pending: boolean;
};

type CaptureDraftState = {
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
  return edit.draft !== edit.savedDraft;
}

// One owner per signed-in workspace. Object URLs and authorised detail reads
// still belong to the visible view. No photo or correction goes into storage.
export function CaptureDrafts({
  siteId,
  writableSiteIds,
  children,
}: {
  readonly siteId: string;
  readonly writableSiteIds: ReadonlySet<string>;
  readonly children: ReactElement;
}): ReactElement {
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

  const hasEdits = photos.files.length > 0 || [...reviews.values()].some((edit) => dirty(edit));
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
    <CaptureDraftContext value={{ photos, setPhotos, reviews, setReviews }}>
      {children}
    </CaptureDraftContext>
  );
}

export function useCapturePhotos(siteId: string): {
  readonly files: readonly File[];
  readonly result: CaptureSubmitResult | null;
  readonly select: (files: readonly File[]) => void;
  readonly remove: (file: File) => void;
  readonly clearResult: () => void;
  readonly submit: (
    upload: (files: readonly File[]) => Promise<CaptureSubmitResult>,
  ) => Promise<void>;
} {
  const { photos, setPhotos } = useDraftState();
  const { files, result, pending } = photos;
  return {
    files,
    result: photos.submittedSiteId === siteId ? result : null,
    select(next: readonly File[]) {
      setPhotos((current) => ({ ...current, files: next }));
    },
    remove(file: File) {
      setPhotos((current) => ({
        ...current,
        files: current.files.filter((candidate) => candidate !== file),
      }));
    },
    clearResult() {
      setPhotos((current) => ({ ...current, result: null }));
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
          message: "The submission could not be confirmed. Retry with the same photos and details.",
        };
      }
      setPhotos((current) => {
        if (current.pending !== files) return current;
        const saved = submitted.kind === "submitted" || submitted.kind === "saved_with_error";
        return {
          files: saved ? current.files.filter((file) => !files.includes(file)) : current.files,
          result: submitted,
          submittedSiteId: siteId,
        };
      });
    },
  };
}

type ReviewStatus = { readonly pending: boolean; readonly dirty: boolean };

export function useCaptureReviews(): {
  readonly forgetReview: (id: string) => void;
  readonly resumeReviews: () => ReadonlyMap<string, CaptureSummary>;
  readonly reviewStatus: (id: string) => ReviewStatus;
} {
  const { reviews, setReviews } = useDraftState();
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
  const discard = () => {
    if (revision > server.revision)
      replace(edit, { summary, savedDraft, draft: savedDraft, revision, pending: false });
    else replace(edit);
  };
  return {
    draft,
    revision,
    dirty: draft !== savedDraft,
    pending: edit?.pending === true,
    discard,
    change(next: ReviewDraft) {
      if (JSON.stringify(next) === JSON.stringify(savedDraft)) discard();
      else replace(edit, { summary, draft: next, savedDraft, revision, pending: false });
    },
    begin() {
      const request = { summary, draft, savedDraft, revision, pending: true };
      replace(edit, request);
      return {
        failed() {
          replace(request, edit);
        },
        saved(confirmed: SavedReview) {
          replace(request, { summary, ...confirmed, savedDraft: confirmed.draft, pending: false });
        },
        imported() {
          replace(request);
        },
      };
    },
  };
}
