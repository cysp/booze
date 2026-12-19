import type { ReactElement } from "react";
import { CaptureDrafts } from "../CaptureDrafts.tsx";

const writable = new Set(["site-owner", "site-editor"]);

export function CaptureDraftHarness({
  children,
  writableSiteIds = writable,
}: {
  readonly children: ReactElement;
  readonly writableSiteIds?: ReadonlySet<string>;
}): ReactElement {
  return (
    <CaptureDrafts siteId="site-owner" writableSiteIds={writableSiteIds}>
      {children}
    </CaptureDrafts>
  );
}
