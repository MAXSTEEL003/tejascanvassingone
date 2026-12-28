# Business feature release candidate

Use `release/tejas-business-features` on both workstations. This candidate combines the business changes through `ad9a0f3` with the production verification tag from `d78668f`. The separate readiness branch and PR #3 include later access changes. Keep those separate for review. Automatic Vercel deployment is disabled for this branch.

## Before promotion

- Verify offline order capture and reconnect, grouped POs, arrivals, ledger balances, invoice payments, analytics and the weekly backup reminder with synthetic data. The reminder does not create a backup.
- Confirm Google and password admin sign-in in an isolated environment. Provision a private admin password or hash and a stable private session signing key. Replace any published defaults. Plan for sign-in again after rotation.
- Check Firebase project isolation, service account configuration, Firestore rules and indexes together. Earlier staff permissions remain broader than the later readiness branch. Confirm test accounts cannot access production. Do not import legacy test credentials.
- Verify CRON_SECRET for notification recovery and META_APP_SECRET for WhatsApp callbacks before relying on them. Keep external delivery disabled in testing.
- Take a fresh private backup and verify restoration in isolation. Do not run historical repairs or the cancelled 125-entry batch. Confirm rollback compatibility with queued orders and existing records.
- Review CI and obtain explicit release approval before merging or deploying. Never commit private exports or credentials.
