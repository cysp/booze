/* oxlint-disable import/max-dependencies -- The application composition root wires each area. */
import { AppShell } from "@astryxdesign/core/AppShell";
import { Badge } from "@astryxdesign/core/Badge";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { MoreMenu } from "@astryxdesign/core/MoreMenu";
import { TopNav, TopNavHeading } from "@astryxdesign/core/TopNav";
import {
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactElement,
  type Ref,
} from "react";

import type { WineSummary } from "../shared/inventory-queries.ts";
import type { ReceiptRack } from "../shared/receiving.ts";
import { recoverBottleDraft } from "./bottle-draft.ts";
import { LocationScopePicker } from "./LocationScopePicker.tsx";
import { DeliveryProvider, DeliveryProgress } from "./Delivery.tsx";
import { StockFeedback } from "./StockFeedback.tsx";
import { useStockController } from "./useStockController.ts";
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
import type { CountDraft } from "./rack-count.ts";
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

const DrinkingWindow = lazy(async () => ({
  default: (await import("./DrinkingWindow.tsx")).DrinkingWindow,
}));
const RackCheckDialog = lazy(async () => ({
  default: (await import("./RackCheckDialog.tsx")).RackCheckDialog,
}));

const Receipts = lazy(async () => ({ default: (await import("./Receipts.tsx")).Receipts }));
const StockActivity = lazy(async () => ({
  default: (await import("./StockActivity.tsx")).StockActivity,
}));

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
    <DeliveryProvider key={additionScope} scope={additionScope}>
      <CatalogueWorkspace
        additionScope={additionScope}
        authMode={authMode}
        authControl={authControl}
        getAuthHeaders={getAuthHeaders}
      />
    </DeliveryProvider>
  );
}

