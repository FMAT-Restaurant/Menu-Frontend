import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Route, Routes } from "react-router-dom";
import type { MenuEntryDetail } from "../../application/catalog";
import { GuardedMemoryRouter } from "../../shared/GuardedMemoryRouter.test-helper";
import { PermissionProvider } from "../../shared/permissions";
import { permissionToken } from "../../shared/permissions.test-helper";
import { createControllableIndexedDbHarness, createIndexedDbPendingOperationStorage } from "../../shared/pendingOperationStorage";
import { EntryFormPage } from "./EntryFormPage";

jest.mock("./entryImage", () => ({ validateEntryImage: jest.fn().mockResolvedValue(undefined) }));

const image = { id: "image-1", url: "/existing.png", thumbnailUrl: "/existing-thumb.png" };
const entry: MenuEntryDetail = {
  id: "entry-1", brandName: "Hamburguesa", description: "De res", status: "INACTIVE", categoryIds: [], etag: '"entry-1"', image,
};

test("desarchiva con un PATCH de estado aunque la sesión no pueda editar ni consultar categorías", async () => {
  const repository = {
    listCategories: jest.fn(),
    getEntry: jest.fn().mockResolvedValue({ ...entry, status: "ARCHIVED" }),
    uploadEntryImage: jest.fn(),
    createEntry: jest.fn(),
    updateEntry: jest.fn().mockResolvedValue(entry),
  };
  const storage = createIndexedDbPendingOperationStorage({ idbFactory: createControllableIndexedDbHarness().factory });
  render(<PermissionProvider token={permissionToken(["menu:entries:read", "menu:entries:status"])}>
    <GuardedMemoryRouter initialEntries={["/entries/entry-1/edit"]}>
      <Routes><Route path="/entries/:entryId/edit" element={<EntryFormPage repository={repository} onSaved={jest.fn()} storage={storage} />} /></Routes>
    </GuardedMemoryRouter>
  </PermissionProvider>);
  const status = await screen.findByRole("combobox", { name: "Estado administrativo" });
  await waitFor(() => expect(status).toBeEnabled());
  fireEvent.change(status, { target: { value: "INACTIVE" } });
  const save = screen.getByRole("button", { name: "Guardar cambios" });
  await waitFor(() => expect(save).toBeEnabled());
  fireEvent.click(save);
  await waitFor(() => expect(repository.updateEntry).toHaveBeenCalledWith("entry-1", { status: "INACTIVE" }, '"entry-1"'));
  expect(repository.listCategories).not.toHaveBeenCalled();
});

test("keeps the pending image after reloading and lets a user with image permission retry only that part", async () => {
  const currentImage = { ...image, url: "/concurrent.png" };
  const updatedImage = { ...image, url: "/replacement.png" };
  const updatedEntry = { ...entry, brandName: "Hamburguesa especial", etag: '"entry-2"' };
  const updateEntry = jest.fn().mockResolvedValue(updatedEntry);
  const replaceMenuImage = jest.fn()
    .mockRejectedValueOnce({ response: { status: 412 } })
    .mockResolvedValueOnce(updatedImage);
  const repository = {
    listCategories: jest.fn().mockResolvedValue([]),
    getEntry: jest.fn().mockResolvedValueOnce(entry).mockResolvedValue({
      ...updatedEntry, description: "Descripción actualizada por otra persona", etag: '"entry-3"', image: currentImage,
    }),
    getMenuImage: jest.fn()
      .mockResolvedValueOnce({ data: image, etag: '"image-1"' })
      .mockResolvedValue({ data: currentImage, etag: '"image-2"' }),
    replaceMenuImage, updateEntry,
    uploadEntryImage: jest.fn(),
    createEntry: jest.fn(),
  };
  const descriptors = ["createObjectURL", "revokeObjectURL"].map(name => [name, Object.getOwnPropertyDescriptor(URL, name)] as const);
  Object.defineProperty(URL, "createObjectURL", { configurable: true, value: jest.fn().mockReturnValue("blob:entry") });
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: jest.fn() });
  const onSaved = jest.fn().mockResolvedValue(undefined);
  const storage = createIndexedDbPendingOperationStorage({ idbFactory: createControllableIndexedDbHarness().factory });
  const mount = (permissions: string[]) => render(<PermissionProvider token={permissionToken(permissions)}>
    <GuardedMemoryRouter initialEntries={["/entries/entry-1/edit"]}>
      <Routes><Route path="/entries/:entryId/edit" element={<EntryFormPage repository={repository} onSaved={onSaved} storage={storage} />} /></Routes>
    </GuardedMemoryRouter>
  </PermissionProvider>);
  let view = mount(["menu:entries:read", "menu:entries:write", "menu:images:write"]);
  try {
    const name = await screen.findByRole("textbox", { name: /Nombre comercial/ });
    await waitFor(() => expect(name).toBeEnabled());
    fireEvent.change(name, { target: { value: "Hamburguesa especial" } });
    const file = new File(["replacement"], "hamburguesa.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText("Archivo de imagen"), { target: { files: [file] } });
    const submit = await screen.findByRole("button", { name: "Reemplazar imagen" });
    expect(screen.queryByRole("button", { name: "Guardar cambios" })).not.toBeInTheDocument();
    fireEvent.click(submit);
    await screen.findByText("Los datos se guardaron. El reemplazo de imagen sigue pendiente.");
    expect(updateEntry).toHaveBeenCalledWith(entry.id, { brandName: "Hamburguesa especial" }, '"entry-1"');
    view.unmount();
    view = mount(["menu:entries:read", "menu:images:write"]);
    const retry = await screen.findByRole("button", { name: "Reemplazar imagen" });
    await waitFor(() => expect(retry).toBeEnabled());
    expect(screen.getByRole("textbox", { name: /Nombre comercial/ })).toBeDisabled();
    expect(screen.getByRole("textbox", { name: /Descripción/ })).toHaveValue("Descripción actualizada por otra persona");
    fireEvent.click(retry);
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(updateEntry).toHaveBeenCalledTimes(1);
    expect(replaceMenuImage).toHaveBeenLastCalledWith(image.id, file, '"image-2"');
    expect(repository.uploadEntryImage).not.toHaveBeenCalled();
  } finally {
    view.unmount();
    for (const [name, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(URL, name, descriptor);
      else Reflect.deleteProperty(URL, name);
    }
  }
});

