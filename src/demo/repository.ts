import type {
  CompositionSlotDetail,
  CatalogQuery,
  CatalogViewCategories,
  CatalogViewEntry,
  CatalogImage,
  MenuEntry,
  MenuEntryDetail,
  MenuOffer,
  MenuOfferDetail,
  MenuRepository,
  OfferUpdateDraft,
  Page,
  RecipeDetail,
  RecipeRevision,
  SlotOptionDetail,
  SlotOptionUpdate,
} from "../application/catalog";
import {
  deriveEntryAvailability,
  deriveOfferAvailability,
  deriveSlotAvailability,
} from "../application/availability";
import { createDemoData } from "./data";

// Repository records contain JSON data only. Copies prevent callers from mutating
// the store or an idempotent response through a previously returned reference.
function copy<T>(value: T): T {
  if (typeof globalThis.structuredClone === "function") {
    return globalThis.structuredClone(value);
  }
  return copyPlainData(value);
}

function copyPlainData<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map(copyPlainData) as T;
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, copyPlainData(item)]),
    ) as T;
  }
  return value;
}

function runDemoOperation<T>(operation: () => T): Promise<T> {
  try {
    return Promise.resolve(operation());
  } catch (error) {
    return Promise.reject(error);
  }
}

function fail(status: number, message: string, code?: string): never {
  throw Object.assign(new Error(message), {
    response: { status, data: { error: { message, code } } },
  });
}

function required<T>(records: Map<string, T>, id: string, label: string): T {
  const value = records.get(id);
  if (!value) fail(404, `${label} no existe en esta sesión demo.`);
  return value;
}

function pageOf<T>(items: T[], page: number, pageSize: number): Page<T> {
  return copy({ data: items.slice((page - 1) * pageSize, page * pageSize),
    meta: { page, pageSize, total: items.length, totalPages: Math.ceil(items.length / pageSize) } });
}

function offerUsesRecipe(
  offer: { composition: { slots: Array<{ options: SlotOptionDetail[] }> } },
  recipeId: string,
): boolean {
  return offer.composition.slots.some(slot =>
    slot.options.some(option => option.sourceType === "RECIPE" && option.recipeId === recipeId),
  );
}

function matches(text: string, query = ""): boolean {
  const normalize = (value: string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("es");
  return normalize(text).includes(normalize(query.trim()));
}

function readImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => typeof reader.result === "string"
      ? resolve(reader.result)
      : reject(new Error("No se pudo leer la imagen del demo."));
    reader.onerror = () => reject(reader.error ?? new Error("No se pudo leer la imagen del demo."));
    reader.readAsDataURL(file);
  });
}

