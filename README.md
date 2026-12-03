# Menu-Frontend

Frontend del servicio Menu de FMAT Restaurant: SPA en React + TypeScript (Vite) que se sirve con Nginx y se integra al Shell como remoto de Module Federation (`menu_app`).

Este repositorio contiene solo el cliente web. La API vive en `Menu-Backend` y los requisitos y el contrato OpenAPI en [Menu-Documentation](https://fmat-restaurant.github.io/Menu-Documentation/).

## Requisitos

- Node.js `24.21.0` (ver `.node-version`) y npm `12.x`.
- Docker con Docker Compose v2 (para el contenedor y las pruebas E2E).

## Cómo correrlo

| Modo | Comando | Dirección predeterminada | Dependencias |
| --- | --- | --- | --- |
| Demo | `npm run dev:mock` | `http://127.0.0.1:5174` | Datos en memoria. Se reinician al recargar. |
| Vite con API | `npm run dev` | `http://localhost:5175` | Menu-Backend e Inventario, a través del destino configurado en `MENU_API_PROXY_TARGET`. |
| Docker | `docker compose up --build --wait` | `http://localhost:4173` | El contenedor sirve el frontend. Los servicios de API se levantan por separado. |
| Remoto del Shell | `npm run dev:federation` | `http://localhost:5175/assets/remoteEntry.js` | El Shell carga `./App` y comparte React y React DOM. Deben coincidir en versión mayor. |

Desde `Menu-Frontend`, instala con `npm ci` para los modos que usan npm. Para Vite con API o Docker, copia `.env.example` a `.env` y ajusta los valores de tu entorno. En PowerShell puedes usar `Copy-Item .env.example .env` si aún no tienes ese archivo.

El modo demo se identifica con `[DEMO]` en el título y solo existe en desarrollo. Es independiente del perfil `local` de Menu-Backend.

### Con Inventario real

**Para crear o editar recetas y ofertas que referencian artículos, Inventario debe estar levantado y accesible tanto desde el frontend como desde Menu-Backend.** Levanta Inventario y Kong antes de probar estos flujos. Si Inventario no está disponible, usa el perfil `local` de Menu-Backend para trabajar con su mock.

- Con Vite, `MENU_API_PROXY_TARGET` apunta a Kong. Su valor predeterminado es `http://127.0.0.1:8000`.
- Con Docker, `API_BASE_URL` apunta a la base de Menu que termina en `/api/v1/menu`. `INVENTORY_API_BASE_URL` apunta a la base que publica `/items`. Con ambas vacías, el origen del frontend debe enrutar esas solicitudes al gateway.
- En Menu-Backend, `INVENTORY_BASE_URL` debe ser accesible **desde su contenedor** y permitirle consultar `GET /items/{id}`. Si el gateway exige autenticación, configura la credencial de servicio de Menu-Backend según el entorno. Para la búsqueda en pantalla, Inventario debe admitir `q`, `page` y `limit` en `GET /items`.

### Sin Inventario real con el perfil `local`

Si no puedes levantar Inventario, usa el mock de Menu-Backend con esta configuración de Docker. Menu-Backend sirve la API de Menu y los endpoints simulados de Inventario desde el mismo contenedor. Antes de levantarlo, prepara su `.env`, la red externa `restaurant-network` y la conexión a RabbitMQ según las instrucciones de Menu-Backend. Si vas a usar el broker incluido en su Compose, agrega `--profile local-broker` al comando de arranque.

1. En `Menu-Backend/.env`, configura `API_PORT=8081`, `SPRING_PROFILES_ACTIVE=local` e `INVENTORY_BASE_URL=http://127.0.0.1:8080`. Levanta el backend desde su repositorio con `docker compose up -d --build --wait`. Si ya estaba levantado y cambiaste el entorno, aplica el cambio con `docker compose up -d --force-recreate api`.
2. En `Menu-Frontend/.env`, configura las direcciones que usará el navegador.

   ```dotenv
   FRONTEND_PORT=5173
   API_BASE_URL=http://localhost:8081/api/v1/menu
   INVENTORY_API_BASE_URL=http://localhost:8081
   ```

3. Desde `Menu-Frontend`, ejecuta `docker compose up --build --wait` y abre `http://localhost:5173`. Para detener ese frontend ejecuta `docker compose down` en el mismo repo.

Si usas Vite con ese backend local, configura `MENU_API_PROXY_TARGET=http://127.0.0.1:8081` y ejecuta `npm run dev`. Vite reenvía tanto `/api/v1` como `/items` al backend.

El selector del frontend consulta `GET /items`. Al guardar una receta o una oferta con artículos, **Menu-Backend vuelve a validar cada referencia** mediante `GET /items/{id}`. Si la lista funciona pero guardar devuelve `502` con el mensaje «The Inventory service could not confirm the articles», revisa la URL y la respuesta de esa segunda consulta en los logs de Menu-Backend. En el ejemplo local, `8081` es el puerto publicado para el navegador y `8080` es el puerto interno que usa Menu-Backend para llamar a su Inventario simulado.

El contenedor del frontend carga sus URLs en runtime desde `/runtime-config.js`. Estas variables son públicas para el navegador. Si la API está en otro origen, CORS debe permitir el origen del frontend y las cabeceras `Authorization`, `If-Match` e `Idempotency-Key`. También debe exponer `ETag`, `Retry-After` y `Content-Disposition`.

## Scripts

| Comando | Propósito |
| --- | --- |
| `npm run lint` | ESLint. |
| `npm run typecheck` | Comprobación de tipos. |
| `npm test` | Pruebas unitarias (Jest + React Testing Library). |
| `npm run test:unit` | Pruebas unitarias con cobertura en `coverage/` (LCOV para SonarQube). |
| `npm run build` | Typecheck y build de producción en `dist/`. |
| `npm run test:e2e` | Pruebas E2E con Playwright. |
| `npm run test:e2e:demo` | Pruebas E2E del modo demo. |

### E2E contra Docker

```sh
npx playwright install chromium   # solo la primera vez
docker compose up --build --wait
PLAYWRIGHT_BASE_URL=http://127.0.0.1:4173 PLAYWRIGHT_USE_EXTERNAL_SERVER=true npm run test:e2e
docker compose down
```

Requiere `API_BASE_URL` e `INVENTORY_API_BASE_URL` vacías. Playwright no lee `.env`, así que las variables `PLAYWRIGHT_*` se pasan en el shell (en PowerShell: `$env:PLAYWRIGHT_BASE_URL = "..."`). Sin ellas, Playwright compila y levanta su propia vista previa en el puerto 5175.

### Verificación de OpenAPI 10.0.0

El gateway debe conservar `/api/v1/menu/media/images` al reenviar las solicitudes a Menu y exponer `/items` para Inventario. Las lecturas de metadatos y archivos son públicas. La carga y el reemplazo de imágenes requieren `menu:images:write`.

```sh
npm test -- --runTestsByPath src/api/openApi10.regression.test.ts src/features/carta/PrintableMenuPdf.regression.test.tsx src/features/entries/EntryFormContract.regression.test.tsx src/features/offers/OfferImageRetry.regression.test.tsx
npm run test:e2e -- e2e/openapi-10-inventory.spec.ts e2e/printable-menu.spec.ts e2e/catalog-consultation.spec.ts
```

Las pruebas de contrato verifican que los cuerpos HTTP de recetas usen `ingredients`, que las opciones de oferta omitan `unit` y que el reemplazo de imágenes use el ETag de la imagen. En los formularios de edición, el botón principal se llama «Reemplazar imagen» cuando seleccionas un archivo. La carta muestra una vista previa del PDF del servidor y permite descargarlo.

La consulta paginada de Inventario a través de Kong se verificó con la revisión `70dbbea` de Inventario.

## CI/CD

[`ci-cd.yml`](.github/workflows/ci-cd.yml) ejecuta lint, tipos, pruebas, análisis de SonarQube Cloud y E2E en los PR y en los pushes a `dev` y `main`. Un push a `main` publica la imagen en `ghcr.io/fmat-restaurant/menu-frontend:<SHA>` y la promociona a `:staging`; [`promote-production.yml`](.github/workflows/promote-production.yml) promociona manualmente a `:production`. El análisis de Sonar requiere el secreto `SONAR_TOKEN`. Detalles en el [diseño del pipeline](ci-cd/pipeline-design.md).

## Documentación

- [Arquitectura](docs/arch.md) · [Sistema de diseño](docs/DESIGN.md) · [Mapa de UI](docs/ui-map.md)
- [Bitácora de tareas del MVP](docs/mvp-log/)
- [Mockups](mockups/): prototipos visuales de referencia.

## Licencia

[MIT](LICENSE)
