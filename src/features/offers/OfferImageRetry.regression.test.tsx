import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Route, Routes } from "react-router-dom";
import type { MenuOfferDetail } from "../../application/catalog";
import { GuardedMemoryRouter } from "../../shared/GuardedMemoryRouter.test-helper";
import { createControllableIndexedDbHarness, createIndexedDbPendingOperationStorage } from "../../shared/pendingOperationStorage";
import { PermissionProvider } from "../../shared/permissions";
import { permissionToken } from "../../shared/permissions.test-helper";
import { OfferFormPage } from "./OfferFormPage";

jest.mock("./offerImage", () => ({ validateOfferImage: jest.fn().mockResolvedValue(undefined) }));

const image = { id: "image-1", url: "/original.png", thumbnailUrl: "/original.png" };
const offer: MenuOfferDetail = {
  id: "offer-1", entryId: "entry-1", presentationTag: "Individual", basePrice: 150, status: "ACTIVE", image,
  composition: { slots: [{ slotId: "slot-1", name: "Plato", quantity: 1, options: [
    { optionId: "option-1", sourceType: "RECIPE", recipeId: "recipe-1", displayName: "Hamburguesa", status: "ACTIVE" },
  ] }] },
};

test.each([false, true])("replaces the image with one submit and leaves the form usable (also edits the offer: %s)", async editDetails => {
  const updatedImage = { ...image, url: "/replacement.png" };
  const concurrentImage = { ...image, url: "/concurrent.png" };
  const repository = {
    getEntry: jest.fn().mockResolvedValue({ id: "entry-1", brandName: "Hamburguesa", status: "ACTIVE" }),
    getOffer: jest.fn().mockResolvedValue({ data: offer, etag: '"offer-1"' }),
    getMenuImage: jest.fn().mockResolvedValueOnce({ data: image, etag: '"image-1"' })
      .mockResolvedValue({ data: concurrentImage, etag: '"image-2"' }),
    replaceMenuImage: jest.fn().mockRejectedValueOnce({ response: { status: 412 } }).mockResolvedValue(updatedImage),
    updateOffer: jest.fn().mockResolvedValue({ ...offer, presentationTag: "Grande", etag: '"offer-2"' }),
    uploadEntryImage: jest.fn(), uploadImage: jest.fn(), createOffer: jest.fn(), listRecipes: jest.fn(),
    getRecipe: jest.fn(), createRecipe: jest.fn(), updateRecipe: jest.fn(), deleteRecipe: jest.fn(), listInventoryItems: jest.fn(),
  };
  const storage = createIndexedDbPendingOperationStorage({ idbFactory: createControllableIndexedDbHarness().factory });
  const objectUrlDescriptors = ["createObjectURL", "revokeObjectURL"].map(name => [name, Object.getOwnPropertyDescriptor(URL, name)] as const);
  Object.defineProperty(URL, "createObjectURL", { configurable: true, value: jest.fn().mockReturnValue("blob:offer") });
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: jest.fn() });
  const permissions = ["menu:entries:read", "menu:offers:read", "menu:images:write"];
  if (editDetails) permissions.push("menu:offers:write");
  const view = render(<PermissionProvider token={permissionToken(permissions)}>
    <GuardedMemoryRouter initialEntries={["/entries/entry-1/offers/offer-1/edit"]}>
      <Routes><Route path="/entries/:entryId/offers/:offerId/edit" element={<OfferFormPage repository={repository} storage={storage} />} /></Routes>
    </GuardedMemoryRouter>
  </PermissionProvider>);
  try {
    const name = await screen.findByRole("textbox", { name: "Etiqueta de presentación" });
    if (editDetails) fireEvent.change(name, { target: { value: "Grande" } });
    else expect(name).toBeDisabled();
    const file = new File(["replacement"], "oferta.png", { type: "image/png" });
    await waitFor(() => expect(view.container.querySelector("#offer-image-input")).toBeEnabled());
    fireEvent.change(view.container.querySelector("#offer-image-input")!, { target: { files: [file] } });
    const submit = await screen.findByRole("button", { name: "Reemplazar imagen" });
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.click(submit);
    await screen.findByText(/La imagen cambió en el servidor/);
    if (editDetails) expect(screen.getByText("Los datos de la oferta se guardaron. El reemplazo de imagen sigue pendiente.")).toBeVisible();
    const retry = screen.getByRole("button", { name: "Reemplazar imagen" });
    fireEvent.click(retry);
    await screen.findByText("La imagen de la oferta se reemplazó.");
    expect(screen.queryByRole("button", { name: "Guardando…" })).not.toBeInTheDocument();
    expect(repository.updateOffer).toHaveBeenCalledTimes(editDetails ? 1 : 0);
    expect(repository.replaceMenuImage).toHaveBeenLastCalledWith(image.id, file, '"image-2"');
  } finally {
    view.unmount();
    for (const [name, descriptor] of objectUrlDescriptors) {
      if (descriptor) Object.defineProperty(URL, name, descriptor);
      else Reflect.deleteProperty(URL, name);
    }
  }
});
