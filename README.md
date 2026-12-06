# Keycloak OAuth 2.0 Product API

[Polski](README.pl.md)

A product management application that uses Keycloak for identity and enforces authorization in the API. Three clients demonstrate how to call the same API from a browser, a server-rendered app, and another service.

![Administrator view with controls for adding, editing, and deleting products](docs/screenshots/admin-view.png)

## Context and contribution

University coursework project on application security. The author configured the Keycloak realm and OAuth clients, implemented token and role checks in the product API, and connected the browser, SSR, and B2B clients.

## Features

- Users with the `user` role can view products and statistics. The `admin` role can also create, edit, and delete products.
- The Vue frontend uses Authorization Code with PKCE. The server-rendered client (SSR) uses Authorization Code, and the service client (B2B) uses Client Credentials.
- The API verifies JWT signatures against Keycloak's JWKS and validates the token issuer, audience (`aud: products-api`), and roles. Redis caches the statistics.

## Technology

- **Keycloak, OAuth 2.0, and OpenID Connect** handle authentication and token issuance.
- **Node.js and Express** serve the API and the SSR and B2B clients.
- **Vue and Nginx** serve the SPA. Nginx also proxies requests under `/api/` to the backend.
- **PostgreSQL and Redis** store products and cached statistics, respectively. **Docker Compose** runs the stack.

## Run locally

You need Docker with Docker Compose and a browser that can reach the CDN that serves Vue.

Run these commands in PowerShell from the project directory.

```powershell
Copy-Item .env.example .env
Copy-Item secrets/db_user.txt.example secrets/db_user.txt
Copy-Item secrets/db_password.txt.example secrets/db_password.txt
docker compose config --quiet
docker compose up -d --build
docker compose ps
```

If you change the database username or password, save each secret file as a single line in UTF-8 without a BOM and with an LF line ending. Use `localhost` and the default SPA, Keycloak, and SSR ports. The OAuth redirect URLs and browser origins in the SPA, realm, and backend depend on these addresses.

| Service | Default address |
| --- | --- |
| SPA | [http://localhost:8090](http://localhost:8090/) |
| Keycloak | [http://localhost:8082](http://localhost:8082/) |
| SSR client | [http://localhost:3001](http://localhost:3001/) |
| B2B client | [http://localhost:3002/run](http://localhost:3002/run) |
| API and dependency health | [http://localhost:8090/health](http://localhost:8090/health) |

The demo services bind to `127.0.0.1` on the host. The backend, PostgreSQL, and Redis use internal Compose networks. Wait for Keycloak to finish importing the `project` realm before signing in. If the realm was imported by an older version, recreate the Keycloak container with `docker compose up -d --force-recreate keycloak`, then sign in again. The demo container stores the realm configuration locally. Recreating it loads the bundled realm file and resets changes made through the Keycloak administration console.

## Demo

1. Sign in to the SPA as `user / user` and check the product list and statistics. Product creation and editing require administrator access.
2. Open the SPA in a private browser session and sign in as `admin / admin`. Add, edit, and delete a sample product. The separate browser session prevents Keycloak from reusing the first user's session.
3. Open the SSR client and sign in through Keycloak. The page displays products and statistics fetched by the server.
4. Open the B2B client's `/run` endpoint. The response includes `token_payload`, `items`, and `stats`.
5. Check dependency health and call a protected API endpoint without a token.

```powershell
curl.exe -s http://localhost:8090/health
curl.exe -i http://localhost:8090/api/items
```

`/health` should report `ok` for PostgreSQL and Redis. The protected endpoint should return `401`. After signing in, use the browser's developer tools to inspect the `X-Cache` header for `/api/stats`. A `HIT` means Redis served the cached result.

If Redis is unavailable, `/health` returns `503`. Product reads and writes continue, and the API calculates statistics from PostgreSQL with `X-Cache: BYPASS`. If cache invalidation fails after a write, the API bypasses the cache for the entry's 10-second lifetime.

![User view with products and statistics and a disabled add button](docs/screenshots/user-view.png)

## Tests

Run the Playwright tests from the repository root with Node.js and Docker Compose. Ports `8090` and `8082` must be free because they are part of the demo OAuth configuration.

```powershell
npm.cmd ci
npm.cmd exec -- playwright install chromium
npm.cmd test
```

The tests start a separate Compose stack with demo accounts and a temporary database. They check access for anonymous requests, users, and administrators, then verify that product writes and statistics still work during a Redis outage and health recovers when Redis returns.

## Configuration

The demo accounts and client secrets are intended for local use. Configure your own accounts, secrets, and service addresses before deploying publicly.

To start Adminer, run `docker compose --profile debug up -d adminer`. [Open Adminer](http://localhost:8091/)

`docker compose down` preserves the PostgreSQL volume. To verify this, add a product, stop the stack, then start it again with `docker compose up -d`.
