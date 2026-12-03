export type EntryStatus = "ACTIVE" | "INACTIVE" | "ARCHIVED";

export type VersionedResource<T> = Readonly<{
  data: T;
  etag?: string;
}>;

export interface MenuCategoryReference {
  id: string;
  name: string;
}

export interface CatalogImage {
  id: string;
  url: string;
  thumbnailUrl: string;
}

export interface MenuEntry {
  id: string;
  brandName: string;
  description: string;
  status: EntryStatus;
  image: CatalogImage | null;
  categories: MenuCategoryReference[];
  offerCount: number;
  isAvailable?: boolean;
}

export interface MenuCategory {
  id: string;
  name: string;
  description?: string;
  entryCount?: number;
}

export interface MenuImage {
  id?: string;
  url?: string;
  thumbnailUrl?: string;
}

export interface MenuEntryDetail {
  id: string;
  brandName: string;
  description: string;
  status: EntryStatus;
  categoryIds: string[];
  imageRef?: string;
  image?: MenuImage | null;
  isAvailable?: boolean;
  etag?: string;
}

export type OfferStatus = "ACTIVE" | "INACTIVE";

export interface MenuOffer {
  id: string;
  entryId: string;
  entryName: string;
  presentationTag?: string | null;
  basePrice: number;
  status: OfferStatus;
  image: MenuImage | null;
  slotCount: number;
  isAvailable?: boolean;
}

export type OfferCourse = "entrada" | "plato fuerte" | "postre" | "bebida";

export interface RecipeSlotOptionInput {
  sourceType: "RECIPE";
  recipeId: string;
  displayName: string;
  status?: OfferStatus;
  inventoryItemId?: never;
  quantity?: never;
  unit?: never;
}

export interface InventoryItemSlotOptionInput {
  sourceType: "INVENTORY_ITEM";
  inventoryItemId: string;
  quantity: number;
  unit?: string;
  displayName: string;
  status?: OfferStatus;
  recipeId?: never;
}

export type SlotOptionInput = RecipeSlotOptionInput | InventoryItemSlotOptionInput;

export interface RecipeSlotOptionDetail {
  optionId: string;
  displayName: string;
  status?: OfferStatus;
  isAvailable?: boolean;
  sourceType: "RECIPE";
  recipeId: string;
}

export interface InventorySlotOptionDetail {
  optionId: string;
  displayName: string;
  status?: OfferStatus;
  isAvailable?: boolean;
  sourceType: "INVENTORY_ITEM";
  inventoryItemId: string;
  quantity: number;
  unit?: string;
}

export type SlotOptionDetail = RecipeSlotOptionDetail | InventorySlotOptionDetail;

export interface CompositionSlotInput {
  name: string;
  quantity: number;
  course?: OfferCourse | null;
  options: SlotOptionInput[];
}

export interface CompositionSlotDetail {
  slotId: string;
  name: string;
  status?: OfferStatus;
  isAvailable?: boolean;
  quantity: number;
  course?: OfferCourse | null;
  options: SlotOptionDetail[];
}

export interface CompositionDetail {
  slots: CompositionSlotDetail[];
}

export interface MenuOfferDetail {
  etag?: string;
  id: string;
  entryId: string;
  presentationTag: string;
  basePrice: number;
  status: OfferStatus;
  isAvailable?: boolean;
  image: MenuImage | null;
  composition: CompositionDetail;
}

export interface OfferCreateDraft {
  presentationTag: string;
  basePrice: number;
  composition: {
    slots: CompositionSlotInput[];
  };
}

type RecipeOptionSource = {
  sourceType: "RECIPE";
  inventoryItemId?: never;
  quantity?: never;
  unit?: never;
};

type InventoryOptionSource = {
  sourceType: "INVENTORY_ITEM";
  recipeId?: never;
};

export type NewRecipeSlotOptionUpdate = RecipeOptionSource & {
  optionId?: never;
  displayName: string;
  status: OfferStatus;
  recipeId: string;
};

