import { lookupId, MAX_CAPTURE_FILES, MAX_PHOTO_BYTES } from "../shared/cellar-capture.ts";
import { searchFor } from "../shared/cellar-search.ts";
import { guidance, labelSuggestion } from "../shared/cellar-match.ts";
import { useMemo, useEffect, useState } from "react";
import { z } from "zod";
import { labelSubject } from "../shared/cellar-facts.ts";
import {
  group,
  isNewBeverage,
  newBeverage,
  manualSelection,
  withoutPhotos,
  type Allocation,
} from "./cellar-intake.ts";
import { media, type Cellar } from "./useCellar.ts";
import { deletePhotos } from "./capture-photo-store.ts";

const readingSchema = z.object({
  readingId: z.uuid(),
  failed: z.boolean(),
  evidenceIds: z.array(z.uuid()),
  captureId: z.uuid(),
  current: z.boolean(),
  result: z
    .object({
      subjects: z.array(labelSubject).optional(),
      bottle_same_across_images: z.boolean().optional(),
      fields: z
        .object({
          vintage: z.object({ value: z.string().nullable(), notes: z.array(z.string()) }),
          bottleVolumeMl: z
            .object({ value: z.string().nullable(), notes: z.array(z.string()) })
            .optional(),
          alcoholPercent: z
            .object({ value: z.string().nullable(), notes: z.array(z.string()) })
            .optional(),
          brandName: z
            .object({ value: z.string().nullable(), notes: z.array(z.string()) })
            .optional(),
        })
        .optional(),
      warnings: z.array(z.string()),
      canonical_label_text_lines: z.array(z.string()),
      raw_text_by_image: z.array(
        z.object({ image_index: z.int(), text: z.string(), notes: z.array(z.string()) }),
      ),
    })
    .optional(),
});
type Review = z.infer<typeof readingSchema>;
function useReading({ draft, request, workspace, refreshRequired }: Cellar) {
  const readingId =
    refreshRequired || draft.requiresSelection === true ? undefined : draft.readingId;
  const orderedViews = draft.evidenceIds.join();
  const [detail, setDetail] = useState<{
    workspace: Cellar["workspace"];
    id: string;
    reading?: Review;
  }>();
  const [slow, setSlow] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const timerSlow =
      readingId === undefined
        ? undefined
        : window.setTimeout(() => {
            setSlow(readingId);
          }, 5000);
    let timer: number | undefined;
    let polling = false;
    let finished = false;
    async function poll(id: string) {
      if (document.hidden || polling || finished) return;
      polling = true;
      try {
        const response = await request(media + "?readingId=" + encodeURIComponent(id), {
          signal: controller.signal,
          cache: "no-store",
        });
        if (!response.ok) throw new Error("Reading unavailable");
        const data = readingSchema.parse(await response.json());
        if (controller.signal.aborted) return;
        if (
          data.readingId !== id ||
          data.captureId !== draft.captureId ||
          data.evidenceIds.join() !== orderedViews
        )
          throw new Error("Reading no longer matches the selected views.");
        setDetail({ workspace, id, reading: data });
        if (data.result || data.failed || !data.current) {
          finished = true;
          window.clearTimeout(timerSlow);
        }
        if (data.current && !data.result && !data.failed)
          timer = window.setTimeout(() => {
            void poll(id);
          }, 1200);
      } catch {
        if (!controller.signal.aborted) setDetail({ workspace, id });
      } finally {
        polling = false;
      }
    }
    function resume() {
      window.clearTimeout(timer);
      if (!document.hidden && readingId !== undefined && !controller.signal.aborted)
        void poll(readingId);
    }
    document.addEventListener("visibilitychange", resume);
    if (readingId !== undefined) void poll(readingId);
    return () => {
      document.removeEventListener("visibilitychange", resume);
      window.clearTimeout(timerSlow);
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [readingId, request, attempt, draft.captureId, workspace, orderedViews]);
  const current = detail?.workspace === workspace && detail.id === readingId ? detail : undefined;
  return {
    slow: slow === readingId,
    reading: current?.reading,
    disconnected: current !== undefined && current.reading === undefined,
    reconnect: () => {
      setDetail(undefined);
      setAttempt((n) => n + 1);
    },
  };
}
export function Photo({ id, index }: { id: string; index: number }): React.ReactElement {
  return (
    <a href={media + "?size=original&evidenceId=" + id} target="_blank" rel="noreferrer">
      <img
        loading="lazy"
        alt={"Label view " + index}
        src={media + "?size=preview&evidenceId=" + id}
      />
    </a>
  );
}
function Capture({ cellar, cue }: { cellar: Cellar; cue: string | undefined }) {
  const { draft, photos, setMessage } = cellar;
  const n = draft.evidenceIds.length;
  const skipReading = n > 0 && draft.readingId === undefined;
  function choose(list: FileList | null, extend: boolean, read: boolean, replaceId?: string) {
    const files = Array.from(list ?? []);
    if (files.length === 0) return;
    if (files.some((file) => file.size > MAX_PHOTO_BYTES)) {
      setMessage("Choose photos up to 8 MiB each.");
      return;
    }
    if (files.length + (extend ? n : 0) > MAX_CAPTURE_FILES) {
      setMessage("Use up to four views. Choose fewer photos or retake.");
      return;
    }
    if (replaceId !== undefined && files.length !== 1) {
      setMessage("Choose one photo to replace this view.");
      return;
    }
    const keep = !read && n === 0 && draft.captureId === undefined;
    void photos(
      {
        ...draft,
        upload: {
          id: keep ? crypto.randomUUID() : lookupId(),
          purpose: keep ? "retain" : "find",
          replaceId,
          extend: extend && (n === 0 || draft.version !== undefined),
          mode: read ? "read" : "skip",
        },
      },
      files,
    );
  }
  function picker(
    label: string,
    camera: boolean,
    extend: boolean,
    withoutReading = false,
    replaceId?: string,
  ) {
    return (
      <label key={replaceId} className={camera ? "shutter" : "pick"}>
        {label}
        <input
          type="file"
          disabled={cellar.preparing}
          accept="image/*"
          capture={camera ? "environment" : undefined}
          multiple={!camera && replaceId === undefined}
          onChange={(e) => {
            choose(e.currentTarget.files, extend, !withoutReading, replaceId);
            e.currentTarget.value = "";
          }}
        />
      </label>
    );
  }
  if (draft.upload) {
    if (cellar.uploading)
      return (
        <div className="images">
          {cellar.previews.map((src, i) => (
            <img
              key={src}
              src={src}
              alt={"Uploading view " + (i + 1)}
              onError={(event) => {
                event.currentTarget.hidden = true;
              }}
            />
          ))}
        </div>
      );
    return <UploadChoices cellar={cellar} upload={draft.upload} />;
  }
  if (draft.requiresSelection === true)
    return (
      <div className="actions">
        <p>
          The photo selection is unclear or incomplete. Replace the selection or enter details
          manually.
        </p>
        {picker("Replace photos", false, false, true)}
      </div>
    );
  if (n > 0 && draft.version === undefined)
    return (
      <div className="actions">
        <small>Earlier photos stay in Photos. A replacement starts a new selection.</small>
        {picker("Replace and read", false, false)}
        {picker("Replace without reading", false, false, true)}
      </div>
    );
  return (
    <div className="actions">
      {n < MAX_CAPTURE_FILES &&
        picker(n === 0 ? "Read label" : (cue ?? "Add view and read together"), true, true)}
      {n < MAX_CAPTURE_FILES &&
        picker(n === 0 ? "Choose photos" : "More photos and read together", false, true)}
      {!draft.find &&
        n < MAX_CAPTURE_FILES &&
        picker(
          n === 0 && draft.captureId === undefined ? "Keep photo only" : "Add without reading",
          false,
          true,
          true,
        )}
      {n === 1 && picker("Retake", false, false, skipReading)}
      {n > 1 &&
        draft.evidenceIds.map((id, index) =>
          picker("Retake view " + (index + 1), false, false, skipReading, id),
        )}
    </div>
  );
}

