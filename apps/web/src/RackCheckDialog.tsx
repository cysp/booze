// oxlint-disable import/max-dependencies -- This dialog composes the count, current authorised stock and existing stock feedback.
import { Button } from "@astryxdesign/core/Button";
import { Dialog, DialogHeader } from "@astryxdesign/core/Dialog";
import { Selector } from "@astryxdesign/core/Selector";
import { useEffect, useState, type ReactElement } from "react";
import { rackCheckSchema, type RackCheck } from "../shared/rack-check.ts";
import {
  countKey,
  identify,
  reconcile,
  restoreCount,
  trackedBottles,
  type CountDraft,
} from "./rack-count.ts";
import {
  compareLocationPath,
  siteLabel,
  type LocationItem,
  type SiteItem,
} from "./inventory-model.ts";
import type { AuthHeadersProvider } from "./useReadPage.ts";
import type { StockController } from "./useStockController.ts";
import { StockFeedback } from "./StockFeedback.tsx";
import { RackSheet } from "./RackSheet.tsx";
import { writeCatalogueJson } from "./writeCatalogueJson.ts";
// oxlint-disable-next-line import/no-unassigned-import -- Load only for the stocktaking workflow.
import "./RackCheck.css";

type Props = {
  readonly actor: string;
  readonly drafts: Map<string, CountDraft | null>;
  readonly initialRack: string;
  readonly locations: readonly LocationItem[];
  readonly sites: readonly SiteItem[];
  readonly stock: StockController;
  readonly getAuthHeaders: AuthHeadersProvider;
  readonly onClose: () => void;
};
function hasCount(key: string): boolean {
  try {
    return sessionStorage.getItem(key) !== null;
  } catch {
    return false;
  }
}

export function RackCheckDialog(props: Props): ReactElement {
  const { actor, sites, locations, initialRack, onClose } = props;
  const [selected, setSelected] = useState(initialRack);
  const [open, setOpen] = useState(initialRack);
  const options = locations
    .filter((item) => sites.some((site) => site.id === item.siteId))
    .toSorted(compareLocationPath)
    .map((item) => {
      const name = siteLabel({ id: item.siteId, name: item.siteName }, sites) + " / " + item.label;
      const key = countKey(actor, item.siteId, item.id);
      const saved = props.drafts.has(key) ? props.drafts.get(key) !== null : hasCount(key);
      return { item, name, saved, value: item.id, label: saved ? name + " · Paused" : name };
    });
  const target = options.find((row) => row.value === open);
  const choice = options.find((row) => row.value === selected);
  const close = (visible: boolean) => {
    if (!visible) onClose();
  };
  return (
    <Dialog
      aria-label="Check a rack"
      isOpen
      maxHeight="calc(100dvh - 32px)"
      width="min(620px, calc(100vw - 32px))"
      onOpenChange={close}
    >
      <DialogHeader title="Check a rack" onOpenChange={close} />
      <div className="rack-check">
        {open === "" ? (
          <>
            <p>
              Count one location, including reserved bottles. Nested locations have their own
              counts.
            </p>
            {options.length === 0 ? (
              <p>No locations available. Check Sites and locations in Cellar tools.</p>
            ) : (
              <>
                <Selector
                  label="Location to check"
                  htmlName="rack-check"
                  value={selected}
                  placeholder="Choose a location"
                  options={options}
                  onChange={setSelected}
                />
                <Button
                  label={choice?.saved === true ? "Resume count" : "Start count"}
                  isDisabled={!choice}
                  onClick={() => {
                    setOpen(selected);
                  }}
                />
              </>
            )}
            <p className="field-hint">
              Counts stay in this tab. Counting leaves inventory unchanged.
            </p>
          </>
        ) : target ? (
          <ActiveCheck {...props} key={target.value} location={target.item} label={target.name} />
        ) : (
          <p role="alert">This location is no longer available.</p>
        )}
      </div>
    </Dialog>
  );
}

type ActiveProps = Props & { readonly location: LocationItem; readonly label: string };
type Result = { rack: RackCheck; draft: CountDraft; limited: boolean };
type Failure = "unavailable" | "denied" | "invalid";

