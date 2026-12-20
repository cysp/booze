/* oxlint-disable import/max-dependencies -- The application composition root wires each area. */
import { AppShell } from "@astryxdesign/core/AppShell";
import { Badge } from "@astryxdesign/core/Badge";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Tab, TabList } from "@astryxdesign/core/TabList";
import { TopNav, TopNavHeading } from "@astryxdesign/core/TopNav";
import { lazy, Suspense, useEffect, useMemo, useState, type ReactElement } from "react";

import { CellarIcon } from "./CellarIcon.tsx";
import { CaptureDrafts } from "./CaptureDrafts.tsx";
import { LazyLoadErrorBoundary } from "./LazyLoadErrorBoundary.tsx";
import { useDebouncedQuery } from "./useDebouncedQuery.ts";
import { useCatalogue } from "./useCatalogue.ts";
import { inventoryRead, useCatalogueUrlState } from "./useCatalogueUrlState.ts";
import { useReturnFocus } from "./useReturnFocus.ts";
import {
  useBottleController,
  useCaptureController,
  useLocationController,
  useSiteController,
} from "./useCatalogueControllers.ts";
import type { AuthMode } from "./inventory-model.ts";

type AppProps = {
  readonly authMode: AuthMode;
};

type CatalogueProps = {
  readonly additionScope: string;
  readonly authMode: AuthMode;
  readonly authControl: ReactElement;
  readonly getAuthHeaders: () => Promise<Record<string, string>>;
};

const InventoryArea = lazy(async () => {
  const module = await import("./InventoryView.tsx");
  return { default: module.InventoryArea };
});

const BottleModal = lazy(async () => {
  const module = await import("./BottleModal.tsx");
  return { default: module.BottleModal };
});
const BottleDetails = lazy(async () => {
  const module = await import("./BottleDetails.tsx");
  return { default: module.BottleDetails };
});

const CaptureArea = lazy(async () => {
  const module = await import("./CaptureView.tsx");
  return { default: module.CaptureArea };
});

const ManagementArea = lazy(async () => {
  const module = await import("./ManagementView.tsx");
  return { default: module.ManagementArea };
});

async function getDevelopmentAuthHeaders(): Promise<Record<string, string>> {
  return { "x-dev-user": "local-browser" };
}

async function setDevelopmentAuthCookie(): Promise<void> {
  if (!("cookieStore" in window)) {
    return;
  }

  await window.cookieStore.set({
    name: "booze_dev_user",
    path: "/",
    sameSite: "lax",
    value: "local-browser",
  });
}

export function App({ authMode }: AppProps): ReactElement {
  useEffect(() => {
    if (authMode === "development") {
      void setDevelopmentAuthCookie();
    }
  }, [authMode]);

  return (
    <Catalogue
      additionScope="development"
      authControl={<></>}
      authMode={authMode}
      getAuthHeaders={getDevelopmentAuthHeaders}
    />
  );
}

export function Catalogue({
  additionScope,
  authMode,
  authControl,
  getAuthHeaders,
}: CatalogueProps): ReactElement {
  return (
    <CatalogueWorkspace
      key={additionScope}
      additionScope={additionScope}
      authMode={authMode}
      authControl={authControl}
      getAuthHeaders={getAuthHeaders}
    />
  );
}

