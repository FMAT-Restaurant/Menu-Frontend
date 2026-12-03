import axios, { AxiosError, type AxiosAdapter } from "axios";
import { createMenuApi, executeSealedAttemptWithClient } from "./menuApi";
import {
  createSealedAttempt,
  isUuidV4,
  sealJsonPayload,
  sealMultipartFilePayload,
} from "../application/operationAttempt";

const entry = {
  id: "entry-1",
  brandName: "Bowl de pollo",
  description: "Con arroz",
  status: "INACTIVE" as const,
  categoryIds: ["category-1"],
  image: { id: "image-1", url: "/images/1", thumbnailUrl: "/images/1" },
};

test("uploads an image first, then creates an inactive entry with its imageId in JSON", async () => {
  const requests: {
    method?: string;
    url?: string;
    data: unknown;
    idempotencyKey?: string;
  }[] = [];
  const adapter: AxiosAdapter = async (config) => {
    requests.push({
      method: config.method,
      url: config.url,
      data: config.data,
      idempotencyKey: config.headers?.get("Idempotency-Key")?.toString(),
    });
    const upload = config.url === "/menu/media/images";
    return {
      config,
      data: {
        data: upload
          ? {
              id: "image-1",
              url: "/images/1",
              thumbnailUrl: "/images/1-thumb",
            }
          : entry,
      },
      headers: {},
      status: 201,
      statusText: "Created",
    };
  };
  const api = createMenuApi(axios.create({ baseURL: "/api/v1", adapter }));
  const image = new File(["image bytes"], "bowl.png", { type: "image/png" });
  const uploadKey = "11111111-1111-4111-8111-111111111111";
  const createKey = "22222222-2222-4222-8222-222222222222";

  const imageId = await api.uploadEntryImage(image, uploadKey);
  await expect(
    api.createEntry(
      {
        brandName: entry.brandName,
        description: entry.description,
        categoryIds: entry.categoryIds,
        imageId,
      },
      createKey,
    ),
  ).resolves.toEqual(entry);

  expect(requests.map(({ method, url }) => `${method} ${url}`)).toEqual([
    "post /menu/media/images",
    "post /menu/entries",
  ]);
  expect(isUuidV4(requests[0].idempotencyKey)).toBe(true);
  expect(isUuidV4(requests[1].idempotencyKey)).toBe(true);
  expect(requests[0].idempotencyKey).not.toBe(requests[1].idempotencyKey);
  expect(requests[0].data).toBeInstanceOf(FormData);
  if (requests[0].data instanceof FormData) {
    expect(requests[0].data.get("file")).toBe(image);
  }
  if (typeof requests[1].data === "string") {
    expect(JSON.parse(requests[1].data)).toEqual({
      brandName: entry.brandName,
      description: entry.description,
      categoryIds: entry.categoryIds,
      imageId: "image-1",
    });
  }
});

test("edits an entry with If-Match and preserves its image when no file is selected", async () => {
  const requests: {
    method?: string;
    url?: string;
    data?: unknown;
    ifMatch?: string;
  }[] = [];
  const adapter: AxiosAdapter = async (config) => {
    requests.push({
      method: config.method,
      url: config.url,
      data: typeof config.data === "string" ? JSON.parse(config.data) : undefined,
      ifMatch: config.headers.get("If-Match")?.toString(),
    });
    return {
      config,
      data: { data: entry },
      headers: { etag: '"rev-3"' },
      status: 200,
      statusText: "OK",
    };
  };
  const api = createMenuApi(axios.create({ baseURL: "/api/v1", adapter }));
  const draft = {
    brandName: "Bowl especial",
    description: "Con verduras",
    categoryIds: [],
    status: "INACTIVE" as const,
  };

  const opened = await api.getEntry(entry.id);
  await expect(
    api.updateEntry(entry.id, draft, opened.etag ?? ""),
  ).resolves.toEqual({ ...entry, etag: '"rev-3"' });
  expect(requests).toEqual([
    {
      method: "get",
      url: "/menu/entries/entry-1",
      data: undefined,
      ifMatch: undefined,
    },
    {
      method: "patch",
      url: "/menu/entries/entry-1",
      data: draft,
      ifMatch: '"rev-3"',
    },
  ]);
});

