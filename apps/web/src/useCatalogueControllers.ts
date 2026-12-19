// oxlint-disable import/max-dependencies -- Catalogue controllers coordinate domain payloads, durable addition identity, and mutation feedback.
import {
  clearBottleDraft,
  markBottleDraftSent,
  purgeInaccessibleBottleDrafts,
} from "./bottle-draft.ts";
import type { BottleAddAction } from "./bottle-payload.ts";
import { expectedBottleFacts } from "../shared/bottle-expectations.ts";
import { wineOptionSchema, type WineOption } from "../shared/wine-options.ts";
import { writeCatalogueJson } from "./writeCatalogueJson.ts";
import { fetchCatalogueDetail } from "./useReadPage.ts";
import { bottleResourceSchema } from "../shared/catalogue-resources.ts";
import { clearCapturePhotos, markCapturePending } from "./capture-recovery.ts";
import { contentDigest } from "../shared/addition-operation.ts";
import { PendingAdditionChangedError, useAdditionOperation } from "./useAdditionOperation.ts";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";

import type {
  CaptureImportAction,
  CaptureImportResult,
  CaptureImportOptions,
  CaptureReviewSaveAction,
  CaptureReviewSaveResult,
} from "../shared/capture-import.ts";
import type { CaptureReviewCandidate } from "../shared/capture-review.ts";
import { validateBottleQuantity } from "../shared/quantity.ts";
import type { BottleModalSubmit, BottleModalSubmitResult } from "./BottleModal.tsx";
import type { CaptureSubmitResult } from "./CaptureView.tsx";
import type { CatalogueOperation } from "./useCatalogue.ts";
import {
  inventoryItem,
  initialCaptureFormState,
  initialFormState,
  initialLocationFormState,
  initialSiteFormState,
  type BottlePatch,
  type CaptureFormState,
  type FormState,
  type InventoryItem,
  type LocationFormState,
  type LocationItem,
  type SiteFormState,
  type SiteItem,
} from "./inventory-model.ts";
import { useNamedResourceActions, type NamedResourceActions } from "./useNamedResourceActions.ts";

type SharedControllerContext = {
  readonly additionScope?: string;
  readonly beginOperation: () => CatalogueOperation;
  readonly getAuthHeaders: () => Promise<Record<string, string>>;
};

export type RepeatWine = WineOption &
  Pick<InventoryItem, "siteName" | "storageLocationId" | "storageLocationName" | "volumeMl">;
type BottleDialog =
  | { readonly kind: "closed" | "loading" }
  | { readonly kind: "add"; readonly repeat?: RepeatWine }
  | { readonly kind: "details"; readonly item: InventoryItem };

export type BottleController = {
  readonly addAction: BottleAddAction;
  readonly openAddMore: (item: RepeatWine) => void;
  readonly cancelAddition: (siteId: string) => void;
  readonly deleteBottle: (item: InventoryItem) => Promise<boolean>;
  readonly dialog: BottleDialog;
  readonly closeBottleDialog: () => void;
  readonly isSaving: boolean;
  readonly openBottleDetails: (item: { readonly id: string }) => Promise<void>;
  readonly openAddBottle: (location?: LocationItem) => void;
  readonly saveBottle: (submission: BottleModalSubmit) => Promise<BottleModalSubmitResult>;
  readonly saveBottleEdit: (submission: BottleModalSubmit) => Promise<BottleModalSubmitResult>;
  readonly updateBottle: (request: {
    readonly item: InventoryItem;
    readonly payload: BottlePatch;
  }) => Promise<boolean>;
};

export type CaptureController = {
  readonly captureForm: CaptureFormState;
  readonly cancelAddition: (siteId: string) => void;
  readonly deleteCapture: (captureId: string) => Promise<boolean>;
  readonly importCapture: CaptureImportAction;
  readonly saveCaptureReview: CaptureReviewSaveAction;
  readonly isSaving: boolean;
  readonly retryCapture: (captureId: string) => Promise<boolean>;
  readonly setCaptureForm: Dispatch<SetStateAction<CaptureFormState>>;
  readonly submitCapture: (
    form: CaptureFormState,
    files: readonly File[],
    expectedOperationId?: string,
  ) => Promise<CaptureSubmitResult>;
};