function CatalogueWorkspace({
  additionScope,
  authMode,
  authControl,
  getAuthHeaders,
}: CatalogueProps): ReactElement {
  const urlState = useCatalogueUrlState();
  const [rackId, setRackId] = useState<string | null>(null);
  const [showActivity, setShowActivity] = useState(false);
  const inventoryQuery = useDebouncedQuery(urlState.filter);
  const [photoTask, setPhotoTask] = useState<"photograph" | "action" | "all">("photograph");
  const captureView = photoTask === "all" ? "all" : "action";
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
    receiptId: received,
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
  const statusRef = useRef<HTMLParagraphElement>(null);
  const [receipt, setReceipt] = useState<{ id: string; rack?: ReceiptRack | undefined } | null>(
    null,
  );
  const { area, setArea } = urlState;
  function openPhotos(task: "photograph" | "action" | "all"): void {
    setPhotoTask(task);
    setArea("captures");
  }
  const bottleController = useBottleController({
    locations,
    additionScope,
    beginOperation,
    getAuthHeaders,
    writableSites,
    sitesLoaded,
    refreshSites,
  });
  const stock = {
    ...useStockController({
      additionScope,
      sitesLoaded,
      beginOperation,
      getAuthHeaders,
      inventoryPath: read.path,
      inInventory: urlState.area === "inventory",
      writableSiteIds,
    }),
    resumeRack: setRackId,
    reviewReceipt: (id = "", rack?: ReceiptRack) => {
      bottleController.closeBottleDialog();
      setRackId(null);
      setReceipt({ id, rack });
    },
  };
  const captureController = useCaptureController({
    locations,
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
  const windowEditor = useWindowEditor({ beginOperation, getAuthHeaders }, writableSiteIds);
  const bottleDialog = bottleController.dialog;
  const unfinished = useMemo(
    () =>
      area === "captures" &&
      bottleDialog.kind === "closed" &&
      !bottleController.isSaving &&
      recoverBottleDraft(additionScope, writableSites) !== undefined,
    [area, bottleDialog, additionScope, writableSites, bottleController.isSaving],
  );
  const isBottleDialogOpen = bottleDialog.kind === "add" || bottleDialog.kind === "details";
  const captureBottleDialogTrigger = useReturnFocus(
    isBottleDialogOpen,
    "#add-bottle-trigger, .cellar-links button, #inventory-title[tabindex]",
  );
  function openBottle(item: { readonly id: string }): void {
    captureBottleDialogTrigger();
    void bottleController.openBottleDetails(item);
  }

  function addBottle(): void {
    if (received !== undefined) beginOperation().setStatus("");
    openPhotos("photograph");
    document.querySelector<HTMLElement>("#capture-title")?.focus();
  }

  function continueAcquisition() {
    const headerHasAdd =
      area === "inventory" &&
      urlState.inventoryStatus === "in_stock" &&
      urlState.drinkStatusFilter !== "queue";
    return headerHasAdd || writableSites.length === 0 ? undefined : addBottle;
  }

  function firstBottleAction(): (() => void) | undefined {
    if (!sitesLoaded || refreshIssues.length > 0 || writableSiteIds.size === 0) return undefined;
    return summary.inStockBottleCount === 0 ? addBottle : undefined;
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
              <MoreMenu
                label="Cellar tools"
                className="cellar-tools"
                alignment="end"
                items={[
                  {
                    label: "My stock changes",
                    icon: <CellarIcon name="history" />,
                    onClick: () => {
                      setShowActivity(true);
                    },
                  },
                  {
                    label: "Receipts",
                    icon: <CellarIcon name="history" />,
                    onClick: () => {
                      stock.reviewReceipt();
                    },
                  },
                  {
                    label: "Check a rack",
                    icon: <CellarIcon name="checklist" />,
                    onClick: () => {
                      setRackId("");
                    },
                  },
                  {
                    label: "Photo history",
                    icon: <CellarIcon name="photo" />,
                    onClick: () => {
                      openPhotos("all");
                    },
                  },
                  {
                    label: "Sites and locations",
                    icon: <CellarIcon name="storage" />,
                    onClick: () => {
                      setArea("management");
                    },
                  },
                ]}
              />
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
        <CatalogueStatus
          statusRef={statusRef}
          status={status}
          received={received}
          onContinue={continueAcquisition()}
          loading={bottleDialog.kind === "loading"}
          reviewReceipt={stock.reviewReceipt}
        />
        <CellarNavigation
          urlState={urlState}
          summary={summary}
          picker={
            <LocationScopePicker
              sites={sites}
              locations={locations}
              total={summary.inStockBottleCount}
              controls={urlState}
            />
          }
        />

        <StockFeedback stock={stock} />
        <DeliveryProgress
          canWrite={writableSiteIds.size > 0}
          summary={summary}
          getAuthHeaders={getAuthHeaders}
          onPhotos={() => {
            openPhotos("action");
          }}
        />

        <PutAwayLink urlState={urlState} summary={summary} />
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

        <LazyLoadErrorBoundary
          description="Reload the latest application files and try this workspace again."
          key={area}
          title="Cellar workspace could not be loaded"
        >
          <Suspense fallback={<p role="status">Loading cellar workspace…</p>}>
            {area === "inventory" ? (
              <InventoryArea
                onWindow={windowEditor.open}
                onCheckRack={setRackId}
                stock={stock}
                controls={urlState}
                photoCounts={summary.captures}
                onOpenPhotos={openPhotos}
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
                continuing={received !== undefined}
                onAddBottle={addBottle}
                onOpenBottle={openBottle}
              />
            ) : area === "captures" ? (
              <CaptureArea
                unfinished={unfinished}
                onConfirmWine={async (confirmation) => {
                  const source = window.location.href;
                  captureBottleDialogTrigger();
                  await bottleController.confirmIntake(
                    confirmation,
                    (saved) => {
                      captureController.finishManual(confirmation.intake, saved);
                      if (window.location.href === source) setArea("inventory");
                    },
                    () => {
                      captureController.finishManual(confirmation.intake);
                    },
                  );
                }}
                onAddBottle={() => {
                  captureBottleDialogTrigger();
                  if (unfinished) bottleController.openAddBottle();
                  else bottleController.reviewIntake(captureController.captureForm);
                }}
                onShowAll={() => {
                  openPhotos("all");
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
                onViewChange={setPhotoTask}
                focusQueue={photoTask !== "photograph"}
                getAuthHeaders={getAuthHeaders}
                form={captureController.captureForm}
                isSaving={captureController.isSaving || bottleController.isSaving}
                locations={locations}
                sites={writableSites}
                writableSiteIds={writableSiteIds}
                setForm={captureController.setCaptureForm}
                onDelete={captureController.deleteCapture}
                onOpenBottle={openBottle}
                onImport={async (...args) => {
                  // Only follow the receipt if the user stayed at this confirmation.
                  const origin = document.activeElement;
                  const result = await captureController.importCapture(...args);
                  if (result.ok && document.activeElement === origin) {
                    statusRef.current?.focus({ preventScroll: true });
                    statusRef.current?.scrollIntoView?.({ block: "start" });
                  }
                  return result;
                }}
                onSaveReview={captureController.saveCaptureReview}
                onRetry={captureController.retryCapture}
                onSubmit={captureController.submitCapture}
                onCancelAddition={captureController.cancelAddition}
              />
            ) : (
              <ManagementArea
                onAddFirstBottle={firstBottleAction()}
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
        {windowEditor.dialog}
        <RackTool
          rackId={rackId}
          actor={additionScope}
          sites={sites}
          locations={locations}
          stock={stock}
          getAuthHeaders={getAuthHeaders}
          onClose={() => {
            setRackId(null);
          }}
        />
        <LazyLoadErrorBoundary
          description="Reload the application to reopen the bottle."
          title="Bottle details could not be loaded"
        >
          <Suspense fallback={<p role="status">Opening bottle…</p>}>
            {receipt === null ? null : (
              <Receipts
                bottleId={receipt.id}
                rack={receipt.rack}
                sites={sites}
                locations={locations}
                getAuthHeaders={getAuthHeaders}
                stock={stock}
                onClose={() => {
                  setReceipt(null);
                }}
              />
            )}
            {showActivity ? (
              <StockActivity
                sites={sites}
                locations={locations}
                getAuthHeaders={getAuthHeaders}
                stock={stock}
                onClose={() => {
                  setShowActivity(false);
                }}
              />
            ) : null}
            {bottleDialog.kind === "add" ? (
              <BottleModal
                getAuthHeaders={getAuthHeaders}
                action={bottleController.addAction}
                onDismiss={bottleController.closeBottleDialog}
                isSaving={bottleController.isSaving}
                locations={locations}
                sites={writableSites}
                onClose={bottleController.cancelAddition}
                onSubmit={async (submission) =>
                  bottleController.saveBottle(submission, (saved) => {
                    captureController.finishManual(bottleDialog.intake, saved);
                    if (area === "captures") setArea("inventory");
                  })
                }
              />
            ) : bottleDialog.kind === "details" ? (
              <BottleDetails
                stock={stock}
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
      correctionId={stock.correctionId}
      recovery={{
        scope: additionScope,
        form: captureController.captureForm,
        setForm: captureController.setCaptureForm,
        sitesReady: sitesLoaded,
        edited: captureController.edited,
        reviewing: bottleController.addAction.intake !== undefined || bottleController.isSaving,
      }}
      siteId={captureController.captureForm.siteId}
      writableSiteIds={writableSiteIds}
    >
      {shell}
    </CaptureDrafts>
  );
}

function PutAwayLink({
  urlState,
  summary,
}: {
  readonly urlState: ReturnType<typeof useCatalogueUrlState>;
  readonly summary: ReturnType<typeof useCatalogue>["summary"];
}): ReactElement | null {
  if (
    urlState.area !== "inventory" ||
    (summary.putAwayCount ?? 0) === 0 ||
    urlState.stockFilter === "put-away" ||
    urlState.drinkStatusFilter === "queue" ||
    urlState.inventoryStatus !== "in_stock"
  )
    return null;
  return (
    <button type="button" className="photo-work" onClick={urlState.openPutAway}>
      <CellarIcon name="storage" />
      Needs putting away · {summary.putAwayCount}
      <CellarIcon name="arrow" />
    </button>
  );
}

function CellarNavigation({
  urlState,
  summary,
  picker,
}: {
  readonly picker: ReactElement;
  readonly urlState: ReturnType<typeof useCatalogueUrlState>;
  readonly summary: ReturnType<typeof useCatalogue>["summary"];
}): ReactElement {
  const { area } = urlState;
  const queue = urlState.drinkStatusFilter === "queue";
  return area === "inventory" && !queue ? (
    <section className="cellar-summary" aria-label="Cellar summary">
      {picker}
      <button type="button" onClick={urlState.openDrinkQueue}>
        <span>
          {urlState.siteIdFilter || urlState.storageLocationIdFilter
            ? "Drink queue"
            : `Drink queue ${summary.drinkQueueBottleCount}`}
        </span>
        <CellarIcon name="arrow" />
      </button>
    </section>
  ) : (
    <div className="cellar-links">
      <Button
        label={area !== "inventory" && queue ? "Drink queue" : "Inventory"}
        variant="ghost"
        icon={<CellarIcon name="back" />}
        onClick={() => {
          if (area === "inventory") urlState.setDrinkStatusFilter("");
          else urlState.setArea("inventory");
        }}
      />
      {area === "inventory" ? (
        picker
      ) : queue ? null : (
        <Button
          label={`Drink queue ${summary.drinkQueueBottleCount}`}
          variant="ghost"
          onClick={urlState.openDrinkQueue}
        />
      )}
    </div>
  );
}

function RackTool({
  rackId,
  ...props
}: Omit<ComponentProps<typeof RackCheckDialog>, "initialRack" | "drafts"> & {
  readonly rackId: string | null;
}): ReactElement | null {
  const [drafts] = useState(() => new Map<string, CountDraft | null>());
  if (rackId === null) return null;
  return (
    <LazyLoadErrorBoundary
      title="Rack check could not be loaded"
      description="Reload the application and try again."
    >
      <Suspense fallback={<p role="status">Opening rack…</p>}>
        <RackCheckDialog initialRack={rackId} drafts={drafts} {...props} />
      </Suspense>
    </LazyLoadErrorBoundary>
  );
}

function CatalogueStatus({
  statusRef,
  status,
  received,
  onContinue,
  loading,
  reviewReceipt,
}: {
  readonly status: string;
  readonly statusRef: Ref<HTMLParagraphElement>;
  readonly received: string | undefined;
  readonly onContinue: (() => void) | undefined;
  readonly loading: boolean;
  readonly reviewReceipt: (id: string) => void;
}): ReactElement {
  return (
    <p
      ref={statusRef}
      tabIndex={-1}
      className={status === "" && !loading ? "visually-hidden" : "cellar-status"}
      aria-live="polite"
      role="status"
    >
      {loading ? "Loading bottle details..." : status}
      {received === undefined || loading ? null : (
        <span className="receipt-next">
          {onContinue ? (
            <Button variant="secondary" label="Add another" onClick={onContinue} />
          ) : null}
          <Button
            variant="ghost"
            label="Correct quantity"
            onClick={() => {
              reviewReceipt(received);
            }}
          />
        </span>
      )}
    </p>
  );
}

function useWindowEditor(
  {
    beginOperation,
    getAuthHeaders,
  }: Pick<ComponentProps<typeof DrinkingWindow>, "beginOperation" | "getAuthHeaders">,
  writableSiteIds: ReadonlySet<string>,
) {
  const [windowWine, setWindowWine] = useState<WineSummary>();
  const rememberWindowTrigger = useReturnFocus(
    windowWine !== undefined,
    'input[name="inventorySearch"], .cellar-links button, #inventory-title[tabindex]',
  );
  return {
    open: (wine: WineSummary) => {
      rememberWindowTrigger();
      setWindowWine(wine);
    },
    dialog:
      windowWine && writableSiteIds.has(windowWine.siteId) ? (
        <LazyLoadErrorBoundary
          title="Drinking window could not be loaded"
          description="Reload the application to reopen the wine."
        >
          <Suspense fallback={<p role="status">Opening drinking window…</p>}>
            <DrinkingWindow
              key={windowWine.wineVintageId}
              selected={windowWine}
              beginOperation={beginOperation}
              getAuthHeaders={getAuthHeaders}
              onClose={() => {
                setWindowWine(undefined);
              }}
            />
          </Suspense>
        </LazyLoadErrorBoundary>
      ) : null,
  };
}
