import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";

function printablePdf(): Buffer {
  const stream = "q\n0.2 0.4 0.6 rg\n20 20 80 100 re f\nQ\n";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 120 160] /Resources <<>> /Contents 4 0 R >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}endstream`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return String(offset).padStart(10, "0");
  });
  const index = pdf.length;
  pdf += `xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets.map(offset => `${offset} 00000 n \n`).join("");
  pdf += `trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${index}\n%%EOF\n`;
  return Buffer.from(pdf, "ascii");
}

test("previews the printable menu and downloads the exact PDF returned by the server", async ({ page }) => {
  const pdf = printablePdf();
  await page.route("**/api/v1/menu/catalog/printable", async route => {
    expect(route.request().method()).toBe("GET");
    expect(route.request().headers().accept).toBe("application/pdf");
    await route.fulfill({
      body: pdf,
      contentType: "application/pdf",
      headers: { "content-disposition": 'inline; filename="carta-fmat.pdf"' },
    });
  });

  await page.goto("/carta");
  const preview = page.getByTitle("Vista previa de la carta del menú en PDF");
  await expect(preview).toBeVisible();
  await expect(preview).toHaveAttribute("src", /^blob:/);
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("link", { name: "Descargar PDF" }).click(),
  ]);
  expect(download.suggestedFilename()).toBe("carta-fmat.pdf");
  expect(await readFile(await download.path())).toEqual(pdf);
});
