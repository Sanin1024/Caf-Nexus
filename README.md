# CaféNexus

A multi-branch café management application for Android and iOS, backed by a TypeScript API and PostgreSQL.

## Repository structure

- `apps/mobile` — React Native application built with Expo and TypeScript.
- `apps/api` — Node.js, Express and TypeScript API.
- `apps/api/prisma` — Prisma schema and migration history.
- `compose.yaml` — local PostgreSQL service.

The repository uses npm workspaces and one root `package-lock.json`.

## Requirements

- Node.js 22.13.0 or newer (use an active LTS release).
- npm.
- Docker Desktop with Docker Compose.
- Expo Go or an Android/iOS development environment.

## First run

Install dependencies from the repository root (already done by the bootstrap script; repeat after cloning):

```powershell
npm install
```

Start PostgreSQL:

```powershell
npm run db:up
npm run db:status
```

Validate the Prisma configuration:

```powershell
npm run prisma:validate
```

Start the API in a terminal:

```powershell
npm run dev:api
```

The API health endpoint is:

```text
http://localhost:4000/api/v1/health
```

Start the mobile application in a second terminal:

```powershell
npm run dev:mobile
```

## Useful commands

| Command | Purpose |
|---|---|
| `npm run dev:mobile` | Start Expo / Metro. |
| `npm run dev:api` | Start the API with automatic reload. |
| `npm run build:api` | Compile the API into `apps/api/dist`. |
| `npm run typecheck:api` | Type-check the API. |
| `npm run db:up` | Start PostgreSQL. |
| `npm run db:down` | Stop the Compose services; keep the database volume. |
| `npm run db:logs` | Follow PostgreSQL logs. |
| `npm run prisma:validate` | Validate the Prisma schema and configuration. |
| `npm run prisma:generate` | Generate Prisma Client after defining models. |
| `npm run prisma:migrate` | Create/apply a development migration. |
| `npm run prisma:studio` | Open Prisma Studio. |

## Mobile device API URL

The default `EXPO_PUBLIC_API_URL` is suitable for a local simulator. For a physical device, change `apps/mobile/.env` to use the computer's LAN IPv4 address, for example `http://192.168.1.20:4000/api/v1`, and ensure the device and computer are on the same network. For the standard Android emulator, use `http://10.0.2.2:4000/api/v1`.

## Environment files

- Root `.env` — Docker Compose PostgreSQL credentials and host port.
- `apps/api/.env` — API settings and database connection string.
- `apps/mobile/.env` — public API base URL used by Expo.

Local `.env` files are ignored by Git. The corresponding `.env.example` files contain placeholders and should never contain real credentials.

## Database notes

The bootstrap creates the PostgreSQL service and Prisma 7 configuration, but intentionally does not invent CaféNexus domain models. Add the agreed data models to `apps/api/prisma/schema.prisma`, then run:

```powershell
npm run prisma:validate
npm run prisma:generate
npm run prisma:migrate
```

The database is exposed only on `127.0.0.1:5442` on the host. The named Docker volume persists data when `npm run db:down` is used.

## API baseline

- API prefix: `/api/v1`
- Health check: `GET /api/v1/health`
- JSON request body limit: 1 MB
- Security headers: Helmet
- Browser origin allowlist: `CORS_ORIGINS` in `apps/api/.env`
- Environment validation: Zod