/** In-memory adapter for exploring the real UI. It never calls a remote service. */
export function createDemoRepository(): MenuRepository {
  const seed = createDemoData();
  const categories = new Map(seed.categories.map(item => [item.id, item]));
  const entries = new Map(seed.entries.map(item => [item.id, item]));
  const offers = new Map(seed.offers.map(item => [item.id, item]));
  const recipes = new Map(seed.recipes.map(item => [item.id, item]));
  const inventory = new Map(seed.inventoryItems.map(item => [item.id, item]));
  const images = new Map(seed.images.map(item => [item.id, item]));
  const recipeAvailability = new Map(Object.entries(seed.availability.recipes));
  const inventoryAvailability = new Map(Object.entries(seed.availability.inventoryItems));
  const optionAvailability = new Map(Object.entries(seed.availability.options));
  const recipeHistory = new Map<string, RecipeRevision[]>(
    seed.recipes.map(item => [
      item.id,
      [{
        recipeId: item.id,
        revision: item.revision ?? 1,
        name: item.name,
        description: item.description,
        instructions: item.instructions,
        supplies: item.supplies.map(supply => ({
          ...supply,
          inventoryItem: copy(seed.inventoryItems.find(inv => inv.id === supply.inventoryItemId)!),
        })),
      }],
    ]),
  );
  const versions = new Map<string, number>();
  const operations = new Map<string, { payload: string; result: Promise<unknown> }>();

  const newId = (kind: string) => `demo-${kind}-${crypto.randomUUID()}`;
  const version = (id: string) => `"${id}-v${versions.get(id) ?? 1}"`;
  const bump = (id: string) => versions.set(id, (versions.get(id) ?? 1) + 1);
  const snapshot = <T extends { id: string }>(item: T) => copy({ ...item, etag: version(item.id) });
  const catalogImage = (image: { id?: string; url?: string; thumbnailUrl?: string } | null | undefined): CatalogImage | null =>
    image?.id && image.url ? { id: image.id, url: image.url, thumbnailUrl: image.thumbnailUrl ?? image.url } : null;
  const checkVersion = (id: string, etag: string) => {
    if (etag !== version(id)) fail(412, "Los datos cambiaron. Revisa la versión actual antes de guardar.");
  };

  function isOptionSourceAvailable(option: SlotOptionDetail): boolean {
    if (option.sourceType === "RECIPE") {
      return recipeAvailability.get(option.recipeId) ?? false;
    }
    return optionAvailability.get(option.optionId) ?? inventoryAvailability.get(option.inventoryItemId) ?? false;
  }

  function offerWithAvailability(offer: MenuOfferDetail): MenuOfferDetail {
    const slots = offer.composition.slots.map((slot): CompositionSlotDetail => {
      const options = slot.options.map((option): SlotOptionDetail => ({
        ...option,
        isAvailable: isOptionSourceAvailable(option),
      }));
      return {
        ...slot,
        isAvailable: deriveSlotAvailability(options, false) ?? false,
        options,
      };
    });
    return {
      ...offer,
      isAvailable: deriveOfferAvailability(slots, false) ?? false,
      composition: { slots },
    };
  }

  function isEntryAvailable(entryId: string): boolean {
    const entryOffers = [...offers.values()]
      .filter((offer) => offer.entryId === entryId)
      .map(offerWithAvailability);
    return deriveEntryAvailability(entryOffers, false) ?? false;
  }

  function entryDetailSnapshot(entry: MenuEntryDetail): MenuEntryDetail {
    return snapshot({ ...entry, isAvailable: isEntryAvailable(entry.id) });
  }

  function once<T>(scope: string, key: string, payload: unknown, action: () => T | Promise<T>): Promise<T> {
    const operationKey = `${scope}:${key}`;
    const serialized = JSON.stringify(payload);
    const previous = operations.get(operationKey);
    if (previous) {
      if (previous.payload !== serialized) fail(409, "La operación ya se utilizó con otros datos.");
      return previous.result.then(result => copy(result as T));
    }
    const result = Promise.resolve().then(action).then(copy);
    operations.set(operationKey, { payload: serialized, result });
    void result.catch(() => operations.delete(operationKey));
    return result.then(copy);
  }

  function categoryWithCount(id: string) {
    return copy({ ...required(categories, id, "La categoría"),
      entryCount: [...entries.values()].filter(entry => entry.categoryIds.includes(id)).length });
  }

  function validateCategories(ids: string[]) {
    ids.forEach(id => required(categories, id, "La categoría"));
  }

  function recipeWithSupplies(recipe: RecipeDetail): RecipeDetail {
    return snapshot({ ...recipe, revision: recipe.revision ?? 1, supplies: recipe.supplies.map(supply => ({ ...supply,
      inventoryItem: required(inventory, supply.inventoryItemId, "El insumo") })) });
  }

  function revisionFromDetail(detail: RecipeDetail, revision: number): RecipeRevision {
    return copy({
      recipeId: detail.id,
      revision,
      name: detail.name,
      description: detail.description,
      instructions: detail.instructions,
      supplies: detail.supplies,
    });
  }

  function optionFrom(input: SlotOptionUpdate, previous?: SlotOptionDetail): SlotOptionDetail {
    const common = { optionId: previous?.optionId ?? newId("option"),
      displayName: input.displayName ?? previous?.displayName ?? "",
      status: input.status ?? previous?.status ?? "ACTIVE" };
    if (input.sourceType === "RECIPE") {
      const recipeId = input.recipeId ?? (previous?.sourceType === "RECIPE" ? previous.recipeId : undefined);
      if (!recipeId) fail(422, "La opción requiere una receta.");
      required(recipes, recipeId, "La receta");
      return { ...common, sourceType: "RECIPE", recipeId };
    }
    const old = previous?.sourceType === "INVENTORY_ITEM" ? previous : undefined;
    const inventoryItemId = input.inventoryItemId ?? old?.inventoryItemId;
    const quantity = input.quantity ?? old?.quantity;
    if (!inventoryItemId || !quantity || quantity <= 0) fail(422, "La opción requiere insumo y cantidad positiva.");
    const unit = required(inventory, inventoryItemId, "El insumo").unit;
    if (old?.inventoryItemId && old.inventoryItemId !== inventoryItemId) {
      optionAvailability.delete(common.optionId);
    }
    return { ...common, sourceType: "INVENTORY_ITEM", inventoryItemId, quantity, unit };
  }

  function slotsFrom(
    inputs: NonNullable<OfferUpdateDraft["composition"]>["slots"],
    previous: CompositionSlotDetail[] = [],
  ): CompositionSlotDetail[] {
    return inputs.map(input => {
      const old = input.slotId ? previous.find(slot => slot.slotId === input.slotId) : undefined;
      if (input.slotId && !old) fail(422, "El grupo ya no existe en la oferta.");
      const options = input.options?.map(option => {
        const oldOption = option.optionId ? old?.options.find(item => item.optionId === option.optionId) : undefined;
        if (option.optionId && !oldOption) fail(422, "La opción ya no existe en el grupo.");
        return optionFrom(option, oldOption);
      }) ?? old?.options ?? [];
      const name = input.name ?? old?.name ?? "";
      const quantity = input.quantity ?? old?.quantity ?? 1;
      if (!name.trim() || !Number.isSafeInteger(quantity) || quantity < 1 || options.length === 0) {
        fail(422, "Cada grupo requiere nombre, cantidad positiva y opciones.");
      }
      return { slotId: old?.slotId ?? newId("slot"), name, quantity,
        course: input.course === undefined ? old?.course : input.course,
        status: options.some(option => option.status === "ACTIVE") ? "ACTIVE" : "INACTIVE", options };
    });
  }

  function patchOffer(id: string, draft: OfferUpdateDraft, etag: string, imageId?: string) {
    const current = required(offers, id, "La oferta");
    checkVersion(id, etag);
    const composition = draft.composition
      ? { slots: slotsFrom(draft.composition.slots, current.composition.slots) }
      : current.composition;
    const updated = { ...current, ...draft, composition,
      image: imageId ? required(images, imageId, "La imagen") : current.image };
    if (updated.status === "ACTIVE" && !composition.slots.some(slot => slot.status === "ACTIVE")) {
      fail(422, "La oferta necesita al menos una opción activa.");
    }
    offers.set(id, copy(updated));
    bump(id);
    return snapshot(offerWithAvailability(updated));
  }

  const uploadImage: MenuRepository["uploadImage"] = async (file, key) => {
    const url = await readImage(file);
    return once("image.upload", key, { url }, () => {
      const id = newId("image");
      images.set(id, { id, url, thumbnailUrl: url });
      return id;
    });
  };

  return {
    getMenuCatalog(query: CatalogQuery, signal) {
      return runDemoOperation(() => {
        signal?.throwIfAborted();
        const visibleEntries = [...entries.values()].filter(entry => entry.status === "ACTIVE" &&
          matches(`${entry.brandName} ${entry.description} ${entry.categoryIds.map(id => categories.get(id)?.name ?? "").join(" ")}`, query.q) &&
          (!query.categoryId || (query.categoryId === "__uncategorized__" ? entry.categoryIds.length === 0 : entry.categoryIds.includes(query.categoryId))));
        const result: CatalogViewEntry[] = visibleEntries.map(entry => {
          const activeOffers = [...offers.values()]
            .filter(offer => offer.entryId === entry.id && offer.status === "ACTIVE")
            .sort((a, b) => a.presentationTag.localeCompare(b.presentationTag, "es"))
            .map(offerWithAvailability);
          return {
            id: entry.id,
            brandName: entry.brandName,
            description: entry.description,
            image: catalogImage(entry.image),
            categoryIds: [...entry.categoryIds],
            isAvailable: deriveEntryAvailability(activeOffers, false) ?? false,
            offers: activeOffers.map(offer => ({
              id: offer.id,
              presentationTag: offer.presentationTag,
              basePrice: offer.basePrice,
              image: catalogImage(offer.image),
              isAvailable: offer.isAvailable ?? false,
              composition: { slots: offer.composition.slots.map(slot => ({
                slotId: slot.slotId,
                name: slot.name,
                quantity: slot.quantity,
                ...(slot.course ? { course: slot.course } : {}),
                isAvailable: slot.isAvailable ?? false,
                options: slot.options.filter(option => option.status === "ACTIVE").map(option => ({
                  optionId: option.optionId,
                  displayName: option.displayName,
                  isAvailable: option.isAvailable ?? false,
                })),
              })) },
            })),
          };
        });
        return pageOf(result, query.page, query.pageSize);
      });
    },
    listMenuCatalogCategories(signal) {
      return runDemoOperation(() => {
        signal?.throwIfAborted();
        const active = [...entries.values()].filter(entry => entry.status === "ACTIVE");
        return {
          data: [...categories.values()].map(category => ({
            ...category,
            entryCount: active.filter(entry => entry.categoryIds.includes(category.id)).length,
          })).sort((a, b) => a.name.localeCompare(b.name, "es")),
          uncategorized: { entryCount: active.filter(entry => entry.categoryIds.length === 0).length },
        } satisfies CatalogViewCategories;
      });
    },
    listEntries(query, signal) {
      return runDemoOperation(() => {
        signal?.throwIfAborted();
        const result = [...entries.values()].filter(entry =>
          matches(`${entry.brandName} ${entry.description}`, query.q) &&
          (!query.status || entry.status === query.status) &&
          (!query.categoryId || entry.categoryIds.includes(query.categoryId)),
        ).map((entry): MenuEntry => ({ ...entry, image: entry.image?.id ? required(images, entry.image.id, "La imagen") : null,
          categories: entry.categoryIds.map(id => categoryWithCount(id)),
          offerCount: [...offers.values()].filter(offer => offer.entryId === entry.id).length,
          isAvailable: isEntryAvailable(entry.id) }));
        return pageOf(result, query.page, query.pageSize);
      });
    },
    listCategories(signal) {
      return runDemoOperation(() => {
        signal?.throwIfAborted();
        return [...categories.keys()].map(categoryWithCount);
      });
    },
    getCategory(id, signal) {
      return runDemoOperation(() => {
        signal?.throwIfAborted();
        return { data: categoryWithCount(id), etag: version(id) };
      });
    },
    async createCategory(draft, key) {
      return once("category.create", key, draft, () => {
        const item = { ...copy(draft), id: newId("category") };
        categories.set(item.id, item);
        return categoryWithCount(item.id);
      });
    },
    updateCategory(id, draft, etag) {
      return runDemoOperation(() => {
        required(categories, id, "La categoría");
        checkVersion(id, etag);
        categories.set(id, { ...copy(draft), id });
        bump(id);
        return categoryWithCount(id);
      });
    },
    deleteCategory(id, etag) {
      return runDemoOperation(() => {
        required(categories, id, "La categoría");
        checkVersion(id, etag);
        categories.delete(id);
        // Entries survive the deletion: they only stop belonging to the category.
        for (const entry of entries.values()) {
          if (entry.categoryIds.includes(id)) {
            entries.set(entry.id, { ...entry, categoryIds: entry.categoryIds.filter(categoryId => categoryId !== id) });
          }
        }
      });
    },
    getEntry(id, signal) {
      return runDemoOperation(() => {
        signal?.throwIfAborted();
        return entryDetailSnapshot(required(entries, id, "La entrada"));
      });
    },
    uploadImage,
    uploadEntryImage: uploadImage,
    getMenuImage(id) {
      return runDemoOperation(() => {
        const image = catalogImage(required(images, id, "La imagen"));
        if (!image) fail(404, "No se encontró la imagen.");
        return { data: image, etag: version(id) };
      });
    },
    async replaceMenuImage(id, file, etag) {
      const url = await readImage(file);
      return runDemoOperation(() => {
        required(images, id, "La imagen");
        if (!etag) fail(428, "Se requiere la versión vigente de la imagen.");
        checkVersion(id, etag);
        const entryOwners = [...entries.values()].filter(entry => entry.image?.id === id);
        const offerOwners = [...offers.values()].filter(offer => offer.image?.id === id);
        if (entryOwners.some(entry => entry.status === "ARCHIVED") ||
            offerOwners.some(offer => entries.get(offer.entryId)?.status === "ARCHIVED")) {
          fail(409, "La imagen pertenece a una entrada archivada.", "IMAGE_OWNER_ARCHIVED");
        }
        const image = { id, url, thumbnailUrl: url };
        images.set(id, image);
        for (const entry of entryOwners) {
          entries.set(entry.id, { ...entry, image });
          bump(entry.id);
        }
        for (const offer of offerOwners) {
          offers.set(offer.id, { ...offer, image });
          bump(offer.id);
        }
        bump(id);
        return image;
      });
    },
    async createEntry(draft, key) {
      return once("entry.create", key, draft, () => {
        validateCategories(draft.categoryIds);
        const image = required(images, draft.imageId, "La imagen");
        const entry = { id: newId("entry"), brandName: draft.brandName, description: draft.description,
          categoryIds: copy(draft.categoryIds), image, status: "INACTIVE" as const };
        entries.set(entry.id, entry);
        return entryDetailSnapshot(entry);
      });
    },
    updateEntry(id, draft, etag) {
      return runDemoOperation(() => {
        const current = required(entries, id, "La entrada");
        checkVersion(id, etag);
        if (draft.categoryIds) validateCategories(draft.categoryIds);
        const entry = { ...current, ...copy(draft), image: draft.imageId ? required(images, draft.imageId, "La imagen") : current.image };
        entries.set(id, entry);
        bump(id);
        return entryDetailSnapshot(entry);
      });
    },
    setEntryStatus(id, status) {
      return runDemoOperation(() => {
        const current = required(entries, id, "La entrada");
        entries.set(id, { ...current, status });
        bump(id);
      });
    },
    deleteArchivedEntry(id) {
      return runDemoOperation(() => {
        if (required(entries, id, "La entrada").status !== "ARCHIVED") fail(409, "Solo se puede eliminar una entrada archivada.");
        entries.delete(id);
        for (const offer of offers.values()) if (offer.entryId === id) offers.delete(offer.id);
      });
    },
    listOffers(entryId, page = 1, pageSize = 12, signal, excludeOfferId, excludeArchivedEntries) {
      return runDemoOperation(() => {
        signal?.throwIfAborted();
        let result = [...offers.values()];
        if (entryId) {
          required(entries, entryId, "La entrada");
          result = result.filter(offer => offer.entryId === entryId);
        }
        if (excludeOfferId || excludeArchivedEntries) {
          result = result.filter((offer) => {
            if (offer.id === excludeOfferId) return false;
            const entry = entries.get(offer.entryId);
            return !excludeArchivedEntries || entry?.status !== "ARCHIVED";
          });
        }
        const mapped = result.map((offer): MenuOffer => {
          const entry = entries.get(offer.entryId);
          const evaluated = offerWithAvailability(offer);
          return {
            ...offer,
            entryName: entry?.brandName ?? "Entrada",
            slotCount: offer.composition.slots.length,
            isAvailable: evaluated.isAvailable,
          };
        });
        return pageOf(mapped, page, pageSize);
      });
    },
    getOffer(id, signal) {
      return runDemoOperation(() => {
        signal?.throwIfAborted();
        const evaluated = offerWithAvailability(required(offers, id, "La oferta"));
        return { data: snapshot(evaluated), etag: version(id) };
      });
    },
    async createOffer(entryId, draft, imageId, key) {
      return once(`offer.create:${entryId}`, key, { draft, imageId }, () => {
        required(entries, entryId, "La entrada");
        const image = required(images, imageId, "La imagen");
        const slots = slotsFrom(draft.composition.slots.map(slot => ({ ...slot,
          options: slot.options.map(option => ({ ...option, status: option.status ?? "ACTIVE" as const })) })));
        const offer = { id: newId("offer"), entryId, presentationTag: draft.presentationTag,
          basePrice: draft.basePrice, status: "INACTIVE" as const, image, composition: { slots } };
        offers.set(offer.id, offer);
        return snapshot(offerWithAvailability(offer));
      });
    },
    async updateOffer(id, draft, etag, key, imageId) {
      return once(`offer.update:${id}`, key, { draft, etag, imageId }, () => patchOffer(id, draft, etag, imageId));
    },
    async setOfferStatus(id, draft, etag, key) {
      return once(`offer.update:${id}`, key, { draft, etag }, () => patchOffer(id, draft, etag));
    },
    deleteInactiveOffer(id) {
      return runDemoOperation(() => {
        if (required(offers, id, "La oferta").status !== "INACTIVE") fail(409, "Solo se puede eliminar una oferta inactiva.");
        offers.delete(id);
      });
    },
    listRecipes(query, signal) {
      return runDemoOperation(() => {
        signal?.throwIfAborted();
        return pageOf([...recipes.values()].filter(recipe => matches(`${recipe.name} ${recipe.description}`, query.q)).map(recipeWithSupplies), query.page, query.pageSize);
      });
    },
    getRecipe(id, signal) {
      return runDemoOperation(() => {
        signal?.throwIfAborted();
        return { data: recipeWithSupplies(required(recipes, id, "La receta")), etag: version(id) };
      });
    },
    listRecipeRevisions(recipeId, query, signal) {
      return runDemoOperation(() => {
        signal?.throwIfAborted();
        const history = required(recipeHistory, recipeId, "La receta");
        const resolved = history.map(entry => ({
          ...entry,
          supplies: entry.supplies.map(supply => ({
            ...supply,
            inventoryItem: inventory.get(supply.inventoryItemId) ?? supply.inventoryItem,
          })),
        }));
        return pageOf(resolved, query?.page ?? 1, query?.pageSize ?? 12);
      });
    },
    getRecipeRevision(recipeId, revision, signal) {
      return runDemoOperation(() => {
        signal?.throwIfAborted();
        const history = required(recipeHistory, recipeId, "La receta");
        const found = history.find(entry => entry.revision === revision);
        if (!found) fail(404, `La revisión ${revision} de la receta no existe en esta sesión demo.`);
        return copy({
          ...found,
          supplies: found.supplies.map(supply => ({
            ...supply,
            inventoryItem: inventory.get(supply.inventoryItemId) ?? supply.inventoryItem,
          })),
        });
      });
    },
    async createRecipe(draft, key) {
      return once("recipe.create", key, draft, () => {
        const recipe = { ...copy(draft), id: newId("recipe"), revision: 1 };
        const result = recipeWithSupplies(recipe);
        recipes.set(recipe.id, recipe);
        recipeAvailability.set(
          recipe.id,
          recipe.supplies.every((supply) => inventoryAvailability.get(supply.inventoryItemId) ?? true),
        );
        recipeHistory.set(recipe.id, [revisionFromDetail(result, 1)]);
        return result;
      });
    },
    updateRecipe(id, draft, etag) {
      return runDemoOperation(() => {
        const current = required(recipes, id, "La receta");
        checkVersion(id, etag);
        const unchanged =
          current.name === draft.name &&
          current.description === draft.description &&
          current.instructions === draft.instructions &&
          JSON.stringify(current.supplies.map(({ inventoryItemId, quantity }) => ({ inventoryItemId, quantity }))) ===
            JSON.stringify(draft.supplies.map(({ inventoryItemId, quantity }) => ({ inventoryItemId, quantity })));
        const nextRevision = unchanged ? (current.revision ?? 1) : (current.revision ?? 1) + 1;
        const recipe = { ...copy(draft), id, revision: nextRevision };
        const evaluated = recipeWithSupplies(recipe);
        recipes.set(id, recipe);
        recipeAvailability.set(
          id,
          recipe.supplies.every((supply) => inventoryAvailability.get(supply.inventoryItemId) ?? true),
        );
        if (!unchanged) {
          const history = recipeHistory.get(id) ?? [];
          recipeHistory.set(id, [...history, revisionFromDetail(evaluated, nextRevision)]);
          bump(id);
        }
        return recipeWithSupplies(recipe);
      });
    },
    deleteRecipe(id) {
      return runDemoOperation(() => {
        required(recipes, id, "La receta");
        if ([...offers.values()].some(offer => offerUsesRecipe(offer, id))) {
          fail(409, "La receta está asociada a una oferta. Retira la asociación antes de eliminarla.");
        }
        // Only the active definition is removed; published revisions remain consultable.
        recipes.delete(id);
        recipeAvailability.delete(id);
      });
    },
    listInventoryItems(query, signal) {
      const requestedQuery = query ?? {};
      return runDemoOperation(() => {
        signal?.throwIfAborted();
        return pageOf([...inventory.values()].filter(item => matches(item.name, requestedQuery.q)), requestedQuery.page ?? 1, requestedQuery.pageSize ?? 100);
      });
    },
  };
}
