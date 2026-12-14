# fpixel-platform-core

Core identity, authentication, Yggdrasil session/profile, and user preferences sync service for **FPixel v3**.

Built cleanly in **TypeScript + Node.js (Fastify)** against **MariaDB**, **Redis**, and **`fpixel-contracts` v0.1.0**, with zero Mojang/Paper runtime coupling or FPixel v2 hacks.

## Implemented Cards

- **Card 1.3 — MariaDB Schema & Migrations**:
  - Ordered SQL migrations in `migrations/` for `fpixel_accounts`, `linked_clients`, and `user_preferences`.
  - Automatic checksum-verified migration runner (`src/db/migrator.ts`) executing at startup via `schema_migrations`.
- **Card 1.4 — FPixel Account & Auth REST API**:
  - `POST /auth/register` — Argon2id password hashing (`@node-rs/argon2`), `FPixelAccount` creation, signed JWT access + refresh tokens.
  - `POST /auth/login` — Redis rate-limiting per IP & identifier (`429 Too Many Requests` + `Retry-After`), Argon2id verification, JWT pair issuance.
  - `POST /auth/refresh` — Single-use refresh token rotation backed by Redis.
- **Card 1.5 — Yggdrasil-Compatible Session & Skin Endpoints**:
  - `GET /` — `authlib-injector` discovery metadata (`meta`, `skinDomains`, `signaturePublickey`) + `X-Authlib-Injector-API-Location`.
  - `POST /authserver/authenticate`, `/authserver/refresh`, `/authserver/validate`, `/authserver/invalidate`.
  - `POST /sessionserver/session/minecraft/join`, `GET /sessionserver/session/minecraft/hasJoined`, `GET /sessionserver/session/minecraft/profile/:uuid`.
- **Card 1.6 — User Preferences Sync API**:
  - `GET /me/preferences` & `PUT /me/preferences` (JWT Bearer protected).
  - Strict runtime validation against `UserPreferences` JSON Schema (`v0.1.0`).
  - Conflict resolution on `updated_at`: an incoming `updated_at` older than the server version returns `409 Conflict` with `server_updated_at` and `server_preferences`.
- **Card 1.7 — v2 Migration & Claim Bridge (`v2-migration/`, `src/v2-migration/`)**:
  - Isolated architecture blueprint in [`v2-migration/MIGRATION_PLAN.md`](./v2-migration/MIGRATION_PLAN.md).
  - Internal API-key protected endpoints `POST /internal/v2/claim` and `POST /internal/v2/claim/bulk` (via `X-Internal-Api-Key`), validated against `LinkedClient` (`v0.1.0`) with strict duplicate-claim prevention (`409 Conflict`).
- **Card 2.3 — Lossless v2 YAML/NBT Data Migrator & Claim Vault (`v2-migration/cli.ts`, `src/v2-migration/migrator/`)**:
  - MariaDB tables `player_profiles_v3`, `player_inventories_v3`, and `migration_vault_items` (`migrations/004_create_v2_migration_vault.sql`).
  - Parsers for `survival_data/*.yml` (SnakeYAML anchors, 41-slot deduplication, Paper 26.3 Data Components), `.yml.bak`, `survival_data_seed`, `imported/*.json`, gzipped binary NBT `world/players/data/*.dat` (`DataVersion: 5023`), `userdata/*.yml`, and `ranks.yml`, with `isLobbyItem()` filtering.
  - CLI: `npm run migrate:v2 -- --source <path-to-Fpixel2> --dry-run`.

## Contracts (`fpixel-contracts` v0.1.0)

At runtime, schemas are loaded from `CONTRACTS_DIR` (or `../fpixel-contracts/schemas/v0.1.0` in local workspace dev), falling back to the bundled snapshot in `contracts/v0.1.0/` for standalone Docker builds. Sync updates via:

```bash
npm run sync:contracts
```

## Local Development (against `fpixel-infra`)

1. Start MariaDB & Redis from `../fpixel-infra`:
   ```bash
   cd ../fpixel-infra && docker compose up -d
   ```
2. Configure environment variables:
   ```bash
   cp .env.example .env
   ```
3. Install, verify & start:
   ```bash
   npm install
   npm test
   npm run dev
   ```

## Multi-arch Docker (`linux/arm64` + `linux/amd64`)

Build locally or with `buildx`:

```bash
docker build -t fpixel-platform-core:0.1.0 .
# Or multi-arch:
docker buildx build --platform linux/arm64,linux/amd64 -t ghcr.io/fpixelproject/fpixel-platform-core:0.1.0 .
```

Run directly on the `fpixel_net` bridge network created by `fpixel-infra`:

```bash
docker run -d \
  --name fpixel-platform-core \
  --network fpixel_net \
  -p 127.0.0.1:3000:3000 \
  -e MARIADB_HOST=mariadb \
  -e REDIS_HOST=redis \
  --env-file .env \
  fpixel-platform-core:0.1.0
```
