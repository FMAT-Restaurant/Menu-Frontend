import type { CatalogImage, MenuImage, MenuRepository } from "./catalog";

export class CatalogImageChangedError extends Error {
  constructor(readonly image: CatalogImage) {
    super("La imagen cambió en el servidor. Revisa la imagen vigente antes de volver a reemplazarla.");
  }
}

export async function replaceCatalogImage(
  repository: Pick<MenuRepository, "getMenuImage" | "replaceMenuImage">,
  original: MenuImage | null | undefined,
  file: File,
  isCurrent: () => boolean,
): Promise<CatalogImage> {
  if (!original?.id) throw new Error("La imagen vigente no tiene identificador.");
  if (!repository.getMenuImage || !repository.replaceMenuImage) {
    throw new Error("El reemplazo de imágenes no está disponible.");
  }
  if (!isCurrent()) throw new DOMException("La edición ya se cerró.", "AbortError");
  const current = await repository.getMenuImage(original.id);
  if (!isCurrent()) throw new DOMException("La edición ya se cerró.", "AbortError");
  if (current.data.url !== original.url) throw new CatalogImageChangedError(current.data);
  try {
    return await repository.replaceMenuImage(original.id, file, current.etag ?? "");
  } catch (error) {
    if ((error as { response?: { status?: number } } | null)?.response?.status !== 412) throw error;
    const refreshed = await repository.getMenuImage(original.id);
    throw new CatalogImageChangedError(refreshed.data);
  }
}
