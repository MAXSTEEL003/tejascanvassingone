# Phase 9 handover · Backup restoration and disaster recovery

**Production remains on hold.** Continue the audit on `release/tejas-production-readiness` in MAXSTEEL003/tejascanvassingone. Read [AGENTS.md](AGENTS.md) first. Fetch branches, inspect status, stashes and recent history, and preserve unfinished work. Follow the Home/Office resume instructions when applicable. Verify the branch includes Phase 8A with `git merge-base --is-ancestor b71cef0 HEAD`. Never reset a newer checkout to that baseline.

## Prompt for the next Codex session

> Read AGENTS.md and PHASE9_HANDOVER.md. Continue Phase 9 from the synthetic restore drill. Reproduce the tests below and investigate the remaining recovery gaps in isolation. Report severity, evidence, proposed fixes and blockers before making application changes. Preserve all existing records and local work. No production access, live notifications, billing changes, deployments, merges to main or Phase 10 work. Keep the cancelled ledger repair disabled.

## What is known

Phase 7B hardened grouped orders and payments. Phase 8A fixed missing invoice totals and passed 29 regression tests, the emulator suite, TypeScript and the build. The owner previously identified test imports and Patti clearances and reported no genuine arrivals or payments at that time. This history cannot establish the current state or authorize deletions. Preserve all POs. **Never run the cancelled 125-entry ledger backfill.**

Phase 9 passed two [backup tests](tests/phase7_backup_test.py) and a [synthetic restore drill](tests/phase9_restore_test.py). The drill uses the [exporter's](scripts/phase7_backup.py) save function, verifies the archive checksum and detects a truncated copy. It creates four documents, including nested history, rejects replay with HTTP 409 and compares the fields at each path. This covers one atomic batch. It does not verify live collection discovery, a real archive, or recovery across batches.

## Reproduce from the repository root

Use Python 3 and Java 21 with a dedicated local Firestore emulator. No credentials, private files or application server are needed. If the emulator JAR is absent, use the Firebase CLI to install it with `firebase setup:emulators:firestore` and substitute the installed JAR path below. Use a free port 18371. If occupied, stop here and identify the existing service without terminating it.

In terminal one, start a disposable emulator and wait for the API endpoint.

```bash
java -jar /tmp/tejas-firebase-emulators/cloud-firestore-emulator-v1.22.0.jar --host 127.0.0.1 --port 18371 --project_id demo-drill
```

In terminal two, run both checks. Expect two tests and one test respectively, each suite ending in OK. Stop only your own emulator with Ctrl+C afterward.

```bash
python3 -B tests/phase7_backup_test.py
python3 -B tests/phase9_restore_test.py
```

The drill generates its own temporary archive and randomized demo project. Never point it at an external service or substitute real records.

## Remaining work in priority order

1. **Verify backup completeness.** Inspect snapshot timing, pagination, nested collections under absent parents, resumability and export limits. Test typed references, timestamps, arrays, maps and financial relationships. Compare paths, counts and values independently.
2. **Test recovery failure modes.** Simulate corrupted archives, existing conflicting documents, partial batches and interruption. Prove no overwrite, safe restart and exact reconciliation of PO, ledger and payment history. Record elapsed recovery time.
3. **Prepare an owner-controlled private drill.** The private archive was created in Google Cloud Shell and was unavailable here. The owner should retain PRIVATE-firestore.json.gz and PRIVATE.sha256 outside Git, verify against a separately trusted digest and use an isolated offline copy. SHARE-audit.json lacks restore data. Never upload backups, audit rows, private logs or credentials. Request only sanitized totals and pass/fail results. Actual recovery remains unverified.
4. **Review wider recovery coverage.** Assess Authentication, Storage, indexes, rules and configuration separately. Confirm backup scheduling, point-in-time recovery, encryption, retention, off-site copies, acceptable data loss and recovery time. Earlier screenshots showed managed recovery disabled. Verify current status before making claims.
5. **Report before remediation.** Rank findings by severity and document evidence, remaining risks, recovery steps, zero production writes, branch, commit and local changes. Other release gates include historical reconciliation, authenticated staging, physical Home/Office sync, scheduler retries and deployed readiness routing. Obtain owner approval before corrective changes or Phase 10.
