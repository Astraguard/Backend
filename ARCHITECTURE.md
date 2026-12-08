# Architecture

How the Astraguard backend works today, as implemented. Things that exist in code but are not wired up yet are called out explicitly as **not yet wired**. For setup and configuration see the [README](./README.md).

> Pre-mainnet / testnet. Scoring weights and thresholds are uncalibrated placeholders; the oracle key comes from an env var (dev/testnet only).

## 1. Processes

Three independent Node processes share one codebase, one Postgres database, and one Redis:

| Process | Entry point                       | Responsibility                                                |
| ------- | --------------------------------- | ------------------------------------------------------------- |
| API     | `src/index.ts` → `src/api/app.ts` | Fastify HTTP API on `PORT`                                    |
| Workers | `src/workers.ts`                  | BullMQ consumers for the four queues in `src/shared/queue.ts` |
| Indexer | `src/indexer-runner.ts`           | Horizon payment stream + Soroban event poller                 |

```mermaid
graph LR
    subgraph Stellar
        H[Horizon]
        R[Soroban RPC]
    end
    subgraph Contracts["Astraguard/Contracts"]
        RA[registry-anchor]
        IP[insurance-pool]
    end
    IDX[Indexer] -->|stream payments / poll events| H
    IDX --> R
    IDX -->|score-recompute| Q[(Redis / BullMQ)]
    API[API] --> PG[(Postgres + Timescale)]
    API --> C[(Redis cache)]
    API -->|registry-propagation, claim-tracing| Q
    Q --> W[Workers]
    W --> PG
    W --> C
    W -->|effects, payments, accounts| H
    W -->|signed oracle tx| R
    R --> RA
    R -.-> IP
    W -->|HMAC-signed POST| P[Partner webhooks]
    W -->|POST| X[Exchange alert webhook]
```

Each process loads and validates configuration once at import time (`src/shared/config.ts`); an invalid environment throws before anything starts. All three close Postgres, Redis, and queue connections on `SIGINT`/`SIGTERM`.

## 2. Request lifecycle (API)

Plugins and hooks are registered in `buildApp()` (`src/api/app.ts`) in this order:

1. **`@fastify/sensible`.**
2. **CORS (`@fastify/cors`)**: in production only the origins in `CORS_ORIGINS` are allowed (startup fails if it's empty); in development/test any origin is reflected.
3. **API key resolution** (`middleware/auth.ts`, global `onRequest` hook): if an `x-api-key` header is present, it is hashed as `sha256(rawKey + API_KEY_SALT)` (`shared/api-keys.ts`) and looked up in `api_keys` where `revoked_at IS NULL`. A match sets `req.apiKey = { id, ownerId, scopes, rateLimitTier }`. An unknown key is not rejected here; the request just continues as anonymous.
4. **Rate limiting (`@fastify/rate-limit`)**: applies to every route. The key is `key:<apiKeyId>` when authenticated, else `ip:<req.ip>`. Limits per minute come from the key's `rate_limit_tier`: `standard` 100 (also anonymous), `partner` 500, `internal` 1000. Counters are kept in process memory (no Redis store), so limits are per API process. `req.ip` honours `TRUST_PROXY` (IP/CIDR list or `loopback`; a bare hop count trusts no proxy, matching Fastify ≥ 5.12).
5. **Error handler** (`middleware/error-handler.ts`): every error response is `{ error: CODE, message }`.
   - `AppError` subclasses (`shared/errors.ts`) → their status and code (`NOT_FOUND` 404, `VALIDATION_ERROR` 400, `UNAUTHORIZED` 401, `CONFLICT` 409).
   - `ZodError` → 400 `VALIDATION_ERROR` with the issue list as `message`.
   - Other errors carrying a 4xx `statusCode` (rate limit, malformed JSON, ...) keep that status (`RATE_LIMITED` 429, `BAD_REQUEST` 400, ...).
   - Anything else → logged, then 500 `INTERNAL_ERROR` with a generic message.
6. **Audit log** (`middleware/audit-log.ts`, `onResponse`): every `POST`/`PUT`/`PATCH`/`DELETE` writes `{ method, route path, status_code, api_key_id, ip }` to `audit_logs`. Failures to write are logged, never surfaced to the caller.
7. **Routes.** Each handler validates `params`/`query`/`body` with zod. Auth is a `preHandler`: `requireApiKey()` needs any valid key, `requireApiKey('<scope>')` also needs that scope. Both throw `UnauthorizedError` (401), including for a missing scope.

### Routes

| Method & path                                                                                             | Auth                   | Notes                                                                                                     |
| --------------------------------------------------------------------------------------------------------- | ---------------------- | --------------------------------------------------------------------------------------------------------- |
| `GET /health`                                                                                             | public                 | Checks Postgres (`select 1`) and Redis (`PING`); `status` is `ok` or `degraded`                           |
| `GET /v1/scores/:assetOrContract`                                                                         | public                 | Redis cache `score:<subject>` for 60 s, else `computeScore`                                               |
| `GET /v1/scores/:assetOrContract/history`                                                                 | public                 | `since` (default 7 days ago) → `score_history` points                                                     |
| `POST /v1/scan`                                                                                           | public                 | Subject = `contractId ?? destination`; Redis cache `scan:verdict:<subject>` for 30 s, else `computeScore` |
| `GET /v1/registry?address=`                                                                               | public                 | Paginated (`limit` 1–100, default 50; `offset`); evidence is never returned                               |
| `POST /v1/registry`                                                                                       | any key                | File a report (status `pending`)                                                                          |
| `POST /v1/registry/:id/endorse` \| `confirm` \| `reject`                                                  | `registry:review`      | Two-person review (§6)                                                                                    |
| `POST /v1/certifications`                                                                                 | any key                | Runs the verification checklist synchronously (live Horizon/Soroban calls) and stores it                  |
| `GET /v1/certifications/:id`                                                                              | public                 |                                                                                                           |
| `POST /v1/certifications/:id/decide`                                                                      | `certification:decide` | `approved` / `rejected`                                                                                   |
| `POST /v1/certifications/:id/kyc`                                                                         | any key                | Records a KYC submission (§8)                                                                             |
| `POST /v1/certifications/:id/kyc/decide`                                                                  | `certification:decide` | Manual analyst verdict                                                                                    |
| `POST /v1/claims`, `GET /v1/claims/:id`                                                                   | any key                | §7                                                                                                        |
| `POST /v1/claims/:id/review` \| `decide`                                                                  | `claims:review`        | §7                                                                                                        |
| `POST /v1/webhooks`, `GET /v1/webhooks`, `DELETE /v1/webhooks/:id`, `POST /v1/webhooks/:id/rotate-secret` | any key                | Scoped to the caller's own webhooks (`owner_id`)                                                          |
| `GET`/`POST /v1/admin/api-keys`, `DELETE /v1/admin/api-keys/:id`                                          | `admin:api-keys`       | Issue (raw key returned once), list, revoke (soft delete)                                                 |

`src/api/openapi.yaml` is the published contract; CI fails if a registered route path is missing from it.

## 3. Data model

From `db/migrations/` (knex, all reversible, applied in filename order):

| Table                  | Purpose                                                                                                                                          |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `projects`             | Projects keyed by unique `issuer_address`; `coverage_status`, denormalized `latest_score`, `metadata`                                            |
| `certifications`       | Certification requests per project: `status`, `checklist` (jsonb of verification results), decision fields                                       |
| `users`                | Analysts/admins/partners by `email` with a `role`                                                                                                |
| `api_keys`             | Salted SHA-256 `key_hash` (raw keys never stored), `scopes` (text[]), `rate_limit_tier`, `revoked_at`                                            |
| `registry_reports`     | Scam reports: `target_address`, `category`, `evidence` (jsonb, never public), `status`, reporter/endorser/confirmer, `anchor_tx_hash`            |
| `claims`               | Safety-net claims: victim address, amount, asset, `evidence_hash`, `status`, `trace` (jsonb), `payout_tx_hash`                                   |
| `score_history`        | Time series of scores + per-signal breakdown; a TimescaleDB hypertable on `recorded_at` when the extension is available, a plain table otherwise |
| `indexer_cursors`      | Last-processed cursor per stream (table exists; **not yet wired**, see §5)                                                                       |
| `reserve_attestations` | Attested reserves vs. issued supply per project, with computed `ratio`                                                                           |
| `audit_logs`           | One row per mutating API request                                                                                                                 |
| `partner_webhooks`     | Partner callback `url`, subscribed `events`, `active`, HMAC `secret`                                                                             |
| `kyc_submissions`      | Team KYC submissions: `team_member_name`, `document_ref` (pointer, not the document), `status`, decision, `provider_inquiry_id`                  |
| `account_ages`         | Cached first-seen date per address (from Horizon's earliest operation)                                                                           |

Projects have no create endpoint; they are inserted directly into the database.

## 4. Queues and workers

Queues are declared in `src/shared/queue.ts` and consumed in `src/workers.ts`. All use the Redis at `REDIS_URL` with BullMQ defaults (no custom retry policy).

| Queue                  | Produced by                                                                                                                                 | Worker does                                                                                                                                                                                                                |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `score-recompute`      | Indexer: each Horizon payment (both `from` and `to`), each Soroban contract event. Also `backfillAddress` (**not yet wired** to any caller) | `recomputeAndPersist`: fetch and cache account age from Horizon if missing, `computeScore`, insert into `score_history`, update `projects.latest_score`; enqueue `alert-dispatch/score-drop` if the score fell ≥ 20 points |
| `registry-propagation` | `confirmReport` (registry two-person rule)                                                                                                  | `propagateConfirmedFlag` (§6)                                                                                                                                                                                              |
| `alert-dispatch`       | Jobs `score-drop` (scoring) and `registry-flag` (propagation)                                                                               | POST the job payload to active partner webhooks subscribed to `score_change` / `registry_flag`, re-checking each URL with the SSRF guard first and signing with HMAC; for `registry-flag` also `notifyExchanges`           |
| `claim-tracing`        | `fileClaim`                                                                                                                                 | `traceFunds` from the victim address, then save the hops to `claims.trace`                                                                                                                                                 |

Partners can subscribe to `claim_decision`, but nothing produces that event yet.

## 5. Indexers

- **Horizon** (`indexer/horizon.ts`): `payments().cursor('now').stream()`; each payment enqueues `score-recompute` for its sender and receiver. `saveCursor()` and the `indexer_cursors` table exist, but the cursor is **not yet persisted or loaded**, so a restart resumes from `now` and misses anything in between.
- **Soroban** (`indexer/soroban.ts`): polls `getEvents` every 5 s for the configured contract IDs, starting 100 ledgers back on first poll and then following the paging token in memory. It only runs when `REGISTRY_ANCHOR_CONTRACT_ID` is set (plus `INSURANCE_POOL_CONTRACT_ID` if set). Each event enqueues `score-recompute` for the contract.
- **Backfill** (`indexer/backfill.ts`): pages through up to 5×200 historical payments, records account age, enqueues a recompute. **Not yet wired**: no route, job, or script calls it.
- **Account age** (`indexer/account-age.ts`): Horizon's earliest operation approximates creation time; cached in `account_ages`. Live lookups only happen off the request path.
- **Reserves** (`indexer/reserves.ts`): stores attestations and reads the latest ratio. `recordAttestation` has **no caller yet**, so the reserve signal is inconclusive unless rows are inserted manually.

## 6. Scoring pipeline

`signals → engine → thresholds → history`:

1. **Signals** (`scoring/signals.ts`): six weighted signals summing to 1: `registryFlags` 0.25, `contractVerified` 0.20, `reserveRatio` 0.20, `kycStatus` 0.15, `liquidityStability` 0.10, `accountAge` 0.10. Startup throws if the weights don't sum to 1. **These are uncalibrated placeholders (#6).**
2. **Engine** (`scoring/engine.ts#computeScore`): database and cache reads only, never a live Stellar call, because it sits on the `/v1/scan` request path.
   - Registry: 0 if a `confirmed` report exists for the subject, else 100.
   - If the subject is a project's `issuer_address`: the latest certification checklist gives `contractVerified` (static analysis), `reserveRatio`, and `liquidityStability` (liquidity drain); the latest KYC record gives `kycStatus`. A check's `score` wins if present, otherwise pass → 100, fail → 0, inconclusive → neutral.
   - Account age: cached days / 180, capped at 100.
   - Missing data gets a neutral prior: 50 (70 for liquidity). The weighted sum is rounded to 2 decimals.
3. **Thresholds** (`scoring/thresholds.ts`): a confirmed flag forces `danger`; otherwise ≥ 70 `safe`, ≥ 40 `caution`, else `danger`. A drop of ≥ 20 points triggers an alert. `isCoverageEligible` (≥ 75, no flag) exists but has no caller yet.
4. **History** (`scoring/history.ts`): only the worker path (`recomputeAndPersist`) writes `score_history`; API reads are cached but not persisted.

### Verification checklist (input to scoring)

`runCertificationChecklist` (`verification/index.ts`), run on `POST /v1/certifications`:

- **static_analysis**: fetches the deployed WASM from Soroban RPC, reads function names from the contract spec (or raw WASM exports), and fails on known-risk names (`backdoor`, `self_destruct`, ...). Privileged-sounding names (`set_admin`, `mint`, `upgrade`, ...) stay `inconclusive` for human review.
- **liquidity_drain**, **admin_key_abuse** (signer/threshold churn), **wash_trading** (circular payments), **honeypot_pattern** (auth-revocable/clawback): Horizon-backed heuristics.
- **reserve_ratio**: the latest attestation must be ≥ 1.0.

## 7. Registry: report → review → propagation

1. `POST /v1/registry` files a `pending` report. `targetAddress` is currently any non-empty string (#2).
2. **Two-person rule** (`registry/review.ts`):
   - `endorse` requires `pending`, and the endorser must not be the reporter → `endorsed`.
   - `confirm` requires `endorsed`, and the confirmer must be neither the endorser nor the reporter → `confirmed`; enqueues `registry-propagation`.
   - `reject` works from any non-confirmed state.
   - Violations return 409. Status checks and updates are separate queries (not atomic).
3. **Propagation** (`registry/propagation.ts`, worker):
   - Overwrite the scan cache for the target with `danger` for 24 h.
   - Anchor `sha256(id:target:category:createdAt)` on-chain via `anchorRegistryFlag`. Only the hash is anchored; evidence stays off-chain.
   - Store `anchor_tx_hash`, then enqueue `alert-dispatch/registry-flag`.

## 8. Safety net and KYC

- **Claims** (`safetynet/claims.ts`): `filed → in_review → approved | rejected`, with 409 on invalid transitions. Filing enqueues `claim-tracing`. `recordPayout` (`approved → paid`) exists but has **no caller yet**; payout itself is meant to be a multisig transaction on-chain.
- **Tracing** (`safetynet/tracing.ts`): breadth-first walk of outgoing payments, up to 5 hops and 10 payments per address per hop. There is no global request budget (#3).
- **Exchange alerts** (`safetynet/exchange-alerts.ts`): POSTs `{ targetAddress, reason, dispatchedAt }` to `EXCHANGE_ALERT_WEBHOOK_URL`, or logs a warning when it's unset.
- **Oracle** (`safetynet/oracle.ts`): builds a Soroban `contract.call`, `prepareTransaction`, signs with `loadOracleKeypair()` (`ORACLE_SECRET_KEY`), submits, and polls up to 30 s for finality.
  - `anchorRegistryFlag` → `registry-anchor.anchor_flag(recordHash, category, timestamp)`.
  - `setCoverageStatus` → `insurance-pool.set_coverage(projectId, status)` (**no caller yet**).
  - A missing contract ID or key returns `'dev-noop-tx'` with a warning, in every environment (#8). The env-var signer is dev/testnet only (#5).
- **KYC** (`verification/kyc/`): `POST /v1/certifications/:id/kyc` stores a `pending` submission.
  - With `KYC_PROVIDER_API_KEY` + `KYC_PROVIDER_TEMPLATE_ID` set, it also creates a Persona inquiry (`reference-id` = `documentRef`) and polls up to 30 s within the request. `approved` → `verified`, `declined` → `rejected`; `needs_review`, timeout, and errors stay `pending` for an analyst.
  - Analysts decide via `/kyc/decide`.
  - `handlePersonaWebhook` (HMAC signature with a 5-minute timestamp tolerance) exists but **no route exposes it yet**.
  - `team_member_name` is stored in Postgres and returned in KYC responses.

## 9. Security controls

- **API keys**: random 24-byte keys; only `sha256(key + API_KEY_SALT)` is stored; revocation via `revoked_at`; scopes checked per route.
- **Rate limiting and proxy trust**: see §2. `TRUST_PROXY` should list the actual proxy addresses; a wildcard makes `X-Forwarded-For` spoofable.
- **CORS**: explicit allow-list (`CORS_ORIGINS`) required in production.
- **SSRF guard** (`shared/ssrf-guard.ts`, with `shared/dns-resolver.ts`):
  - At registration, partner webhook URLs must be `https`, must not be `localhost` or single-label hosts, and must not be literal IPs in loopback, private, link-local/metadata, CGNAT, documentation, multicast, reserved, IPv6 ULA/link-local, or IPv4-mapped ranges.
  - At dispatch, the hostname is resolved (A + AAAA) and every address is re-checked, which defends against DNS rebinding between registration and dispatch.
  - `dns-resolver.ts` exists so tests can stub resolution.
- **Webhook signing** (`shared/webhook-signing.ts`): `x-astraguard-signature: sha256=<HMAC-SHA256(secret, rawBody)>` over the exact body sent. Each webhook has its own 32-byte secret, shown once at registration and rotatable via `rotate-secret`; list responses never include it.
- **Audit log**: every mutating request is recorded (§2).
- **Secrets**: all come from the environment (`.env` is git-ignored). Tests pin oracle, contract, Persona, and alert variables to empty values and point Stellar URLs at `.invalid` hosts.
