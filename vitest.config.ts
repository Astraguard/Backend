import { defineConfig } from 'vitest/config';

/**
 * Shared test settings. Which files run is decided by vitest.workspace.ts:
 *   - unit:        every test/**\/*.test.ts except *.integration.test.ts (npm test)
 *   - integration: test/**\/*.integration.test.ts, needs Postgres + Redis (npm run test:integration)
 */
export default defineConfig({
  test: {
    environment: 'node',
    env: {
      NODE_ENV: 'test',
      // Matches docker-compose.yml's POSTGRES_DB — integration tests run against the same local
      // dev database, scoped by randomized emails/addresses per test rather than a separate DB.
      DATABASE_URL: 'postgres://astraguard:astraguard@localhost:5432/astraguard',
      REDIS_URL: 'redis://localhost:6379',
      // Tests must never reach Stellar. The `.invalid` TLD (RFC 2606) can never resolve, so an
      // accidental un-mocked Horizon/Soroban call fails fast instead of hitting testnet.
      HORIZON_URL: 'https://horizon.invalid',
      SOROBAN_RPC_URL: 'https://soroban-rpc.invalid',
      API_KEY_SALT: 'test-salt',
      // Pinned empty so values from a developer's local .env (dotenv never overrides variables
      // that are already set) can't make tests sign oracle transactions, call Persona, or post
      // exchange alerts.
      ORACLE_PUBLIC_KEY: '',
      ORACLE_SECRET_KEY: '',
      REGISTRY_ANCHOR_CONTRACT_ID: '',
      INSURANCE_POOL_CONTRACT_ID: '',
      KYC_PROVIDER_API_KEY: '',
      KYC_PROVIDER_BASE_URL: '',
      KYC_PROVIDER_TEMPLATE_ID: '',
      KYC_PROVIDER_WEBHOOK_SECRET: '',
      EXCHANGE_ALERT_WEBHOOK_URL: '',
      CORS_ORIGINS: '',
      TRUST_PROXY: '',
    },
  },
});