export type LocationController = {
  readonly form: LocationFormState;
  readonly resourceActions: NamedResourceActions;
  readonly save: () => Promise<boolean>;
  readonly updateField: (field: keyof LocationFormState, value: string) => void;
};

export type SiteController = {
  readonly form: SiteFormState;
  readonly resourceActions: NamedResourceActions;
  readonly save: () => Promise<boolean>;
  readonly updateField: (field: keyof SiteFormState, value: string) => void;
};

export function useBottleController({
  additionScope = "development",
  beginOperation,
  getAuthHeaders,
  writableSites,
  sitesLoaded,
  refreshSites,
}: SharedControllerContext & {
  readonly writableSites: readonly SiteItem[];
  readonly sitesLoaded?: boolean;
  readonly refreshSites?: () => Promise<void>;
}): BottleController {
  const [addFormDefaults, setAddFormDefaults] = useState<FormState>(initialFormState);
  const [dialog, setDialog] = useState<BottleDialog>({ kind: "closed" });
  const addition = useAdditionOperation("bottles", additionScope);
  useLayoutEffect(() => {
    if (sitesLoaded === true) purgeInaccessibleBottleDrafts(additionScope, writableSites);
  }, [additionScope, sitesLoaded, writableSites]);
  function cancelAddition(siteId: string): void {
    clearBottleDraft(additionScope, siteId);
    addition.clear(siteId);
    closeBottleDialog();
  }
  const [isSaving, setIsSaving] = useState(false);
  const detailView = useRef<BottleDialog | null>(null);
  useLayoutEffect(() => {
    setDialog((current) =>
      current.kind === "loading" || current.kind === "details" ? { kind: "closed" } : current,
    );
    return () => {
      detailView.current = null;
    };
  }, [additionScope, getAuthHeaders]);

  function showDialog(next: BottleDialog): void {
    detailView.current = next.kind === "loading" || next.kind === "details" ? next : null;
    setDialog(next);
  }

  async function readBottleDetails(id: string): Promise<InventoryItem> {
    const response = await fetchCatalogueDetail("/api/bottles", id, await getAuthHeaders());
    if (!response.ok) throw new Error("Bottle details unavailable");
    const payload: unknown = await response.json();
    return inventoryItem(bottleResourceSchema.parse(objectProperty(payload, "data")));
  }

  async function openBottleDetails(target: { readonly id: string }): Promise<void> {
    const { setStatus } = beginOperation();
    const loading = { kind: "loading" } as const;
    showDialog(loading);
    try {
      const item = await readBottleDetails(target.id);
      if (detailView.current !== loading) return;
      showDialog({ kind: "details", item });
      setStatus("Bottle details loaded.");
    } catch {
      if (detailView.current !== loading) return;
      closeBottleDialog();
      setStatus("Bottle details could not be loaded. Try opening the bottle again.");
    }
  }

  useDefaultSite(writableSites, setAddFormDefaults);

  async function saveBottle(submission: BottleModalSubmit): Promise<BottleModalSubmitResult> {
    const { setStatus, completeMutation } = beginOperation();
    if (submission.kind !== "add")
      return { ok: false, message: "Choose Add bottle to create a bottle." };
    const { form } = submission;
    if (form.siteId === "") {
      const message = "Choose a site before saving the bottle.";
      setStatus(message);
      return { message, ok: false };
    }
    const quantity = validateBottleQuantity(form.quantity);
    if (!quantity.ok) {
      setStatus(quantity.message);
      return { message: quantity.message, ok: false };
    }
    setIsSaving(true);
    setStatus("Saving bottle...");
    let retryOperationId = submission.expectedOperationId;
    try {
      const { bottleCreatePayload } = await import("./bottle-payload.ts");
      const payload = {
        ...bottleCreatePayload(submission),
        siteId: form.siteId,
        quantity: quantity.value,
      };
      const headers = await getAuthHeaders();
      const operationId = await addition.operationId(
        form.siteId,
        payload,
        () => {
          clearBottleDraft(additionScope, form.siteId);
        },
        submission.expectedOperationId,
      );
      markBottleDraftSent(additionScope, form.siteId, operationId);
      retryOperationId = operationId;
      const response = await writeCatalogueJson("/api/additions/bottles", "POST", headers, {
        ...payload,
        operationId,
      });
      if (!response.ok) {
        if (response.status === 403 || response.status === 404) void refreshSites?.();
        const invalid = [400, 413, 415, 422].includes(response.status);
        if (invalid) addition.clear(form.siteId);
        const message =
          response.status >= 500
            ? "The bottle save could not be confirmed. Your details are still here; retry without changing them to check the same addition."
            : ((await responseErrorMessage(response)) ??
              "Bottle was not saved. Check the entered details.");
        setStatus(message);
        return { message, ok: false, retryOperationId: invalid ? undefined : operationId };
      }
      setAddFormDefaults({
        ...initialFormState,
        siteId: form.siteId,
        site: form.site,
        storageLocationId: form.storageLocationId,
        location: form.location,
      });
      addition.clear(form.siteId, () => {
        clearBottleDraft(additionScope, form.siteId);
      });
      setDialog((current) =>
        current === dialog && current.kind === "add" ? { kind: "closed" } : current,
      );
    } catch (error) {
      const message =
        error instanceof PendingAdditionChangedError
          ? error.message
          : "The bottle save could not be confirmed. Your details are still here; retry without changing them to check the same addition.";
      setStatus(message);
      return { message, ok: false, retryOperationId };
    } finally {
      setIsSaving(false);
    }
    await completeMutation({ refresh: "catalogue", successMessage: "Bottle saved." });
    return { ok: true };
  }

  function closeBottleDialog(): void {
    showDialog({ kind: "closed" });
  }

  async function patchBottle(
    {
      item: original,
      targetWine,
      payload,
    }: {
      readonly item: InventoryItem;
      readonly targetWine?: WineOption | undefined;
      readonly payload: BottlePatch;
    },
    { setStatus, completeMutation }: CatalogueOperation,
  ): Promise<BottleModalSubmitResult> {
    if (Object.keys(payload).length === 0) return { ok: true };
    const bottleId = original.id;
    setStatus("Updating bottle...");
    const response = await writeCatalogueJson("/api/bottles", "PATCH", await getAuthHeaders(), {
      ...payload,
      id: bottleId,
      expected: expectedBottleFacts(original, payload, targetWine),
    });
    if (!response.ok) {
      const message =
        (await responseErrorMessage(response)) ??
        "Bottle was not updated. Refresh inventory and try again.";
      setStatus(message);
      if (
        response.status === 409 &&
        payload.status === undefined &&
        detailView.current === dialog
      ) {
        try {
          const latest = await readBottleDetails(bottleId);
          if (
            detailView.current === dialog &&
            latest.id === bottleId &&
            latest.siteId === original.siteId
          ) {
            return {
              ok: false,
              message,
              conflict: {
                latest,
                load: () => {
                  if (detailView.current === dialog) showDialog({ kind: "details", item: latest });
                },
              },
            };
          }
        } catch {
          return {
            ok: false,
            message:
              "Could not load the latest details. Your edits are still here. Try again to compare.",
          };
        }
      }
      return { ok: false, message };
    }
    await completeMutation({ refresh: "catalogue", successMessage: "Inventory updated." });
    if (dialog.kind === "details" && dialog.item.id === bottleId && detailView.current === dialog) {
      try {
        const item = await readBottleDetails(bottleId);
        if (detailView.current === dialog) showDialog({ kind: "details", item });
      } catch {
        if (detailView.current === dialog) {
          closeBottleDialog();
          setStatus(
            "Bottle updated. Details could not be reloaded; open the bottle again to view its current facts.",
          );
        }
        return { ok: true };
      }
    }
    return { ok: true };
  }

  async function updateBottle(input: {
    readonly item: InventoryItem;
    readonly payload: BottlePatch;
  }): Promise<boolean> {
    const operation = beginOperation();
    try {
      return (await patchBottle(input, operation)).ok;
    } catch {
      operation.setStatus(
        "Bottle status could not be confirmed. Check your connection and refresh before trying again.",
      );
      return false;
    }
  }

  async function deleteBottle(item: InventoryItem): Promise<boolean> {
    const { setStatus, completeMutation } = beginOperation();
    setStatus("Deleting bottle...");
    const response = await writeCatalogueJson(
      "/api/bottles/delete",
      "POST",
      await getAuthHeaders(),
      { id: item.id, expected: expectedBottleFacts(item, "delete") },
    );
    if (!response.ok) {
      setStatus("Bottle was not deleted.");
      return false;
    }
    await completeMutation({ refresh: "catalogue", successMessage: "Bottle deleted." });
    return true;
  }

  async function saveBottleEdit(submission: BottleModalSubmit): Promise<BottleModalSubmitResult> {
    if (dialog.kind !== "details" || submission.kind === "add") {
      return { message: "Bottle is no longer available for this action.", ok: false };
    }
    const operation = beginOperation();
    setIsSaving(true);
    try {
      const { bottleEditPayload } = await import("./bottle-payload.ts");
      return await patchBottle(
        {
          item: dialog.item,
          targetWine: "targetWine" in submission ? submission.targetWine : undefined,
          payload: bottleEditPayload(submission, dialog.item),
        },
        operation,
      );
    } catch {
      const message =
        "The change could not be confirmed. Your details are still here; check your connection and refresh before trying again.";
      operation.setStatus(message);
      return { message, ok: false };
    } finally {
      setIsSaving(false);
    }
  }

  function openAddBottle(location?: LocationItem): void {
    if (location !== undefined)
      setAddFormDefaults((current) => ({
        ...current,
        siteId: location.siteId,
        site: location.siteName,
        storageLocationId: location.id,
        location: location.path,
        position: "",
      }));
    showDialog({ kind: "add" });
  }

  const repeat = dialog.kind === "add" ? dialog.repeat : undefined;
  return {
    addAction: {
      kind: "add",
      scope: additionScope,
      form:
        repeat === undefined
          ? addFormDefaults
          : {
              ...initialFormState,
              siteId: repeat.siteId,
              site: repeat.siteName,
              storageLocationId: repeat.storageLocationId ?? "",
              location: repeat.storageLocationName ?? "",
              bottleVolumeMl: String(repeat.volumeMl),
            },
      wine: repeat === undefined ? undefined : wineOptionSchema.parse(repeat),
    },
    openAddMore(item) {
      showDialog({ kind: "add", repeat: item });
    },
    cancelAddition,
    deleteBottle,
    dialog,
    closeBottleDialog,
    isSaving,
    openAddBottle,
    openBottleDetails,
    saveBottle,
    saveBottleEdit,
    updateBottle,
  };
}

