# Security Policy

Astraguard Backend holds the most sensitive parts of Astraguard: the oracle that signs privileged contract calls, API keys, partner webhook secrets, KYC submissions, and the scam registry. We take reports seriously and appreciate responsible disclosure.

## Reporting a vulnerability

**Do not open a public issue, discussion, or pull request for a vulnerability.**

- **Primary channel: [GitHub Security Advisories](https://github.com/Astraguard/Backend/security/advisories/new).** This creates a private report visible only to maintainers.
- If you can't use GitHub Security Advisories, email `security@astraguard.io`.

Please include the affected component (file/route), reproduction steps or a proof of concept against a **local** instance, the impact you expect, and any suggested fix.

**Never include real secrets or personal data** in a report, issue, PR, log, or test fixture — no Stellar secret keys (`S…`), API keys, webhook secrets, Persona credentials, database URLs with passwords, or real KYC/PII. Use placeholders or redact them. If you believe a real secret has been exposed, say so in the private report and we'll rotate it.

## Response

- **Acknowledgement:** within 48 hours.
- **Status updates:** at least every 5 business days until resolved.
- **Disclosure:** coordinated with you after a fix is released; we're happy to credit you unless you prefer otherwise.

## Scope

In scope (this repository):

- **Public and partner API** (`src/api`): authentication, API-key scopes, rate limiting, CORS, input validation, error handling, audit logging.
- **Workers and queues** (`src/workers.ts`, `src/shared/queue.ts`): scoring jobs, registry propagation, alert dispatch, claim tracing.
- **Indexers** (`src/indexer`): Horizon/Soroban ingestion and anything that lets crafted on-chain data corrupt scores or exhaust resources.
- **Oracle signing** (`src/safetynet/oracle.ts`, `src/shared/stellar.ts`): key handling and the contract calls it signs.
- **Webhook handling**: partner webhook registration, the SSRF guard, HMAC signing and secret rotation, and Persona webhook verification.
- **KYC flow** (`src/verification/kyc`): submission storage, provider integration, and any exposure of submission data.
- **Registry and scoring integrity**: bypassing the two-person review rule, or forcing a score/verdict without the underlying data.

Out of scope:

- The Soroban contracts themselves — report those to [Astraguard/Contracts](https://github.com/Astraguard/Contracts/security/advisories/new).
- The dashboard, extension, and badge — report those to [Astraguard/Frontend](https://github.com/Astraguard/Frontend/security/advisories/new).
- Third-party services (Stellar Horizon/Soroban RPC, Persona) except for how this backend integrates with them.
- Known, documented pre-mainnet limitations: the env-var oracle signer for dev/testnet (#5) and uncalibrated scoring weights (#6). Ways to exploit them are still welcome.
- Denial of service through sheer traffic volume, findings that need a compromised host or a malicious maintainer, missing security headers without a demonstrated impact, and reports from automated scanners without a working proof of concept.

## Supported versions

The project is pre-mainnet and runs on Stellar testnet. Only the latest `main` branch is supported; fixes are not backported.
