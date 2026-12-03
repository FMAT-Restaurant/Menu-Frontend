import { type LocalSaveReceipt, saveReceiptMessage } from "../../shared/localSaveReceipt";
import { sameDraft } from "../../shared/editGuard";
import { useCallback, useEffect, useRef, useState, type SyntheticEvent } from "react";
import type {
  EntryCreateDraft,
  EntryCreateRequest,
  EntryStatus,
  EntryUpdateDraft,
  MenuEntryDetail,
  MenuRepository,
} from "../../application/catalog";
import { CatalogImageChangedError, replaceCatalogImage } from "../../application/replaceCatalogImage";
import { invalidateCatalogEntries } from "../../application/catalogCache";
import { isStrongEntryVersion } from "../../application/entryVersion";
import {
  OperationRetryBlockedError,
  PreSendStorageError,
  buildOperationStorageKey,
  createOperationAttemptController,
  getOrCreateTabId,
  sealJsonPayload,
  type OperationExecutionResult,
  type OperationAttemptController,
  type OperationFlowScope,
  type PendingOperationChainRecord,
  type PendingOperationStorageAdapter,
} from "../../application/operationAttempt";
import { analyzeIdempotentAttemptError } from "../../api/idempotencyResponse";
import { createIndexedDbPendingOperationStorage } from "../../shared/pendingOperationStorage";
import {
  clearFieldFailure,
  entryFailure,
  localFieldFailure,
  localValidationFailure,
  type EntryFailure,
  type EntryField,
  type EntryViolation,
} from "./entryError";
import { validateEntryImage } from "./entryImage";
import { useEntryResources } from "./useEntryResources";

export function buildEntryCreateScope(): OperationFlowScope {
  return {
    tabId: getOrCreateTabId(),
    formKind: "entry-form",
    resourceKey: "entry-create",
  };
}

interface EntryCreationDraft extends EntryCreateDraft { imageFile?: File | null }
type EntryFormDraft = EntryCreateDraft & { status?: EntryStatus };
type EntryEditDraft = {
  fields: EntryFormDraft;
  file: File | null;
  etag?: string;
  expectedImage?: NonNullable<MenuEntryDetail["image"]> | null;
  dataConfirmed?: boolean;
  dataPending?: boolean;
};

export type Stage = "idle" | "upload" | "persist";
const emptyDraft: EntryFormDraft = {
  brandName: "",
  description: "",
  categoryIds: [],
  status: "INACTIVE",
};