test("replaces an entry image with its own ETag and edits the entry without changing imageId", async () => {
  const imageId = entry.image.id;
  const replacement = { ...entry.image, url: "/images/replacement.png" };
  const file = new File(["new image"], "replacement.png", { type: "image/png" });
  const imagePath = "/menu/media/images/" + imageId;
  const requests: Array<{ method?: string; url?: string; body?: unknown; ifMatch?: string }> = [];
  const adapter: AxiosAdapter = async config => {
    requests.push({ method: config.method, url: config.url, body: config.data, ifMatch: config.headers.get("If-Match")?.toString() });
    const data = config.url === imagePath ? (config.method === "get" ? entry.image : replacement) : { ...entry, image: replacement };
    return { config, data: { data }, headers: { ETag: config.url === imagePath ? '"image-etag"' : '"entry-new"' }, status: 200, statusText: "OK" };
  };
  const api = createMenuApi(axios.create({ baseURL: "/api/v1", adapter }));
  const image = await api.getMenuImage!(imageId);
  await expect(api.replaceMenuImage!(imageId, file, image.etag ?? "")).resolves.toEqual(replacement);
  await api.updateEntry(entry.id, { brandName: "Bowl especial" }, '"entry-opened"');

  expect(requests.map(({ method, url, ifMatch }) => [method, url, ifMatch])).toEqual([
    ["get", imagePath, undefined], ["put", imagePath, '"image-etag"'],
    ["patch", "/menu/entries/entry-1", '"entry-opened"'],
  ]);
  expect((requests[1].body as FormData).get("file")).toBe(file);
  expect(JSON.parse(requests[2].body as string)).toEqual({ brandName: "Bowl especial" });
});

test("rejects image upload when the upload request fails", async () => {
  const requests: string[] = [];
  const uploadError = new Error("Invalid image");
  const adapter: AxiosAdapter = async (config) => {
    requests.push(`${config.method} ${config.url}`);
    throw uploadError;
  };
  const api = createMenuApi(axios.create({ baseURL: "/api/v1", adapter }));

  await expect(
    api.uploadEntryImage(
      new File(["bad"], "bad.png", { type: "image/png" }),
      "11111111-1111-4111-8111-111111111111",
    ),
  ).rejects.toBe(uploadError);
  expect(requests).toEqual(["post /menu/media/images"]);
});

test("rejects image upload when the upload response has no imageId", async () => {
  const requests: string[] = [];
  const adapter: AxiosAdapter = async (config) => {
    requests.push(`${config.method} ${config.url}`);
    return {
      config,
      data: { data: {} },
      headers: {},
      status: 201,
      statusText: "Created",
    };
  };
  const api = createMenuApi(axios.create({ baseURL: "/api/v1", adapter }));

  await expect(
    api.uploadEntryImage(
      new File(["image"], "bowl.png", { type: "image/png" }),
      "11111111-1111-4111-8111-111111111111",
    ),
  ).rejects.toThrow("No se recibió el identificador de la imagen");
  expect(requests).toEqual(["post /menu/media/images"]);
});

test("does not patch an entry if its current ETag is missing", async () => {
  const requests: string[] = [];
  const adapter: AxiosAdapter = async (config) => {
    requests.push(`${config.method} ${config.url}`);
    return {
      config,
      data: { data: entry },
      headers: {},
      status: 200,
      statusText: "OK",
    };
  };
  const api = createMenuApi(axios.create({ baseURL: "/api/v1", adapter }));

  await expect(
    api.updateEntry(
      entry.id,
      {
        brandName: "Bowl especial",
        description: "Con arroz",
        categoryIds: [],
        status: "INACTIVE",
      },
      "",
    ),
  ).rejects.toThrow("No se recibió una versión fuerte de la entrada");
  expect(requests).toEqual([]);
});

test.each(["", 'W/"rec-1"', "unquoted", "*"])(
  "does not delete a recipe if its current ETag is not strong (%p)",
  async (invalidEtag) => {
    const requests: string[] = [];
    const adapter: AxiosAdapter = async (config) => {
      requests.push(`${config.method} ${config.url}`);
      return {
        config,
        data: {
          data: {
            id: "recipe-1",
            name: "Receta",
            description: "Desc",
            instructions: "Inst",
            supplies: [],
          },
        },
        headers: invalidEtag ? { etag: invalidEtag } : {},
        status: 200,
        statusText: "OK",
      };
    };
    const api = createMenuApi(axios.create({ baseURL: "/api/v1", adapter }));

    await expect(api.deleteRecipe("recipe-1")).rejects.toThrow(
      "No se recibió la versión de la receta",
    );
    expect(requests).toEqual(["get /menu/recipes/recipe-1"]);
  },
);

