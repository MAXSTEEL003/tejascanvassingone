# Tejas Canvassing development

- Base ongoing work on `release/tejas-production-readiness`. Keep `main` untouched. Obtain explicit user approval before merging into `main`, deploying to production, or triggering any live notification.
- Preserve existing features, Firebase security rules and authorization, buyer data isolation, Vercel configuration, and notification safeguards.
- Use the Firebase Emulator or explicitly isolated development resources for testing. Use synthetic data and simulated or mocked delivery. Do not use production Firebase credentials, real recipients, or live notification provider credentials for tests.
- Run `bash scripts/test-firebase-local.sh` from the checkout for Firestore rules and buyer privacy integration tests. See the README for prerequisites.
- For interactive previews in this project, prefer forwarding to Windows localhost with PowerShell and `ssh -N -o ExitOnForwardFailure=yes -o "ProxyCommand=$env:ComSpec /d /c codex.cmd tcp-tunnel --environment-id %n" -L 127.0.0.1:3000:127.0.0.1:<cloud-port> agent@<environment-id>`. Verify the current Cloud SSH host fingerprint, environment ID, and app port in each new chat. Use an isolated preview with synthetic data and dry-run notifications.