export function useCaptureController({
  additionScope = "development",
  beginOperation,
  getAuthHeaders,
  writableSites,
  refreshSites,
  trackPendingCapture,
}: SharedControllerContext & {
  readonly writableSites: readonly SiteItem[];
  readonly refreshSites: () => Promise<void>;
  readonly trackPendingCapture?: (captureId: string) => void;
}): CaptureController {
  const [captureForm, setCaptureForm] = useState<CaptureFormState>(initialCaptureFormState);
  const addition = useAdditionOperation("capture", additionScope);
  const [isSaving, setIsSaving] = useState(false);
  useLayoutEffect(() => {
    setCaptureForm((current) => {
      if (writableSites.some((site) => site.id === current.siteId)) return current;
      const site = writableSites[0];
      return site === undefined
        ? initialCaptureFormState
        : { ...initialCaptureFormState, siteId: site.id, site: site.name };
    });
  }, [writableSites]);

  function checkCaptureAccess(response: Response) {
    if (response.status === 403 || response.status === 404) void refreshSites();
  }

  async function submitCapture(
    form: CaptureFormState,
    files: readonly File[],
    expectedOperationId?: string,
  ): Promise<CaptureSubmitResult> {
    const { setStatus, completeMutation } = beginOperation();
    if (form.siteId === "") {
      const message = "Choose a site before submitting the capture.";
      setStatus(message);
      return { kind: "failed", message };
    }
    const quantity = validateBottleQuantity(form.quantity);
    if (!quantity.ok) {
      setStatus(quantity.message);
      return { kind: "failed", message: quantity.message };
    }
    setIsSaving(true);
    setStatus("Submitting capture...");
    let retryOperationId = expectedOperationId;
    try {
      const operationId = await addition.operationId(
        form.siteId,
        {
          siteId: form.siteId,
          storageLocationId: form.storageLocationId || null,
          positionHint: form.position,
          quantity: quantity.value,
          images: await Promise.all(
            files.map(async (file) => ({
              name: file.name,
              contentType: file.type,
              size: file.size,
              digest: await contentDigest(await file.arrayBuffer()),
            })),
          ),
        },
        () => {
          clearCapturePhotos(additionScope, files);
        },
        expectedOperationId,
      );
      markCapturePending(additionScope, files, operationId);
      const formData = new FormData();
      formData.append("operationId", operationId);
      formData.append("siteId", form.siteId);
      if (form.storageLocationId !== "") {
        formData.append("storageLocationId", form.storageLocationId);
      }
      formData.append("positionHint", form.position);
      formData.append("quantity", String(quantity.value));
      for (const file of files) {
        formData.append("images", file);
      }
      retryOperationId = operationId;
      const response = await fetch("/api/additions/bottle-captures", {
        method: "POST",
        headers: await getAuthHeaders(),
        body: formData,
      });
      if (!response.ok) {
        checkCaptureAccess(response);
        const invalid = [400, 413, 415, 422].includes(response.status);
        if (invalid) addition.clear(form.siteId);
        const message = await responseErrorMessage(response);
        const statusMessage =
          response.status >= 500
            ? "The capture submission could not be confirmed. Your photos are still here; retry without changing them to check the same capture."
            : message === null
              ? "Capture was not submitted."
              : `Capture failed: ${message}`;
        setStatus(statusMessage);
        return {
          kind: "failed",
          message: statusMessage,
          retryOperationId: invalid ? undefined : operationId,
        };
      }
      let responsePayload: unknown;
      try {
        responsePayload = await response.json();
      } catch {
        const message =
          "Capture is saved, but upload completion could not be confirmed. Keep these photos and retry the same capture.";
        setStatus(message);
        void completeMutation({ refresh: "captures", successMessage: message });
        return { kind: "pending", message, retryOperationId };
      }
      const data = objectProperty(responsePayload, "data");
      const captureId = objectProperty(data, "captureId");
      if (typeof captureId === "string") trackPendingCapture?.(captureId);
      if (objectProperty(data, "intakeComplete") !== true) {
        const message =
          captureSubmitErrorMessage(responsePayload) ??
          "Capture is saved, but its image upload is incomplete. Keep these photos and retry the same capture.";
        setStatus(message);
        void completeMutation({ refresh: "captures", successMessage: message });
        return { kind: "pending", message, retryOperationId };
      }
      addition.clear(form.siteId, () => {
        clearCapturePhotos(additionScope, files);
      });
      setCaptureForm((current) =>
        current === form ? { ...current, quantity: "1", position: "" } : current,
      );
      const message = captureSubmitErrorMessage(responsePayload);
      if (message !== null) {
        const statusMessage = `Capture saved: ${message}`;
        setStatus(statusMessage);
        void completeMutation({ refresh: "catalogue", successMessage: statusMessage });
        return { kind: "saved_with_error", message: statusMessage };
      }
      const successMessage = "Capture submitted. Ready to photograph the next wine.";
      setStatus(successMessage);
      void completeMutation({ refresh: "catalogue", successMessage });
      return {
        kind: "submitted",
        message: "Capture submitted. Review the extracted draft before adding bottles.",
      };
    } catch (error) {
      const message =
        error instanceof PendingAdditionChangedError
          ? error.message
          : "The capture submission could not be confirmed. Your photos are still here; retry without changing them to check the same capture.";
      setStatus(message);
      return { kind: "failed", message, retryOperationId };
    } finally {
      setIsSaving(false);
    }
  }

  async function retryCapture(captureId: string): Promise<boolean> {
    const { setStatus, completeMutation } = beginOperation();
    setStatus("Retrying capture...");
    const response = await writeCatalogueJson(
      "/api/bottle-captures/retry",
      "POST",
      await getAuthHeaders(),
      { id: captureId },
    );
    if (!response.ok) {
      checkCaptureAccess(response);
      setStatus("Capture was not retried.");
      return false;
    }
    trackPendingCapture?.(captureId);
    await completeMutation({
      refresh: "captures",
      successMessage: "Capture retry requested. Progress updates automatically.",
    });
    return true;
  }

  async function importCapture(
    captureId: string,
    wineVintageId?: string,
    options?: CaptureImportOptions,
  ): Promise<CaptureImportResult> {
    const { setStatus, completeMutation } = beginOperation();
    setStatus("Adding bottles from capture...");
    try {
      const response = await writeCatalogueJson(
        "/api/bottle-captures/import",
        "POST",
        await getAuthHeaders(),
        {
          ...options,
          ...(wineVintageId === undefined ? {} : { wineVintageId }),
          captureId,
        },
      );
      if (!response.ok) {
        checkCaptureAccess(response);
        const message =
          (await responseErrorMessage(response)) ??
          "The server could not complete the import. Refresh capture status before trying again.";
        setStatus(`Import failed: ${message}`);
        return { ok: false, message };
      }
    } catch {
      const message =
        "The import result could not be confirmed. Check your connection and refresh capture status before trying again.";
      setStatus(message);
      return { ok: false, message };
    }
    await completeMutation({ refresh: "catalogue", successMessage: "Bottles added from capture." });
    return { ok: true };
  }

  async function saveCaptureReview(
    captureId: string,
    expectedRevision: number,
    candidate: CaptureReviewCandidate,
  ): Promise<CaptureReviewSaveResult> {
    const { setStatus, completeMutation } = beginOperation();
    setStatus("Saving capture corrections...");
    let reviewRevision: number;
    try {
      const response = await writeCatalogueJson(
        "/api/bottle-captures/review",
        "PATCH",
        await getAuthHeaders(),
        {
          expectedRevision,
          candidate,
          captureId,
        },
      );
      if (!response.ok) {
        checkCaptureAccess(response);
        const message =
          (await responseErrorMessage(response)) ??
          "Corrections were not saved. Refresh the capture and try again.";
        setStatus(message);
        if (response.status === 409) {
          await completeMutation({ refresh: "captures", successMessage: message });
        }
        return { ok: false, message };
      }
      const result: unknown = await response.json();
      const data = objectProperty(result, "data");
      const revision = objectProperty(data, "reviewRevision");
      if (
        typeof revision !== "number" ||
        !Number.isSafeInteger(revision) ||
        revision !== expectedRevision + 1
      ) {
        throw new Error("Unconfirmed review response");
      }
      reviewRevision = revision;
    } catch {
      const message =
        "The correction save could not be confirmed. Your edits are still here; refresh capture status before saving again.";
      setStatus(message);
      return { ok: false, message };
    }
    await completeMutation({
      refresh: "captures",
      successMessage: "Corrections saved. Review and explicitly add the bottles when ready.",
    });
    return { ok: true, reviewRevision, reviewCandidate: candidate };
  }

  async function deleteCapture(captureId: string): Promise<boolean> {
    const { setStatus, completeMutation } = beginOperation();
    setStatus("Deleting capture...");
    const response = await writeCatalogueJson(
      "/api/bottle-captures/delete",
      "POST",
      await getAuthHeaders(),
      { id: captureId },
    );
    if (!response.ok) {
      checkCaptureAccess(response);
      const message = await responseErrorMessage(response);
      setStatus(message === null ? "Capture was not deleted." : `Delete failed: ${message}`);
      return false;
    }
    await completeMutation({ refresh: "captures", successMessage: "Capture deleted." });
    return true;
  }

  return {
    captureForm,
    cancelAddition: addition.clear,
    deleteCapture,
    importCapture,
    isSaving,
    retryCapture,
    saveCaptureReview,
    setCaptureForm,
    submitCapture,
  };
}