test.each(["", 'W/"rec-1"', "unquoted", "*"])(
  "does not patch a recipe if its opening ETag is not strong (%p)",
  async (invalidEtag) => {
    const requests: string[] = [];
    const adapter: AxiosAdapter = async (config) => {
      requests.push(`${config.method} ${config.url}`);
      return {
        config,
        data: { data: { id: "recipe-1", name: "Receta" } },
        headers: {},
        status: 200,
        statusText: "OK",
      };
    };
    const api = createMenuApi(axios.create({ baseURL: "/api/v1", adapter }));

    await expect(
      api.updateRecipe(
        "recipe-1",
        {
          name: "Receta 2",
          description: "Desc 2",
          instructions: "Inst 2",
          supplies: [],
        },
        invalidEtag,
      ),
    ).rejects.toThrow("No se recibió la versión de la receta");
    expect(requests).toEqual([]);
  },
);

test.each(["", 'W/"cat-1"', "unquoted", "*"])(
  "does not patch a category if its opening ETag is not strong (%p)",
  async (invalidEtag) => {
    const requests: string[] = [];
    const adapter: AxiosAdapter = async (config) => {
      requests.push(`${config.method} ${config.url}`);
      return {
        config,
        data: { data: { id: "cat-1", name: "Postres" } },
        headers: {},
        status: 200,
        statusText: "OK",
      };
    };
    const api = createMenuApi(axios.create({ baseURL: "/api/v1", adapter }));

    await expect(
      api.updateCategory("cat-1", { name: "Postres 2", description: "" }, invalidEtag),
    ).rejects.toThrow("No se recibió la versión de la categoría");
    expect(requests).toEqual([]);
  },
);

const offerDetail = {
  id: "offer-1",
  entryId: "entry-1",
  presentationTag: "Individual",
  basePrice: 150,
  status: "INACTIVE" as const,
  image: {
    id: "img-1",
    url: "/images/offer-1.png",
    thumbnailUrl: "/images/offer-1-thumb.png",
  },
  composition: {
    slots: [
      {
        slotId: "slot-1",
        name: "Principal",
        quantity: 1,
        course: "plato fuerte" as const,
        options: [
          {
            optionId: "opt-1",
            displayName: "Hamburguesa Doble",
            status: "ACTIVE" as const,
            sourceType: "RECIPE" as const,
            recipeId: "recipe-1",
          },
        ],
      },
    ],
  },
};

test("gets an offer by ID from the menu offers endpoint returning data and strong ETag", async () => {
  const requests: { method?: string; url?: string }[] = [];
  const adapter: AxiosAdapter = async (config) => {
    requests.push({ method: config.method, url: config.url });
    return {
      config,
      data: { data: offerDetail },
      headers: { etag: '"offer-rev-1"' },
      status: 200,
      statusText: "OK",
    };
  };
  const api = createMenuApi(axios.create({ baseURL: "/api/v1", adapter }));

  await expect(api.getOffer("offer-1")).resolves.toEqual({
    data: offerDetail,
    etag: '"offer-rev-1"',
  });
  expect(requests).toEqual([{ method: "get", url: "/menu/offers/offer-1" }]);
});

test("creates an offer uploading its image first, then posting to /menu/entries/{entryId}/offers with Idempotency-Key", async () => {
  const requests: {
    method?: string;
    url?: string;
    data: unknown;
    idempotencyKey?: string;
  }[] = [];
  const adapter: AxiosAdapter = async (config) => {
    requests.push({
      method: config.method,
      url: config.url,
      data: config.data,
      idempotencyKey: config.headers?.get("Idempotency-Key")?.toString(),
    });
    const isImage = config.url === "/menu/media/images";
    return {
      config,
      data: {
        data: isImage
          ? {
              id: "img-uploaded-1",
              url: "/images/offer-1.png",
              thumbnailUrl: "/images/offer-1-thumb.png",
            }
          : offerDetail,
      },
      headers: {},
      status: 201,
      statusText: "Created",
    };
  };
  const api = createMenuApi(axios.create({ baseURL: "/api/v1", adapter }));
  const image = new File(["offer bytes"], "offer.png", { type: "image/png" });
  const draft = {
    presentationTag: "Individual",
    basePrice: 150,
    composition: offerDetail.composition,
  };

  const uploadKey = "33333333-3333-4333-8333-333333333333";
  const createKey = "55555555-5555-4555-8555-555555555555";
  const imageId = await api.uploadImage(image, uploadKey);
  await expect(api.createOffer("entry-1", draft, imageId, createKey)).resolves.toEqual(
    offerDetail,
  );

  expect(requests.map(({ method, url }) => `${method} ${url}`)).toEqual([
    "post /menu/media/images",
    "post /menu/entries/entry-1/offers",
  ]);
  expect(requests[0].idempotencyKey).toBe(uploadKey);
  expect(requests[1].idempotencyKey).toBe(createKey);
  expect(requests[0].data).toBeInstanceOf(FormData);
  if (requests[0].data instanceof FormData) {
    expect(requests[0].data.get("file")).toBe(image);
  }
  if (typeof requests[1].data === "string") {
    expect(JSON.parse(requests[1].data)).toEqual({
      ...draft,
      imageId: "img-uploaded-1",
    });
  }
});

