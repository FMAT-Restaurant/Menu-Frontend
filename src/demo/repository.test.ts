import { createDemoRepository } from "./repository";

test("serves only active entries and offers through the public consultation catalog", async () => {
  const repository = createDemoRepository();

  const result = await repository.getMenuCatalog({ page: 1, pageSize: 24 });
  const categories = await repository.listMenuCatalogCategories();

  expect(result.data.map(entry => entry.id)).toEqual(["demo-entry-burger", "demo-entry-lemonade"]);
  expect(result.data.flatMap(entry => entry.offers.map(offer => offer.id))).not.toContain("demo-offer-combo");
  expect(result.data[0].offers[0].composition.slots[0].options[0]).toMatchObject({ isAvailable: true });
  expect(result.data[1]).toMatchObject({ isAvailable: false, offers: [{ isAvailable: false, composition: { slots: [{ isAvailable: false, options: [{ isAvailable: false }] }] } }] });
  expect(categories.data.map(category => category.name)).toEqual(["Bebidas", "Platos fuertes", "Postres"]);
  expect(categories.uncategorized.entryCount).toBe(0);
});

test("propagates derived availability across demo options, slots, offers and entries without changing status", async () => {
  const repository = createDemoRepository();

  const entriesBefore = (await repository.listEntries({ page: 1, pageSize: 10 })).data;
  expect(entriesBefore.find(item => item.id === "demo-entry-burger")?.isAvailable).toBe(true);
  expect(entriesBefore.find(item => item.id === "demo-entry-lemonade")?.isAvailable).toBe(false);
  expect((await repository.getEntry("demo-entry-burger")).isAvailable).toBe(true);

  const burgerOffer = await repository.getOffer("demo-offer-burger");
  expect(burgerOffer.data).toMatchObject({
    status: "ACTIVE",
    isAvailable: true,
    composition: {
      slots: [{ isAvailable: true, options: [{ status: "ACTIVE", isAvailable: true }] }],
    },
  });

  // Switch the active offer's recipe to the unavailable lemonade recipe: status stays ACTIVE, availability propagates to false
  const [slot] = burgerOffer.data.composition.slots;
  const updated = await repository.updateOffer(
    "demo-offer-burger",
    {
      presentationTag: burgerOffer.data.presentationTag,
      composition: {
        slots: [{
          slotId: slot.slotId,
          options: [{
            optionId: slot.options[0].optionId,
            sourceType: "RECIPE",
            recipeId: "demo-recipe-lemonade",
            status: "ACTIVE",
          }],
        }],
      },
    },
    burgerOffer.etag!,
    "make-burger-unavailable",
  );

  expect(updated.status).toBe("ACTIVE");
  expect(updated.isAvailable).toBe(false);
  expect(updated.composition.slots[0].isAvailable).toBe(false);
  expect(updated.composition.slots[0].options[0]).toMatchObject({ status: "ACTIVE", isAvailable: false });
  expect((await repository.getEntry("demo-entry-burger")).isAvailable).toBe(false);
  expect((await repository.listOffers("demo-entry-burger", 1, 10)).data.find(o => o.id === "demo-offer-burger")?.isAvailable).toBe(false);
});

test("sorts public offers by presentation name", async () => {
  const repository = createDemoRepository();
  const combo = await repository.getOffer("demo-offer-combo");
  await repository.setOfferStatus("demo-offer-combo", {
    presentationTag: combo.data.presentationTag,
    status: "ACTIVE",
  }, combo.etag!, "activate-combo");

  const burger = (await repository.getMenuCatalog({ page: 1, pageSize: 24 })).data.find(entry => entry.id === "demo-entry-burger");

  expect(burger?.offers.map(offer => offer.presentationTag)).toEqual(["Combo con bebida", "Individual"]);
});

test("filters and paginates the demo catalog with consistent counts and local images", async () => {
  const repository = createDemoRepository();
  const result = await repository.listEntries({ q: "clasica", status: "ACTIVE", page: 1, pageSize: 1 });
  expect(result.meta).toEqual({ page: 1, pageSize: 1, total: 1, totalPages: 1 });
  expect(result.data[0]).toMatchObject({ id: "demo-entry-burger", offerCount: 2,
    image: { url: expect.stringContaining("data:image/svg+xml,") } });
  const category = result.data[0].categories[0];
  expect((await repository.listCategories()).find(item => item.id === category.id)?.entryCount).toBe(2);
  expect((await repository.listEntries({ categoryId: "demo-category-drinks", page: 1, pageSize: 10 })).data.map(item => item.id))
    .toEqual(["demo-entry-lemonade"]);
  expect((await repository.listEntries({ page: 2, pageSize: 2 })).data).toHaveLength(2);
});

