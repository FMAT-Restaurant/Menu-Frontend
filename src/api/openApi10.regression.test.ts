import axios, { type AxiosAdapter } from "axios";
import { createMenuApi } from "./menuApi";
import { contractErrorResponse } from "./catalogResponse";
import { CatalogImageChangedError, replaceCatalogImage } from "../application/replaceCatalogImage";
import {
  buildOperationStorageKey,
  createOperationAttemptController,
  createSealedAttempt,
  sealJsonPayload,
  type PendingOperationChainRecord,
} from "../application/operationAttempt";

const key = "11111111-1111-4111-8111-111111111111";
const ingredients = [{ inventoryItemId: "CARNE-150G", quantity: 200 }];

test("sends recipe ingredients and reads them into the form model", async () => {
  const adapter: AxiosAdapter = async config => {
    expect(config.headers.get("Idempotency-Key")).toBe(key);
    expect(JSON.parse(config.data)).toEqual({ name: "Hamburguesa", description: "De res", instructions: "Asar", ingredients });
    return {
      config, status: 201, statusText: "Created", headers: { etag: '"recipe-1"' },
      data: { data: { id: "recipe-1", revision: 1, name: "Hamburguesa", description: "De res", instructions: "Asar", ingredients } },
    };
  };
  const repository = createMenuApi(axios.create({ adapter }));
  await expect(repository.createRecipe({
    name: "Hamburguesa", description: "De res", instructions: "Asar", supplies: ingredients,
  }, key)).resolves.toMatchObject({ supplies: ingredients, etag: '"recipe-1"' });
});

test("requests the printable PDF directly and retains the download filename", async () => {
  const pdf = new Blob(["%PDF-1.4"], { type: "application/pdf" });
  const adapter: AxiosAdapter = async config => {
    expect(config.url).toBe("/menu/catalog/printable");
    expect(config.responseType).toBe("blob");
    expect(config.headers.get("Accept")).toBe("application/pdf");
    return {
      config, status: 200, statusText: "OK", headers: { "content-disposition": 'attachment; filename="carta.pdf"' }, data: pdf,
    };
  };
  const repository = createMenuApi(axios.create({ adapter }));
  await expect(repository.getPrintableMenu?.()).resolves.toEqual({ pdf, filename: "carta.pdf" });
});

test("uses a default download name for a PDF without an exposed filename and rejects a proxy HTML response", async () => {
  const pdf = new Blob(["%PDF-1.4"], { type: "application/pdf" });
  const html = new Blob(["<html>Proxy error</html>"], { type: "text/html" });
  const adapter = jest.fn<ReturnType<AxiosAdapter>, Parameters<AxiosAdapter>>()
    .mockImplementationOnce(async config => ({ config, status: 200, statusText: "OK", headers: {}, data: pdf }))
    .mockImplementationOnce(async config => ({ config, status: 200, statusText: "OK", headers: {}, data: html }));
  const repository = createMenuApi(axios.create({ adapter }));

  await expect(repository.getPrintableMenu!()).resolves.toEqual({ pdf, filename: "carta-del-menu.pdf" });
  await expect(repository.getPrintableMenu!()).rejects.toThrow("La respuesta no contiene un PDF.");
});

test("recovers the current image after a stale PUT and leaves the replacement for explicit retry", async () => {
  const before = { id: "image-1", url: "/old.png", thumbnailUrl: "/old-thumb.png" };
  const updated = { ...before, url: "/new.png", thumbnailUrl: "/new-thumb.png" };
  const file = new File(["image"], "replacement.png", { type: "image/png" });
  const getMenuImage = jest.fn()
    .mockResolvedValueOnce({ data: before, etag: '"image-1"' })
    .mockResolvedValueOnce({ data: updated, etag: '"image-2"' });
  const replaceMenuImage = jest.fn().mockRejectedValue({ response: { status: 412 } });
  const operation = replaceCatalogImage({ getMenuImage, replaceMenuImage }, before, file, () => true);
  await expect(operation).rejects.toBeInstanceOf(CatalogImageChangedError);
  await expect(operation).rejects.toMatchObject({ image: updated });
  expect(replaceMenuImage).toHaveBeenCalledTimes(1);
  expect(replaceMenuImage).toHaveBeenCalledWith(before.id, file, '"image-1"');
});

test("a replacement refuses a newer image discovered during the initial read", async () => {
  const original = { id: "image-1", url: "/old.png" };
  const newer = { ...original, url: "/newer.png" };
  const getMenuImage = jest.fn().mockResolvedValue({ data: newer, etag: '"newer"' });
  const replaceMenuImage = jest.fn();
  const file = new File(["replacement"], "new.png", { type: "image/png" });
  await expect(replaceCatalogImage({ getMenuImage, replaceMenuImage }, original, file, () => true))
    .rejects.toMatchObject({ image: newer });
  expect(replaceMenuImage).not.toHaveBeenCalled();
});

