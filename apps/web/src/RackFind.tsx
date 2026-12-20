import { Button } from "@astryxdesign/core/Button";
import { TextInput } from "@astryxdesign/core/TextInput";
import { useState, type ReactElement } from "react";
import { z } from "zod";
import { inventoryPageSchema } from "../shared/inventory-queries.ts";
import { rackBottleSchema, type RackBottle } from "../shared/rack-check.ts";
import { storagePath, type LocationItem } from "./inventory-model.ts";
import { markings, wineLabel, type CountDraft } from "./rack-count.ts";
import { useDebouncedQuery } from "./useDebouncedQuery.ts";
import { fetchCatalogueDetail, useReadPage, type AuthHeadersProvider } from "./useReadPage.ts";

type Props = {
  readonly draft: CountDraft;
  readonly identified: ReadonlySet<string>;
  readonly locations: readonly LocationItem[];
  readonly getAuthHeaders: AuthHeadersProvider;
  readonly onEdit: (draft: CountDraft) => void;
  readonly onFound: (bottle: RackBottle) => void;
};
const detailSchema = z.object({
  data: rackBottleSchema.extend({ siteId: z.string(), status: z.literal("in_stock") }),
});
export function RackFind(props: Props): ReactElement {
  const { draft, onEdit } = props;
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [quantity, setQuantity] = useState("1");
  return (
    <details
      className="rack-row"
      open={open}
      onToggle={(e) => {
        setOpen(e.currentTarget.open);
      }}
    >
      <summary>Found something else?</summary>
      {open ? <Lookup {...props} /> : null}
      <h3>Unidentified bottles</h3>
      <p className="field-hint">
        Only record bottles outside the counts above. Remove this observation when you identify
        them.
      </p>
      <TextInput label="Label or markings" value={name} onChange={setName} />
      <label>
        Quantity{" "}
        <input
          inputMode="numeric"
          value={quantity}
          onChange={(e) => {
            if (/^\d{0,9}$/u.test(e.target.value)) setQuantity(e.target.value);
          }}
        />
      </label>
      <Button
        label="Record observation"
        variant="secondary"
        isDisabled={name.trim() === "" || Number(quantity) < 1}
        onClick={() => {
          onEdit({
            ...draft,
            unknown: [...draft.unknown, { label: name.trim(), quantity: Number(quantity) }],
          });
          setName("");
          setQuantity("1");
          setOpen(false);
        }}
      />
    </details>
  );
}

function Lookup(props: Props): ReactElement {
  const [input, setInput] = useState("");
  const query = useDebouncedQuery(input).trim();
  return (
    <>
      <TextInput label="Search other locations at this site" value={input} onChange={setInput} />
      {query !== "" && query === input.trim() ? (
        <Results
          key={query}
          {...props}
          query={query}
          onFound={(b) => {
            props.onFound(b);
            setInput("");
          }}
        />
      ) : null}
    </>
  );
}
function Results({
  draft,
  getAuthHeaders,
  locations,
  onFound,
  identified,
  query,
}: Props & { readonly query: string }): ReactElement {
  const params = new URLSearchParams({
    siteId: draft.siteId,
    query,
    status: "in_stock",
    limit: "10",
  });
  const read = useReadPage({
    path: "/api/bottles?" + params.toString(),
    active: query !== "",
    getAuthHeaders,
    schema: inventoryPageSchema,
    requireStablePages: true,
  });
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<RackBottle | null>(null);
  const [failed, setFailed] = useState(false);
  async function inspect(id: string) {
    setLoading(true);
    setFailed(false);
    setSelected(null);
    try {
      const response = await fetchCatalogueDetail("/api/bottles", id, await getAuthHeaders());
      if (!response.ok) throw new Error("Bottle unavailable");
      const { data } = detailSchema.parse(await response.json());
      if (data.id !== id || data.siteId !== draft.siteId || data.storageLocationId === draft.rackId)
        throw new Error("Bottle moved");
      setSelected(data);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }
  const results =
    read.page?.data.filter(
      (item) => item.siteId === draft.siteId && item.storageLocationId !== draft.rackId,
    ) ?? [];
  return (
    <>
      {read.error !== null || read.pageChanged ? (
        <>
          <p role="alert">Could not verify these results. Refresh before choosing a bottle.</p>
          <Button
            label="Refresh search"
            variant="secondary"
            clickAction={async () => {
              try {
                await read.refresh();
              } catch {
                /* useReadPage retains the warning until success. */
              }
            }}
          />
        </>
      ) : null}
      {read.isLoading || loading ? <p role="status">Checking bottles…</p> : null}
      {failed ? <p role="alert">Bottle unavailable or moved. Check again.</p> : null}
      {!read.pageChanged && read.error === null && read.page ? (
        <>
          {results.length === 0 ? <p>No other bottles on this page.</p> : null}
          {results.map((item) => (
            <div className="rack-identity" key={item.id}>
              {item.id === selected?.id ? (
                <>
                  <p>
                    {wineLabel(selected)} · {selected.volumeMl} ml
                  </p>
                  <p>
                    {selected.storageLocationId === null
                      ? "No specific location"
                      : (locations.find((l) => l.id === selected.storageLocationId)?.label ??
                        "Another location")}
                  </p>
                  <p>{markings(selected)}</p>
                  <button
                    type="button"
                    onClick={() => {
                      onFound(selected);
                      setSelected(null);
                    }}
                  >
                    Include in count
                  </button>
                </>
              ) : (
                <>
                  <p>
                    {wineLabel(item)} · {item.volumeMl} ml
                  </p>
                  <p className="field-hint">
                    {storagePath(item, locations)} {item.bottleNumber}
                  </p>
                  <button
                    type="button"
                    disabled={loading || identified.has(item.id)}
                    onClick={() => {
                      void inspect(item.id);
                    }}
                  >
                    Check markings
                  </button>
                </>
              )}
            </div>
          ))}
          {read.page.nextPageToken === null ? null : (
            <Button
              label="More bottles"
              variant="ghost"
              clickAction={async () => {
                try {
                  await read.loadMore();
                } catch {
                  /* useReadPage owns the warning. */
                }
              }}
            />
          )}
        </>
      ) : null}
    </>
  );
}