export type ExistingRecipeSlotOptionUpdate = RecipeOptionSource & {
  optionId: string;
  displayName?: string;
  status?: OfferStatus;
  recipeId?: string;
};

export type NewInventoryItemSlotOptionUpdate = InventoryOptionSource & {
  optionId?: never;
  displayName: string;
  status: OfferStatus;
  inventoryItemId: string;
  quantity: number;
  unit?: string;
};

export type ExistingInventoryItemSlotOptionUpdate = InventoryOptionSource & {
  optionId: string;
  displayName?: string;
  status?: OfferStatus;
  inventoryItemId?: string;
  quantity?: number;
  unit?: string;
};

export type RecipeSlotOptionUpdate = NewRecipeSlotOptionUpdate | ExistingRecipeSlotOptionUpdate;
export type InventoryItemSlotOptionUpdate = NewInventoryItemSlotOptionUpdate | ExistingInventoryItemSlotOptionUpdate;
export type SlotOptionUpdate = RecipeSlotOptionUpdate | InventoryItemSlotOptionUpdate;

export interface OfferUpdateDraft {
  presentationTag?: string;
  basePrice?: number;
  status?: OfferStatus;
  composition?: {
    slots: Array<{
      slotId?: string;
      name?: string;
      quantity?: number;
      course?: OfferCourse | null;
      options?: SlotOptionUpdate[];
    }>;
  };
}

export interface OfferStatusDraft {
  presentationTag?: string;
  status: OfferStatus;
}

export interface EntryCreateDraft {
  brandName: string;
  description: string;
  categoryIds: string[];
}

export interface EntryUpdateDraft extends Partial<EntryCreateDraft> {
  status?: EntryStatus;
  imageId?: string;
}

export interface EntryCreateRequest extends EntryCreateDraft {
  imageId: string;
}

export interface CategoryDraft {
  name: string;
  description: string;
}

export interface Page<T> {
  data: T[];
  meta: { page: number; pageSize: number; total: number; totalPages: number };
}

export interface CatalogViewOption {
  optionId: string;
  displayName: string;
  isAvailable: boolean;
}

export interface CatalogViewSlot {
  slotId: string;
  name: string;
  quantity: number;
  course?: OfferCourse;
  isAvailable: boolean;
  options: CatalogViewOption[];
}

export interface CatalogViewOffer {
  id: string;
  presentationTag: string;
  basePrice: number;
  image: CatalogImage | null;
  isAvailable: boolean;
  composition: { slots: CatalogViewSlot[] };
}

export interface CatalogViewEntry {
  id: string;
  brandName: string;
  description: string;
  image: CatalogImage | null;
  categoryIds: string[];
  isAvailable: boolean;
  offers: CatalogViewOffer[];
}

export interface CatalogViewCategory extends MenuCategory {
  entryCount: number;
}

export interface CatalogViewCategories {
  data: CatalogViewCategory[];
  uncategorized: { entryCount: number };
}

export interface CatalogQuery {
  q?: string;
  categoryId?: string;
  page: number;
  pageSize: number;
}

export interface EntryQuery {
  q?: string;
  categoryId?: string;
  status?: EntryStatus;
  page: number;
  pageSize: number;
}

export interface InventoryItem {
  id: string;
  name: string;
  unit: string;
}

export interface RecipeSupply {
  inventoryItemId: string;
  quantity: number;
  inventoryItem?: InventoryItem;
}

export interface RecipeSummary {
  id: string;
  revision?: number;
  name: string;
  description: string;
  supplies: RecipeSupply[];
}

export interface RecipeDetail extends RecipeSummary {
  etag?: string;
  instructions: string;
}

export interface RecipeRevision {
  recipeId: string;
  revision: number;
  name: string;
  description: string;
  instructions: string;
  supplies: RecipeSupply[];
}

