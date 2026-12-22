import { Button } from "@astryxdesign/core/Button";
import { TextInput } from "@astryxdesign/core/TextInput";
import type { ReactElement } from "react";
import { wineOptionLabel } from "../shared/wine-options.ts";
import { wineOptionsPageSchema } from "../shared/wine-resources.ts";
import type { CaptureFormState } from "./inventory-model.ts";
import { WineComparison } from "./WineMatches.tsx";
import { useDebouncedQuery } from "./useDebouncedQuery.ts";
import { useReadPage, type AuthHeadersProvider } from "./useReadPage.ts";

export function IntakeWine({
  form,
  setForm,
  getAuthHeaders,
}: {
  readonly form: CaptureFormState;
  readonly setForm: (form: CaptureFormState) => void;
  readonly getAuthHeaders: AuthHeadersProvider;
}): ReactElement {
  const { siteId, wine } = form;
  const text = (form.search ?? "").trim();
  const query = useDebouncedQuery(text);
  const active = siteId !== "" && !wine && query !== "" && text === query;
  const read = useReadPage({
    active,
    getAuthHeaders,
    path: "/api/wines?" + new URLSearchParams({ siteId, query, limit: "4" }).toString(),
    schema: wineOptionsPageSchema,
  });
  if (wine)
    return (
      <div className="selected-wine">
        <div className="intake-choice">
          <strong>{wineOptionLabel(wine)}</strong>
          <Button
            type="button"
            label="Change wine"
            onClick={() => {
              setForm({ ...form, wine: undefined });
            }}
          />
        </div>
        <p className="field-hint">
          {[wine.appellation, wine.region, ...wine.grapeVarieties].filter(Boolean).join(" · ")}
          <span className="record-id">
            Record ID <bdi>{wine.wineVintageId}</bdi>
          </span>
        </p>
        <WineComparison key={wine.wineVintageId} match={wine} getAuthHeaders={getAuthHeaders} />
      </div>
    );
  const matches = active ? read.page : null;
  return (
    <div className="intake-wine">
      <TextInput
        label="Search wines"
        autoComplete="off"
        placeholder="Producer, wine or vintage"
        value={form.search ?? ""}
        onChange={(value) => {
          setForm({ ...form, search: value });
        }}
      />
      {matches?.data
        .filter((option) => option.siteId === siteId)
        .map((option) => (
          <button
            className="intake-match"
            type="button"
            key={option.wineVintageId}
            onClick={() => {
              setForm({ ...form, wine: option });
            }}
          >
            <strong>{wineOptionLabel(option)}</strong>
            <span>
              {[option.appellation, option.region, ...option.grapeVarieties, option.wineVintageId]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </button>
        ))}
      {matches && matches.nextPageToken !== null ? (
        <Button
          type="button"
          label="More matching wines"
          isLoading={read.isRefreshing}
          clickAction={async () => {
            try {
              await read.loadMore();
            } catch {
              /* The status below reports failed reads. */
            }
          }}
        />
      ) : null}
      {active && read.error !== null ? (
        <div role="status">
          Search unavailable.
          <Button
            type="button"
            label="Retry wine search"
            clickAction={async () => {
              try {
                await read.refresh();
              } catch {
                /* Retain the warning until refresh succeeds. */
              }
            }}
          />
        </div>
      ) : matches?.totalCount === 0 ? (
        <p className="field-hint" role="status">
          No matches here. Enter wine details or add a photo.
        </p>
      ) : null}
    </div>
  );
}
