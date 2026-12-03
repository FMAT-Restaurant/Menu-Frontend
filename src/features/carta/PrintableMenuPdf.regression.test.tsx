import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { PermissionProvider } from "../../shared/permissions";
import { permissionToken } from "../../shared/permissions.test-helper";
import { PrintableMenuPage } from "./PrintableMenuPage";

test("a print-only session previews and downloads the published PDF without reading the catalog", async () => {
  const originalCreate = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
  const originalRevoke = Object.getOwnPropertyDescriptor(URL, "revokeObjectURL");
  const create = jest.fn().mockReturnValue("blob:menu-test");
  const revoke = jest.fn();
  Object.defineProperty(URL, "createObjectURL", { configurable: true, value: create });
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: revoke });
  const pdf = new Blob(["%PDF-1.4"], { type: "application/pdf" });
  const repository = {
    getPrintableMenu: jest.fn().mockResolvedValue({ pdf, filename: "carta.pdf" }),
    getMenuCatalog: jest.fn(),
    listMenuCatalogCategories: jest.fn(),
  };
  try {
    const view = render(<PermissionProvider token={permissionToken(["menu:catalog:print"])}>
      <MemoryRouter><PrintableMenuPage repository={repository} /></MemoryRouter>
    </PermissionProvider>);
    expect(await screen.findByTitle("Vista previa de la carta del menú en PDF")).toHaveAttribute("src", "blob:menu-test");
    expect(screen.getByRole("link", { name: "Descargar PDF" })).toHaveAttribute("download", "carta.pdf");
    expect(repository.getMenuCatalog).not.toHaveBeenCalled();
    expect(repository.listMenuCatalogCategories).not.toHaveBeenCalled();
    view.unmount();
    expect(revoke).toHaveBeenCalledWith("blob:menu-test");
  } finally {
    if (originalCreate) Object.defineProperty(URL, "createObjectURL", originalCreate);
    else Reflect.deleteProperty(URL, "createObjectURL");
    if (originalRevoke) Object.defineProperty(URL, "revokeObjectURL", originalRevoke);
    else Reflect.deleteProperty(URL, "revokeObjectURL");
  }
});

test("retries a failed PDF request and revokes the previous preview when the menu is refreshed", async () => {
  const originalCreate = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
  const originalRevoke = Object.getOwnPropertyDescriptor(URL, "revokeObjectURL");
  const create = jest.fn().mockReturnValueOnce("blob:first-menu").mockReturnValueOnce("blob:updated-menu");
  const revoke = jest.fn();
  Object.defineProperty(URL, "createObjectURL", { configurable: true, value: create });
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: revoke });
  const pdf = new Blob(["%PDF-1.4"], { type: "application/pdf" });
  const repository = {
    getPrintableMenu: jest.fn().mockRejectedValueOnce(new Error("Network unavailable"))
      .mockResolvedValueOnce({ pdf, filename: "carta.pdf" })
      .mockResolvedValueOnce({ pdf, filename: "carta-actualizada.pdf" }),
    getMenuCatalog: jest.fn(),
    listMenuCatalogCategories: jest.fn(),
  };
  const view = render(<PermissionProvider token={permissionToken(["menu:catalog:print"])}>
    <MemoryRouter initialEntries={[{ pathname: "/carta", state: { returnTo: "/?q=bebidas" } }]}>
      <PrintableMenuPage repository={repository} />
    </MemoryRouter>
  </PermissionProvider>);
  try {
    expect(await screen.findByRole("alert")).toHaveTextContent("No se pudo generar la carta");
    expect(screen.queryByRole("link", { name: "Descargar PDF" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Volver al catálogo" })).toHaveAttribute("href", "/?q=bebidas");
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(await screen.findByRole("link", { name: "Descargar PDF" })).toHaveAttribute("href", "blob:first-menu");
    const refresh = screen.getByRole("button", { name: "Actualizar carta" });
    await waitFor(() => expect(refresh).toBeEnabled());
    fireEvent.click(refresh);
    await waitFor(() => expect(screen.getByRole("link", { name: "Descargar PDF" })).toHaveAttribute("download", "carta-actualizada.pdf"));
    expect(revoke).toHaveBeenCalledWith("blob:first-menu");
    expect(screen.getByTitle("Vista previa de la carta del menú en PDF")).toHaveAttribute("src", "blob:updated-menu");
  } finally {
    view.unmount();
    if (originalCreate) Object.defineProperty(URL, "createObjectURL", originalCreate);
    else Reflect.deleteProperty(URL, "createObjectURL");
    if (originalRevoke) Object.defineProperty(URL, "revokeObjectURL", originalRevoke);
    else Reflect.deleteProperty(URL, "revokeObjectURL");
  }
});
