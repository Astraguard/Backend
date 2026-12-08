# Astraguard Backend

[![Backend CI](https://github.com/Astraguard/Backend/actions/workflows/backend-ci.yml/badge.svg?branch=main)](https://github.com/Astraguard/Backend/actions/workflows/backend-ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](./LICENSE)

Indexing, contract verification, and real-time trust scoring for the Stellar ecosystem — the engine behind a community-driven scam address registry and the public API that powers the scanner extension, dashboard, and partner integrations.

> **Status: pre-mainnet, testnet only.** Trust-score weights and verdict thresholds are uncalibrated placeholders, the oracle signing key is read from an environment variable (dev/testnet only — a KMS/HSM signer is required before mainnet), and the service has not been audited. Don't rely on its verdicts for real funds yet. See [Project status](#project-status).

## How it fits together

Astraguard is three repositories:

| Repo                                                                        | What it is                                                                                                                                                            |
| --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **[Astraguard/Backend](https://github.com/Astraguard/Backend)** (this repo) | Indexers, verification engine, trust scoring, scam registry, safety-net claims, and the public REST API                                                               |
| [Astraguard/Frontend](https://github.com/Astraguard/Frontend)               | Dashboard, browser scanner extension, and embeddable badge — all consume this API (its api-client is generated from [`src/api/openapi.yaml`](./src/api/openapi.yaml)) |
| [Astraguard/Contracts](https://github.com/Astraguard/Contracts)             | Soroban contracts (escrow, insurance-pool, registry-anchor). This backend's oracle calls `registry-anchor` (`anchor_flag`) and `insurance-pool` (`set_coverage`)      |

The oracle/contract calls no-op with a warning if the Contracts repo's contract IDs aren't configured (see [Known limitations](#known-limitations)).

## Overview

Astraguard answers "is this Stellar address or contract safe?" in real time. It watches the Stellar ledger as contracts are deployed and invoked, runs automated verification checks against deployed Soroban contracts, and combines that with a community-maintained scam address registry to compute a trust score for any address or contract. That data is served through a public API consumed by a browser scanner extension, a web dashboard, and partner integrations.

## Features

- **On-Chain Indexers**: Stream Stellar Horizon payments and poll Soroban contract events, feeding score recomputation as new activity arrives
- **Verification Engine**: Fetches real deployed Soroban WASM and inspects it structurally (exports, imports, contract spec) for known-risk and privileged function names; runs behavioral monitors (liquidity drain, signer-churn admin-key-abuse, circular-payment wash-trading, auth-revocable/clawback honeypot pattern) against real Horizon data; checks reserve ratios; persists KYC submissions and analyst decisions
- **Trust Scoring**: A weighted-sum v1 score (see [Trust score signals](#trust-score-signals)) computed from real verification results, registry status, and account age — not hardcoded placeholders
- **Community Scam Registry**: Report intake with a two-person confirmation rule (one analyst endorses, a different analyst confirms) before a flag goes live; confirmed flags propagate to the scan cache and anchor on-chain via the oracle
- **Public API**: Fastify-based REST API with per-key-tier rate limiting, CORS, and audit logging — scores, pre-transaction scan, registry, certification (incl. KYC), claims, and signed partner webhooks

## Architecture

```mermaid
graph TB
    subgraph Stellar["Stellar Network"]
        LEDGER[Horizon]
        SOROBAN[Soroban RPC]
    end

    subgraph Processes["Separate processes — src/index.ts, workers.ts, indexer-runner.ts"]
        IDX[Indexer]
        API[Fastify API]
        WRK[BullMQ Workers]
    end

    subgraph Core["Domain modules"]
        VER[Verification]
        SCORE[Scoring Engine]
        REG[Registry]
        SAFE[Safety Net / Oracle]
    end

    subgraph Data["PostgreSQL + TimescaleDB · Redis"]
        DB[(Data Store)]
        CACHE[(Scan/Score Cache)]
    end

    subgraph Consumers
        EXT[Scanner Extension]
        DASH[Dashboard]
        PARTNERS[Partner Integrations]
    end

    LEDGER --> IDX
    SOROBAN --> IDX
    IDX --> DB
    IDX -->|score-recompute jobs| WRK

    WRK --> VER
    VER -->|fetch WASM / effects / payments| SOROBAN
    VER -->|fetch account data| LEDGER
    VER --> DB

    WRK --> SCORE
    SCORE --> DB
    SCORE --> CACHE

    REG --> DB
    REG -->|confirmed flag| CACHE
    REG -->|anchor_flag| SAFE
    SAFE -->|oracle tx: anchor_flag, set_coverage| SOROBAN

    API --> DB
    API --> CACHE
    API --> EXT
    API --> DASH
    API --> PARTNERS
```

A deeper walkthrough — request lifecycle, data model, queues, indexers, scoring pipeline, registry and safety-net flows, security controls — is in [ARCHITECTURE.md](./ARCHITECTURE.md).

### Module layout

```
src/
├── index.ts          # API process entry point (npm run dev / npm start)
├── workers.ts        # BullMQ worker process entry point (npm run workers)
├── indexer-runner.ts # indexer process entry point (npm run indexer)
├── api/              # Fastify app, routes, auth/rate-limit/audit/error middleware, openapi.yaml
├── indexer/          # Horizon payment stream, Soroban event poller, backfill, account-age and reserve-attestation storage
├── verification/     # static/ (WASM inspection), behavioral/ (Horizon-based monitors), reserves/, kyc/ (manual + Persona)
├── scoring/          # signal weights, score engine, score history (Timescale), verdict thresholds
├── registry/         # report intake, two-person review, confirmed-flag propagation
├── safetynet/        # insurance claims, fund tracing, exchange alerts, oracle contract calls
└── shared/           # config (env), db (knex), redis, queues, logger, errors, API keys, SSRF guard, webhook signing, Stellar clients
db/
├── migrations/       # knex migrations (TypeScript)
├── migrate.ts        # npm run migrate / migrate:rollback / migrate:make
└── seed.ts           # npm run seed — creates an admin user + API key
```

## Tech Stack

| Component     | Technology                                               |
| ------------- | -------------------------------------------------------- |
| Runtime       | Node.js 24 LTS, TypeScript (strict), Fastify 5           |
| Data store    | PostgreSQL + TimescaleDB (`score_history` hypertable)    |
| Cache / queue | Redis, BullMQ                                            |
| Blockchain    | `@stellar/stellar-sdk` (Horizon + Soroban RPC)           |
| Validation    | Zod                                                      |
| Testing       | Vitest (unit + integration against local Postgres/Redis) |

## Trust score signals

`src/scoring/signals.ts` — a v1, auditable weighted sum (**not calibrated against real scam-vs-legitimate outcome data yet**):

| Signal              | Weight | Source                                                      |
| ------------------- | ------ | ----------------------------------------------------------- |
| Registry flags      | 0.25   | Confirmed community scam reports (registry two-person rule) |
| Contract verified   | 0.20   | Static analysis outcome (real fetched WASM)                 |
| Reserve ratio       | 0.20   | Attested reserves vs. issued supply                         |
| KYC status          | 0.15   | Team identity verification decision                         |
| Liquidity stability | 0.10   | Behavioral monitor: liquidity drain check                   |
| Account age         | 0.10   | Cached Horizon account first-seen date                      |

A subject with no data for a given signal gets a neutral prior (50/100), not a penalty.

## Prerequisites

| Tool                       | Version                                                                                                                |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Node.js                    | 24 LTS (see [`.nvmrc`](./.nvmrc); `nvm use` picks it up)                                                               |
| npm                        | 11 (bundled with Node 24; pinned as `packageManager` in `package.json`)                                                |
| Docker + Docker Compose v2 | any recent version — runs Postgres/TimescaleDB (`timescale/timescaledb:2.32.2-pg16`) and Redis (`redis:7.4.12-alpine`) |

## Getting started

From a fresh clone:

```bash
nvm use                       # Node 24 from .nvmrc
cp .env.example .env          # local-dev defaults; no real secrets needed
docker compose up -d          # Postgres (TimescaleDB) + Redis
npm ci
npm run migrate               # apply all migrations
npm run seed                  # creates an admin user + prints an API key (shown once)
npm run dev                   # API server on http://localhost:4000
```

Check it's up: `curl http://localhost:4000/health` → `{"status":"ok","db":true,"redis":true}`.

The seeded key has every scope (`admin:api-keys`, `registry:review`, `certification:decide`, `claims:review`) and the `internal` rate-limit tier. Pass it as the `x-api-key` header. `admin:api-keys` is required to provision additional keys via `POST /v1/admin/api-keys`. `npm run seed -- you@example.com` seeds a different email.

### Running each process

The API, workers, and indexer are separate processes so ingestion/scoring load never competes with request latency. Run each in its own terminal as needed:

| Command                      | Entry point             | What it does                                                                                              |
| ---------------------------- | ----------------------- | --------------------------------------------------------------------------------------------------------- |
| `npm run dev`                | `src/index.ts`          | Fastify API on `PORT` (default 4000), with reload                                                         |
| `npm run workers`            | `src/workers.ts`        | Processes the `score-recompute`, `registry-propagation`, `alert-dispatch`, and `claim-tracing` queues     |
| `npm run indexer`            | `src/indexer-runner.ts` | Streams Horizon payments; polls Soroban events for the configured contract IDs (disabled if none are set) |
| `npm run build && npm start` | `dist/src/index.js`         | Compiled API (production-style)                                                                           |

Without `npm run workers`, jobs are enqueued but not processed (e.g. a confirmed registry flag won't propagate to the scan cache). The indexer talks to the Horizon/Soroban endpoints in `.env` (testnet by default).

### Pointing the Frontend at a local Backend

The Frontend apps read the API base URL from their own env files — set them to this server:

```bash
# Astraguard/Frontend
# apps/dashboard/.env.local
NEXT_PUBLIC_API_URL=http://localhost:4000
# apps/extension/.env.local
VITE_API_URL=http://localhost:4000
```

CORS reflects any origin outside production, so no extra Backend config is needed locally. (The dashboard's `.env.example` also lists `NEXT_PUBLIC_WS_URL=ws://localhost:4000/ws`; this backend does not serve a WebSocket endpoint yet.)

## Configuration

All configuration is environment variables, validated at startup by [`src/shared/config.ts`](./src/shared/config.ts) — the process refuses to start if a required variable is missing or malformed. [`.env.example`](./.env.example) lists every variable with safe local-dev values.

| Variable                      | Required          | Default                                    | What it does                                                                                                                                                                                     | Secret                             |
| ----------------------------- | ----------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------- |
| `NODE_ENV`                    | no                | `development`                              | `development`, `test`, or `production`. Production uses JSON logs and enforces `CORS_ORIGINS`                                                                                                    | no                                 |
| `PORT`                        | no                | `4000`                                     | API listen port                                                                                                                                                                                  | no                                 |
| `LOG_LEVEL`                   | no                | `info`                                     | pino level: `fatal`, `error`, `warn`, `info`, `debug`, `trace`                                                                                                                                   | no                                 |
| `DATABASE_URL`                | **yes**           | —                                          | Postgres connection string (TimescaleDB extension used for `score_history` when available)                                                                                                       | **yes** (contains the DB password) |
| `REDIS_URL`                   | no                | `redis://localhost:6379`                   | Redis for the scan/score cache and BullMQ queues                                                                                                                                                 | yes, if it contains a password     |
| `STELLAR_NETWORK`             | no                | `testnet`                                  | `testnet` or `mainnet`; selects the network passphrase for oracle transactions and contract-spec parsing                                                                                         | no                                 |
| `HORIZON_URL`                 | **yes**           | —                                          | Horizon endpoint (indexer, behavioral checks, account age, fund tracing, oracle account loading)                                                                                                 | no                                 |
| `SOROBAN_RPC_URL`             | **yes**           | —                                          | Soroban RPC endpoint (event polling, contract WASM fetch, oracle transaction submission)                                                                                                         | no                                 |
| `ORACLE_PUBLIC_KEY`           | no                | empty                                      | Parsed but not currently used — the oracle's public key is derived from `ORACLE_SECRET_KEY`                                                                                                      | no                                 |
| `ORACLE_SECRET_KEY`           | no                | empty                                      | Stellar secret key (`S…`) that signs oracle contract calls. **Dev/testnet only**; empty = oracle calls no-op                                                                                     | **yes**                            |
| `API_KEY_SALT`                | **yes**           | —                                          | Salt mixed into the SHA-256 hash of every API key. Changing it invalidates all issued keys                                                                                                       | **yes**                            |
| `KYC_PROVIDER_API_KEY`        | no                | empty                                      | Persona API key. With `KYC_PROVIDER_TEMPLATE_ID` set, KYC submissions are sent to Persona; otherwise manual review only                                                                          | **yes**                            |
| `KYC_PROVIDER_BASE_URL`       | no                | empty (→ `https://withpersona.com/api/v1`) | Override the Persona API base URL                                                                                                                                                                | no                                 |
| `KYC_PROVIDER_TEMPLATE_ID`    | no                | empty                                      | Persona inquiry template ID                                                                                                                                                                      | no                                 |
| `KYC_PROVIDER_WEBHOOK_SECRET` | no                | empty                                      | Secret for verifying Persona webhook signatures. The verification code exists, but no HTTP route receives Persona webhooks yet                                                                   | **yes**                            |
| `REGISTRY_ANCHOR_CONTRACT_ID` | no                | empty                                      | `registry-anchor` contract ID (Astraguard/Contracts). Empty = confirmed flags aren't anchored on-chain (no-op + warning); also enables Soroban event polling                                     | no                                 |
| `INSURANCE_POOL_CONTRACT_ID`  | no                | empty                                      | `insurance-pool` contract ID. Empty = coverage calls no-op; polled by the indexer when `REGISTRY_ANCHOR_CONTRACT_ID` is also set                                                                 | no                                 |
| `EXCHANGE_ALERT_WEBHOOK_URL`  | no                | empty                                      | Generic webhook that receives exchange-compliance alerts for confirmed registry flags. Empty = alerts are logged, not sent                                                                       | yes, if the URL embeds a token     |
| `CORS_ORIGINS`                | **in production** | empty                                      | Comma-separated allowed origins. Required when `NODE_ENV=production` (startup fails otherwise); ignored elsewhere (any origin is reflected)                                                      | no                                 |
| `TRUST_PROXY`                 | no                | empty                                      | Proxy addresses to trust for `X-Forwarded-For` (IP/CIDR list or `loopback`). Hop counts like `1` are no longer supported by Fastify and are treated as "trust no proxy" (with a startup warning) | no                                 |

Never commit a real `.env`; it's in `.gitignore`. Production secrets belong in your deployment's secret store.

## API

- **Spec:** [`src/api/openapi.yaml`](./src/api/openapi.yaml) (OpenAPI 3.0) is the contract with the Frontend's generated api-client. CI lints it (`npm run check:openapi`) and fails if a Fastify route is missing from it (`npm run check:routes`).
- **Browse it locally:** `npx @redocly/cli preview-docs src/api/openapi.yaml` (or `npx @redocly/cli build-docs src/api/openapi.yaml` for a static HTML file).
- **Auth:** send an API key in the `x-api-key` header. Read-only scoring/scan/registry-list endpoints are public; filing reports, claims, certifications, and webhooks needs any valid key; review/decision/admin endpoints need a specific scope.
- **Rate limits:** per API key (or per client IP when anonymous), per minute: `standard` 100 (also anonymous), `partner` 500, `internal` 1000. Exceeding it returns `429` with `retry-after`.
- **Errors:** `{ "error": "<CODE>", "message": ... }` with the matching HTTP status (e.g. `VALIDATION_ERROR` 400, `UNAUTHORIZED` 401, `NOT_FOUND` 404, `CONFLICT` 409, `RATE_LIMITED` 429).

## Running checks

These are exactly what CI runs (`.github/workflows/backend-ci.yml`), with Postgres + Redis from `docker compose up -d`:

```bash
npm run format:check     # fix with: npm run format
npm run lint
npm run typecheck
npm run migrate && npm run migrate:rollback && npm run migrate   # migrations must be reversible
npm test                 # unit tests: every test/**/*.test.ts except *.integration.test.ts — no services needed
npm run test:integration # test/**/*.integration.test.ts against the real HTTP layer + local Postgres/Redis
npm run build
npm run check:openapi
npm run check:routes
```

`npm run test:all` runs both suites; `npx vitest run test/scoring.test.ts` runs one file. Tests never call Horizon, Soroban RPC, Persona, or any other external service.

## Project status

Pre-mainnet; runs against Stellar **testnet**. In particular:

- Trust-score weights and verdict thresholds are **uncalibrated placeholders** (tracked in #6).
- The oracle signs with a secret key from an environment variable — acceptable for dev/testnet only; a KMS/HSM-backed signer is a hard requirement before mainnet (#5).
- Oracle contract calls silently no-op when contract IDs are unset, including in production (#8).
- No independent security audit has been done.

## Known limitations

- **Contract IDs aren't configured by default.** `REGISTRY_ANCHOR_CONTRACT_ID` / `INSURANCE_POOL_CONTRACT_ID` are unset out of the box, so oracle calls (`safetynet/oracle.ts`) log a warning and return a no-op tx hash instead of failing.
- **Scoring weights and thresholds are provisional** (`scoring/signals.ts`, `scoring/thresholds.ts`) — not calibrated against labeled outcomes.
- **Behavioral/static checks are real but heuristic**, not a substitute for a manual audit — see the `details` field each check returns for exactly what was and wasn't inspected.
- **KYC provider is optional.** With `KYC_PROVIDER_API_KEY` and `KYC_PROVIDER_TEMPLATE_ID` set, submissions go to Persona and the API request waits (up to 30s) for an auto-verdict; `needs_review`, timeouts, and provider errors fall back to manual analyst review. Without them, every submission is manual. Persona webhook handling (`handlePersonaWebhook`) exists but isn't exposed on a route yet.
- **Oracle key is loaded from env** (`ORACLE_SECRET_KEY`) for dev/testnet. Production requires swapping `shared/stellar.ts#loadOracleKeypair` for a KMS/HSM-backed signer.
- **Indexer cursors aren't persisted yet** — the Horizon stream starts from `now` on every restart and the Soroban poller keeps its cursor in memory.

## Contributing / Drips Wave

Contributions are welcome — this repo takes part in the [Stellar Wave on Drips](https://www.drips.network/wave).

1. Pick an open issue labelled `good first issue` or `help wanted`; each lists scope, files, and acceptance criteria.
2. **Get assigned through Drips Wave before you start.**
3. Read [CONTRIBUTING.md](./CONTRIBUTING.md) (local checks, test and migration rules) and open a PR with `Closes #<issue>`.

Please follow the [Code of Conduct](./CODE_OF_CONDUCT.md). Report vulnerabilities privately as described in [SECURITY.md](./SECURITY.md) — never in a public issue.

## License

[Apache-2.0](./LICENSE)