test("category creation replays concurrent requests without duplicates and rejects key reuse with different data", async () => {
  const repository = createDemoRepository();
  const draft = { name: "Desayunos", description: "Opciones de la mañana" };
  const [first, replay] = await Promise.all([
    repository.createCategory(draft, "create-category"), repository.createCategory(draft, "create-category"),
  ]);
  expect(replay).toEqual(first);
  expect((await repository.listCategories()).filter(item => item.name === draft.name)).toHaveLength(1);
  await expect(repository.createCategory({ ...draft, name: "Cenas" }, "create-category"))
    .rejects.toMatchObject({ response: { status: 409 } });
  const opening = await repository.getCategory(first.id);
  await repository.updateCategory(first.id, { ...draft, name: "Desayunos nuevos" }, opening.etag!);
  await expect(repository.updateCategory(first.id, draft, opening.etag!)).rejects.toMatchObject({ response: { status: 412 } });
  expect(await repository.createCategory(draft, "create-category")).toEqual(first);
});

test("an uploaded image can create an entry that remains editable and updates category counts", async () => {
  const repository = createDemoRepository();
  const file = new File(["demo image bytes"], "example.png", { type: "image/png" });
  const imageId = await repository.uploadEntryImage(file, "upload");
  expect(await repository.uploadImage(file, "upload")).toBe(imageId);
  const draft = { brandName: "Nueva bebida", description: "Bebida de prueba",
    categoryIds: ["demo-category-drinks"], imageId };
  const created = await repository.createEntry(draft, "create-entry");
  expect(created).toMatchObject({ status: "INACTIVE", image: { id: imageId, url: expect.stringContaining("data:image/png;base64,") } });
  expect(await repository.createEntry(draft, "create-entry")).toEqual(created);
  const updated = await repository.updateEntry(created.id, { ...draft, brandName: "Bebida editada", status: "ACTIVE" }, created.etag!);
  expect(updated.etag).not.toBe(created.etag);
  expect((await repository.getEntry(created.id)).brandName).toBe("Bebida editada");
  expect((await repository.getCategory("demo-category-drinks")).data.entryCount).toBe(2);
  await expect(repository.deleteArchivedEntry(created.id)).rejects.toMatchObject({ response: { status: 409 } });
  await repository.setEntryStatus(created.id, "ARCHIVED");
  await repository.deleteArchivedEntry(created.id);
  await expect(repository.getEntry(created.id)).rejects.toMatchObject({ response: { status: 404 } });
  expect((await repository.getCategory("demo-category-drinks")).data.entryCount).toBe(1);
});

test("recipe creation and editing preserve inventory details and prevent deletion while referenced", async () => {
  const repository = createDemoRepository();
  const draft = { name: "Agua con limón", description: "Bebida fría", instructions: "Mezclar y servir.",
    supplies: [{ inventoryItemId: "demo-inventory-water", quantity: 250 }] };
  const created = await repository.createRecipe(draft, "create-recipe");
  expect(created.supplies[0].inventoryItem).toEqual({ id: "demo-inventory-water", name: "Agua mineral", unit: "ml" });
  const opening = await repository.getRecipe(created.id);
  await repository.updateRecipe(created.id, { ...draft, instructions: "Servir con hielo." }, opening.etag!);
  await expect(repository.updateRecipe(created.id, draft, opening.etag!)).rejects.toMatchObject({ response: { status: 412 } });
  expect((await repository.listRecipes({ q: "agua con", page: 1, pageSize: 10 })).data[0].id).toBe(created.id);
  expect((await repository.getRecipe(created.id)).data.instructions).toBe("Servir con hielo.");
  await repository.deleteRecipe(created.id);
  await expect(repository.getRecipe(created.id)).rejects.toMatchObject({ response: { status: 404 } });
  await expect(repository.deleteRecipe("demo-recipe-burger")).rejects.toMatchObject({ response: { status: 409 } });
});

test("offer editing preserves identities and omitted source fields and replays the confirmed write", async () => {
  const repository = createDemoRepository();
  const opening = await repository.getOffer("demo-offer-combo");
  const [main, drink] = opening.data.composition.slots;
  const draft = { presentationTag: "Combo editado", basePrice: 195, composition: { slots: [
    { slotId: main.slotId, options: [{ optionId: main.options[0].optionId, sourceType: "RECIPE" as const, displayName: "Hamburguesa especial" }] },
    { slotId: drink.slotId, options: [{ optionId: drink.options[0].optionId, sourceType: "INVENTORY_ITEM" as const, quantity: 500 }] },
  ] } };
  const result = await repository.updateOffer(opening.data.id, draft, opening.etag!, "edit-offer");
  expect(result.composition.slots[0]).toMatchObject({ slotId: main.slotId, name: main.name, options: [
    { optionId: main.options[0].optionId, recipeId: "demo-recipe-burger", displayName: "Hamburguesa especial" },
  ] });
  expect(result.composition.slots[1].options[0]).toMatchObject({ inventoryItemId: "demo-inventory-water", quantity: 500, unit: "ml" });
  expect(await repository.updateOffer(opening.data.id, draft, opening.etag!, "edit-offer")).toEqual(result);
  await expect(repository.updateOffer(opening.data.id, draft, opening.etag!, "another-edit"))
    .rejects.toMatchObject({ response: { status: 412 } });
});