test("updates an offer with If-Match and Idempotency-Key from opening ETag directly without pre-GET", async () => {
  const requests: {
    method?: string;
    url?: string;
    data?: unknown;
    ifMatch?: string;
    idempotencyKey?: string;
  }[] = [];
  const adapter: AxiosAdapter = async (config) => {
    requests.push({
      method: config.method,
      url: config.url,
      data: typeof config.data === "string" ? JSON.parse(config.data) : undefined,
      ifMatch: config.headers?.get("If-Match")?.toString(),
      idempotencyKey: config.headers?.get("Idempotency-Key")?.toString(),
    });
    return {
      config,
      data: { data: offerDetail },
      headers: { etag: '"offer-rev-5"' },
      status: 200,
      statusText: "OK",
    };
  };
  const api = createMenuApi(axios.create({ baseURL: "/api/v1", adapter }));
  const updateDraft = {
    presentationTag: "Individual Modificado",
    basePrice: 160,
    status: "ACTIVE" as const,
    composition: offerDetail.composition,
  };
  const openingEtag = '"offer-rev-4"';
  const idempotencyKey = "66666666-6666-4666-8666-666666666666";

  await expect(
    api.updateOffer("offer-1", updateDraft, openingEtag, idempotencyKey),
  ).resolves.toEqual({ ...offerDetail, etag: '"offer-rev-5"' });

  expect(requests).toHaveLength(1);
  expect(requests[0]).toMatchObject({
    method: "patch",
    url: "/menu/offers/offer-1",
    data: updateDraft,
    ifMatch: '"offer-rev-4"',
    idempotencyKey,
  });
});

test("replaces an offer image separately and keeps idempotency scoped to the offer PATCH", async () => {
  const imageId = "img-current";
  const path = "/menu/media/images/" + imageId;
  const image = { id: imageId, url: "/images/offer.png", thumbnailUrl: "/images/offer-thumb.png" };
  const requestFile = new File(["new image"], "offer.png", { type: "image/png" });
  const requests: Array<{ method?: string; url?: string; body?: unknown; version?: string; key?: string }> = [];
  const adapter: AxiosAdapter = async config => {
    requests.push({
      method: config.method, url: config.url, body: config.data,
      version: config.headers.get("If-Match")?.toString(), key: config.headers.get("Idempotency-Key")?.toString(),
    });
    return {
      config, data: { data: config.url === path ? image : offerDetail }, headers: { etag: '"image-v2"' },
      status: 200, statusText: "OK",
    };
  };
  const api = createMenuApi(axios.create({ baseURL: "/api/v1", adapter }));
  const key = "77777777-7777-4777-8777-777777777777";
  await api.updateOffer("offer-1", { basePrice: 170 }, '"offer-rev-5"', key);
  await api.replaceMenuImage!(imageId, requestFile, '"image-v1"');

  expect(requests.map(({ method, url, version, key: requestKey }) => [method, url, version, requestKey])).toEqual([
    ["patch", "/menu/offers/offer-1", '"offer-rev-5"', key],
    ["put", path, '"image-v1"', undefined],
  ]);
  expect(JSON.parse(requests[0].body as string)).toEqual({ basePrice: 170 });
  expect((requests[1].body as FormData).get("file")).toBe(requestFile);
});

