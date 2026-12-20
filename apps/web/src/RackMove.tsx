import { Button } from "@astryxdesign/core/Button";
import { Selector } from "@astryxdesign/core/Selector";
import { useId, useState, type ReactElement } from "react";
import { z } from "zod";
import { rackPreviewSchema, type RackPreview } from "../shared/stock-actions.ts";
import { compareLocationPath, countLabel, type LocationItem } from "./inventory-model.ts";
import type { AuthHeadersProvider } from "./useReadPage.ts";
import type { StockController } from "./useStockController.ts";
import { writeCatalogueJson } from "./writeCatalogueJson.ts";

export function RackMove({
  siteId,
  rackId,
  label,
  locations,
  stock,
  getAuthHeaders,
}: {
  readonly siteId: string;
  readonly rackId: string | null;
  readonly label: string;
  readonly locations: readonly LocationItem[];
  readonly stock: StockController;
  readonly getAuthHeaders: AuthHeadersProvider;
}): ReactElement | null {
  const id = useId();
  const [preview, setPreview] = useState<RackPreview | "loading" | "failed" | "large" | null>(null);
  const [target, setTarget] = useState("");
  if (rackId === null) return null;
  const destinations = locations.filter(
    (location) => location.siteId === siteId && location.id !== rackId,
  );
  if (destinations.length === 0) return null;
  const destination = destinations.find((location) => location.id === target);
  async function review() {
    setPreview("loading");
    setTarget("");
    try {
      const response = await writeCatalogueJson("/api/stock/rack", "POST", await getAuthHeaders(), {
        siteId,
        rackId,
      });
      if (!response.ok) {
        setPreview(response.status === 422 ? "large" : "failed");
        return;
      }
      const { data } = z.object({ data: rackPreviewSchema }).parse(await response.json());
      setPreview(data.line.rackId === rackId ? data : "failed");
    } catch {
      setPreview("failed");
    }
  }
  if (preview === null || typeof preview === "string")
    return (
      <div className="stock-options">
        {preview === "failed" ? (
          <span role="alert">Could not check this rack. Refresh or try again.</span>
        ) : null}
        {preview === "large" ? (
          <span role="alert">
            This rack is too large to move at once. Move smaller groups from Wines.
          </span>
        ) : null}
        <Button
          variant="ghost"
          label={preview === "loading" ? "Checking rack…" : "Move entire rack"}
          isDisabled={stock.blocked || preview === "loading"}
          onClick={() => {
            void review();
          }}
        />
      </div>
    );
  const { line, wineCount, sizes, marked, reserved, positioned } = preview;
  const summary = countLabel(line.quantity, "bottle");
  return (
    <div className="stock-form stock-source">
      <p>
        <strong>{label}</strong> · {summary} across {countLabel(wineCount, "wine")}
      </p>
      <p>{sizes.map((size) => `${size.quantity} × ${size.volumeMl} ml`).join(" · ")}</p>
      <p>
        Includes every in-stock bottle directly here, even on later pages. Bottles in nested
        locations stay where they are.
      </p>
      {marked > 0 ? (
        <p>
          {marked} marked or reserved, including {reserved} reserved. Reservations stay with the
          bottles.
        </p>
      ) : null}
      {positioned > 0 ? <p>Moving clears {countLabel(positioned, "position note")}.</p> : null}
      <Selector
        label="Move rack contents to"
        htmlName={id}
        placeholder="Choose a destination"
        options={destinations
          .toSorted(compareLocationPath)
          .map((location) => ({ value: location.id, label: location.label }))}
        value={target}
        onChange={setTarget}
      />
      <div className="stock-options">
        <Button
          label={marked > 0 ? `Move all ${line.quantity}, including marked` : `Move all ${summary}`}
          variant="secondary"
          isDisabled={stock.blocked || !destination}
          onClick={() => {
            if (!destination) return;
            void stock.change(
              siteId,
              `Move ${summary} · ${label} → ${destination.label}`,
              [line],
              {
                kind: "move",
                storageLocationId: destination.id,
              },
              `Moved ${summary} from ${label} to ${destination.label}.`,
            );
            setPreview(null);
          }}
        />
        <Button
          label="Cancel"
          variant="ghost"
          onClick={() => {
            setPreview(null);
          }}
        />
      </div>
    </div>
  );
}