function CatalogueWorkspace({
  additionScope,
  authMode,
  authControl,
  getAuthHeaders,
}: CatalogueProps): ReactElement {
  const urlState = useCatalogueUrlState();
  const inventoryQuery = useDebouncedQuery(urlState.filter);
  const [captureView, setCaptureView] = useState<"action" | "all">("action");
  const read = inventoryRead(urlState, inventoryQuery);
  const {
    captures,
    inventory,
    capturePage,
    beginOperation,
    isLoading,
    locations,
    refreshIssues,
    refreshSites,
    retryRefresh,
    sites,
    sitesLoaded,
    summary,
    status,
    trackPendingCapture,
  } = useCatalogue(getAuthHeaders, {
    area: urlState.area,
    inventoryRead: read,
    captureView,
  });
  const writableSites = useMemo(
    () => sites.filter((site) => site.role === "owner" || site.role === "editor"),
    [sites],
  );
  const writableSiteIds = useMemo(
    () => new Set(writableSites.map((site) => site.id)),
    [writableSites],
  );
  const { area, setArea } = urlState;
  const bottleController = useBottleController({
    additionScope,
    beginOperation,
    getAuthHeaders,
    writableSites,
    sitesLoaded,
    refreshSites,
  });
  const captureController = useCaptureController({
    additionScope,
    beginOperation,
    getAuthHeaders,
    writableSites,
    refreshSites,
    trackPendingCapture,
  });
  const locationController = useLocationController({
    beginOperation,
    getAuthHeaders,
    writableSites,
  });
  const siteController = useSiteController({
    beginOperation,
    getAuthHeaders,
  });
  const bottleDialog = bottleController.dialog;
  const isBottleDialogOpen = bottleDialog.kind === "add" || bottleDialog.kind === "details";
  const captureBottleDialogTrigger = useReturnFocus(isBottleDialogOpen, "#add-bottle-trigger");
  function openBottle(item: { readonly id: string }): void {
    captureBottleDialogTrigger();
    void bottleController.openBottleDetails(item);
  }

  function addBottle(): void {
    captureBottleDialogTrigger();
    bottleController.openAddBottle();
  }

  const shell = (
    <AppShell
      contentPadding={0}
      height="auto"
      variant="wash"
      topNav={
        <TopNav
          className="cellar-nav"
          endContent={
            <div className="header-actions">
              {authMode === "development" ? <Badge label="Local" variant="neutral" /> : null}
              {authControl}
            </div>
          }
          heading={
            <TopNavHeading
              className="cellar-brand"
              heading="Booze"
              logo={<img alt="" className="brand-logo" height="36" src="/favicon.svg" width="36" />}
              superheading="Wine cellar"
            />
          }
          label="Booze navigation"
        />
      }
    >
      <div className="app-content">
        <h1 className="visually-hidden">Wine cellar</h1>
        <p
          className={
            status === "" && bottleDialog.kind !== "loading" ? "visually-hidden" : "cellar-status"
          }
          aria-live="polite"
          role="status"
        >
          {bottleDialog.kind === "loading" ? "Loading bottle details..." : status}
        </p>
        <section className="hero-band" aria-label="Cellar summary">
          <dl>
            <div>
              <dt>In stock</dt>
              <dd>{summary.inStockBottleCount}</dd>
            </div>
            <div>
              <dt id="drink-queue-label">Drink queue</dt>
              <dd>
                <button
                  type="button"
                  aria-labelledby="drink-queue-label drink-queue-count"
                  id="drink-queue-count"
                  onClick={urlState.openDrinkQueue}
                >
                  <span>{summary.drinkQueueBottleCount}</span>
                  <CellarIcon name="arrow" />
                </button>
              </dd>
            </div>
            <div>
              <dt>Captures</dt>
              <dd>{summary.captures.actionable + summary.captures.processing}</dd>
            </div>
          </dl>
        </section>

        {refreshIssues.map((issue) => (
          <Banner
            key={issue.collection}
            aria-label={issue.message}
            endContent={
              <Button
                clickAction={async () => retryRefresh(issue.collection)}
                label="Retry refresh"
                variant="ghost"
              />
            }
            role="alert"
            status="warning"
            title={issue.message}
          />
        ))}

        <TabList
          className="cellar-tabs"
          hasDivider
          layout="fill"
          value={area}
          onChange={(value: string) => {
            if (value === "inventory" || value === "captures" || value === "management") {
              setArea(value);
            }
          }}
        >
          <Tab
            icon={<CellarIcon name="inventory" size={18} />}
            label="Inventory"
            value="inventory"
          />
          <Tab icon={<CellarIcon name="camera" size={18} />} label="Capture" value="captures" />
          <Tab icon={<CellarIcon name="storage" size={18} />} label="Storage" value="management" />
        </TabList>

        <LazyLoadErrorBoundary
          description="Reload the latest application files and try this workspace again."
          key={area}
          title="Cellar workspace could not be loaded"
        >
          <Suspense fallback={<p role="status">Loading cellar workspace…</p>}>
            {area === "inventory" ? (
              <InventoryArea
                controls={urlState}
                getAuthHeaders={getAuthHeaders}
                inventoryPath={read.path}
                page={inventory.page}
                sites={sites}
                onRepeat={(wine) => {
                  captureBottleDialogTrigger();
                  bottleController.openAddMore(wine);
                }}
                isLoadingMore={inventory.isRefreshing}
                onLoadMore={inventory.loadMore}
                isLoading={isLoading}
                onCreateSite={
                  sites.length === 0 && refreshIssues.length === 0
                    ? () => {
                        setArea("management");
                      }
                    : undefined
                }
                editableSiteIds={writableSiteIds}
                locations={locations}
                onAddBottle={addBottle}
                onOpenBottle={openBottle}
              />
            ) : area === "captures" ? (
              <CaptureArea
                onAddBottle={addBottle}
                onShowAll={() => {
                  setArea("captures");
                }}
                linkedCapture={urlState.linkedCapture}
                captures={captures}
                counts={capturePage.page?.counts ?? summary.captures}
                totalCount={capturePage.page?.totalCount ?? 0}
                hasMore={capturePage.page?.nextPageToken !== null && capturePage.page !== null}
                isLoading={capturePage.isLoading}
                isLoadingMore={capturePage.isRefreshing}
                onLoadMore={capturePage.loadMore}
                view={captureView}
                onViewChange={setCaptureView}
                getAuthHeaders={getAuthHeaders}
                form={captureController.captureForm}
                isSaving={captureController.isSaving}
                locations={locations}
                sites={writableSites}
                writableSiteIds={writableSiteIds}
                setForm={captureController.setCaptureForm}
                onDelete={captureController.deleteCapture}
                onOpenBottle={openBottle}
                onImport={captureController.importCapture}
                onSaveReview={captureController.saveCaptureReview}
                onRetry={captureController.retryCapture}
                onSubmit={captureController.submitCapture}
                onCancelAddition={captureController.cancelAddition}
              />
            ) : (
              <ManagementArea
                locationController={locationController}
                locations={locations}
                siteController={siteController}
                sites={sites}
                writableSiteIds={writableSiteIds}
                onUseLocation={(location) => {
                  captureBottleDialogTrigger();
                  bottleController.openAddBottle(location);
                }}
              />
            )}
          </Suspense>
        </LazyLoadErrorBoundary>
        <LazyLoadErrorBoundary
          description="Reload the application to reopen the bottle."
          title="Bottle details could not be loaded"
        >
          <Suspense fallback={<p role="status">Opening bottle…</p>}>
            {bottleDialog.kind === "add" ? (
              <BottleModal
                getAuthHeaders={getAuthHeaders}
                action={bottleController.addAction}
                onDismiss={bottleController.closeBottleDialog}
                isSaving={bottleController.isSaving}
                locations={locations}
                sites={writableSites}
                onClose={bottleController.cancelAddition}
                onSubmit={bottleController.saveBottle}
              />
            ) : bottleDialog.kind === "details" ? (
              <BottleDetails
                key={bottleDialog.item.id}
                item={bottleDialog.item}
                onAddMore={bottleController.openAddMore}
                canEdit={writableSiteIds.has(bottleDialog.item.siteId)}
                getAuthHeaders={getAuthHeaders}
                isSaving={bottleController.isSaving}
                locations={locations}
                sites={writableSites}
                onClose={bottleController.closeBottleDialog}
                onDelete={async () => bottleController.deleteBottle(bottleDialog.item)}
                onStatusChange={async (bottleStatus) =>
                  bottleController.updateBottle({
                    item: bottleDialog.item,
                    payload: { status: bottleStatus },
                  })
                }
                onSubmit={bottleController.saveBottleEdit}
              />
            ) : null}
          </Suspense>
        </LazyLoadErrorBoundary>
      </div>
    </AppShell>
  );
  return (
    <CaptureDrafts
      recovery={{
        scope: additionScope,
        form: captureController.captureForm,
        setForm: captureController.setCaptureForm,
        sitesReady: sitesLoaded,
      }}
      siteId={captureController.captureForm.siteId}
      writableSiteIds={writableSiteIds}
    >
      {shell}
    </CaptureDrafts>
  );
}