test("handles concurrent offer modification with 412 Precondition Failed directly without silent pre-GET (A01, A08)", async () => {
  const requests: { method?: string; ifMatch?: string }[] = [];
  const adapter: AxiosAdapter = async (config) => {
    requests.push({
      method: config.method,
      ifMatch: config.headers?.get("If-Match")?.toString(),
    });
    const error = new AxiosError(
      "Request failed with status code 412",
      "ERR_BAD_REQUEST",
      config,
      {},
      {
        status: 412,
        statusText: "Precondition Failed",
        data: { message: "Resource was modified concurrently" },
        headers: {},
        config,
      },
    );
    throw error;
  };

  const api = createMenuApi(axios.create({ baseURL: "/api/v1", adapter }));
  const updateDraft = {
    presentationTag: "Conflict Check",
    basePrice: 199,
    status: "ACTIVE" as const,
    composition: offerDetail.composition,
  };

  await expect(
    api.updateOffer(
      "offer-1",
      updateDraft,
      '"offer-rev-v1"',
      "88888888-8888-4888-8888-888888888888",
    ),
  ).rejects.toMatchObject({
    response: { status: 412 },
  });

  // Exactly 1 direct PATCH request, never a silent GET to overwrite v2
  expect(requests).toEqual([
    { method: "patch", ifMatch: '"offer-rev-v1"' },
  ]);
});

test("supports safe idempotent retry of offer PATCH returning 200 with original data (A01, A08)", async () => {
  let patchCalls = 0;
  const adapter: AxiosAdapter = async (config) => {
    patchCalls++;
    return {
      config,
      data: { data: offerDetail },
      headers: { etag: '"offer-rev-2"' },
      status: 200,
      statusText: "OK",
    };
  };

  const api = createMenuApi(axios.create({ baseURL: "/api/v1", adapter }));
  const updateDraft = {
    presentationTag: "Idempotent Offer",
    basePrice: 200,
    status: "ACTIVE" as const,
    composition: offerDetail.composition,
  };
  const key = "99999999-9999-4999-8999-999999999999";
  const etag = '"offer-rev-1"';

  // First call
  const first = await api.updateOffer("offer-1", updateDraft, etag, key);
  expect(first.id).toBe("offer-1");

  // Retry call with identical key, draft, and etag
  const second = await api.updateOffer("offer-1", updateDraft, etag, key);
  expect(second.id).toBe("offer-1");
  expect(patchCalls).toBe(2);
});

test("executes sealed JSON and multipart attempts via executeSealedAttemptWithClient", async () => {
  const captured: Array<{
    method?: string;
    url?: string;
    idempotencyKey?: string;
    ifMatch?: string;
    timeout?: number;
  }> = [];
  const adapter: AxiosAdapter = async (config) => {
    captured.push({
      method: config.method,
      url: config.url,
      idempotencyKey: config.headers?.get("Idempotency-Key")?.toString(),
      ifMatch: config.headers?.get("If-Match")?.toString(),
      timeout: config.timeout,
    });
    return {
      config,
      data: { data: { id: "ok" } },
      headers: { etag: '"rev-9"' },
      status: 200,
      statusText: "OK",
    };
  };
  const client = axios.create({ baseURL: "/api/v1", adapter });

  const uploadAttempt = createSealedAttempt({
    operationKind: "image.upload",
    method: "POST",
    endpointPath: "/menu/media/images",
    payload: sealMultipartFilePayload(
      new Blob(["bytes"], { type: "image/png" }),
      "pic.png",
    ),
    idempotencyKey: "11111111-2222-4333-8444-555555555555",
  });

  const patchAttempt = createSealedAttempt({
    operationKind: "offer.patch",
    method: "PATCH",
    endpointPath: "/menu/offers/offer-1",
    payload: sealJsonPayload({ basePrice: 180 }, '"offer-rev-2"'),
    idempotencyKey: "22222222-3333-4444-9555-666666666666",
  });

  const postAttempt = createSealedAttempt({
    operationKind: "category.create",
    method: "POST",
    endpointPath: "/menu/categories",
    payload: sealJsonPayload({ name: "Sopas" }),
    idempotencyKey: "33333333-4444-4555-8666-777777777777",
  });

  await executeSealedAttemptWithClient(client, uploadAttempt);
  await executeSealedAttemptWithClient(client, patchAttempt);
  await executeSealedAttemptWithClient(client, postAttempt);

  expect(captured).toEqual([
    {
      method: "post",
      url: "/menu/media/images",
      idempotencyKey: "11111111-2222-4333-8444-555555555555",
      ifMatch: undefined,
      timeout: 120000,
    },
    {
      method: "patch",
      url: "/menu/offers/offer-1",
      idempotencyKey: "22222222-3333-4444-9555-666666666666",
      ifMatch: '"offer-rev-2"',
      timeout: 20000,
    },
    {
      method: "post",
      url: "/menu/categories",
      idempotencyKey: "33333333-4444-4555-8666-777777777777",
      ifMatch: undefined,
      timeout: 20000,
    },
  ]);
});