export function useLocationController({
  beginOperation,
  getAuthHeaders,
  writableSites,
}: SharedControllerContext & {
  readonly writableSites: readonly SiteItem[];
}): LocationController {
  const [form, setForm] = useState<LocationFormState>(initialLocationFormState);
  const resourceActions = useNamedResourceActions({
    beginOperation,
    getAuthHeaders,
    kind: "location",
  });
  useDefaultSite(writableSites, setForm);

  function updateField(field: keyof LocationFormState, value: string): void {
    setForm((current) => ({ ...current, [field]: value }));
  }

  async function save(): Promise<boolean> {
    const { setStatus, completeMutation } = beginOperation();
    if (form.siteId === "") {
      setStatus("Choose a site before saving the location.");
      return false;
    }
    if (form.location.trim() === "") {
      setStatus("Enter a location name before saving.");
      return false;
    }
    setStatus("Saving location...");
    const response = await writeCatalogueJson(
      "/api/storage-locations",
      "POST",
      await getAuthHeaders(),
      {
        siteId: form.siteId,
        parentId: form.parentLocationId === "" ? null : form.parentLocationId,
        name: form.location,
      },
    );
    if (!response.ok) {
      setStatus("Location was not saved.");
      return false;
    }
    setForm((current) => (current === form ? { ...current, location: "" } : current));
    await completeMutation({ refresh: "catalogue", successMessage: "Location saved." });
    return true;
  }

  return {
    form,
    resourceActions,
    save,
    updateField,
  };
}

