import type { AxiosInstance } from "axios";
import type {
  CategoryDraft,
  CatalogQuery,
  EntryCreateRequest,
  EntryQuery,
  EntryStatus,
  EntryUpdateDraft,
  InventoryItem,
  InventoryQuery,
  MenuCategory,
  CatalogViewEntry,
  CatalogViewCategories,
  MenuEntry,
  MenuEntryDetail,
  MenuOffer,
  MenuOfferDetail,
  MenuRepository,
  OfferCreateDraft,
  OfferStatusDraft,
  OfferUpdateDraft,
  Page,
  RecipeDetail,
  RecipeDraft,
  RecipeQuery,
  RecipeRevision,
  RecipeRevisionQuery,
  RecipeSummary,
  VersionedResource,
} from "../application/catalog";
import {
  categoryPage,
  categoryResponse,
  catalogViewCategories,
  catalogViewPage,
  entryDetailResponse,
  entryPage,
  inventoryPage,
  offerDetailResponse,
  offerPage,
  recipeDetailResponse,
  recipePage,
  recipeRevisionPage,
  recipeRevisionResponse,
  uploadedImageResponse,
} from "./catalogResponse";
import { validateWriteSuccessResponse } from "./idempotencyResponse";
import { assertStrongEtag, isStrongEtag } from "../application/entryVersion";
import {
  assertValidIdempotencyKey,
  buildFormDataFromSealedFile,
  type SealedOperationAttempt,
} from "../application/operationAttempt";

export const READ_REQUEST_TIMEOUT_MS = 12000;
export const WRITE_REQUEST_TIMEOUT_MS = 20000;
export const IMAGE_UPLOAD_TIMEOUT_MS = 120000;
export const MAX_CATEGORY_PAGE_BATCH_SIZE = 4;

export interface IdempotentWriteCallOptions {
  readonly idempotencyKey?: string;
  readonly stage1IdempotencyKey?: string;
  readonly confirmedImageId?: string;
  readonly ifMatch?: string;
  readonly signal?: AbortSignal;
}

function sanitizeIdentifier(id: string): string {
  const cleanId = id.trim();
  if (!/^[a-zA-Z0-9_-]+$/.test(cleanId)) {
    throw new Error("Identificador inválido.");
  }
  return encodeURIComponent(cleanId);
}

function recipePath(recipeId: string): string {
  return `/menu/recipes/${sanitizeIdentifier(recipeId)}`;
}

function recipeRevisionsPath(recipeId: string, revision?: number): string {
  const base = `${recipePath(recipeId)}/revisions`;
  if (revision === undefined) return base;
  if (!Number.isSafeInteger(revision) || revision < 1) {
    throw new Error("Número de revisión inválido.");
  }
  return `${base}/${revision}`;
}

function entryPath(entryId?: string): string {
  const base = "/menu/entries";
  return entryId ? `${base}/${encodeURIComponent(entryId)}` : base;
}

function categoryPath(categoryId?: string): string {
  const base = "/menu/categories";
  return categoryId ? `${base}/${encodeURIComponent(categoryId)}` : base;
}

const CATEGORY_VERSION_REQUIRED_MESSAGE =
  "No se recibió la versión de la categoría (se requiere una versión fuerte). Revisa los datos actuales antes de guardar.";

function sanitizeCategoryPayload(value: unknown): MenuCategory {
  const raw = categoryResponse(value);
  return {
    id: raw.id,
    name: raw.name,
    ...(raw.description !== undefined ? { description: raw.description } : {}),
    ...(raw.entryCount !== undefined ? { entryCount: raw.entryCount } : {}),
  };
}

function extractHeaderEtag(headers: unknown): string | undefined {
  if (!headers || typeof headers !== "object") {
    return undefined;
  }
  const record = headers as Record<string, unknown>;
  if (typeof record.etag === "string") {
    return record.etag;
  }
  if (typeof record.ETag === "string") {
    return record.ETag;
  }
  return undefined;
}

function imageMultipart(image: File): FormData {
  const form = new FormData();
  form.append("file", image);
  return form;
}

function withWriteVersion<T extends object>(data: T, headers: unknown): T & { etag?: string } {
  const etag = extractHeaderEtag(headers);
  return isStrongEtag(etag) ? { ...data, etag } : data;
}