test("replacing a demo image refreshes the versions of its owners and preserves its ID", async () => {
  const repository = createDemoRepository();
  const entry = await repository.getEntry("demo-entry-burger");
  const offer = await repository.getOffer("demo-offer-combo");
  const id = offer.data.image!.id!;
  const opening = await repository.getMenuImage!(id);
  const file = new File(["new image"], "replacement.png", { type: "image/png" });

  await expect(repository.replaceMenuImage!(id, file, "")).rejects.toMatchObject({ response: { status: 428 } });
  const updated = await repository.replaceMenuImage!(id, file, opening.etag!);
  expect(updated).toMatchObject({ id, url: expect.stringContaining("data:image/png;base64,") });
  expect((await repository.getMenuImage!(id)).etag).not.toBe(opening.etag);
  expect(await repository.getEntry(entry.id)).toEqual(entry);
  const refreshedOffer = await repository.getOffer(offer.data.id);
  expect(refreshedOffer.data.image).toEqual(updated);
  expect(refreshedOffer.etag).not.toBe(offer.etag);
  await expect(repository.replaceMenuImage!(id, file, opening.etag!)).rejects.toMatchObject({ response: { status: 412 } });
  expect((await repository.getMenuImage!(id)).data).toEqual(updated);

  const originalEntryImage = await repository.getMenuImage!(entry.image!.id!);
  const entryImage = await repository.replaceMenuImage!(originalEntryImage.data.id, file, originalEntryImage.etag!);
  const refreshedEntry = await repository.getEntry(entry.id);
  expect(refreshedEntry.image).toEqual(entryImage);
  expect(refreshedEntry.etag).not.toBe(entry.etag);
  expect(await repository.getOffer(offer.data.id)).toEqual(refreshedOffer);
});

test("demo images belonging to an archived entry or its offers cannot be replaced", async () => {
  const repository = createDemoRepository();
  const entry = await repository.getEntry("demo-entry-burger");
  const file = new File(["new offer image"], "replacement.png", { type: "image/png" });
  const imageId = await repository.uploadImage!(file, "upload-archived-offer-image");
  const template = (await repository.getOffer("demo-offer-combo")).data;
  await repository.createOffer(entry.id, {
    presentationTag: "Presentación con foto propia", basePrice: template.basePrice,
    composition: { slots: [{ name: "Principal", quantity: 1, options: [
      { sourceType: "RECIPE", displayName: "Hamburguesa", recipeId: "demo-recipe-burger" },
    ] }] },
  }, imageId, "create-archived-offer");
  await repository.setEntryStatus(entry.id, "ARCHIVED");

  for (const id of [entry.image!.id!, imageId]) {
    const opening = await repository.getMenuImage!(id);
    await expect(repository.replaceMenuImage!(id, file, opening.etag!))
      .rejects.toMatchObject({ response: { status: 409, data: { error: { code: "IMAGE_OWNER_ARCHIVED" } } } });
    expect(await repository.getMenuImage!(id)).toEqual(opening);
  }
});

test("copy candidates exclude the destination and offers under archived entries before pagination", async () => {
  const repository = createDemoRepository();
  await repository.setEntryStatus("demo-entry-burger", "ARCHIVED");
  const destination = "demo-offer-lemonade";
  expect((await repository.listOffers(undefined, 1, 12, undefined, destination)).data.map(offer => offer.id))
    .toEqual(["demo-offer-burger", "demo-offer-combo"]);
  expect(await repository.listOffers(undefined, 1, 1, undefined, destination, true)).toMatchObject({
    data: [], meta: { total: 0, totalPages: 0 },
  });
  expect((await repository.listOffers(undefined, 1, 1, undefined, undefined, true)).data.map(offer => offer.id))
    .toEqual([destination]);
});

