import { expect, test } from "@playwright/test";
import { addSupply } from "./recipeSupplies";

test("creates a recipe using the same-origin Inventory gateway route and the OpenAPI 10 body", async ({ page }) => {
  const item = { _id: "6724d88913eca745623e08df", name: "Tomate", unit: "kg", isActive: true };
  await page.route(url => url.pathname === "/api/v1/menu/recipes", async route => {
    if (route.request().method() === "POST") {
      return route.fulfill({
        status: 201,
        headers: { ETag: '"recipe-1"' },
        json: { data: {
          id: "recipe-1", revision: 1, ...route.request().postDataJSON(),
          ingredients: [{ inventoryItemId: item._id, quantity: 2, inventoryItem: { id: item._id, name: item.name, unit: item.unit } }],
        } },
      });
    }
    return route.fulfill({ json: { data: [], meta: { page: 1, pageSize: 50, total: 0, totalPages: 0 } } });
  });
  await page.route(url => url.pathname === "/items", route =>
    route.fulfill({ json: { items: [item], total: 1, page: 1, limit: 20, totalPages: 1 } }));

  await page.goto("/recipes");
  await page.getByRole("button", { name: /Nueva receta|Crear receta/ }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Nombre").fill("Salsa de tomate");
  await dialog.getByLabel("Descripción").fill("Salsa fresca");
  await dialog.getByLabel("Instrucciones").fill("Cocer los tomates");
  const [inventoryRequest] = await Promise.all([
    page.waitForRequest(request => new URL(request.url()).searchParams.get("q") === "Tom"),
    addSupply(dialog, "Tomate", "Tom"),
  ]);
  expect(new URL(inventoryRequest.url()).pathname).toBe("/items");
  expect(new URL(inventoryRequest.url()).origin).toBe(new URL(page.url()).origin);
  expect(await inventoryRequest.headerValue("authorization")).toMatch(/^Bearer /);
  expect(await inventoryRequest.headerValue("x-user-id")).toBeNull();
  expect(await inventoryRequest.headerValue("x-user-permissions")).toBeNull();

  await dialog.getByLabel("Cantidad de Tomate", { exact: true }).fill("2");
  const [create] = await Promise.all([
    page.waitForRequest(request => request.method() === "POST" && new URL(request.url()).pathname === "/api/v1/menu/recipes"),
    dialog.getByRole("button", { name: "Guardar receta" }).click(),
  ]);
  expect(create.postDataJSON()).toEqual({
    name: "Salsa de tomate", description: "Salsa fresca", instructions: "Cocer los tomates",
    ingredients: [{ inventoryItemId: item._id, quantity: 2 }],
  });
  expect(await create.headerValue("idempotency-key")).toMatch(/^[\da-f-]{36}$/i);
  await expect(dialog).not.toBeVisible();
});
