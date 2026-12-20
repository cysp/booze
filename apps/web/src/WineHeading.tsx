import { lazy, useEffect, useRef, useState, type ReactElement } from "react";
import type { WineSummary } from "../shared/inventory-queries.ts";
import type { LabelPreview } from "../shared/label-evidence.ts";
import { CellarIcon } from "./CellarIcon.tsx";
import { CatalogueLoadBoundary } from "./LazyLoadErrorBoundary.tsx";
import { bottleTitle, countLabel } from "./inventory-model.ts";
import { useCaptureImage } from "./useCaptureImage.ts";
import type { AuthHeadersProvider } from "./useReadPage.ts";

const EvidenceList = lazy(async () => ({
  default: (await import("./LabelEvidence.tsx")).EvidenceList,
}));

type Auth = { readonly getAuthHeaders: AuthHeadersProvider };

function Thumbnail({ captureId, imageAssetId, getAuthHeaders }: LabelPreview & Auth): ReactElement {
  const url = useCaptureImage(captureId, imageAssetId, getAuthHeaders, "preview");
  const [broken, setBroken] = useState<string>();
  return typeof url === "string" && broken !== url ? (
    <img
      alt=""
      src={url}
      onError={() => {
        setBroken(url);
      }}
    />
  ) : (
    <CellarIcon name="photo" />
  );
}

export function WineHeading({
  wine,
  ambiguous,
  getAuthHeaders,
}: Auth & {
  readonly wine: WineSummary;
  readonly ambiguous: boolean;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const [visible, setVisible] = useState(false);
  const target = useRef<HTMLButtonElement>(null);
  const { labelPreview, siteId, wineVintageId, bottleCount } = wine;
  const title = bottleTitle(wine);
  useEffect(() => {
    const button = target.current;
    let observer: IntersectionObserver | undefined;
    if (button && !visible && typeof IntersectionObserver !== "undefined") {
      observer = new IntersectionObserver((entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setVisible(true);
      });
      observer.observe(button);
    }
    return () => {
      observer?.disconnect();
    };
  }, [visible, labelPreview !== undefined]);
  const toggle = () => {
    setOpen(!open);
  };
  return (
    <>
      <div className="wine-heading">
        {labelPreview ? (
          <button
            ref={target}
            type="button"
            className="wine-thumbnail"
            aria-label={`${open ? "Hide" : "View"} label photos for ${title}`}
            aria-expanded={open}
            onClick={toggle}
          >
            {visible ? (
              <Thumbnail {...labelPreview} getAuthHeaders={getAuthHeaders} />
            ) : (
              <CellarIcon name="photo" />
            )}
          </button>
        ) : null}
        <h4>{title}</h4>
        <strong>{countLabel(bottleCount, "bottle")}</strong>
      </div>
      {ambiguous ? (
        <p className="field-hint">
          {labelPreview ? null : (
            <button className="browse-action" type="button" aria-expanded={open} onClick={toggle}>
              {open ? "Hide label photos" : "Compare label photos"}
            </button>
          )}{" "}
          Record ID <bdi>{wineVintageId}</bdi>
        </p>
      ) : null}
      {open && (labelPreview || ambiguous) ? (
        <CatalogueLoadBoundary>
          <EvidenceList
            siteId={siteId}
            wineVintageId={wineVintageId}
            getAuthHeaders={getAuthHeaders}
          />
        </CatalogueLoadBoundary>
      ) : null}
    </>
  );
}
