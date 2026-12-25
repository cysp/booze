import { matchesTitle, offer } from "./cellar-match.ts";
import { useEffect, useState } from "react";
import { z } from "zod";
import { labelSubject } from "../shared/cellar-facts.ts";
import { fresh, group, type Allocation } from "./cellar-intake.ts";
import { media, type Cellar } from "./useCellar.ts";
import { MAX_CAPTURE_FILES } from "./capture-files.ts";
import { deletePhotos } from "./capture-photo-store.ts";

const review = z.object({
  readingId: z.uuid(),
  failed: z.boolean(),
  current: z.boolean(),
  result: z
    .object({
      subjects: z.array(labelSubject).optional(),
      fields: z
        .object({ vintage: z.object({ value: z.string().nullable(), notes: z.array(z.string()) }) })
        .optional(),
      warnings: z.array(z.string()),
      canonical_label_text_lines: z.array(z.string()),
      raw_text_by_image: z.array(
        z.object({ image_index: z.int(), text: z.string(), notes: z.array(z.string()) }),
      ),
    })
    .optional(),
});
type Review = z.infer<typeof review>;
export type ReadingReview = {
  reading: Review | undefined;
  needsCitationReview: (group: Allocation) => boolean;
  disconnected: boolean;
  reconnect: () => void;
};
export function useReading({ draft, request, workspace }: Cellar): ReadingReview {
  const { readingId } = draft;
  const [detail, setDetail] = useState<{ workspace: Cellar["workspace"]; reading: Review }>();
  const [problem, setProblem] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    async function poll(id: string) {
      try {
        const response = await request(media + "?readingId=" + encodeURIComponent(id), {
          signal: controller.signal,
          cache: "no-store",
        });
        if (!response.ok) throw new Error("Reading unavailable");
        const data = review.parse(await response.json());
        if (controller.signal.aborted || data.readingId !== id) return;
        setProblem(undefined);
        setDetail({ workspace, reading: data });
        if (data.current && !data.result && !data.failed)
          timer = window.setTimeout(() => {
            void poll(id);
          }, 1200);
      } catch {
        if (!controller.signal.aborted) setProblem(id);
      }
    }
    if (readingId !== undefined) void poll(readingId);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [readingId, request, attempt, workspace]);
  const reading =
    detail?.workspace === workspace && detail.reading.readingId === readingId
      ? detail.reading
      : undefined;
  return {
    reading,
    needsCitationReview: (g: Allocation) =>
      !!g.source &&
      (g.source.readingId !== reading?.readingId || !reading.current || !reading.result),
    disconnected: problem !== undefined && problem === readingId,
    reconnect: () => {
      setProblem(undefined);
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
function Capture({ cellar }: { cellar: Cellar }) {
  const { draft, edit, photos, setMessage } = cellar;
  const n = draft.evidenceIds.length;
  function choose(list: FileList | null, extend: boolean) {
    const files = Array.from(list ?? []);
    if (files.length === 0) return;
    if (files.length + (extend ? n : 0) > MAX_CAPTURE_FILES) {
      setMessage("Use up to four views. Choose fewer photos or retake.");
      return;
    }
    void photos({ ...draft, upload: { id: crypto.randomUUID(), extend } }, files);
  }
  function picker(label: string, camera: boolean, extend: boolean) {
    return (
      <label className={camera ? "shutter" : "pick"}>
        {label}
        <input
          type="file"
          accept="image/*"
          capture={camera ? "environment" : undefined}
          multiple={!camera}
          onChange={(e) => {
            choose(e.currentTarget.files, extend);
            e.currentTarget.value = "";
          }}
        />
      </label>
    );
  }
  if (draft.upload) {
    const id = draft.upload.id;
    return (
      <div className="actions">
        <button
          onClick={() => {
            void photos(draft);
          }}
        >
          Retry upload
        </button>
        <button
          onClick={() => {
            edit({ ...draft, upload: undefined });
            void deletePhotos(id);
          }}
        >
          Cancel upload
        </button>
      </div>
    );
  }
  if (draft.find && n > 0) return null;
  return (
    <div className="actions">
      {n < MAX_CAPTURE_FILES && picker(n === 0 ? "Read label" : "Add view", true, true)}
      {n < MAX_CAPTURE_FILES && picker(n === 0 ? "Choose photos" : "More photos", false, true)}
      {n > 0 && picker("Retake", false, false)}
    </div>
  );
}

export function CellarLabels({
  cellar,
  review: { reading, disconnected, reconnect },
  findMatches,
}: {
  cellar: Cellar;
  review: ReadingReview;
  findMatches: (text: string, beverageId?: string) => void;
}): React.ReactElement {
  const {
    workspace: { data },
    draft,
    edit,
  } = cellar;
  const result = reading?.current === true ? reading.result : undefined;
  const notes = data.annotations.filter(
    (a) => a.current && a.kind === "note" && a.body.evidence?.captureId === draft.captureId,
  );
  function use(g: Partial<Allocation>) {
    const groups = [...draft.groups];
    const current = groups.at(-1);
    if (!current || current.source || current.beverage !== "") groups.push({ ...group(), ...g });
    else groups[groups.length - 1] = { ...current, ...g };
    edit({ ...draft, groups });
  }
  return (
    <section className="labels" aria-label="Label photos">
      <Capture cellar={cellar} />
      {draft.evidenceIds.length > 0 && (
        <>
          <div className="images">
            {draft.evidenceIds.map((id, i) => (
              <Photo key={id} id={id} index={i + 1} />
            ))}
          </div>
          {disconnected && <button onClick={reconnect}>Reconnect to reading</button>}
          {reading?.current === false && (
            <p role="alert">
              This reading is no longer current. Open Photos to review the capture.
            </p>
          )}
          {reading?.failed === true && (
            <p role="alert">Reading failed. The photos are still available.</p>
          )}
          {!disconnected &&
            draft.readingId !== undefined &&
            reading?.current !== false &&
            !result &&
            reading?.failed !== true && <p role="status">Reading label… You can keep working.</p>}
          {result && (
            <div className="reading">
              <h2>On the label</h2>
              {result.warnings.map((w) => (
                <p key={w}>{w}</p>
              ))}
              {result.subjects?.map((s) => {
                const region = s.regions[0];
                if (!region || reading === undefined) return null;
                const candidate = offer(s, result, data.beverages);
                const compare = !candidate && data.beverages.some((b) => matchesTitle(b, s.name));
                return (
                  <div key={JSON.stringify([s.name, s.regions])} className="subject">
                    <strong>{s.name}</strong>
                    <small>
                      {s.regions
                        .map(
                          (r) =>
                            "View " +
                            r.image_index +
                            " · " +
                            (r.x < 33 ? "left" : r.x > 66 ? "right" : "centre"),
                        )
                        .join(", ")}
                    </small>
                    {s.uncertainties.length > 0 && (
                      <p>{s.uncertainties.join(" ")} Check another angle before choosing.</p>
                    )}
                    {candidate && (
                      <p>In your catalogue · {cellar.catalogue.get(candidate.id)?.title}</p>
                    )}
                    {draft.find ? (
                      <button
                        onClick={() => {
                          findMatches(candidate ? "" : s.name, candidate?.id);
                        }}
                      >
                        Search stock
                      </button>
                    ) : (
                      <button
                        onClick={() => {
                          use({
                            name: s.name,
                            beverage: candidate?.id ?? (compare ? "" : "new"),
                            search: compare ? s.name : "",
                            source: { readingId: reading.readingId, region },
                          });
                        }}
                      >
                        {candidate
                          ? "Choose existing"
                          : compare
                            ? "Compare catalogue"
                            : "Review as new"}
                      </button>
                    )}
                  </div>
                );
              })}
              <details>
                <summary>Transcription and conflicts</summary>
                {result.canonical_label_text_lines.join(" · ")}
                {result.raw_text_by_image.map((r) => (
                  <p key={r.image_index}>
                    View {r.image_index} · {r.text} {r.notes.join(" ")}
                  </p>
                ))}
              </details>
            </div>
          )}
          {notes.map(
            (a) =>
              a.kind === "note" && (
                <p key={a.id}>
                  {a.body.instruction === true ? "Standing instruction" : "Saved review"} ·{" "}
                  {a.body.text}
                </p>
              ),
          )}
          {!draft.upload && (
            <ReviewActions cellar={cellar} reading={reading} disconnected={disconnected} />
          )}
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
  const result = reading?.result;
  return (
    <div className="actions">
      {draft.find && (
        <button
          onClick={() => {
            void decide({ retain: draft.captureId }, { ...draft, find: false });
          }}
        >
          Keep these photos
        </button>
      )}
      {!disconnected &&
        reading?.current !== false &&
        (draft.readingId === undefined || reading?.failed === true || result !== undefined) && (
          <button
            onClick={() => {
              void photos({
                ...draft,
                readingId: undefined,
                launch: draft.launch ?? crypto.randomUUID(),
              });
            }}
          >
            {reading?.failed === true || !result ? "Retry recognition" : "Read again"}
          </button>
        )}
      <button
        onClick={() => {
          edit(
            draft.find
              ? {
                  ...draft,
                  find: false,
                  evidenceIds: [],
                  captureId: undefined,
                  readingId: undefined,
                  launch: undefined,
                }
              : fresh(draft.location),
          );
        }}
      >
        {draft.find ? "Dismiss lookup" : "Next bottle"}
      </button>
    </div>
  );
}