export async function collectCategoryPages(
  getPage: (page: number) => Promise<Page<MenuCategory>>,
  fromPage: number,
  totalPages: number,
  signal?: AbortSignal,
): Promise<MenuCategory[]> {
  if (fromPage > totalPages) {
    return [];
  }
  const pageNumbers = Array.from(
    { length: totalPages - fromPage + 1 },
    (_, offset) => fromPage + offset,
  );
  const pageResults: MenuCategory[][] = Array.from(
    { length: pageNumbers.length },
    () => [],
  );
  const fetchNextBatch = (offset: number): Promise<void> => {
    if (signal?.aborted || offset >= pageNumbers.length) {
      return Promise.resolve();
    }
    const batchPageNumbers = pageNumbers.slice(offset, offset + MAX_CATEGORY_PAGE_BATCH_SIZE);
    return Promise.all(batchPageNumbers.map((pageNumber) => getPage(pageNumber))).then((batchResults) => {
      batchResults.forEach((pageResult, batchIndex) => {
        pageResults[offset + batchIndex] = pageResult.data;
      });
      return fetchNextBatch(offset + batchPageNumbers.length);
    });
  };

  await fetchNextBatch(0);
  return pageResults.flat();
}

export async function executeSealedAttemptWithClient(
  client: AxiosInstance,
  attempt: SealedOperationAttempt,
  signal?: AbortSignal,
): Promise<{ data: unknown; status: number; etag?: string }> {
  const idempotencyKey = assertValidIdempotencyKey(attempt.idempotencyKey);

  if (attempt.payload.kind === "multipart-file") {
    const formData = buildFormDataFromSealedFile(attempt.payload);
    const response = await client.post<unknown>(attempt.endpointPath, formData, {
      headers: { "Idempotency-Key": idempotencyKey },
      timeout: IMAGE_UPLOAD_TIMEOUT_MS,
      ...(signal ? { signal } : {}),
    });
    const etag =
      typeof response.headers?.etag === "string" ? response.headers.etag : undefined;
    return { data: response.data, status: response.status, etag };
  }

  const headers: Record<string, string> = {
    "Idempotency-Key": idempotencyKey,
    ...(attempt.payload.ifMatch ? { "If-Match": attempt.payload.ifMatch } : {}),
  };

  if (attempt.method === "PATCH") {
    const response = await client.patch<unknown>(
      attempt.endpointPath,
      attempt.payload.payloadSnapshot,
      {
        headers,
        timeout: WRITE_REQUEST_TIMEOUT_MS,
        ...(signal ? { signal } : {}),
      },
    );
    const etag =
      typeof response.headers?.etag === "string" ? response.headers.etag : undefined;
    return { data: response.data, status: response.status, etag };
  }

  const response = await client.post<unknown>(
    attempt.endpointPath,
    attempt.payload.payloadSnapshot,
    {
      headers,
      timeout: WRITE_REQUEST_TIMEOUT_MS,
      ...(signal ? { signal } : {}),
    },
  );
  const etag =
    typeof response.headers?.etag === "string" ? response.headers.etag : undefined;
  return { data: response.data, status: response.status, etag };
}