test("a rejected image replacement retains the server error without refreshing the image", async () => {
  const image = { id: "image-1", url: "/original.png" };
  const getMenuImage = jest.fn().mockResolvedValue({ data: image, etag: '"image-1"' });
  const archived = { response: { status: 409, data: { error: { code: "IMAGE_OWNER_ARCHIVED" } } } };
  const replaceMenuImage = jest.fn().mockRejectedValue(archived);
  const file = new File(["replacement"], "new.png", { type: "image/png" });
  await expect(replaceCatalogImage({ getMenuImage, replaceMenuImage }, image, file, () => true)).rejects.toBe(archived);
  expect(getMenuImage).toHaveBeenCalledTimes(1);
});

test("an entry without an associated image cannot use the replacement route", async () => {
  const getMenuImage = jest.fn();
  const replaceMenuImage = jest.fn();
  const file = new File(["replacement"], "new.png", { type: "image/png" });
  await expect(replaceCatalogImage({ getMenuImage, replaceMenuImage }, { url: "/old.png" }, file, () => true))
    .rejects.toThrow("La imagen vigente no tiene identificador.");
  expect(getMenuImage).not.toHaveBeenCalled();
  expect(replaceMenuImage).not.toHaveBeenCalled();
});

test("preserves domain error and validation violation codes", () => {
  expect(contractErrorResponse({ error: { message: "Entrada archivada", code: "ENTRY_ARCHIVED" } })).toMatchObject({
    code: "ENTRY_ARCHIVED",
  });
  expect(contractErrorResponse({ error: { message: "Composición inválida", details: { violations: [
    { path: "/composition/slots", message: "Contenido repetido", code: "DUPLICATE_OPTION_CONTENT" },
  ] } } })).toMatchObject({ details: { violations: [{ code: "DUPLICATE_OPTION_CONTENT" }] } });
});

test.each([false, true])("preserves a legacy recipe draft and blocks its original request (previously sent: %s)", async sent => {
  const now = 1_000;
  const draft = { name: "Hamburguesa", supplies: ingredients };
  const oldPayload = sealJsonPayload(draft);
  const scope = { tabId: "tab-1", formKind: "recipe-form", resourceKey: "recipe-create" };
  const attempt = createSealedAttempt({
    operationKind: "recipe.create", endpointPath: "/menu/recipes", method: "POST", payload: oldPayload, now,
  });
  const stored: PendingOperationChainRecord<typeof draft> = {
    storageKey: buildOperationStorageKey(scope),
    scope, createdAt: now, updatedAt: now, currentStageIndex: 0,
    editableDraft: draft, submittedDraft: draft, submittedDraftVersion: 1, currentDraftVersion: 1,
    ifMatch: null, confirmedImageId: null,
    stages: [{
      ...attempt, contractVersion: undefined, firstSentAt: sent ? now : null,
      attemptCount: sent ? 1 : 0, status: sent ? "in_flight" : "sealed",
    }],
  };
  const executeFinalStage = jest.fn().mockResolvedValue({ id: "recipe-1" });
  const controller = createOperationAttemptController({
    scope, now: () => now, initialDraft: draft, reviewLegacyAttempt: () => "create",
    storage: {
      getRecord: jest.fn().mockResolvedValue(stored), saveRecord: jest.fn().mockResolvedValue(undefined),
      deleteRecord: jest.fn().mockResolvedValue(undefined), listByTab: jest.fn().mockResolvedValue([]),
    },
    executeFinalStage,
    buildFinalStageInput: ({ draft: nextDraft }) => ({
      operationKind: "recipe.create", endpointPath: "/menu/recipes", method: "POST",
      payload: sealJsonPayload({ name: nextDraft.name, ingredients: nextDraft.supplies }),
    }),
    classifyError: () => ({ kind: "pre_commit_rejection", message: "Guardado rechazado" }),
  });
  await expect(controller.restoreFromStorage()).resolves.toMatchObject({ editableDraft: draft });
  expect(controller.getCurrentAttempt()).toMatchObject({
    payload: oldPayload, idempotencyKey: attempt.idempotencyKey,
    status: sent ? "requires_new_key" : "pre_commit_rejected",
  });
  await expect(controller.retryPending()).rejects.toMatchObject({ code: "REQUIRES_NEW_KEY" });
  expect(executeFinalStage).not.toHaveBeenCalled();
  if (!sent) {
    await controller.startNewAttemptFromEditableDraft();
    expect(controller.getCurrentAttempt()?.idempotencyKey).not.toBe(attempt.idempotencyKey);
    await expect(controller.submit()).resolves.toMatchObject({ status: "succeeded" });
    expect(executeFinalStage).toHaveBeenCalledWith(expect.objectContaining({ attempt: expect.objectContaining({
      payload: sealJsonPayload({ name: draft.name, ingredients }),
    }) }));
  }
});