type CaptureNote = Extract<Cellar["workspace"]["data"]["annotations"][number], { kind: "note" }>;
type LabelReview = ReturnType<typeof useReading> & {
  result: Review["result"];
  notes: CaptureNote[];
  volumeMl: number | undefined;
  description: (subject: { name: string }) => Pick<Allocation, "name" | "vintage"> | undefined;
  choices: ReturnType<typeof guidance>[];
};
export function useLabelReview(
  cellar: Cellar,
  annotations: Cellar["workspace"]["data"]["annotations"] | undefined,
): LabelReview {
  const status = useReading(cellar);
  const { reading } = status;
  const result = reading?.current === true ? reading.result : undefined;
  const { beverages } = cellar.workspace.data;
  const { captureId, find, groups } = cellar.draft;
  const notes = useMemo(
    () =>
      captureId === undefined || !annotations
        ? []
        : annotations.filter(
            (a): a is CaptureNote =>
              a.current && a.kind === "note" && a.body.evidence?.captureId === captureId,
          ),
    [annotations, captureId],
  );
  // Explicit choices, including edits to a new beverage, take precedence over a reading.
  const current = groups[cellar.draft.active];
  const settled = !find && current?.beverage !== "";
  const corrected = !annotations || notes.length > 0;
  const choices = useMemo(
    () =>
      settled || !annotations
        ? []
        : (result?.subjects?.map((s) => {
            const choice = guidance(s, result, beverages, corrected);
            if (choice.repeat || choice.search !== undefined || find) return choice;
            const matches = searchFor(s.name);
            return { ...choice, search: beverages.some((v) => matches(v)) ? s.name : "" };
          }) ?? []),
    [settled, annotations, result, beverages, corrected, find],
  );
  const suggestion = useMemo(
    () => (result && !corrected ? labelSuggestion(result) : undefined),
    [result, corrected],
  );
  function description(subject: { name: string }) {
    return corrected
      ? undefined
      : { name: suggestion?.name ?? subject.name, vintage: suggestion?.vintage };
  }
  return { ...status, result, choices, notes, volumeMl: suggestion?.volumeMl, description };
}