export function createMenuApi(
  client: AxiosInstance,
  inventoryClient: AxiosInstance = client,
): MenuRepository {
  async function uploadImage(
    image: File,
    idempotencyKey: string,
    options?: { signal?: AbortSignal },
  ): Promise<string> {
    const validatedKey = assertValidIdempotencyKey(idempotencyKey);
    const response = await client.post<unknown>(
      "/menu/media/images",
      imageMultipart(image),
      {
        headers: { "Idempotency-Key": validatedKey },
        timeout: IMAGE_UPLOAD_TIMEOUT_MS,
        ...(options?.signal ? { signal: options.signal } : {}),
      },
    );
    const uploaded = validateWriteSuccessResponse(
      response.data,
      uploadedImageResponse,
      response.status,
    );
    return uploaded.id;
  }

  async function currentEntry(id: string) {
    const path = entryPath(id);
    const response = await client.get<unknown>(path, {
      timeout: READ_REQUEST_TIMEOUT_MS,
    });
    const etag = assertStrongEtag(
      response.headers?.etag,
      "No se recibió una versión fuerte de la entrada. Recarga e inténtalo de nuevo.",
    );
    const detail = entryDetailResponse(response.data, etag);
    return { path, status: detail.status, data: detail, etag };
  }

  async function currentOffer(id: string) {
    const path = `/menu/offers/${encodeURIComponent(id)}`;
    const response = await client.get<unknown>(path, {
      timeout: READ_REQUEST_TIMEOUT_MS,
    });
    const etag = assertStrongEtag(
      response.headers?.etag,
      "No se recibió una versión fuerte de la oferta. Recarga e inténtalo de nuevo.",
    );
    const detail = offerDetailResponse(response.data);
    return { path, status: detail.status, data: detail, etag };
  }

  async function currentRecipe(id: string) {
    const path = recipePath(id);
    const response = await client.get<unknown>(path, {
      timeout: READ_REQUEST_TIMEOUT_MS,
    });
    const etag = assertStrongEtag(
      response.headers?.etag,
      "No se recibió la versión de la receta (se requiere una versión fuerte). Recarga e inténtalo de nuevo.",
    );
    const detail = recipeDetailResponse(response.data);
    return { path, data: detail, etag };
  }

  return {
    async getPrintableMenu(signal) {
      const response = await client.get<Blob>("/menu/catalog/printable", {
        headers: { Accept: "application/pdf" },
        responseType: "blob",
        timeout: READ_REQUEST_TIMEOUT_MS,
        signal,
      });
      if (response.data?.type !== "application/pdf") throw new Error("La respuesta no contiene un PDF.");
      const disposition = response.headers["content-disposition"];
      const match = typeof disposition === "string" ? /filename\s*=\s*(?:"([^"]+)"|([^;]+))/i.exec(disposition) : null;
      const filename = (match?.[1] ?? match?.[2])?.trim().split(/[/\\]/).pop();
      return { pdf: response.data, filename: filename?.toLowerCase().endsWith(".pdf") ? filename : "carta-del-menu.pdf" };
    },

    async getMenuImage(id) {
      const response = await client.get<unknown>(`/menu/media/images/${encodeURIComponent(id)}`, { timeout: READ_REQUEST_TIMEOUT_MS });
      return { data: uploadedImageResponse(response.data), etag: assertStrongEtag(extractHeaderEtag(response.headers), "No se recibió la versión de la imagen.") };
    },

    async replaceMenuImage(id, file, etag) {
      const response = await client.put<unknown>(`/menu/media/images/${encodeURIComponent(id)}`, imageMultipart(file), {
        headers: { "If-Match": assertStrongEtag(etag, "No se recibió la versión de la imagen.") },
        timeout: IMAGE_UPLOAD_TIMEOUT_MS,
      });
      return validateWriteSuccessResponse(response.data, uploadedImageResponse, response.status);
    },

    async getMenuCatalog(query: CatalogQuery, signal?: AbortSignal): Promise<Page<CatalogViewEntry>> {
      const response = await client.get<unknown>("/menu/catalog", {
        params: {
          ...(query.q ? { q: query.q } : {}),
          ...(query.categoryId ? { categoryId: query.categoryId } : {}),
          page: query.page,
          pageSize: query.pageSize,
        },
        signal,
        timeout: READ_REQUEST_TIMEOUT_MS,
      });
      return catalogViewPage(response.data);
    },

    async listMenuCatalogCategories(signal?: AbortSignal): Promise<CatalogViewCategories> {
      const response = await client.get<unknown>("/menu/catalog/categories", {
        signal,
        timeout: READ_REQUEST_TIMEOUT_MS,
      });
      return catalogViewCategories(response.data);
    },

    async listEntries(
      query: EntryQuery,
      signal?: AbortSignal,
    ): Promise<Page<MenuEntry>> {
      const response = await client.get<unknown>("/menu/entries", {
        params: {
          ...(query.q ? { q: query.q } : {}),
          ...(query.categoryId ? { categoryId: query.categoryId } : {}),
          ...(query.status ? { status: query.status } : {}),
          page: query.page,
          pageSize: query.pageSize,
        },
        signal,
        timeout: READ_REQUEST_TIMEOUT_MS,
      });
      return entryPage(response.data);
    },

    async listCategories(signal?: AbortSignal): Promise<MenuCategory[]> {
      const getPage = async (page: number) => {
        const response = await client.get<unknown>("/menu/categories", {
          params: { page, pageSize: 100 },
          signal,
          timeout: READ_REQUEST_TIMEOUT_MS,
        });
        return categoryPage(response.data);
      };
      const firstPage = await getPage(1);
      const rest = await collectCategoryPages(
        getPage,
        2,
        firstPage.meta.totalPages,
        signal,
      );
      return [...firstPage.data, ...rest];
    },

    async getCategory(
      id: string,
      signal?: AbortSignal,
    ): Promise<VersionedResource<MenuCategory>> {
      const response = await client.get<unknown>(categoryPath(id), {
        signal,
        timeout: READ_REQUEST_TIMEOUT_MS,
      });
      const data = sanitizeCategoryPayload(response.data);
      const etag = extractHeaderEtag(response.headers);
      return Object.freeze({
        data,
        ...(etag !== undefined ? { etag } : {}),
      });
    },

    async createCategory(
      draft: CategoryDraft,
      idempotencyKey: string,
    ): Promise<MenuCategory> {
      const validatedKey = assertValidIdempotencyKey(idempotencyKey);
      const response = await client.post<unknown>(categoryPath(), draft, {
        headers: { "Idempotency-Key": validatedKey },
        timeout: WRITE_REQUEST_TIMEOUT_MS,
      });
      return validateWriteSuccessResponse(
        response.data,
        sanitizeCategoryPayload,
        response.status,
      );
    },

    async updateCategory(
      id: string,
      draft: CategoryDraft,
      etag: string,
    ): Promise<MenuCategory> {
      const strongEtag = assertStrongEtag(etag, CATEGORY_VERSION_REQUIRED_MESSAGE);
      const response = await client.patch<unknown>(categoryPath(id), draft, {
        headers: { "If-Match": strongEtag },
        timeout: WRITE_REQUEST_TIMEOUT_MS,
      });
      return validateWriteSuccessResponse(
        response.data,
        sanitizeCategoryPayload,
        response.status,
      );
    },

    async deleteCategory(id: string, etag: string): Promise<void> {
      const strongEtag = assertStrongEtag(etag, CATEGORY_VERSION_REQUIRED_MESSAGE);
      await client.delete(categoryPath(id), {
        headers: { "If-Match": strongEtag },
        timeout: WRITE_REQUEST_TIMEOUT_MS,
      });
    },

    async setEntryStatus(id: string, status: EntryStatus): Promise<void> {
      const current = await currentEntry(id);
      if (current.status === status) return;
      const response = await client.patch<unknown>(
        current.path,
        { status },
        {
          headers: { "If-Match": current.etag },
          timeout: WRITE_REQUEST_TIMEOUT_MS,
        },
      );
      if (response?.data !== undefined) {
        validateWriteSuccessResponse(
          response.data,
          (raw) => entryDetailResponse(raw),
          response.status,
        );
      }
    },

    async deleteArchivedEntry(id: string): Promise<void> {
      const current = await currentEntry(id);
      if (current.status !== "ARCHIVED") {
        throw new Error("Solo se puede eliminar una entrada archivada.");
      }
      await client.delete(current.path, {
        headers: { "If-Match": current.etag },
        timeout: WRITE_REQUEST_TIMEOUT_MS,
      });
    },

    async getEntry(
      id: string,
      signal?: AbortSignal,
    ): Promise<MenuEntryDetail> {
      const response = await client.get<unknown>(entryPath(id), {
        signal,
        timeout: READ_REQUEST_TIMEOUT_MS,
      });
      return entryDetailResponse(response.data, response.headers?.etag);
    },

    uploadImage,
    uploadEntryImage: uploadImage,

    async createEntry(
      draft: EntryCreateRequest,
      idempotencyKey: string,
      options?: { signal?: AbortSignal },
    ): Promise<MenuEntryDetail> {
      const validatedKey = assertValidIdempotencyKey(idempotencyKey);
      const response = await client.post<unknown>(entryPath(), draft, {
        headers: { "Idempotency-Key": validatedKey },
        timeout: WRITE_REQUEST_TIMEOUT_MS,
        ...(options?.signal ? { signal: options.signal } : {}),
      });
      return validateWriteSuccessResponse(
        response.data,
        (raw) => withWriteVersion(entryDetailResponse(raw), response.headers),
        response.status,
      );
    },

    async updateEntry(
      id: string,
      draft: EntryUpdateDraft,
      etag: string,
    ): Promise<MenuEntryDetail> {
      const strongEtag = assertStrongEtag(
        etag,
        "No se recibió una versión fuerte de la entrada. Revisa los datos actuales antes de guardar.",
      );
      if (draft.imageId !== undefined) throw new Error("Reemplaza el archivo de la imagen antes de guardarla.");
      const response = await client.patch<unknown>(entryPath(id), draft, {
        headers: { "If-Match": strongEtag },
        timeout: WRITE_REQUEST_TIMEOUT_MS,
      });
      return validateWriteSuccessResponse(
        response.data,
        (raw) => entryDetailResponse(raw, response.headers?.etag),
        response.status,
      );
    },

    async listOffers(
      entryId?: string,
      page: number = 1,
      pageSize: number = 12,
      signal?: AbortSignal,
      excludeOfferId?: string,
      excludeArchivedEntries?: boolean,
    ): Promise<Page<MenuOffer>> {
      const response = await client.get<unknown>("/menu/offers", {
        params: {
          ...(entryId ? { entryId } : {}),
          page,
          pageSize,
          ...(excludeOfferId ? { excludeOfferId } : {}),
          ...(excludeArchivedEntries ? { excludeArchivedEntries: true } : {}),
        },
        signal,
        timeout: READ_REQUEST_TIMEOUT_MS,
      });
      return offerPage(response.data);
    },

    async getOffer(
      id: string,
      signal?: AbortSignal,
    ): Promise<VersionedResource<MenuOfferDetail>> {
      const response = await client.get<unknown>(
        `/menu/offers/${encodeURIComponent(id)}`,
        {
          signal,
          timeout: READ_REQUEST_TIMEOUT_MS,
        },
      );
      const etag = assertStrongEtag(
        extractHeaderEtag(response.headers),
        "No se recibió una versión fuerte de la oferta.",
      );
      return {
        data: offerDetailResponse(response.data),
        etag,
      };
    },

    async createOffer(
      entryId: string,
      draft: OfferCreateDraft,
      imageId: string,
      idempotencyKey: string,
      options?: { signal?: AbortSignal },
    ): Promise<MenuOfferDetail> {
      const validatedKey = assertValidIdempotencyKey(idempotencyKey);
      const response = await client.post<unknown>(
        `/menu/entries/${encodeURIComponent(entryId)}/offers`,
        { ...draft, imageId },
        {
          headers: { "Idempotency-Key": validatedKey },
          timeout: WRITE_REQUEST_TIMEOUT_MS,
          ...(options?.signal ? { signal: options.signal } : {}),
        },
      );
      return validateWriteSuccessResponse(
        response.data,
        (raw) => withWriteVersion(offerDetailResponse(raw), response.headers),
        response.status,
      );
    },

    async updateOffer(
      id: string,
      draft: OfferUpdateDraft,
      etag: string,
      idempotencyKey: string,
      imageId?: string,
      options?: { signal?: AbortSignal },
    ): Promise<MenuOfferDetail> {
      const path = `/menu/offers/${encodeURIComponent(id)}`;
      const validatedEtag = assertStrongEtag(
        etag,
        "No se recibió una versión fuerte de la oferta. Recarga e inténtalo de nuevo.",
      );
      const validatedKey = assertValidIdempotencyKey(idempotencyKey);
      if (imageId !== undefined) throw new Error("Reemplaza el archivo de la imagen antes de guardarla.");
      const response = await client.patch<unknown>(path, draft, {
        headers: {
          "If-Match": validatedEtag,
          "Idempotency-Key": validatedKey,
        },
        timeout: WRITE_REQUEST_TIMEOUT_MS,
        ...(options?.signal ? { signal: options.signal } : {}),
      });
      return validateWriteSuccessResponse(
        response.data,
        (raw) => withWriteVersion(offerDetailResponse(raw), response.headers),
        response.status,
      );
    },

    async setOfferStatus(
      id: string,
      draft: OfferStatusDraft,
      etag: string,
      idempotencyKey: string,
      options?: { signal?: AbortSignal },
    ): Promise<MenuOfferDetail> {
      const path = `/menu/offers/${encodeURIComponent(id)}`;
      const validatedEtag = assertStrongEtag(
        etag,
        "No se recibió una versión fuerte de la oferta.",
      );
      const validatedKey = assertValidIdempotencyKey(idempotencyKey);
      const response = await client.patch<unknown>(
        path,
        { status: draft.status },
        {
          headers: {
            "If-Match": validatedEtag,
            "Idempotency-Key": validatedKey,
          },
          timeout: WRITE_REQUEST_TIMEOUT_MS,
          ...(options?.signal ? { signal: options.signal } : {}),
        },
      );
      return validateWriteSuccessResponse(
        response.data,
        offerDetailResponse,
        response.status,
      );
    },

    async deleteInactiveOffer(id: string): Promise<void> {
      const current = await currentOffer(id);
      if (current.status !== "INACTIVE") {
        throw new Error("Solo se puede eliminar una oferta inactiva.");
      }
      await client.delete(current.path, {
        headers: { "If-Match": current.etag },
        timeout: WRITE_REQUEST_TIMEOUT_MS,
      });
    },

    async listRecipes(
      query: RecipeQuery,
      signal?: AbortSignal,
    ): Promise<Page<RecipeSummary>> {
      const response = await client.get<unknown>("/menu/recipes", {
        params: {
          ...(query.q ? { q: query.q } : {}),
          page: query.page,
          pageSize: query.pageSize,
        },
        signal,
        timeout: READ_REQUEST_TIMEOUT_MS,
      });
      return recipePage(response.data);
    },

    async getRecipe(
      id: string,
      signal?: AbortSignal,
    ): Promise<VersionedResource<RecipeDetail>> {
      const response = await client.get<unknown>(recipePath(id), {
        signal,
        timeout: READ_REQUEST_TIMEOUT_MS,
      });
      const data = recipeDetailResponse(response.data);
      const etag = extractHeaderEtag(response.headers);
      return Object.freeze({
        data,
        ...(etag !== undefined ? { etag } : {}),
      });
    },

    async listRecipeRevisions(
      recipeId: string,
      query?: RecipeRevisionQuery,
      signal?: AbortSignal,
    ): Promise<Page<RecipeRevision>> {
      const response = await client.get<unknown>(recipeRevisionsPath(recipeId), {
        params: {
          page: query?.page ?? 1,
          pageSize: query?.pageSize ?? 12,
        },
        signal,
        timeout: READ_REQUEST_TIMEOUT_MS,
      });
      return recipeRevisionPage(response.data);
    },

    async getRecipeRevision(
      recipeId: string,
      revision: number,
      signal?: AbortSignal,
    ): Promise<RecipeRevision> {
      const response = await client.get<unknown>(recipeRevisionsPath(recipeId, revision), {
        signal,
        timeout: READ_REQUEST_TIMEOUT_MS,
      });
      return recipeRevisionResponse(response.data);
    },

    async createRecipe(
      draft: RecipeDraft,
      idempotencyKey: string,
    ): Promise<RecipeDetail> {
      const validatedKey = assertValidIdempotencyKey(idempotencyKey);
      const { supplies, ...data } = draft;
      const response = await client.post<unknown>("/menu/recipes", { ...data, ingredients: supplies }, {
        headers: { "Idempotency-Key": validatedKey },
        timeout: WRITE_REQUEST_TIMEOUT_MS,
      });
      return validateWriteSuccessResponse(
        response.data,
        (raw) => withWriteVersion(recipeDetailResponse(raw), response.headers),
        response.status,
      );
    },

    async updateRecipe(
      id: string,
      draft: RecipeDraft,
      etag: string,
    ): Promise<RecipeDetail> {
      const strongEtag = assertStrongEtag(
        etag,
        "No se recibió la versión de la receta (se requiere una versión fuerte). Revisa los datos actuales antes de guardar.",
      );
      const { supplies, ...data } = draft;
      const response = await client.patch<unknown>(recipePath(id), { ...data, ingredients: supplies }, {
        headers: { "If-Match": strongEtag },
        timeout: WRITE_REQUEST_TIMEOUT_MS,
      });
      return validateWriteSuccessResponse(
        response.data,
        (raw) => withWriteVersion(recipeDetailResponse(raw), response.headers),
        response.status,
      );
    },

    async deleteRecipe(id: string): Promise<void> {
      const current = await currentRecipe(id);
      await client.delete(current.path, {
        headers: { "If-Match": current.etag },
        timeout: WRITE_REQUEST_TIMEOUT_MS,
      });
    },

    async listInventoryItems(
      query?: InventoryQuery,
      signal?: AbortSignal,
    ): Promise<Page<InventoryItem>> {
      const response = await inventoryClient.get<unknown>("/items", {
        params: {
          ...(query?.q ? { q: query.q } : {}),
          ...(query?.page !== undefined ? { page: query.page } : {}),
          ...(query?.pageSize !== undefined ? { limit: query.pageSize } : {}),
        },
        signal,
        timeout: READ_REQUEST_TIMEOUT_MS,
      });
      return inventoryPage(response.data);
    },
  };
}
