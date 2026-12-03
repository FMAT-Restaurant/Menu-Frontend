import { render, screen } from "@testing-library/react";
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
