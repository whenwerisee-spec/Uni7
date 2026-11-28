# Security & Data Provenance Notice

## Repository profile import is disabled by default

The repository profile in `server/services/repoProfile.ts` contains historical seed values, wallet identifiers, banking destination metadata, holdings claims, identity/profile fields, and dossier material. These values are not independently verified by the application and must not be treated as proof of ownership, live balances, bank connectivity, settlement, KYC status, or custody.

The code now requires the explicit environment setting:

`UNIFIED7_REPO_PROFILE_IMPORT=enabled`

before the repository-profile import path can seed its records. This is intentionally off by default. Enabling it is not recommended until the seed dataset has been reviewed, scrubbed of private data, and replaced with authenticated, independently verifiable source records.

## Ledger safety

The import workflow rejects requests to fund ledger balances from repository seed amounts. Ledger balances must originate from authenticated deposit, reconciliation, or other evidence-backed workflows—not source-code constants or screenshots.

## Public-repository privacy

This repository has been public. Removing data from the current branch does not erase prior Git history, forks, cached copies, or downloaded archives. Treat any exposed credentials as compromised and rotate them through the provider's own security process. For personal and banking details, make the repository private immediately and plan a coordinated history rewrite after reviewing forks, clones, and deployment references.

Do not place private keys, seed phrases, API tokens, passwords, MFA recovery codes, or full account/card details in source code, issues, commits, logs, or screenshots.

## Deployment note

This change is a reviewable code proposal only. It does not alter a deployed service, database, account, secret, wallet, or financial record.
