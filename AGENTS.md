# Tejas Canvassing development

## Branches and releases

- Use both `development` and `approved-development` for new features, fixes, and testing. Start on `development` by default. Use `approved-development` for integration and final validation.
- Reserve `main` strictly for production deployments. Never commit directly to `main`. Merge into `main` or deploy to production only after code review and explicit user approval for that action. Report test results and any outstanding issues before requesting approval.
- Obtain explicit user approval before triggering any live notification.

## Scope and notification controls

- Ask before changing existing features, UI or workflows outside the user's explicit request. Preserve unrelated controls and behavior.
- Keep WhatsApp placement, retry, resend and draft actions free of browser prompts, alerts and confirmation modals. Verify contacts in the background, block ambiguous recipients and show non-blocking feedback. Preserve the explicit approval requirement for live test sends.

## Development safeguards

- Preserve existing features, Firebase security rules and authorization, buyer data isolation, Vercel configuration, and notification safeguards.
- Use the Firebase Emulator or explicitly isolated development resources for testing. Use synthetic data and simulated or mocked delivery. Do not use production Firebase credentials, real recipients, or live notification provider credentials for tests.
- Run `bash scripts/test-firebase-local.sh` from the checkout for Firestore rules and buyer privacy integration tests. See the README for prerequisites.
- For interactive previews in this project, prefer forwarding to Windows localhost with PowerShell and `ssh -N -o ExitOnForwardFailure=yes -o "ProxyCommand=$env:ComSpec /d /c codex.cmd tcp-tunnel --environment-id %n" -L 127.0.0.1:3000:127.0.0.1:<cloud-port> agent@<environment-id>`. Verify the current Cloud SSH host fingerprint, environment ID, and app port in each new chat. Use an isolated preview with synthetic data and dry-run notifications.

## Home and Office in Codex

- When the user starts or resumes development with Home or Office, run `bash scripts/resume.sh` from the repository root. Report the branch, commit and any blockers. Preserve local work, ignored files and stashes. If blocked, inspect the differences before taking further action.
- Before reporting a missing project file, check its path on the fetched development branch. Distinguish tracked files from local dependencies, credentials and private backups. Never commit private files.
- At handoff, commit and push only intended development changes to the development branch, verify the remote hash and report remaining local changes and pending work. Never force-push.
