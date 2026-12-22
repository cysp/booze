// oxlint-disable import/max-dependencies -- This editor owns the wine read, preview and guarded write.
import { Button } from "@astryxdesign/core/Button";
import { Dialog, DialogHeader } from "@astryxdesign/core/Dialog";
import { TextInput } from "@astryxdesign/core/TextInput";
import { useEffect, useState, type ReactElement } from "react";
import { drinkingWindowSchema, windowExpectationSchema } from "../shared/drinking-window.ts";
import { wineMatchFieldLabels } from "../shared/wine-matches.ts";
import { calculateDrinkStatus } from "../shared/drink-status.ts";
import type { WineSummary } from "../shared/inventory-queries.ts";
import {
  bottleTitle,
  countLabel,
  drinkLabel,
  drinkWindow,
  parseOptionalYear,
} from "./inventory-model.ts";
import { loadWine, type WineResource } from "./wine-detail.ts";
import type { CatalogueOperation } from "./useCatalogue.ts";
import type { AuthHeadersProvider } from "./useReadPage.ts";
import { writeCatalogueJson } from "./writeCatalogueJson.ts";

type Props = {
  readonly selected: WineSummary;
  readonly getAuthHeaders: AuthHeadersProvider;
  readonly beginOperation: () => CatalogueOperation;
  readonly onClose: () => void;
};
type Years = { readonly from: string; readonly to: string };
function years(wine: WineResource): Years {
  return { from: String(wine.drinkFromYear ?? ""), to: String(wine.drinkToYear ?? "") };
}
function parseYear(text: string): number | null | undefined {
  return text.trim() === "" ? null : parseOptionalYear(text.trim().normalize("NFKC"));
}

export function DrinkingWindow({
  selected,
  getAuthHeaders,
  beginOperation,
  onClose,
}: Props): ReactElement {
  const { wine, draft, problem, setDraft, setWine, setProblem, setRetry } = useWindowDraft(
    selected,
    getAuthHeaders,
  );
  const [saving, setSaving] = useState(false);
  const [discard, setDiscard] = useState(false);
  const [latest, setLatest] = useState<WineResource>();
  const { siteId, wineVintageId } = selected;
  const { dirty, proposed } = review(wine, draft);
  function close(open: boolean): void {
    if (open || saving) return;
    if (dirty) setDiscard(true);
    else onClose();
  }
  const disabled =
    !dirty ||
    !proposed.success ||
    saving ||
    latest !== undefined ||
    problem !== undefined ||
    discard;
  async function save(): Promise<void> {
    if (!wine || !proposed.success || disabled) return;
    const operation = beginOperation();
    setSaving(true);
    try {
      const expected = windowExpectationSchema.parse({ ...wine, wineVintageId: wine.id });
      const response = await writeCatalogueJson(
        "/api/wines/drinking-window",
        "POST",
        await getAuthHeaders(),
        { expected, window: proposed.data },
      );
      if (response.ok) {
        await operation.completeMutation({
          refresh: "catalogue",
          successMessage:
            bottleTitle(wine) +
            " · " +
            (calculateDrinkStatus(proposed.data) === "unknown"
              ? "Drinking window cleared."
              : drinkWindow(proposed.data) + " saved."),
        });
        onClose();
        return;
      }
      if (response.status === 409) {
        await recheck(operation);
        return;
      }
      setProblem("Could not update this window. Check the latest wine before trying again.");
    } catch {
      setProblem("Save unconfirmed. Check the latest wine before trying again.");
    } finally {
      setSaving(false);
    }
  }
  async function recheck(operation = beginOperation()): Promise<void> {
    setSaving(true);
    try {
      const result = await loadWine(siteId, wineVintageId, getAuthHeaders);
      await operation.completeMutation({ refresh: "catalogue", successMessage: "" });
      setLatest(result);
      setProblem(undefined);
    } catch {
      setProblem("Could not check the latest wine. Your dates are still here.");
    } finally {
      setSaving(false);
    }
  }
  return (
    <Dialog
      isOpen
      aria-label="Drinking window"
      maxHeight="calc(100dvh - 32px)"
      width="min(480px, calc(100vw - 32px))"
      onOpenChange={close}
    >
      <DialogHeader
        title="Drinking window"
        subtitle={bottleTitle(wine ?? selected)}
        onOpenChange={close}
      />
      <div className="form-stack window-review">
        {wine && draft ? (
          <>
            <Scope wine={wine} />
            <IdentityChanges before={selected} after={wine} />
            <p>Leave either year blank if unknown. Clear both to remove the window.</p>
            <div className="window-years">
              <TextInput
                htmlName="drinkFromYear"
                autoComplete="off"
                inputMode="numeric"
                label="Drink from"
                value={draft.from}
                isDisabled={saving || discard}
                onChange={(from) => {
                  setDraft({ ...draft, from });
                }}
              />
              <TextInput
                htmlName="drinkToYear"
                autoComplete="off"
                inputMode="numeric"
                label="Drink to"
                value={draft.to}
                isDisabled={saving || discard}
                onChange={(to) => {
                  setDraft({ ...draft, to });
                }}
              />
            </div>
            <WindowPreview proposed={proposed} />
            {latest ? (
              <div className="form-stack window-preview" role="alert">
                <strong>Latest wine · {bottleTitle(latest)}</strong>
                <IdentityChanges before={wine} after={latest} />
                <Scope wine={latest} />
                <Button
                  label="Keep my dates for this wine"
                  variant="secondary"
                  onClick={() => {
                    setWine(latest);
                    setLatest(undefined);
                  }}
                />
                <Button
                  label="Use latest dates"
                  variant="secondary"
                  onClick={() => {
                    setWine(latest);
                    setDraft(years(latest));
                    setLatest(undefined);
                  }}
                />
              </div>
            ) : null}
          </>
        ) : problem === undefined ? (
          <p role="status">Checking shared window…</p>
        ) : null}
        {problem === undefined ? null : (
          <div role="alert">
            <p>{problem}</p>
            <Button
              label="Reload wine"
              isDisabled={saving}
              clickAction={async () => {
                if (wine) await recheck();
                else {
                  setProblem(undefined);
                  setRetry((attempt) => attempt + 1);
                }
              }}
            />
          </div>
        )}
        {discard ? (
          <div className="form-stack">
            <p role="alert">Discard your unsaved dates?</p>
            <Button
              label="Keep editing"
              onClick={() => {
                setDiscard(false);
              }}
            />
            <Button label="Discard dates" variant="secondary" onClick={onClose} />
          </div>
        ) : (
          <div className="dialog-actions">
            <Button
              label="Cancel"
              variant="secondary"
              isDisabled={saving}
              onClick={() => {
                close(false);
              }}
            />
            <Button
              label="Save window"
              variant="primary"
              isLoading={saving}
              isDisabled={disabled}
              clickAction={save}
            />
          </div>
        )}
      </div>
    </Dialog>
  );
}

