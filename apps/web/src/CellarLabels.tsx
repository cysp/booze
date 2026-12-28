import { lookupId, MAX_CAPTURE_FILES, MAX_PHOTO_BYTES } from "../shared/cellar-capture.ts";
import { searchFor } from "./cellar-search.ts";
import { guidance, labelSuggestion } from "../shared/cellar-match.ts";
import { useMemo, useEffect, useState } from "react";
import { z } from "zod";
import { labelSubject } from "../shared/cellar-facts.ts";
import {
  group,
  releaseName,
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
        if (
          controller.signal.aborted ||
          data.readingId !== id ||
          data.captureId !== draft.captureId
        )
          return;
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
  }, [readingId, request, attempt, draft.captureId, workspace]);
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
  suggestion: ReturnType<typeof labelSuggestion>;
  choices: (ReturnType<typeof guidance> & { search: string })[];
};
export function useLabelReview(cellar: Cellar): LabelReview {
  const status = useReading(cellar);
  const { reading } = status;
  const result = reading?.current === true ? reading.result : undefined;
  const { catalogue } = cellar;
  const { beverages, annotations } = cellar.workspace.data;
  const { captureId, find, groups } = cellar.draft;
  const notes = useMemo(
    () =>
      captureId === undefined
        ? []
        : annotations.filter(
            (a): a is CaptureNote =>
              a.current && a.kind === "note" && a.body.evidence?.captureId === captureId,
          ),
    [annotations, captureId],
  );
  // Explicit choices, including edits to a new beverage, take precedence over a reading.
  const settled =
    !find &&
    result?.subjects?.length === 1 &&
    groups.some((g) => typeof g.beverage === "string" && g.beverage !== "");
  const corrected = notes.length > 0 || cellar.draft.note.trim() !== "";
  const choices = useMemo(
    () =>
      settled
        ? []
        : (result?.subjects?.map((s) => {
            const { compare, ...choice } = guidance(s, result, beverages, corrected);
            const entry = compare && catalogue.get(compare.id);
            if (entry) {
              // Keep the maker when searchable. A display suffix or a year in a
              // maker's name may not be a release search term.
              const matches = searchFor(entry.title);
              const search = matches(entry.v) ? entry.title : releaseName(entry.v);
              if (find) return { ...choice, compare, search };
              // A generic label like Chardonnay can point at several catalogue entries.
              // Never single one out if its vintage is missing from the reading.
              const year = entry.v.details?.vintage;
              const vintage = result.fields?.vintage;
              if (
                !corrected &&
                (year === undefined ||
                  (vintage?.value === String(year) && vintage.notes.length === 0)) &&
                search === entry.title &&
                !beverages.some((v) => v.id !== entry.v.id && matches(v))
              )
                return { ...choice, compare, search: "" };
              return { ...choice, search };
            }
            if (choice.repeat) return { ...choice, search: "" };
            const matches = searchFor(s.name);
            return { ...choice, search: beverages.some((v) => matches(v)) ? s.name : "" };
          }) ?? []),
    [settled, result, beverages, catalogue, corrected, find],
  );
  const suggestion = useMemo(
    () => (result && !corrected ? labelSuggestion(result) : undefined),
    [result, corrected],
  );
  return { ...status, result, choices, notes, suggestion };
}

function nextQuestion(draft: Cellar["draft"], { result, choices }: LabelReview) {
  const subjects = result?.subjects ?? [];
  const focus = subjects.length === 1 ? subjects[0] : undefined;
  const question =
    focus &&
    !draft.find &&
    draft.groups.length === 1 &&
    draft.groups[0]?.beverage === "" &&
    !draft.groups[0].search
      ? choices[0]
      : undefined;
  const field = question?.field;
  const cue =
    field && draft.evidenceIds.length === 1 && draft.version !== undefined
      ? "Photograph the " + (field === "vintage" ? "year" : field)
      : undefined;

  return { focus, question, field, cue };
}

export function CellarLabels({
  cellar,
  review,
  findMatches,
}: {
  cellar: Cellar;
  review: LabelReview;
  findMatches: (text: string, beverageId?: string) => void;
}): React.ReactElement {
  const { draft, edit } = cellar;
  const { reading, disconnected, reconnect, slow, result, choices, notes } = review;
  const subjects = result?.subjects ?? [];
  const { name: suggestedName, vintage, volumeMl } = review.suggestion ?? {};
  const { focus, question, field, cue } = nextQuestion(draft, review);
  function prompt() {
    return (
      <>
        {field !== undefined && question && focus && (
          <div className="reading question" role="status">
            <strong>
              {focus.name} · Which {field}?
            </strong>
            <div className="actions">
              {question.options.map((o) => (
                <button
                  key={o.id}
                  onClick={() => {
                    chooseSubject({ beverage: o.id, search: "", source: undefined });
                  }}
                >
                  {o.value}
                </button>
              ))}
              <button
                onClick={() => {
                  chooseSubject({ beverage: "new", name: focus.name, source: undefined });
                }}
              >
                Something else
              </button>
            </div>
            {cue !== undefined && (
              <p>Or photograph the name and {field === "vintage" ? "year" : field} together.</p>
            )}
          </div>
        )}
        {result && subjects.length === 0 && draft.evidenceIds.length === 1 && (
          <p>Fill the frame with the front label, or choose the drink manually.</p>
        )}
      </>
    );
  }
  function status() {
    return (
      <>
        {disconnected && <button onClick={reconnect}>Reconnect to reading</button>}
        {reading?.current === false && (
          <p role="alert">Another reading replaced this one. Open Photos to review it.</p>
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
    const groups = [...draft.groups];
    const matches = (b: Allocation["bottles"][number]) =>
      source !== undefined &&
      b.source?.readingId === source.readingId &&
      JSON.stringify(b.source.region) === JSON.stringify(source.region);
    const match = source ? groups.findIndex((row) => row.bottles.some(matches)) : -1;
    const last = groups.at(-1);
    const index =
      match >= 0
        ? match
        : subjects.length === 1 && groups.length === 1
          ? 0
          : last?.beverage === "" && !last.bottles.some((b) => b.source)
            ? groups.length - 1
            : groups.length;
    const current = groups[index] ?? group();
    groups[index] = {
      ...(match >= 0 && current.beverage === choice.beverage ? current : group()),
      ...choice,
      identify: current.identify,
      previewUpload: undefined,
      selectionVersion: source ? undefined : manualSelection(draft, choice.beverage ?? ""),
      bottles: current.bottles.map((b, i) => {
        if (!source) return { ...b, source: undefined };
        if (match < 0) return { ...b, source: i === 0 ? source : undefined };
        if (choice.beverage === current.beverage && choice.beverage !== "new") return b;
        return matches(b) ? b : { ...b, source: undefined };
      }),
    };
    edit({ ...draft, groups });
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
      {prompt()}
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
                const select = (beverage: string) => () => {
                  chooseSubject({
                    name: suggestedName ?? s.name,
                    vintage,
                    beverage,
                    search,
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
                    {candidate && (
                      <p>
                        {compare ? "Possible match" : "In your catalogue"} ·{" "}
                        {cellar.catalogue.get(candidate.id)?.title ?? candidate.name}
                      </p>
                    )}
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
                        <button onClick={select("new")}>Describe as new</button>
                      </div>
                    ) : choice ? (
                      <button onClick={select(candidate?.id ?? (search ? "" : "new"))}>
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
                { ...draft, temporary: false, find: false },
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