export interface RecipeRevisionQuery {
  page?: number;
  pageSize?: number;
}

export interface RecipeSupplyInput {
  inventoryItemId: string;
  quantity: number;
}

export interface RecipeDraft {
  name: string;
  description: string;
  instructions: string;
  supplies: RecipeSupplyInput[];
}

export interface RecipeQuery {
  q?: string;
  page: number;
  pageSize: number;
}

export interface InventoryQuery {
  q?: string;
  page?: number;
  pageSize?: number;
}

export interface MenuRepository {
  getPrintableMenu?(signal?: AbortSignal): Promise<{ pdf: Blob; filename: string }>;
  getMenuCatalog(query: CatalogQuery, signal?: AbortSignal): Promise<Page<CatalogViewEntry>>;
  listMenuCatalogCategories(signal?: AbortSignal): Promise<CatalogViewCategories>;
  listEntries(query: EntryQuery, signal?: AbortSignal): Promise<Page<MenuEntry>>;
  listCategories(signal?: AbortSignal): Promise<MenuCategory[]>;
  getCategory(id: string, signal?: AbortSignal): Promise<VersionedResource<MenuCategory>>;
  createCategory(draft: CategoryDraft, idempotencyKey: string): Promise<MenuCategory>;
  updateCategory(id: string, draft: CategoryDraft, etag: string): Promise<MenuCategory>;
  deleteCategory(id: string, etag: string): Promise<void>;
  setEntryStatus(id: string, status: EntryStatus): Promise<void>;
  deleteArchivedEntry(id: string): Promise<void>;
  getEntry(id: string, signal?: AbortSignal): Promise<MenuEntryDetail>;
  uploadImage(image: File, idempotencyKey: string): Promise<string>;
  uploadEntryImage(image: File, idempotencyKey: string): Promise<string>;
  getMenuImage?(id: string): Promise<VersionedResource<CatalogImage>>;
  replaceMenuImage?(id: string, file: File, etag: string): Promise<CatalogImage>;
  createEntry(draft: EntryCreateRequest, idempotencyKey: string): Promise<MenuEntryDetail>;
  updateEntry(id: string, draft: EntryUpdateDraft, etag: string): Promise<MenuEntryDetail>;
  listOffers(entryId: string | undefined, page: number, pageSize: number, signal?: AbortSignal, excludeOfferId?: string, excludeArchivedEntries?: boolean): Promise<Page<MenuOffer>>;
  getOffer(id: string, signal?: AbortSignal): Promise<VersionedResource<MenuOfferDetail>>;
  createOffer(entryId: string, draft: OfferCreateDraft, imageId: string, idempotencyKey: string): Promise<MenuOfferDetail>;
  updateOffer(id: string, draft: OfferUpdateDraft, etag: string, idempotencyKey: string, imageId?: string): Promise<MenuOfferDetail>;
  setOfferStatus(id: string, draft: OfferStatusDraft, etag: string, idempotencyKey: string): Promise<MenuOfferDetail>;
  deleteInactiveOffer(id: string): Promise<void>;
  listRecipes(query: RecipeQuery, signal?: AbortSignal): Promise<Page<RecipeSummary>>;
  getRecipe(id: string, signal?: AbortSignal): Promise<VersionedResource<RecipeDetail>>;
  listRecipeRevisions(recipeId: string, query?: RecipeRevisionQuery, signal?: AbortSignal): Promise<Page<RecipeRevision>>;
  getRecipeRevision(recipeId: string, revision: number, signal?: AbortSignal): Promise<RecipeRevision>;
  createRecipe(draft: RecipeDraft, idempotencyKey: string): Promise<RecipeDetail>;
  updateRecipe(id: string, draft: RecipeDraft, etag: string): Promise<RecipeDetail>;
  deleteRecipe(id: string): Promise<void>;
  listInventoryItems(query?: InventoryQuery, signal?: AbortSignal): Promise<Page<InventoryItem>>;
}