function Scope({ wine }: { readonly wine: WineResource }): ReactElement {
  return (
    <div>
      <p>
        <strong>{countLabel(wine.bottleCount, "linked bottle")}</strong> · {wine.siteName}
      </p>
      <p>Shared across all locations and statuses.</p>
      <p>Recorded · {drinkWindow(wine)}</p>
      <details className="field-hint">
        <summary>Wine record</summary>
        <bdi>{wine.id}</bdi>
      </details>
    </div>
  );
}

function useWindowDraft(selected: WineSummary, getAuthHeaders: AuthHeadersProvider) {
  const [wine, setWine] = useState<WineResource>();
  const [draft, setDraft] = useState<Years>();
  const [retry, setRetry] = useState(0);
  const [problem, setProblem] = useState<string>();
  const { siteId, wineVintageId } = selected;
  useEffect(() => {
    let current = true;
    async function open(): Promise<void> {
      try {
        const result = await loadWine(siteId, wineVintageId, getAuthHeaders);
        if (current) {
          setWine(result);
          setDraft(years(result));
        }
      } catch {
        if (current) setProblem("Could not check the wine and its linked bottles.");
      }
    }
    if (!wine) void open();
    return () => {
      current = false;
    };
  }, [siteId, wineVintageId, getAuthHeaders, retry, wine]);
  return { wine, draft, problem, setWine, setDraft, setProblem, setRetry };
}

function review(wine: WineResource | undefined, draft: Years | undefined) {
  const original = wine && years(wine);
  const dirty =
    original !== undefined &&
    draft !== undefined &&
    (draft.from !== original.from || draft.to !== original.to);
  const proposed = drinkingWindowSchema.safeParse({
    drinkFromYear: parseYear(draft?.from ?? ""),
    drinkToYear: parseYear(draft?.to ?? ""),
  });
  return { dirty, proposed };
}
function WindowPreview({
  proposed,
}: {
  readonly proposed: ReturnType<typeof review>["proposed"];
}): ReactElement {
  if (proposed.success) {
    const status = calculateDrinkStatus(proposed.data);
    return (
      <p role="status" className="window-preview">
        {status === "unknown"
          ? "No drinking window"
          : drinkWindow(proposed.data) + " · " + drinkLabel(status)}
      </p>
    );
  }
  return (
    <p role="alert">
      {proposed.error.issues[0]?.code === "custom"
        ? "The end year must be the same as or later than the start year."
        : "Use years from 1800 to 2200, or leave the field blank."}
    </p>
  );
}

function identityValue(value: string | readonly string[] | null): string {
  if (value === null || value.length === 0) return "unknown";
  return typeof value === "string"
    ? "“" + value + "”"
    : value.map((grape) => "“" + grape + "”").join(", ");
}

function IdentityChanges({
  before,
  after,
}: {
  readonly before: WineSummary | WineResource;
  readonly after: WineResource;
}): ReactElement {
  const labels = { ...wineMatchFieldLabels, region: "Region", displayName: "Name" };
  const fields = [
    "wineryName",
    "brandName",
    "designation",
    "displayName",
    "region",
    "appellation",
    "grapeVarieties",
    "vintageLabel",
  ] as const;
  return (
    <>
      {fields.map((key) => {
        const original = before[key];
        const current = after[key];
        if (JSON.stringify(original) === JSON.stringify(current)) return null;
        const label = key === "vintageLabel" ? labels.vintage : labels[key];
        return (
          <p key={key}>
            <strong>{label}</strong> changed from {identityValue(original)} to{" "}
            {identityValue(current)}
          </p>
        );
      })}
    </>
  );
}