export function useSiteController({
  beginOperation,
  getAuthHeaders,
}: SharedControllerContext): SiteController {
  const [form, setForm] = useState<SiteFormState>(initialSiteFormState);
  const resourceActions = useNamedResourceActions({
    beginOperation,
    getAuthHeaders,
    kind: "site",
  });

  function updateField(field: keyof SiteFormState, value: string): void {
    setForm((current) => ({ ...current, [field]: value }));
  }

  async function save(): Promise<boolean> {
    const { setStatus, completeMutation } = beginOperation();
    if (form.site.trim() === "") {
      setStatus("Enter a site name before saving.");
      return false;
    }
    setStatus("Saving site...");
    const response = await writeCatalogueJson("/api/sites", "POST", await getAuthHeaders(), {
      name: form.site,
    });
    if (!response.ok) {
      setStatus("Site was not saved.");
      return false;
    }
    setForm((current) => (current === form ? initialSiteFormState : current));
    await completeMutation({ refresh: "catalogue", successMessage: "Site saved." });
    return true;
  }

  return {
    form,
    resourceActions,
    save,
    updateField,
  };
}

function useDefaultSite<T extends FormState | LocationFormState>(
  writableSites: readonly SiteItem[],
  setForm: Dispatch<SetStateAction<T>>,
): void {
  useEffect(() => {
    const writableSiteIds = new Set(writableSites.map((site) => site.id));
    const defaultSite = writableSites[0];
    setForm((current) =>
      writableSiteIds.has(current.siteId)
        ? current
        : {
            ...current,
            siteId: defaultSite?.id ?? "",
            site: defaultSite?.name ?? "",
            storageLocationId: "",
            location: "",
            ...("parentLocationId" in current ? { parentLocationId: "" } : {}),
          },
    );
  }, [setForm, writableSites]);
}

async function responseErrorMessage(response: Response): Promise<string | null> {
  const contentType = response.headers.get("content-type") ?? "";
  if (!/^application\/(?:json|problem\+json)(?:\s*;|$)/iu.test(contentType.trim())) {
    return null;
  }
  try {
    const value: unknown = await response.json();
    return typeof value === "object" &&
      value !== null &&
      "detail" in value &&
      typeof value.detail === "string" &&
      value.detail.trim() !== ""
      ? value.detail
      : typeof value === "object" &&
          value !== null &&
          "message" in value &&
          typeof value.message === "string" &&
          value.message.trim() !== ""
        ? value.message
        : null;
  } catch {
    return null;
  }
}

function captureSubmitErrorMessage(value: unknown): string | null {
  if (
    typeof value === "object" &&
    value !== null &&
    "data" in value &&
    typeof value.data === "object" &&
    value.data !== null &&
    "errorMessage" in value.data &&
    typeof value.data.errorMessage === "string" &&
    value.data.errorMessage !== ""
  ) {
    return value.data.errorMessage;
  }
  return null;
}

function objectProperty(value: unknown, name: string): unknown {
  return typeof value === "object" && value !== null
    ? Object.getOwnPropertyDescriptor(value, name)?.value
    : undefined;
}