function vintageComparison({ draft, edit }: Cellar, { result, choices }: LabelReview) {
  const subject = result?.subjects?.[0];
  const active = draft.groups[draft.active];
  const years = choices[0]?.vintages;
  if (!active || !subject || draft.find || !years) return null;
  return (
    <label>
      Vintage or NV
      <input
        placeholder={
          years.size > 3
            ? "Check the neck for the year"
            : "Check the neck for " + [...years.keys()].join(" or ")
        }
        value={active.vintage ?? ""}
        onChange={(e) => {
          const vintage = e.target.value;
          const entry = {
            ...active,
            vintage,
            search: active.search || subject.name,
          };
          edit({ ...draft, groups: draft.groups.with(draft.active, entry) });
        }}
      />
    </label>
  );
}

function yearCue(draft: Cellar["draft"], active: Allocation | undefined, offer: boolean) {
  return offer &&
    (active?.vintage ?? "").trim() === "" &&
    draft.evidenceIds.length === 1 &&
    draft.version !== undefined
    ? "Photograph the year"
    : undefined;
}

export function CellarLabels({
  cellar,
  review,
  findMatches,
  claimed,
}: {
  claimed: boolean;
  cellar: Cellar;
  review: LabelReview;
  findMatches: (text: string, beverageId?: string) => void;
}): React.ReactElement {
  const { draft, edit } = cellar;
  const { reading, disconnected, reconnect, slow, result, choices, notes } = review;
  const subjects = result?.subjects ?? [];
  const { volumeMl, description } = review;
  const active = draft.groups[draft.active];
  const vintage = vintageComparison(cellar, review);
  const cue = yearCue(draft, active, vintage !== null);
  function status() {
    return (
      <>
        {disconnected && <button onClick={reconnect}>Reconnect to reading</button>}
        {reading?.current === false && (
          <p role="alert">The photos or reading changed. Review latest choices before saving.</p>
        )}
        {reading?.failed === true && (
          <p role="alert">Reading failed. The photos are still available.</p>
        )}
        {draft.evidenceIds.length > 0 &&
          draft.requiresSelection !== true &&
          !disconnected &&
          draft.readingId !== undefined &&
          reading?.current !== false &&
          !result &&
          reading?.failed !== true && (
            <p role="status">
              {slow && !draft.find
                ? "Still reading. Enter details or add unidentified bottles."
                : "Reading label… You can keep working."}
            </p>
          )}
      </>
    );
  }
  function chooseSubject({
    source,
    ...choice
  }: Partial<Allocation> & { source?: Allocation["bottles"][number]["source"] }) {
    if (!active || active.beverage !== "") return;
    const existing =
      active.existing ?? (claimed ? { expectedBeverageId: null, selected: [] } : undefined);
    // A label informs only the active decision. A region belongs to one
    // particular edit, even when other rows share the same identity.
    const newStock = !claimed && active.bottles.length > 0;
    const next: Allocation = {
      ...group(),
      ...choice,
      selectionVersion: manualSelection(draft, choice.beverage ?? ""),
      bottles: active.bottles.map((b, i) => ({
        ...b,
        source: newStock && i === 0 ? source : undefined,
      })),
      existing: existing && { ...existing, source: newStock ? undefined : source },
    };
    edit({ ...draft, groups: draft.groups.with(draft.active, next) });
  }
  const capture = !cellar.refreshRequired && (
    <>
      <small>
        Recognition sends the selected views to Gemini via Cloudflare AI Gateway and OpenRouter. New
        photos are temporary unless you choose Keep.
      </small>
      <Capture cellar={cellar} cue={cue} />
    </>
  );
  const optional =
    subjects.length > 0 && cue === undefined && !draft.upload && !cellar.refreshRequired;
  return (
    <section className="labels" aria-label="Label photos">
      {result && subjects.length === 0 && (
        <p>Fill the frame with the front label, or choose the drink manually.</p>
      )}
      {vintage}
      {!optional && capture}
      {draft.captureId !== undefined && (
        <>
          {!cellar.refreshRequired && status()}
          {result && reading && (
            <div className="reading">
              <h2 aria-live="polite">On the label</h2>
              {result.warnings.map((w) => (
                <p key={w}>{w}</p>
              ))}
              {result.subjects?.map((s, i) => {
                const region =
                  s.regions.find((r) => r.image_index === choices[i]?.supportingView) ??
                  s.regions[0];
                if (!region) return null;
                const choice = choices[i];
                const { repeat, compare, search = "" } = choice ?? {};
                const candidate = repeat ?? compare;
                const select = (beverage: NonNullable<Allocation["beverage"]>) => () => {
                  chooseSubject({
                    ...(isNewBeverage(beverage) ? description(s) : undefined),
                    beverage,
                    search: beverage === "" ? search : "",
                    source: { readingId: reading.readingId, region },
                  });
                };
                return (
                  <div key={JSON.stringify([s.name, s.regions])} className="subject">
                    <strong>{s.name}</strong>
                    {volumeMl !== undefined && <span>{volumeMl} mL</span>}
                    <small>
                      {s.regions
                        .map(
                          (r) =>
                            "View " +
                            (draft.evidenceIds.indexOf(
                              reading.evidenceIds[r.image_index - 1] ?? "",
                            ) +
                              1) +
                            " · " +
                            (r.x < 33 ? "left" : r.x > 66 ? "right" : "centre"),
                        )
                        .join(", ")}
                    </small>
                    {s.uncertainties.length > 0 && <p>{s.uncertainties.join(" ")}</p>}
                    <Comparison cellar={cellar} choice={choice} />
                    {draft.find ? (
                      <button
                        onClick={() => {
                          findMatches(repeat ? "" : search || s.name, repeat?.id);
                        }}
                      >
                        Search stock
                      </button>
                    ) : compare ? (
                      <div className="actions">
                        <button onClick={select(compare.id)}>Use this beverage</button>
                        <button onClick={select(newBeverage)}>Describe as new</button>
                      </div>
                    ) : choice && !vintage ? (
                      <button onClick={select(candidate?.id ?? (search ? "" : newBeverage))}>
                        {candidate
                          ? "Choose existing"
                          : search
                            ? "Compare catalogue"
                            : "Review as new"}
                      </button>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
          {notes.map((a) => (
            <p key={a.id}>Note · {a.body.text}</p>
          ))}
          <ReviewActions cellar={cellar} reading={reading} disconnected={disconnected} />
          <details className="photo-options" key={draft.captureId} open={!optional}>
            <summary>{optional ? "Photos, retakes and transcription" : "Label photos"}</summary>
            <div className="images">
              {draft.evidenceIds.map((id, i) => (
                <Photo key={id} id={id} index={i + 1} />
              ))}
            </div>
            {optional && capture}
            {result && (
              <details>
                <summary>Transcription and conflicts</summary>
                {result.canonical_label_text_lines.join(" · ")}
                {result.raw_text_by_image.map((r) => (
                  <p key={r.image_index}>
                    View{" "}
                    {draft.evidenceIds.indexOf(reading?.evidenceIds[r.image_index - 1] ?? "") + 1} ·{" "}
                    {r.text} {r.notes.join(" ")}
                  </p>
                ))}
              </details>
            )}
          </details>
        </>
      )}
    </section>
  );
}

function Comparison({
  cellar,
  choice,
}: {
  cellar: Cellar;
  choice: LabelReview["choices"][number] | undefined;
}) {
  const candidate = choice?.repeat ?? choice?.compare;
  if (candidate)
    return (
      <p>
        {choice?.compare ? "Possible match" : "In your catalogue"} ·{" "}
        {cellar.catalogue.get(candidate.id)?.title ?? candidate.name}
        {candidate.details?.vintage === undefined && " · Vintage unknown"}
      </p>
    );
  return choice?.alternatives.map((other) => (
    <p key={other.id}>
      {cellar.catalogue.get(other.id)?.title}{" "}
      {other.details?.vintage === undefined && " · Vintage unknown"}
    </p>
  ));
}

function ReviewActions({
  cellar,
  reading,
  disconnected,
}: {
  cellar: Cellar;
  reading: Review | undefined;
  disconnected: boolean;
}) {
  const { draft, decide, edit, photos } = cellar;
  if (draft.upload || cellar.refreshRequired) return null;
  return (
    <div className="actions">
      {draft.temporary === true &&
        draft.version !== undefined &&
        draft.requiresSelection !== true && (
          <button
            onClick={() => {
              void decide(
                {
                  captureId: draft.captureId,
                  version: draft.version,
                  evidenceIds: draft.evidenceIds,
                  readingId: draft.readingId ?? null,
                },
                { ...draft, temporary: false },
              );
            }}
          >
            Keep these photos
          </button>
        )}
      {draft.find && (
        <button
          onClick={() => {
            edit({ ...draft, find: false });
          }}
        >
          Use for addition
        </button>
      )}
      {draft.evidenceIds.length > 0 &&
        draft.requiresSelection !== true &&
        !disconnected &&
        reading?.current !== false &&
        draft.version !== undefined &&
        (draft.readingId === undefined || reading?.failed === true) && (
          <button
            onClick={() => {
              void photos({
                ...draft,
                readingId: undefined,
                predecessor:
                  draft.launch === undefined ? (draft.readingId ?? null) : draft.predecessor,
                launch: draft.launch ?? crypto.randomUUID(),
              });
            }}
          >
            {draft.readingId === undefined && draft.launch === undefined
              ? "Read these photos"
              : "Retry recognition"}
          </button>
        )}
      {draft.find && (
        <button
          onClick={() => {
            edit(withoutPhotos(draft));
          }}
        >
          Dismiss lookup
        </button>
      )}
    </div>
  );
}

function UploadChoices({
  cellar,
  upload,
}: {
  cellar: Cellar;
  upload: NonNullable<Cellar["draft"]["upload"]>;
}) {
  const { draft, photos, edit } = cellar;
  const n = draft.evidenceIds.length;
  const { id, localId = id, mode, competing } = upload;
  function useFiles(extend: boolean) {
    void photos({
      ...draft,
      upload: { id: lookupId(), purpose: "find", localId, mode, extend },
    });
  }
  return (
    <div className="actions">
      {competing === undefined ? (
        <button
          onClick={() => {
            void photos(draft);
          }}
        >
          Retry upload
        </button>
      ) : (
        <>
          <p>
            Review the latest views below. You have {competing} unsent{" "}
            {competing === 1 ? "photo" : "photos"}.
          </p>
          {draft.evidenceIds.length > 0 &&
            draft.requiresSelection !== true &&
            n + competing <= MAX_CAPTURE_FILES && (
              <button
                onClick={() => {
                  useFiles(true);
                }}
              >
                {mode === "skip" ? "Append my photos" : "Append and read together"}
              </button>
            )}
          <button
            onClick={() => {
              useFiles(false);
            }}
          >
            {mode === "skip" ? "Replace with my photos" : "Replace and read my photos"}
          </button>
        </>
      )}
      <button
        onClick={() => {
          edit({ ...draft, upload: undefined });
          void deletePhotos(localId);
        }}
      >
        Cancel upload
      </button>
    </div>
  );
}
