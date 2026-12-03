import { expect, test } from "@playwright/test";

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
const deniedToken = `${encode({ alg: "none", typ: "JWT" })}.${encode({ permissions: [] })}.signature`;

test.use({
  storageState: {
    cookies: [],
    origins: [{
      origin: new URL(process.env.PLAYWRIGHT_BASE_URL ?? "http://127.0.0.1:5175").origin,
      localStorage: [{
        name: "fmat_restaurant_auth_session",
        value: JSON.stringify({ accessToken: deniedToken }),
      }],
    }],
  },
});

const protectedRoutes = [
  ["/categories", "menu:categories:read"],
  ["/recipes", "menu:recipes:read"],
  ["/entries/entry-1/offers", "menu:offers:read"],
  ["/entries/entry-1/offers/new", "menu:offers:read"],
  ["/entries/entry-1/offers/offer-1/edit", "menu:offers:read"],
  ["/entries/new", "menu:entries:write"],
  ["/entries/entry-1/edit", "menu:entries:read", "Acceso restringido"],
] as const;

for (const [path, permission, heading = "Sin acceso"] of protectedRoutes) {
  test(`blocks ${path} without ${permission} and makes no API request`, async ({ page }) => {
    const apiRequests: string[] = [];
    await page.route(url => url.pathname.startsWith("/api/") || url.pathname === "/items", async (route) => {
      apiRequests.push(route.request().url());
      await route.abort();
    });

    await page.goto(path);

    await expect(page.getByRole("heading", { name: heading })).toBeVisible();
    expect(apiRequests).toEqual([]);
  });
}