test.each([false, true])("refreshes the entry after replacing its image before archiving (concurrent edit: %s)", async (concurrentEdit) => {
  const updatedImage = { ...image, url: "/replacement.png" };
  const refreshed = {
    ...entry,
    description: concurrentEdit ? "Cambio de otra persona" : entry.description,
    image: updatedImage,
    etag: '"entry-2"',
  };
  const repository = {
    listCategories: jest.fn(),
    getEntry: jest.fn().mockResolvedValueOnce(entry).mockResolvedValue(refreshed),
    getMenuImage: jest.fn().mockResolvedValue({ data: image, etag: '"image-1"' }),
    replaceMenuImage: jest.fn().mockResolvedValue(updatedImage),
    updateEntry: jest.fn().mockResolvedValue({ ...refreshed, etag: '"entry-3"', status: "ARCHIVED" }),
    uploadEntryImage: jest.fn(),
    createEntry: jest.fn(),
  };
  const descriptors = ["createObjectURL", "revokeObjectURL"].map(name => [name, Object.getOwnPropertyDescriptor(URL, name)] as const);
  Object.defineProperty(URL, "createObjectURL", { configurable: true, value: jest.fn().mockReturnValue("blob:entry") });
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: jest.fn() });
  const storage = createIndexedDbPendingOperationStorage({ idbFactory: createControllableIndexedDbHarness().factory });
  const onSaved = jest.fn().mockResolvedValue(undefined);
  const view = render(<PermissionProvider token={permissionToken(["menu:entries:read", "menu:entries:status", "menu:images:write"])}>
    <GuardedMemoryRouter initialEntries={["/entries/entry-1/edit"]}>
      <Routes><Route path="/entries/:entryId/edit" element={<EntryFormPage repository={repository} onSaved={onSaved} storage={storage} />} /></Routes>
    </GuardedMemoryRouter>
  </PermissionProvider>);
  try {
    const status = await screen.findByRole("combobox", { name: "Estado administrativo" });
    await waitFor(() => expect(status).toBeEnabled());
    fireEvent.change(status, { target: { value: "ARCHIVED" } });
    const file = new File(["replacement"], "hamburguesa.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText("Archivo de imagen"), { target: { files: [file] } });
    const submit = await screen.findByRole("button", { name: "Reemplazar imagen" });
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.click(submit);
    if (concurrentEdit) {
      expect(await screen.findByRole("button", { name: "Revisar entrada actual" })).toBeVisible();
      expect(screen.getByText("La imagen se reemplazó. Los cambios de la entrada siguen pendientes.")).toBeVisible();
      expect(repository.updateEntry).not.toHaveBeenCalled();
      expect(onSaved).not.toHaveBeenCalled();
    } else {
      await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
      expect(repository.updateEntry).toHaveBeenCalledWith(entry.id, { status: "ARCHIVED" }, '"entry-2"');
      expect(repository.getEntry.mock.invocationCallOrder[1]).toBeLessThan(repository.updateEntry.mock.invocationCallOrder[0]);
    }
    expect(repository.replaceMenuImage).toHaveBeenCalledWith(image.id, file, '"image-1"');
    expect(repository.replaceMenuImage.mock.invocationCallOrder[0]).toBeLessThan(repository.getEntry.mock.invocationCallOrder[1]);
  } finally {
    view.unmount();
    for (const [name, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(URL, name, descriptor);
      else Reflect.deleteProperty(URL, name);
    }
  }
});
