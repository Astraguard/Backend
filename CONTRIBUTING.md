# Contributing

Thanks for helping make Stellar safer. This guide covers how to pick up work, set up the repo, and get a PR merged. By participating you agree to our [Code of Conduct](./CODE_OF_CONDUCT.md).

## Picking up an issue (Drips Wave)

1. Find an open issue labelled `good first issue` or `help wanted`. Each one lists its scope, files involved, acceptance criteria and how to test it.
2. **Get assigned via [Drips Wave](https://www.drips.network/wave) before you start.** Unassigned PRs for Wave issues may be closed so two people don't do the same work.
3. One issue per PR. If you find something out of scope, open a new issue instead of widening the PR.
4. Questions about scope? Ask on the issue before writing code.

Issues labelled `maintainer-only` need infrastructure or decisions outside this repo and aren't available through the Wave.

Security vulnerabilities must **not** go in public issues — see [SECURITY.md](./SECURITY.md).

## Setup

Requires Node 24 (see `.nvmrc`), npm 11 (bundled with Node 24), and Docker with Compose v2.

```sh
nvm use
cp .env.example .env
docker compose up -d   # Postgres/TimescaleDB on :5432, Redis on :6379
npm ci
npm run migrate
npm run seed           # prints an admin API key (shown once)
npm run dev            # API on http://localhost:4000
```

Use `npm ci`, not `npm install`, unless you are deliberately changing dependencies. If you add or upgrade one, commit the updated `package-lock.json` — CI installs with `npm ci` and fails if the lockfile is out of date. Stay on npm (no pnpm/yarn lockfiles).

Run `npm run workers` and `npm run indexer` in other terminals when your change touches queues or ingestion; see the [README](./README.md#running-each-process).

To reset your local database: `docker compose down -v && docker compose up -d && npm run migrate`.

## Required local checks

Run all of these before pushing — they're exactly what CI runs, and a PR can't merge unless they pass (Postgres and Redis must be up via `docker compose up -d`):

```sh
npm run format:check     # fix with: npm run format
npm run lint
npm run typecheck
npm run migrate && npm run migrate:rollback && npm run migrate
npm test
npm run test:integration
npm run build
npm run check:openapi
npm run check:routes
```

Not accepted as fixes for a failing check: skipping (`.skip`, `.todo`), deleting or narrowing tests; removing test files from the run; blanket `eslint-disable`; `@ts-ignore` / `@ts-expect-error` / `any` to silence types; loosening lint rules or CI steps; or weakening auth, rate limits, the SSRF guard or webhook signature checks to make a test pass. A single targeted disable is OK only with a comment explaining why.

## Tests

Tests use [Vitest](https://vitest.dev/) and live in `test/`. Files are picked up by name — there is no list to update:

| Suite       | Files                                    | Command                    | Needs                                      |
| ----------- | ---------------------------------------- | -------------------------- | ------------------------------------------ |
| Unit        | `test/**/*.test.ts` (except integration) | `npm test`                 | nothing                                    |
| Integration | `test/**/*.integration.test.ts`          | `npm run test:integration` | `docker compose up -d` + `npm run migrate` |

Run one file with `npx vitest run test/scoring.test.ts`, or watch with `npm run test:watch`.

Expectations:

- **Every bug fix needs a test that fails without the fix. Every feature needs tests for its behaviour,** including error and permission cases.
- **No network.** Unit tests must mock Horizon, Soroban RPC, Persona, partner/exchange webhooks, DNS and any other HTTP (`vi.mock`, `vi.spyOn(globalThis, 'fetch')`, or the stubbable `dns` object in `src/shared/dns-resolver.ts`). The test config points Stellar URLs at `.invalid` hosts and blanks oracle/Persona/alert variables, so an un-mocked call fails instead of reaching testnet.
- **Integration tests** may use only the local compose (or CI service) Postgres and Redis. They share the dev database, so create your own users/addresses with random suffixes rather than relying on a clean DB.
- Never commit real secrets, secret keys, API keys or real personal data — use obviously fake values (`test-salt`, `GTEST...`, `@test.dev` emails).

## API changes

`src/api/openapi.yaml` is the contract the Frontend generates its api-client from.

- **Every new or changed route** needs a matching spec entry (path, method, parameters, request body, responses including errors, and `security: []` if public) **and an integration test**. `npm run check:routes` fails if a route path is missing from the spec.
- Keep zod schemas and the spec in sync — field names, required fields, enums and limits.
- Call out breaking changes in the PR description so the Frontend can follow.

## Database migrations

- Create migrations with `npm run migrate:make -- <short_name>` (TypeScript files in `db/migrations/`).
- **Every migration must be reversible**: implement `down` so `migrate:rollback` cleanly undoes `up`. CI runs migrate → rollback → migrate.
- **Never edit a migration that has been merged** — add a new one instead.
- Don't put real data (emails, addresses, KYC details) in migrations or seeds.

## Configuration

A new environment variable must be added to `src/shared/config.ts` (with zod validation), `.env.example` (placeholder value, marked secret if it is one) and the README's configuration table in the same PR.

## Opening a PR

- Branch from `main`; keep the PR focused on one issue.
- Fill in the PR template, and include **`Closes #<issue>`** so the issue closes on merge.
- Conventional-style commit messages are preferred (`fix(registry): ...`, `feat(api): ...`, `test(safetynet): ...`, `docs: ...`).
- Keep the branch up to date with `main` and make sure CI is green.

## Review

Maintainers aim to give a **first response within 48 hours** of a PR being opened. Address review comments with new commits (don't force-push during review), then re-request review. PRs inactive for 14 days after changes were requested may be closed or reassigned.

## Project status

This is pre-mainnet software running on Stellar testnet. Scoring weights are uncalibrated and the oracle key is env-based for dev only — don't describe either as production-ready in code, docs or PRs.