function useRackCount({ actor, drafts, location, stock, getAuthHeaders }: ActiveProps) {
  const { siteId, id: rackId } = location;
  const key = countKey(actor, siteId, rackId);
  const [result, setResult] = useState<Result | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [saved, setSaved] = useState(true);
  const [version, setVersion] = useState(0);
  const [loading, setLoading] = useState(true);
  const reload = () => {
    setLoading(true);
    setVersion((v) => v + 1);
  };
  // Keep the current workspace authoritative even if access to tab storage
  // changes. A null entry also masks earlier data we could not remove.
  function save(draft: CountDraft | null) {
    drafts.set(key, draft);
    try {
      if (draft) sessionStorage.setItem(key, JSON.stringify(draft));
      else sessionStorage.removeItem(key);
      setSaved(true);
    } catch {
      setSaved(false);
      if (draft) {
        try {
          sessionStorage.removeItem(key);
        } catch {
          /* Storage is unavailable in this tab. */
        }
      }
    }
  }
  // Reauthorise before showing saved observations. A confirmation, retry or
  // undo can change membership even if the count itself never changed.
  useEffect(() => {
    let current = true;
    async function load() {
      let draft = drafts.get(key) ?? null;
      if (!drafts.has(key)) {
        try {
          draft = restoreCount(key, { siteId, rackId });
        } catch (error) {
          if (
            error instanceof SyntaxError ||
            (error instanceof Error && error.name === "ZodError")
          ) {
            setFailure("invalid");
            setLoading(false);
            return;
          }
          setSaved(false);
        }
      }
      try {
        const headers = await getAuthHeaders();
        const read = async (tracked: string[]) =>
          writeCatalogueJson("/api/stock/rack-check", "POST", headers, { siteId, rackId, tracked });
        const tracked = [...trackedBottles(draft)];
        let response = await read(tracked);
        if (!current) return;
        // Keep the full count editable. Unverified outsiders stay ambiguous
        // and cannot be used for a correction.
        const limited = response.status === 413 && tracked.length > 0;
        if (limited) response = await read([]);
        if (!current) return;
        if (response.status === 401) setResult(null);
        if ([403, 404].includes(response.status)) {
          save(null);
          setResult(null);
          setFailure("denied");
          return;
        }
        if (!response.ok) throw new Error("Unavailable");
        const rack = rackCheckSchema.parse(await response.json());
        if (!current) return;
        if (rack.siteId !== siteId || rack.rackId !== rackId) throw new Error("Wrong rack");
        const next = reconcile(rack, draft);
        save(next);
        setResult({ rack, draft: next, limited });
        setFailure(null);
      } catch {
        if (current) setFailure("unavailable");
      } finally {
        if (current) setLoading(false);
      }
    }
    setLoading(true);
    void load();
    return () => {
      current = false;
    };
  }, [key, siteId, rackId, getAuthHeaders, drafts, version, stock.feedback]);
  return { save, reload, loading, saved, result, failure, setResult };
}
function ActiveCheck(props: ActiveProps): ReactElement {
  const { sites, location, label, locations, stock, getAuthHeaders, onClose } = props;
  const { save, reload, loading, saved, result, failure, setResult } = useRackCount(props);
  const { siteId } = location;
  const [review, setReview] = useState(false);
  const [finish, setFinish] = useState(false);
  const writable = sites.some((site) => site.id === siteId && site.role !== "viewer");
  return (
    <>
      <strong>{label}</strong>
      {saved ? null : (
        <p role="alert">
          Tab storage unavailable. Reloading can lose changes or bring back an earlier count.
        </p>
      )}
      {result ? <RackFeedback stock={stock} writable={writable} rack={result.rack} /> : null}
      {loading ? (
        <p role="status">Checking current stock…</p>
      ) : failure === "invalid" ? (
        <>
          <p role="alert">The saved count is unreadable.</p>
          <Button
            label="Discard saved count"
            onClick={() => {
              save(null);
              reload();
            }}
          />
        </>
      ) : failure ? (
        <>
          <p role="alert">
            {failure === "denied" ? "Rack or access unavailable." : "Could not refresh this rack."}
          </p>
          <Button label="Retry rack" onClick={reload} />
        </>
      ) : result ? (
        <>
          {result.limited ? (
            <p role="alert">
              Too many identities to check other locations. Unlink bottles in Edit count and
              recheck.
            </p>
          ) : null}
          <RackSheet
            draft={result.draft}
            saved={saved}
            rack={{ ...result.rack, canEdit: result.rack.canEdit && writable }}
            review={review}
            locations={locations}
            getAuthHeaders={getAuthHeaders}
            stock={stock}
            onFound={(item) => {
              const draft = identify(result.draft, item);
              save(draft);
              reload();
            }}
            onEdit={(draft) => {
              save(draft);
              setResult({ ...result, draft });
            }}
            onReview={() => {
              setReview(true);
              reload();
            }}
            onCount={() => {
              setReview(false);
              setFinish(false);
            }}
            onPause={onClose}
            onRefresh={reload}
          />
          {finish ? (
            <div className="rack-end">
              <p>
                Clear this count, including unresolved observations? Inventory and confirmed changes
                will stay as they are.
              </p>
              <div className="rack-actions">
                <Button
                  label="Clear count"
                  variant="secondary"
                  onClick={() => {
                    save(null);
                    onClose();
                  }}
                />
                <Button
                  label="Keep counting"
                  variant="ghost"
                  onClick={() => {
                    setFinish(false);
                  }}
                />
              </div>
            </div>
          ) : (
            <Button
              label="Finish and clear count"
              variant="ghost"
              isDisabled={stock.blocked}
              onClick={() => {
                setFinish(true);
              }}
            />
          )}
        </>
      ) : null}
    </>
  );
}

function RackFeedback({
  stock,
  writable,
  rack,
}: {
  readonly stock: StockController;
  readonly writable: boolean;
  readonly rack: RackCheck;
}): ReactElement {
  const { siteId, rackId } = rack;
  const feedback = stock.feedback;
  const operation = feedback?.retry ?? feedback?.undo;
  const scoped = operation
    ? operation.command.siteId === siteId && operation.rackId === rackId
    : feedback?.siteId === siteId && feedback.rackId === rackId;
  return (
    <>
      {scoped && writable && rack.canEdit ? (
        <StockFeedback stock={stock} />
      ) : stock.feedback?.retry ? (
        <p role="alert">
          Pause this count and resolve the pending stock change before making corrections.
        </p>
      ) : null}
      {rack.canEdit && !writable ? (
        <p role="alert">Reload to pick up your new editing access.</p>
      ) : null}
    </>
  );
}