test("offer creation assigns stable composition IDs and supports activation, deactivation and deletion", async () => {
  const repository = createDemoRepository();
  const draft = { presentationTag: "Nueva presentación", basePrice: 100, composition: { slots: [
    { name: "Principal", quantity: 1, options: [{ sourceType: "RECIPE" as const, recipeId: "demo-recipe-burger", displayName: "Hamburguesa" }] },
  ] } };
  const created = await repository.createOffer("demo-entry-burger", draft, "demo-image-burger", "create-offer");
  expect(created.status).toBe("INACTIVE");
  expect(created.composition.slots[0]).toMatchObject({ slotId: expect.any(String), options: [{ optionId: expect.any(String) }] });
  expect((await repository.listOffers("demo-entry-burger", 1, 10)).meta.total).toBe(3);
  const active = await repository.setOfferStatus(created.id, { presentationTag: created.presentationTag, status: "ACTIVE" }, created.etag!, "activate");
  await expect(repository.deleteInactiveOffer(created.id)).rejects.toMatchObject({ response: { status: 409 } });
  await repository.setOfferStatus(created.id, { presentationTag: created.presentationTag, status: "INACTIVE" }, active.etag!, "deactivate");
  await repository.deleteInactiveOffer(created.id);
  expect((await repository.listEntries({ q: "Hamburguesa", page: 1, pageSize: 10 })).data[0].offerCount).toBe(2);
});

test("demo instances and returned records are isolated, and aborted reads are rejected", async () => {
  const repository = createDemoRepository();
  const entry = await repository.getEntry("demo-entry-burger");
  entry.categoryIds.length = 0;
  expect((await repository.getEntry(entry.id)).categoryIds).toEqual(["demo-category-main"]);
  await repository.setEntryStatus(entry.id, "INACTIVE");
  expect((await createDemoRepository().getEntry(entry.id)).status).toBe("ACTIVE");
  const controller = new AbortController();
  controller.abort();
  await expect(repository.listInventoryItems({}, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
});

test("category deletion removes it from the catalog and from its entries while those entries remain listed", async () => {
  const repository = createDemoRepository();
  const opening = await repository.getCategory("demo-category-main");
  expect(opening.data.entryCount).toBe(2);
  const entryIdsBefore = (await repository.listEntries({ page: 1, pageSize: 10 })).data.map(item => item.id);

  await expect(repository.deleteCategory("demo-category-main", opening.etag!)).resolves.toBeUndefined();

  expect((await repository.listCategories()).map(item => item.id)).toEqual(["demo-category-drinks", "demo-category-desserts"]);
  await expect(repository.getCategory("demo-category-main")).rejects.toMatchObject({ response: { status: 404 } });
  const entries = (await repository.listEntries({ page: 1, pageSize: 10 })).data;
  expect(entries.map(item => item.id)).toEqual(entryIdsBefore);
  expect(entries.find(item => item.id === "demo-entry-burger")?.categories).toEqual([]);
  expect(entries.find(item => item.id === "demo-entry-seasonal")?.categories).toEqual([]);
  expect((await repository.getEntry("demo-entry-burger")).categoryIds).toEqual([]);
  expect((await repository.getEntry("demo-entry-seasonal")).categoryIds).toEqual([]);
  expect((await repository.getEntry("demo-entry-lemonade")).categoryIds).toEqual(["demo-category-drinks"]);
  expect((await repository.listEntries({ categoryId: "demo-category-main", page: 1, pageSize: 10 })).data).toEqual([]);
});

test("category deletion rejects a stale ETag with 412 and keeps the category until the current version is used", async () => {
  const repository = createDemoRepository();
  const opening = await repository.getCategory("demo-category-drinks");
  await repository.updateCategory("demo-category-drinks", { name: "Bebidas frías", description: "Solo frías." }, opening.etag!);

  await expect(repository.deleteCategory("demo-category-drinks", opening.etag!)).rejects.toMatchObject({ response: { status: 412 } });

  const current = await repository.getCategory("demo-category-drinks");
  expect(current.data).toMatchObject({ name: "Bebidas frías", entryCount: 1 });
  expect((await repository.getEntry("demo-entry-lemonade")).categoryIds).toEqual(["demo-category-drinks"]);
  await repository.deleteCategory("demo-category-drinks", current.etag!);
  expect((await repository.listCategories()).map(item => item.id)).not.toContain("demo-category-drinks");
});

test("category deletion reports 404 for an unknown category and for one that was already deleted", async () => {
  const repository = createDemoRepository();
  await expect(repository.deleteCategory("demo-category-missing", '"any-version"')).rejects.toMatchObject({ response: { status: 404 } });

  const opening = await repository.getCategory("demo-category-desserts");
  await repository.deleteCategory("demo-category-desserts", opening.etag!);
  await expect(repository.deleteCategory("demo-category-desserts", opening.etag!)).rejects.toMatchObject({ response: { status: 404 } });
  expect((await repository.listCategories()).map(item => item.id)).toEqual(["demo-category-main", "demo-category-drinks"]);
});
