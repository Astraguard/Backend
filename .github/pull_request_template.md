## What & why

<!-- What does this change, and why? -->

Closes #

## Checklist

- [ ] `npm run format:check`
- [ ] `npm run lint`
- [ ] `npm run typecheck`
- [ ] `npm test` — new/changed behaviour is covered by tests (no network: Horizon/Soroban/Persona/HTTP are mocked)
- [ ] `npm run test:integration` (with `docker compose up -d`)
- [ ] `npm run build`
- [ ] `npm run check:openapi` and `npm run check:routes` — `src/api/openapi.yaml` updated for any route/schema change
- [ ] New migrations are reversible (`npm run migrate && npm run migrate:rollback && npm run migrate`) and no merged migration was edited — or no migrations
- [ ] New env vars are added to `src/shared/config.ts`, `.env.example` and the README configuration table — or no new env vars
- [ ] No secrets, secret keys, API keys or real personal/KYC data in code, tests, fixtures, logs or this description

## API / security impact

<!-- Breaking API changes (Frontend api-client impact), auth/scope or rate-limit changes, SSRF/webhook/PII considerations. "None" is fine. -->
