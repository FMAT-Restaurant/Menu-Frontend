import { expect, test } from "@playwright/test";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");

for (const form of ["entry", "offer"] as const) {
  test(`FE-08 ${form} retains server and accepted images when a replacement is rejected`, async ({ page }) => {
    let writes = 0;
    const image = { id: "image-current", url: "/current.png", thumbnailUrl: "/current.png" };
    const entry = { id: "entry-1", brandName: "Bowl", description: "Con arroz", status: "INACTIVE", image, categoryIds: [] };
    const offer = { id: "offer-1", entryId: "entry-1", presentationTag: "Individual", basePrice: 100,
      status: "INACTIVE", image, composition: { slots: [] } };
    await page.route("**/current.png", route => route.fulfill({ contentType: "image/png", body: png }));
    await page.route("**/api/v1/menu/**", async route => {
      const request = route.request();
      if (request.method() !== "GET") {
        writes += 1;
        await route.fulfill({ status: 500 });
        return;
      }
      const path = new URL(request.url()).pathname;
      if (path.endsWith("/categories")) {
        await route.fulfill({ json: { data: [], meta: { page: 1, pageSize: 100, total: 0, totalPages: 0 } } });
      } else {
        await route.fulfill({ headers: { ETag: '"revision-1"' },
          json: { data: path.endsWith("/offers/offer-1") ? offer : entry } });
      }
    });
    await page.goto(form === "entry" ? "/entries/entry-1/edit" : "/entries/entry-1/offers/offer-1/edit");
    const input = page.locator(form === "entry" ? "#entry-image-file" : "#offer-image-input");
    const preview = page.getByRole("img", { name: form === "entry"
      ? "Vista previa de la imagen de la entrada" : "Vista previa de la oferta", exact: true });
    const error = page.locator(form === "entry" ? "#entry-image-error" : "#offer-image-error");
    await expect(preview).toHaveAttribute("src", "/current.png");
    for (const selected of [false, true]) {
      if (selected) {
        await input.setInputFiles({ name: "aceptada.png", mimeType: "image/png", buffer: png });
        await expect(preview).toHaveAttribute("src", /^blob:/);
        await expect(input).toBeEnabled();
      }
      const previous = await preview.getAttribute("src");
      await input.setInputFiles({ name: "rechazada.gif", mimeType: "image/gif", buffer: Buffer.from("invalid") });
      await expect(error).toHaveText("Selecciona una imagen JPEG, PNG o WebP.");
      await expect(preview).toHaveAttribute("src", previous!);
      await expect(page.getByText("rechazada.gif", { exact: true })).toHaveCount(0);
      await expect(input).toHaveValue("");
      expect(await input.evaluate((element: HTMLInputElement) => element.files?.length)).toBe(0);
    }
    expect(writes).toBe(0);
  });
}
