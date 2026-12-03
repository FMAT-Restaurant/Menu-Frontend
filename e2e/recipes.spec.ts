import { expect, test } from "@playwright/test";
import { addSupply } from "./recipeSupplies";

test.describe("Recipe Library and Selector Flow (T13)", () => {
  test("allows searching, paginating recipes, and managing recipes in administration mode", async ({ page }) => {
    const page1Recipes = Array.from({ length: 50 }, (_, i) => ({
      id: `recipe-${i + 1}`,
      name: `Receta Base ${i + 1}`,
      description: `Descripción de receta ${i + 1}`,
      ingredients: [{ inventoryItemId: "inv-1", quantity: 100, inventoryItem: { id: "inv-1", name: "Carne", unit: "g" } }],
    }));
    const page2Recipes = [
      {
        id: "recipe-51",
        name: "Receta 51 Especial",
        description: "Receta en la segunda página",
        ingredients: [{ inventoryItemId: "inv-2", quantity: 1, inventoryItem: { id: "inv-2", name: "Pan", unit: "pza" } }],
      },
    ];

    await page.route("**/api/v1/menu/recipes?*", (route) => {
      const url = new URL(route.request().url());
      const q = url.searchParams.get("q");
      const pageNum = parseInt(url.searchParams.get("page") ?? "1", 10);

      if (q === "Especial") {
        return route.fulfill({
          json: {
            data: page2Recipes,
            meta: { page: 1, pageSize: 50, total: 1, totalPages: 1 },
          },
        });
      }

      if (pageNum === 2) {
        return route.fulfill({
          json: {
            data: page2Recipes,
            meta: { page: 2, pageSize: 50, total: 51, totalPages: 2 },
          },
        });
      }

      return route.fulfill({
        json: {
          data: page1Recipes,
          meta: { page: 1, pageSize: 50, total: 51, totalPages: 2 },
        },
      });
    });

    await page.route("**/items*", (route) =>
      route.fulfill({
        json: {
          items: [
            { id: "inv-1", name: "Carne", unit: "g" },
            { id: "inv-2", name: "Pan", unit: "pza" },
          ],
          total: 2,
          page: 1,
          limit: 20,
          totalPages: 1,
        },
      }),
    );

    await page.goto("/recipes");
    await expect(page.getByRole("heading", { name: "Biblioteca de recetas", level: 1 })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Receta Base 1", exact: true, level: 3 })).toBeVisible();

    // Verify pagination controls reach recipe 51
    await expect(page.getByText("Página 1 de 2")).toBeVisible();
    await page.getByRole("button", { name: "Siguiente página" }).click();

    await expect(page).toHaveURL(/page=2/);
    await expect(page.getByRole("heading", { name: "Receta 51 Especial", level: 3 })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Receta Base 1", exact: true, level: 3 })).not.toBeVisible();

    // Search recipes
    const searchbox = page.getByRole("searchbox", { name: "Buscar recetas" });
    await searchbox.fill("Especial");
    await page.getByRole("button", { name: "Buscar ahora" }).click();

    await expect(page).toHaveURL(/q=Especial/);
    await expect(page.getByRole("heading", { name: "Receta 51 Especial", level: 3 })).toBeVisible();
  });

  test("creates recipe adding an inventory item found with the server search", async ({ page }) => {
    let createdPayload: unknown = null;
    const inventoryRequests: URL[] = [];
    // El inventario responde la lista completa en un arreglo plano y solo filtra por `q`.
    const inventory = [
      ...Array.from({ length: 50 }, (_, i) => ({ id: `inv-${i + 1}`, name: `Insumo ${i + 1} Estándar`, unit: "g" })),
      { id: "inv-101", name: "Insumo 101 Secreto", unit: "kg" },
    ];

    await page.route("**/api/v1/menu/recipes?*", (route) =>
      route.fulfill({
        json: {
          data: [],
          meta: { page: 1, pageSize: 50, total: 0, totalPages: 0 },
        },
      }),
    );

    await page.route("**/items*", (route) => {
      const url = new URL(route.request().url());
      inventoryRequests.push(url);
      const q = url.searchParams.get("q")?.toLowerCase();
      const matches = q ? inventory.filter(item => item.name.toLowerCase().includes(q)) : inventory;
      const limit = Number(url.searchParams.get("limit") ?? 10);
      const page = Number(url.searchParams.get("page") ?? 1);
      const items = matches.slice((page - 1) * limit, page * limit);
      return route.fulfill({ json: { items, total: matches.length, page, limit, totalPages: Math.ceil(matches.length / limit) } });
    });

    await page.route("**/api/v1/menu/recipes", (route) => {
      createdPayload = route.request().postDataJSON();
      return route.fulfill({
        status: 201,
        json: {
          data: {
            id: "recipe-new",
            name: "Nueva Receta E2E",
            description: "Descripción E2E",
            instructions: "Instrucciones E2E",
            ingredients: [{ inventoryItemId: "inv-101", quantity: 3 }],
          },
        },
      });
    });

    await page.goto("/recipes");
    await page.getByRole("button", { name: /Nueva receta|Crear receta/ }).first().click();

    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();

    await dialog.getByLabel("Nombre").fill("Nueva Receta E2E");
    await dialog.getByLabel("Descripción").fill("Descripción E2E");
    await dialog.getByLabel("Instrucciones").fill("Instrucciones E2E");

    // El buscador muestra sugerencias acotadas antes de consultar por nombre.
    const search = dialog.getByRole("combobox", { name: "Buscar insumo para agregar" });
    await search.focus();
    await expect(dialog.getByRole("option")).toHaveCount(10);

    // Escribir consulta al servidor con `q` y elegir el resultado lo agrega como insumo.
    await search.fill("Secreto");
    await expect(dialog.getByRole("option")).toHaveCount(1);
    await dialog.getByRole("option", { name: "Insumo 101 Secreto ·" }).click();
    const quantity = dialog.getByLabel("Cantidad de Insumo 101 Secreto", { exact: true });
    await expect(quantity).toBeFocused();
    await quantity.fill("3");

    await dialog.getByRole("button", { name: "Guardar receta" }).click();
    await expect(dialog).not.toBeVisible();

    expect(createdPayload).toEqual({
      name: "Nueva Receta E2E",
      description: "Descripción E2E",
      instructions: "Instrucciones E2E",
      ingredients: [{ inventoryItemId: "inv-101", quantity: 3 }],
    });
    expect(inventoryRequests.some((url) => url.searchParams.get("q") === "Secreto")).toBe(true);
    expect(inventoryRequests.every(url => !url.searchParams.has("pageSize"))).toBe(true);
  });

  test("isolates inventory error with independent retry without wiping the recipe draft", async ({ page }) => {
    let inventoryAttempts = 0;

    await page.route("**/api/v1/menu/recipes?*", (route) =>
      route.fulfill({
        json: {
          data: [],
          meta: { page: 1, pageSize: 50, total: 0, totalPages: 0 },
        },
      }),
    );

    await page.route("**/items*", (route) => {
      inventoryAttempts += 1;
      if (inventoryAttempts === 1) {
        return route.fulfill({
          status: 503,
          json: { message: "Servicio de inventario temporalmente inaccesible" },
        });
      }
      return route.fulfill({
        json: { items: [{ id: "inv-recov", name: "Insumo Recuperado", unit: "ml" }], total: 1, page: 1, limit: 20, totalPages: 1 },
      });
    });

    await page.goto("/recipes");
    await page.getByRole("button", { name: /Nueva receta|Crear receta/ }).first().click();

    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();

    await dialog.getByLabel("Nombre").fill("Receta Resiliente");
    await dialog.getByLabel("Descripción").fill("Descripción no se pierde");
    await dialog.getByLabel("Instrucciones").fill("Pasos no se pierden");

    // Inventory error alert is visible
    await expect(dialog.getByRole("alert")).toContainText("No se pudieron cargar los artículos de inventario");

    // Click retry inside the dialog
    await dialog.getByRole("button", { name: "Reintentar" }).click();

    // Error is dismissed and inputs are still intact
    await expect(dialog.getByLabel("Nombre")).toHaveValue("Receta Resiliente");
    await expect(dialog.getByLabel("Descripción")).toHaveValue("Descripción no se pierde");
    await expect(dialog.getByLabel("Instrucciones")).toHaveValue("Pasos no se pierden");

    // Now add the recovered item
    await addSupply(dialog, "Insumo Recuperado");
    await expect(dialog.getByRole("cell", { name: "ml", exact: true })).toBeVisible();
  });

  test("supports selection mode with Asignar buttons and no management actions", async ({ page }) => {
    await page.route("**/api/v1/menu/recipes?*", (route) =>
      route.fulfill({
        json: {
          data: [
            {
              id: "recipe-sel-1",
              name: "Receta para Selección",
              description: "Para asignar a opción",
              ingredients: [],
            },
          ],
          meta: { page: 1, pageSize: 50, total: 1, totalPages: 1 },
        },
      }),
    );

    await page.goto("/recipes?mode=selection");

    await expect(
      page.getByRole("heading", { name: "Biblioteca de recetas — elegir opción", level: 1 }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Asignar" })).toBeVisible();
    await expect(page.getByRole("button", { name: /Editar/ })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Eliminar/ })).toHaveCount(0);
  });

  test("locks delete confirmation against Escape during in-flight DELETE and restores focus (P12, P11)", async ({ page }) => {
    let unblockDelete: () => void = () => {};
    const deletePendingPromise = new Promise<void>((resolve) => {
      unblockDelete = resolve;
    });

    await page.route("**/api/v1/menu/recipes?*", (route) =>
      route.fulfill({
        json: {
          data: [
            {
              id: "recipe-del-1",
              name: "Receta Para Borrar",
              description: "Para comprobar borrado",
              ingredients: [],
            },
          ],
          meta: { page: 1, pageSize: 50, total: 1, totalPages: 1 },
        },
      }),
    );

    await page.route("**/api/v1/menu/recipes/recipe-del-1", async (route) => {
      if (route.request().method() === "GET") {
        return route.fulfill({
          headers: { etag: '"rec-del-etag"' },
          json: {
            data: {
              id: "recipe-del-1",
              name: "Receta Para Borrar",
              description: "Para comprobar borrado",
              instructions: "Instrucciones para borrar",
              ingredients: [],
            },
          },
        });
      }
      if (route.request().method() === "DELETE") {
        await deletePendingPromise;
        return route.fulfill({ status: 204 });
      }
      return route.continue();
    });

    await page.goto("/recipes");
    await expect(page.getByRole("heading", { name: "Receta Para Borrar", level: 3 })).toBeVisible();

    const deleteBtn = page.getByRole("button", { name: "Eliminar Receta Para Borrar" });
    await deleteBtn.click();

    const confirmDialog = page.getByRole("dialog");
    await expect(confirmDialog).toBeVisible();

    // 1. Idle cancel via Escape closes dialog and restores focus
    await page.keyboard.press("Escape");
    await expect(confirmDialog).not.toBeVisible();
    await expect(deleteBtn).toBeFocused();

    // 2. Open delete dialog again and confirm deletion
    await deleteBtn.click();
    await expect(confirmDialog).toBeVisible();

    const confirmBtn = confirmDialog.getByRole("button", { name: "Eliminar receta" });
    await confirmBtn.click();

    // While DELETE is in flight:
    await expect(confirmDialog.getByRole("button", { name: "Eliminando…" })).toBeVisible();
    await expect(confirmDialog.getByRole("button", { name: "Cancelar" })).toBeDisabled();

    // Press Escape key while in flight: dialog remains locked and visible!
    await page.keyboard.press("Escape");
    await expect(confirmDialog).toBeVisible();

    // Now let DELETE finish
    unblockDelete();
    await expect(confirmDialog).not.toBeVisible();
  });
});