function compareCategoryIds(left: string, right: string): number {
  const localizedOrder = left.localeCompare(right);
  if (localizedOrder !== 0) return localizedOrder;
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function draftFrom(entry: MenuEntryDetail): EntryFormDraft {
  return {
    brandName: entry.brandName,
    description: entry.description,
    categoryIds: [...entry.categoryIds],
    status: entry.status,
  };
}

function validateDraft(
  draft: EntryFormDraft,
  editing: boolean,
  file: File | null,
  imageError: string,
  imagePending: boolean,
): EntryFailure | null {
  const violations: EntryViolation[] = [];
  if (!draft.brandName.trim()) {
    violations.push({ field: "brandName", message: "Indica el nombre comercial de la entrada." });
  }
  if (!draft.description.trim()) {
    violations.push({ field: "description", message: "Indica una descripción para la entrada." });
  }
  if (imagePending) {
    violations.push({
      field: "image",
      message: "Espera a que termine la validación de la imagen.",
    });
  } else if (imageError) {
    violations.push({ field: "image", message: imageError });
  } else if (!editing && !file) {
    violations.push({
      field: "image",
      message: "Selecciona una imagen de referencia para la nueva entrada.",
    });
  }
  return violations.length > 0 ? localValidationFailure(violations) : null;
}

export type EntryFormRepository = Pick<
  MenuRepository,
  "listCategories" | "getEntry" | "uploadEntryImage" | "createEntry" | "updateEntry" | "getMenuImage" | "replaceMenuImage"
>;

export function useEntryForm(
  repository: EntryFormRepository,
  routeEntryId: string | undefined,
  onSaved: (receipt: LocalSaveReceipt) => Promise<void>,
  providedStorage?: PendingOperationStorageAdapter,
  loadCategories = true,
) {
  const [fallbackStorage] = useState(createIndexedDbPendingOperationStorage);
  const storage = providedStorage ?? fallbackStorage;
  const editScope = useRef<OperationFlowScope | null>(null);
  const restoredEditVersion = useRef<string>();
  const expectedEditImage = useRef<MenuEntryDetail["image"]>();
  const [confirmedEntryId, setConfirmedEntryId] = useState<string>();
  const entryId = routeEntryId ?? confirmedEntryId;
  const [infoNotice, setInfoNotice] = useState("");
  const [draft, setDraft] = useState<EntryFormDraft>(emptyDraft);
  const baseDraft = useRef<EntryFormDraft>(emptyDraft);
  const baseFile = useRef<File | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const fileRef = useRef<File | null>(null);
  fileRef.current = file;
  const [imageError, setImageError] = useState("");
  const [showCurrentImage, setShowCurrentImage] = useState(false);
  const [imageValidating, setImageValidating] = useState(false);
  const [failure, setFailure] = useState<EntryFailure | null>(null);
  const [failureEpoch, setFailureEpoch] = useState(0);
  const [stage, setStage] = useState<Stage>("idle");
  const [uncertain, setUncertain] = useState<Stage>("idle");
  const [review, setReview] = useState<MenuEntryDetail | null>(null);
  const [reviewLoading, setReviewLoading] = useState(false);
  const [reviewError, setReviewError] = useState("");
  const loaded = useRef(false);
  const mounted = useRef(true);
  const saving = useRef(false);
  const saveSucceeded = useRef(false);
  const confirmedReceipt = useRef<LocalSaveReceipt | null>(null);
  const [navigationFailed, setNavigationFailed] = useState(false);
  const [recoveryReady, setRecoveryReady] = useState(Boolean(routeEntryId));
  const [recoveryRetry, setRecoveryRetry] = useState(0);
  const userEdited = useRef(false);
  const validationRun = useRef(0);
  const validationPending = useRef(false);
  const uploaded = useRef<{ file: File; id: string } | null>(null);
  const reviewController = useRef<AbortController | null>(null);
  const lastRawErrorRef = useRef<unknown>(null);
  const controllerRef = useRef<OperationAttemptController<
    EntryCreationDraft,
    MenuEntryDetail
  > | null>(null);

  const onLoaded = useCallback((entry: MenuEntryDetail) => {
    if (!loaded.current) {
      baseDraft.current = draftFrom(entry);
      if (!userEdited.current) setDraft(draftFrom(entry));
      loaded.current = true;
    }
  }, []);
  const resources = useEntryResources(repository, routeEntryId, onLoaded, loadCategories);

  function getOrInitController(
    overrideFile?: File | null,
  ): OperationAttemptController<EntryCreationDraft, MenuEntryDetail> {
    if (overrideFile !== undefined) fileRef.current = overrideFile;
    controllerRef.current ??= createOperationAttemptController<
        EntryCreationDraft,
        MenuEntryDetail
      >({
        scope: buildEntryCreateScope(),
        storage,
        retainConfirmedResult: true,
        initialDraft: {
          brandName: draft.brandName.trim(),
          description: draft.description.trim(),
          categoryIds: [...draft.categoryIds],
          imageFile: fileRef.current,
        },
        getImageFile: () => fileRef.current,
        executeImageUpload: async (attempt) => {
          if (attempt.payload.kind !== "multipart-file") throw new Error("Se requiere una imagen sellada.");
          const p = attempt.payload;
          try {
            const id = await repository.uploadEntryImage(new File([p.fileBlob], p.fileName, { type: p.mimeType }), attempt.idempotencyKey);
            if (mounted.current) setStage("persist");
            return { id };
          } catch (err) { lastRawErrorRef.current = err; throw err; }
        },
        buildFinalStageInput: ({
          draft: currentDraft,
          confirmedImageId,
          submittedDraftVersion,
          now,
        }) => ({
          operationKind: "entry.create",
          method: "POST",
          endpointPath: "/menu/entries",
          payload: sealJsonPayload({
            brandName: currentDraft.brandName.trim(),
            description: currentDraft.description.trim(),
            categoryIds: currentDraft.categoryIds,
            imageId: confirmedImageId!,
          }),
          submittedDraftVersion,
          now,
        }),
        executeFinalStage: async ({ attempt }) => {
          if (attempt.payload.kind !== "json") {
            throw new Error("El intento de entrada requiere un payload JSON sellado.");
          }
          const sealedDraft = attempt.payload.payloadSnapshot as EntryCreateRequest;
          try {
            return await repository.createEntry(sealedDraft, attempt.idempotencyKey);
          } catch (err) {
            lastRawErrorRef.current = err;
            throw err;
          }
        },
        classifyError: (err, attempt) =>
          analyzeIdempotentAttemptError(err, attempt.operationKind),
      });
    return controllerRef.current;
  }

  function restoreEditableDraft(record: PendingOperationChainRecord<EntryCreationDraft>) {
    if (userEdited.current) return;
    setDraft({
      brandName: record.editableDraft.brandName,
      description: record.editableDraft.description,
      categoryIds: [...record.editableDraft.categoryIds],
      status: "INACTIVE",
    });
  }

  function restorePendingImage(record: PendingOperationChainRecord<EntryCreationDraft>) {
    const editableFile = record.editableDraft.imageFile;
    const firstPayload = record.stages[0]?.payload;
    if (editableFile) {
      setFile(editableFile);
      fileRef.current = editableFile;
      if (record.confirmedImageId && editableFile === record.submittedDraft?.imageFile) {
        uploaded.current = { file: editableFile, id: record.confirmedImageId };
      }
      return;
    }
    if (firstPayload?.kind !== "multipart-file") return;
    const restoredFile = new File([firstPayload.fileBlob], firstPayload.fileName, {
      type: firstPayload.mimeType,
    });
    setFile(restoredFile);
    if (record.confirmedImageId) uploaded.current = { file: restoredFile, id: record.confirmedImageId };
  }

  function restoreRecoveryStatus(
    record: PendingOperationChainRecord<EntryCreationDraft>,
    currentStage: NonNullable<PendingOperationChainRecord<EntryCreationDraft>["stages"][number]>,
  ) {
    if (currentStage.status === "uncertain" || currentStage.status === "conflict_in_progress") {
      setUncertain(record.currentStageIndex === 0 ? "upload" : "persist");
    }
    if (currentStage.lastErrorMessage) setFailure(entryFailure(currentStage.lastErrorMessage));
  }

  function restoreConfirmedCreation(
    record: PendingOperationChainRecord<EntryCreationDraft>,
    currentStage: NonNullable<PendingOperationChainRecord<EntryCreationDraft>["stages"][number]>,
  ) {
    if (currentStage.status !== "succeeded" || !record.confirmedResult) return;
    const confirmed = record.confirmedResult as MenuEntryDetail;
    baseDraft.current = draftFrom(confirmed);
    baseFile.current = record.submittedDraft?.imageFile ?? null;
    loaded.current = true;
    setConfirmedEntryId(confirmed.id);
    resources.setEntry(confirmed);
    if (record.currentDraftVersion === record.submittedDraftVersion) {
      saveSucceeded.current = true;
      confirmedReceipt.current = {
        receiptId: currentStage.idempotencyKey,
        entity: "entry",
        entityId: confirmed.id,
        label: confirmed.brandName,
        action: "created",
      };
      setInfoNotice(saveReceiptMessage(confirmedReceipt.current));
      setNavigationFailed(true);
      return;
    }
    setInfoNotice("La entrada ya fue creada. Conservamos el borrador posterior; revisa la versión actual antes de guardar los cambios.");
    if (!isStrongEntryVersion(confirmed.etag)) {
      setFailure(entryFailure(new Error("Revisa la versión de la entrada confirmada antes de guardar.")));
    }
  }

  function handleRestoredCreation(
    controller: OperationAttemptController<EntryCreationDraft, MenuEntryDetail>,
    record: PendingOperationChainRecord<EntryCreationDraft> | null,
  ) {
    if (!mounted.current || controllerRef.current !== controller) return;
    setRecoveryReady(true);
    if (!record) return;
    const currentStage = record.stages[record.currentStageIndex];
    if (!currentStage) return;
    restoreEditableDraft(record);
    restorePendingImage(record);
    restoreRecoveryStatus(record, currentStage);
    restoreConfirmedCreation(record, currentStage);
  }

  useEffect(() => {
    mounted.current = true;

    let active = true;
    if (routeEntryId) {
      const scope = { tabId: getOrCreateTabId(), formKind: "entry-edit-draft", resourceKey: routeEntryId };
      editScope.current = scope;
      setRecoveryReady(false);
      void storage.getRecord<EntryEditDraft>(scope).then((record) => {
        if (!active) return;
        setRecoveryReady(true);
        if (!record) return;
        const restored = record.editableDraft;
        if (restored.dataPending !== false && !restored.dataConfirmed) {
          userEdited.current = true;
          restoredEditVersion.current = restored.etag;
          setDraft(restored.fields);
        }
        expectedEditImage.current = restored.expectedImage;
        setFile(restored.file);
        fileRef.current = restored.file;
        setInfoNotice(restored.dataConfirmed && restored.file
          ? "Los datos se guardaron. El reemplazo de imagen sigue pendiente."
          : "Recuperamos los cambios pendientes de esta entrada. Revisa el formulario antes de guardar.");
      }).catch(() => {
        if (active) setFailure(entryFailure(new Error("No pudimos recuperar los cambios pendientes de esta entrada.")));
      });
    } else {
      editScope.current = null;
      setRecoveryReady(false);
      const controller = getOrInitController();
      void controller
        .restoreFromStorage()
        .then((restored) => handleRestoredCreation(controller, restored))
        .catch(() => { if (mounted.current && controllerRef.current === controller) setFailure(entryFailure(new Error("No pudimos comprobar el envío anterior. Reintenta la recuperación antes de guardar."))); });
    }

    return () => {
      active = false;
      mounted.current = false;
      validationRun.current += 1;
      reviewController.current?.abort();
      controllerRef.current?.detachForReload();
      // A subsequent effect setup needs a live controller, including StrictMode.
      controllerRef.current = null;
    };
  }, [routeEntryId, recoveryRetry, storage]);

  useEffect(() => {
    const controller = controllerRef.current;
    if (!saveSucceeded.current && confirmedEntryId && controller?.getRecord()) {
      void controller.updateEditableDraft({ ...draft, imageFile: file });
    }
  }, [confirmedEntryId, draft, file]);

  function clearField(field: EntryField) {
    setFailure((current) => clearFieldFailure(current, field));
  }

  function changeText(field: "brandName" | "description", value: string) {
    userEdited.current = true;
    setDraft((current) => {
      const updated = { ...current, [field]: value };
      if (!entryId) {
        const controller = getOrInitController();
        void controller
          .updateEditableDraft({
            brandName: updated.brandName,
            description: updated.description,
            categoryIds: updated.categoryIds,
            imageFile: fileRef.current,
          })
          .catch(() => {});
      }
      return updated;
    });
    clearField(field);
  }

  function changeCategories(categoryIds: string[]) {
    userEdited.current = true;
    const unique = [...new Set(categoryIds)];
    setDraft((current) => {
      const updated = { ...current, categoryIds: unique };
      if (!entryId) {
        const controller = getOrInitController();
        void controller
          .updateEditableDraft({
            brandName: updated.brandName,
            description: updated.description,
            categoryIds: updated.categoryIds,
            imageFile: fileRef.current,
          })
          .catch(() => {});
      }
      return updated;
    });
    clearField("categoryIds");
  }

  function changeStatus(status: EntryStatus) {
    userEdited.current = true;
    setDraft((current) => ({ ...current, status }));
    clearField("status");
  }

  async function selectImage(selected: File) {
    if (saving.current) return;
    const run = ++validationRun.current;
    setImageError("");
    clearField("image");

    validationPending.current = true;
    setImageValidating(true);
    try {
      await validateEntryImage(selected);
      if (mounted.current && validationRun.current === run) {
        uploaded.current = null;
        fileRef.current = selected;
        setShowCurrentImage(false);
        expectedEditImage.current = resources.entry?.image;
        setFile(selected);
        clearField("image");
        if (!entryId) {
          const controller = getOrInitController(selected);
          const current = controller.getRecord()?.editableDraft;
          void controller.updateEditableDraft({ ...(current ?? draft), imageFile: selected });
        }
      }
    } catch (error: unknown) {
      if (mounted.current && validationRun.current === run) {
        setImageError(entryFailure(error).message);
      }
    } finally {
      if (mounted.current && validationRun.current === run) {
        validationPending.current = false;
        setImageValidating(false);
      }
    }
  }

  function checkBeforeSave(): EntryFailure | null {
    const invalid = validateDraft(
      draft,
      Boolean(entryId),
      file,
      imageError,
      validationPending.current,
    );
    if (invalid) return invalid;
    if (loadCategories && !resources.categoriesReady &&
      (!entryId || !sameDraft(draft.categoryIds, resources.entry?.categoryIds)))
      return localFieldFailure(
        "categoryIds",
        "Espera a que carguen las categorías o decide continuar sin añadirlas.",
      );
    if (entryId && resources.entry && Object.keys(entryChanges(resources.entry)).length > 0 && !isStrongEntryVersion(resources.entry.etag))
      return entryFailure(
        new Error(
          "No pudimos comprobar la versión de la entrada. Consulta sus datos actuales antes de guardar.",
        ),
      );
    return null;
  }

  function entryChanges(current: MenuEntryDetail): EntryUpdateDraft {
    if (current.status === "ARCHIVED" && draft.status === "INACTIVE") return { status: "INACTIVE" };
    if (current.status === "ARCHIVED") return {};
    const update: EntryUpdateDraft = {};
    if (draft.brandName.trim() !== current.brandName) update.brandName = draft.brandName.trim();
    if (draft.description.trim() !== current.description) update.description = draft.description.trim();
    if (!sameDraft([...draft.categoryIds].sort(compareCategoryIds), [...current.categoryIds].sort(compareCategoryIds))) {
      update.categoryIds = [...draft.categoryIds];
    }
    if (draft.status !== current.status) update.status = draft.status;
    return update;
  }

  function saveFailure(error: unknown, attempted: Stage) {
    const current = entryFailure(error);
    setFailure(current);
    setFailureEpoch((value) => value + 1);
    if (current.uncertain) setUncertain(attempted);
    if (current.fields.image) {
      uploaded.current = null;
      if (controllerRef.current) {
        void controllerRef.current.abandonFlow().catch(() => {});
        controllerRef.current = null;
      }
    }
  }

  async function finishNavigation(receipt: LocalSaveReceipt) {
    saveSucceeded.current = true;
    confirmedReceipt.current = receipt;
    setNavigationFailed(false);
    setInfoNotice(saveReceiptMessage(receipt));
    const controller = controllerRef.current;
    const record = controller?.getRecord();
    if (controller && record) {
      // Flush already queued edits before detaching. Later effects cannot persist this terminal form.
      await controller.updateEditableDraft(record.editableDraft);
      controller.detachForReload();
    }
    try {
      await onSaved(receipt);
      if (record) {
        if (storage.deleteRecordIfAttemptMatches) {
          await storage.deleteRecordIfAttemptMatches(record.storageKey, record.stages[record.currentStageIndex].attemptId).catch(() => false);
        } else if (mounted.current) setInfoNotice(`${saveReceiptMessage(receipt)} La limpieza segura del envío no está disponible; conservamos su confirmación.`);
      }
    } catch {
      if (mounted.current) setNavigationFailed(true);
    }
  }

  async function saveExistingEntry(id: string) {
    const progress: { stage: Stage } = { stage: "persist" };
    let savedData = false;
    let savedImage = false;
    let current = resources.entry!;
    const update = entryChanges(current);
    const hasChangesToSave = Object.keys(update).length > 0;
    const scope = editScope.current;
    const isCurrent = () => mounted.current && editScope.current === scope;
    function assertCurrent() {
      if (!isCurrent()) throw new DOMException("La edición ya se cerró.", "AbortError");
    }
    async function preservePending(fields: EntryFormDraft, pendingFile: File | null, etag?: string) {
      if (!scope) return;
      const now = Date.now();
      try {
        await storage.saveRecord<EntryEditDraft>({
          storageKey: buildOperationStorageKey(scope), scope, createdAt: now, updatedAt: now,
          currentStageIndex: 0, stages: [], confirmedImageId: null, ifMatch: null,
          editableDraft: {
            fields, file: pendingFile, etag, expectedImage: expectedEditImage.current ?? current.image,
            dataConfirmed: savedData, dataPending: hasChangesToSave && !savedData,
          },
          currentDraftVersion: 1, submittedDraftVersion: 0,
        });
      } catch {
        if (isCurrent()) setInfoNotice("El navegador no pudo conservar el borrador para una recarga.");
      }
    }
    async function replaceImage() {
      if (!file) return;
      progress.stage = "upload";
      setStage("upload");
      const image = await replaceCatalogImage(repository, expectedEditImage.current ?? current.image, file, isCurrent);
      assertCurrent();
      current = { ...current, image };
      expectedEditImage.current = undefined;
      resources.setEntry(current);
      setFile(null);
      setShowCurrentImage(false);
      fileRef.current = null;
      savedImage = true;
      invalidateCatalogEntries(repository);
    }
    function markPersisting() {
      progress.stage = "persist";
      setStage("persist");
    }

    function versionConflict() {
      return Object.assign(new Error("La entrada cambió desde que la abriste."), { response: { status: 412 } });
    }

    async function replaceBeforeArchive() {
      const beforeReplacement = draftFrom(current);
      if (restoredEditVersion.current && restoredEditVersion.current !== current.etag) throw versionConflict();
      await replaceImage();
      assertCurrent();
      markPersisting();
      await preservePending(draft, null, restoredEditVersion.current ?? current.etag);
      assertCurrent();
      const refreshed = await repository.getEntry(id);
      assertCurrent();
      if (!sameDraft(beforeReplacement, draftFrom(refreshed)) || !isStrongEntryVersion(refreshed.etag)) {
        throw versionConflict();
      }
      current = refreshed;
      restoredEditVersion.current = undefined;
      resources.setEntry(current);
      await preservePending(draft, null, current.etag);
    }

    async function persistChanges() {
      markPersisting();
      const updated = await repository.updateEntry(id, update, restoredEditVersion.current ?? current.etag ?? "");
      assertCurrent();
      current = updated;
      restoredEditVersion.current = undefined;
      resources.setEntry(current);
      baseDraft.current = draftFrom(current);
      savedData = true;
      invalidateCatalogEntries(repository);
      if (file && !savedImage) await preservePending(draftFrom(current), file, current.etag);
    }

    async function reportEditFailure(error: unknown) {
      if (!isCurrent()) return;
      if (error instanceof CatalogImageChangedError) {
        resources.setEntry({ ...current, image: error.image });
        expectedEditImage.current = error.image;
        setShowCurrentImage(true);
        setFailure({ ...entryFailure(error), message: error.message });
        await preservePending(savedData ? draftFrom(current) : draft, file, restoredEditVersion.current ?? current.etag);
      } else if (progress.stage === "upload") {
        const imageFailure = entryFailure(error);
        setFailure({ ...imageFailure, kind: imageFailure.kind === "conflict" ? "validation" : imageFailure.kind });
      } else {
        saveFailure(error, progress.stage);
      }
      if (!isCurrent()) return;
      if (savedData) setInfoNotice("Los datos se guardaron. El reemplazo de imagen sigue pendiente.");
      else if (savedImage) setInfoNotice("La imagen se reemplazó. Los cambios de la entrada siguen pendientes.");
    }

    try {
      if (file) await preservePending(draft, file, restoredEditVersion.current ?? current.etag);
      assertCurrent();
      if (update.status === "ARCHIVED" && file) await replaceBeforeArchive();
      assertCurrent();
      if (hasChangesToSave) await persistChanges();
      assertCurrent();
      if (!savedImage) await replaceImage();
      assertCurrent();
      await discardPendingEdit().catch(() => {});
    } catch (error: unknown) {
      await reportEditFailure(error);
      return;
    } finally {
      if (isCurrent()) {
        saving.current = false;
        setStage("idle");
      }
    }
    if (!isCurrent()) return;
    saveSucceeded.current = true;
    invalidateCatalogEntries(repository);
    await finishNavigation({ receiptId: crypto.randomUUID(), entity: "entry", entityId: id, label: draft.brandName.trim(), action: "updated" });
  }

  function applySuccessfulEntryCreation(result: OperationExecutionResult<EntryCreationDraft, MenuEntryDetail>): LocalSaveReceipt | null {
    if (result.hasDraftChangesSinceSubmission && result.result) {
      loaded.current = true;
      setConfirmedEntryId(result.result.id);
      resources.setEntry(result.result);
      setUncertain("idle");
      setFailure(null);
      setInfoNotice("El envío anterior se guardó. Los cambios posteriores se conservan; revisa la versión actual y guárdalos explícitamente.");
      if (!isStrongEntryVersion(result.result.etag)) setFailure(entryFailure(new Error("Revisa la versión de la entrada confirmada antes de guardar.")));
      if (file === result.record.submittedDraft?.imageFile) { setFile(null); uploaded.current = null; }
      invalidateCatalogEntries(repository);
      return null;
    }
    if (!result.result) return null;
    return {
      receiptId: result.record.stages[result.record.currentStageIndex].idempotencyKey,
      entity: "entry",
      entityId: result.result.id,
      label: result.result.brandName,
      action: "created",
    };
  }

  function applyFailedEntryCreation(
    result: OperationExecutionResult<EntryCreationDraft, MenuEntryDetail>,
    controller: OperationAttemptController<EntryCreationDraft, MenuEntryDetail>,
  ) {
    const activeStage = controller.getCurrentAttempt();
    const attempted: Stage = activeStage?.operationKind === "image.upload" ? "upload" : "persist";
    const uncertainResult = result.outcome?.kind === "uncertain_outcome" ||
      result.outcome?.kind === "uncertain_write_response" || activeStage?.status === "uncertain";
    if (uncertainResult) setUncertain(attempted);
    const errorToReport = lastRawErrorRef.current ?? result.outcome?.message ??
      activeStage?.lastErrorMessage ?? "Error al guardar la entrada.";
    saveFailure(errorToReport, attempted);
  }

  async function submitNewEntry(): Promise<LocalSaveReceipt | null> {
    lastRawErrorRef.current = null;
    const controller = getOrInitController();
    const currentAttempt = controller.getCurrentAttempt();
    if (currentAttempt?.status === "pre_commit_rejected") {
      await controller.startNewAttemptFromEditableDraft({
        preserveConfirmedImage: fileRef.current === controller.getRecord()?.submittedDraft?.imageFile,
      });
    }
    setStage(controller.getCurrentAttempt()?.operationKind === "entry.create" ? "persist" : "upload");
    const current = controller.getCurrentAttempt();
    const isRetry = controller.getRecord() !== null &&
      (current?.status === "uncertain" || current?.status === "conflict_in_progress");
    const result = isRetry ? await controller.retryPending() : await controller.submit();
    if (!mounted.current) return null;
    if (result.status === "succeeded") return applySuccessfulEntryCreation(result);
    applyFailedEntryCreation(result, controller);
    return null;
  }

  async function saveNewEntry() {
    let createdReceipt: LocalSaveReceipt | null = null;
    try {
      createdReceipt = await submitNewEntry();
    } catch (error: unknown) {
      if (!mounted.current) return;
      if (error instanceof PreSendStorageError || error instanceof OperationRetryBlockedError) {
        setFailure(entryFailure(error.message));
        setFailureEpoch((value) => value + 1);
        return;
      }
      saveFailure(error, "upload");
    } finally {
      saving.current = false;
      if (mounted.current) setStage("idle");
    }
    if (createdReceipt && mounted.current) {
      invalidateCatalogEntries(repository);
      await finishNavigation(createdReceipt);
    }
  }

  async function save(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      saving.current ||
      saveSucceeded.current ||
      uncertain !== "idle" ||
      (entryId && failure?.kind === "conflict")
    )
      return;
    const attempt = controllerRef.current?.getCurrentAttempt();
    const recovering = !entryId && (attempt?.status === "uncertain" || attempt?.status === "conflict_in_progress");
    const invalid = recovering ? null : checkBeforeSave();
    if (invalid) {
      setFailure(invalid);
      setFailureEpoch((value) => value + 1);
      return;
    }
    if (!recoveryReady) return;
    saving.current = true;
    setFailure(null);
    if (entryId) {
      await saveExistingEntry(entryId);
      return;
    }
    await saveNewEntry();
  }

  async function reviewCurrent() {
    if (!entryId || reviewLoading) return;
    const controller = new AbortController();
    reviewController.current = controller;
    setReviewLoading(true);
    setReviewError("");
    try {
      const current = await repository.getEntry(entryId, controller.signal);
      if (!controller.signal.aborted) setReview(current);
    } catch (error: unknown) {
      if (!controller.signal.aborted) setReviewError(entryFailure(error).message);
    } finally {
      if (!controller.signal.aborted) setReviewLoading(false);
    }
  }

  async function discardPendingEdit() {
    const scope = editScope.current;
    if (scope) await storage.deleteRecord(scope);
  }

  async function acceptReview(keepDraft: boolean) {
    if (reviewLoading || !review || !isStrongEntryVersion(review.etag)) return;
    if (!keepDraft) {
      setReviewLoading(true);
      setReviewError("");
      try {
        await discardPendingEdit();
      } catch {
        if (mounted.current) setReviewError("No pudimos descartar el borrador guardado. Vuelve a intentarlo.");
        return;
      } finally {
        if (mounted.current) setReviewLoading(false);
      }
      if (!mounted.current) return;
    }
    resources.setEntry(review);
    restoredEditVersion.current = undefined;
    if (!keepDraft) {
      baseDraft.current = draftFrom(review);
      setDraft(draftFrom(review));
      setFile(null);
      fileRef.current = null;
      expectedEditImage.current = undefined;
      setShowCurrentImage(false);
      uploaded.current = null;
      validationRun.current += 1;
      validationPending.current = false;
      setImageError("");
      setImageValidating(false);
    } else if (review.status === "ARCHIVED" && draft.status === "ACTIVE") {
      changeStatus("INACTIVE");
    }
    setFailure(null);
    setReview(null);
    setUncertain("idle");
  }

  return {
    ...resources,
    get dirty() { return !saveSucceeded.current && (!sameDraft({ ...draft, categoryIds: [...draft.categoryIds].sort(compareCategoryIds) }, { ...baseDraft.current, categoryIds: [...baseDraft.current.categoryIds].sort(compareCategoryIds) }) || file !== baseFile.current); },
    get exitBlocked() { return !saveSucceeded.current && (saving.current || stage !== "idle" || uncertain !== "idle" || Boolean(controllerRef.current?.getCurrentAttempt()?.possibleWriteApplied && controllerRef.current.getCurrentAttempt()?.status !== "succeeded")); },
    editing: Boolean(entryId),
    infoNotice,
    navigationFailed,
    recoveryReady,
    retryRecovery: () => {
      setFailure(null);
      setRecoveryRetry(value => value + 1);
    },
    finishNavigation: () => { if (confirmedReceipt.current) return finishNavigation(confirmedReceipt.current); },
    draft,
    file,
    imageError,
    showCurrentImage,
    hasDataChanges: Boolean(resources.entry && Object.keys(entryChanges(resources.entry)).length),
    imageValidating,
    failure,
    failureEpoch,
    stage,
    uncertain,
    review,
    reviewLoading,
    reviewError,
    selectImage,
    changeText,
    changeCategories,
    changeStatus,
    save,
    saveSucceeded: saveSucceeded.current,
    abandon: () => {
      saveSucceeded.current = false;
      void discardPendingEdit().catch(() => {});
      if (controllerRef.current) {
        void controllerRef.current.abandonFlow().catch(() => {});
      }
    },
    reviewCurrent,
    acceptReview,
    allowExplicitRetry: () => {
      setUncertain("idle");
      setFailure(null);
    },
    editingReady: !entryId || Boolean(resources.entry),
    versionReady: !entryId || isStrongEntryVersion(resources.entry?.etag),
  };
}

