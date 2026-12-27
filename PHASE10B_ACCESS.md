# Phase 10B · Staging checklist

One employee role covers the entire operations team. Stage the API, browser and Firestore rules together. Do not run these checks against production.

| Task | Employee access |
| --- | --- |
| Purchase orders | The Schedule panel shows a server-selected PO summary, line quantities, parties and buyer phone where available. Raw orders, directories and financial history stay private. |
| Loading, dispatch and arrivals | Create an immutable submission linked to an existing PO. Administrators review it under Arrival Entry and use the normal order workflow to post it. Mark reviewed only after checking for duplicates. |
| Schedule | Read schedules, change task status only. The assigned-task filter is for convenience. All employees have the same access. |
| Products | Update existing rates and stock under Rates. No product deletion or settings changes. |
| Payments, Patti, ledger, approvals, user management, backups, notifications, audit logs and analytics | Administrator only. No employee email or WhatsApp dispatch. Public storefront content remains public. |

## Before any release

1. Use synthetic accounts and dry-run notifications. Check existing staff provisioning for active private_staff records with a sessionVersion. Unversioned employees and email-only staff must sign in with provisioned credentials. No automatic migration is included.
2. Use a stable server-only AUTH_SECRET across instances. A successful password-admin login establishes a private_access/admin-tejas-01 version using the configured password record, server secret and ADMIN_SESSION_EPOCH. Old unversioned tokens require a fresh login. Confirm Google admin access separately. Keep an independent recovery account available.
3. For emergency suspension of the shared password admin, an authorized operator must set disabled to true on that private access document using trusted infrastructure. This blocks subsequent authenticated requests and protected Firestore access. Rotate the password and set a new unique ADMIN_SESSION_EPOCH on every instance. Retire old instances and revoke Firebase refresh tokens. Before lifting suspension, invalidate the stored version with a fresh unrelated value. Verify old sessions fail, then perform a fresh sign-in. Never reuse an old epoch.
4. A server environment change alone only affects processes that load the new configuration. Firestore cannot read server environment variables. Use the suspension procedure during rotation to close the interval before the next admin login synchronizes the version. ADMIN_LOGIN_DISABLED disables server password sign-in and server password tokens only. Google accounts require independent provider revocation and removal of their authorization in both API and rules. Revocation cannot retract already downloaded data.
5. In two isolated browser sessions check sign-in, denied URLs, revoked credentials, stale inventory edits, order summaries and review of all three submission types. Validate the actual approved contact fields and that staff cannot see financial data in schedule descriptions. Keep sensitive information out of shared schedules. Check the projection response size with representative synthetic data.

## Local reproduction

Use a clean checkout without dotenv files or production credentials. Follow README prerequisites. Run `bash scripts/test-firebase-local.sh` for Firestore rules, credential lifecycle, API access, placement, payments and buyer isolation. Run `node_modules/.bin/tsx --test --test-concurrency=1 tests/{mainAppSecurityAuth,firestoreRulesSecurity,reliableOrderNotificationsAndLogs,notificationDispatchResilience}.test.ts` in an isolated test environment. The release browser suite mocks verification and cannot certify deployed authentication. Phase 9 recovery and other release gates remain open.
