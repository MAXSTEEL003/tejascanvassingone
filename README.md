## Resume in Codex from either PC

Select `release/tejas-production-readiness` when starting a new task. Say **Home** or **Office** to run the project startup check. To run it directly use `bash scripts/resume.sh` in the repository root.

The check fetches branches and fast-forwards a clean development checkout. It stops for a different branch, local edits or unpushed commits. Keep unfinished sessions open until their intended changes are pushed. Compare the reported commit on both PCs. Stashes, ignored files, private backups and conversation history are outside this Git handoff.

<div align="center">
<img width="1200" height="475" alt="GHBanner" src="https://ai.google.dev/static/site-assets/images/share-ais-513315318.png" />
</div>

# Run and deploy your AI Studio app

This contains everything you need to run your app locally.

View your app in AI Studio: https://ai.studio/apps/111140c2-6bfc-41c5-8847-44e1ca53b1f2

## Run Locally

**Prerequisites:**  Node.js


1. Install dependencies:
   `npm install`
2. Run the app:
   `npm run dev`

## Local development baseline

Start from `release/tejas-production-readiness`. For Firebase integration tests, install Node.js 24, Java 21, and the locked dependencies with `npm ci`, then run:

```bash
bash scripts/test-firebase-local.sh
```

The first run downloads the pinned Firebase CLI and Firestore Emulator. The script uses a demo project and requires the checkout to have no `.env` file because the server gives that file precedence over environment variables. It runs the Firestore rules, buyer privacy, and historical ownership tests against the local emulator.

Use emulator or isolated development resources with synthetic records for interactive testing. Obtain explicit approval before merging into `main`, deploying to production, or sending any live notifications.

### Isolated release previews

Run `bash scripts/dev-isolated.sh` in a checkout without dotenv overrides. It selects a demo Firebase project, uses loopback emulator addresses, and enforces notification dry-run. The process starts the complete app shell. Data-dependent features require separately running the local emulators with synthetic data.

For a Cloud workspace, use the current environment's SSH tunnel to forward the review listener to Windows localhost. See the project instructions for the PowerShell command pattern.

### Release checks and notification recovery

The Release checks workflow runs the locked build, type checks, notification regressions, Firestore isolation tests and the Offline Orders flow at phone and desktop sizes in both themes. Require the **release-checks** job on the release branch before promotion.

Use `/livez` to check the process and `/readyz` to gate traffic on durable Firestore availability. The buyer-order API plans subsequent pages for two minutes using source references and immutable placement keys. It checks current ownership against each page's source documents. The first page and expired or invalid plans fall back to the legacy-compatible full scan.

Vercel's daily recovery remains a fallback. For an operational target of recovering eligible jobs within 15 minutes, run the existing authenticated recovery route every five minutes from a scheduler approved for that environment. Set `TEJAS_RECOVERY_BATCH_LIMIT` to a value from 1 to 25 based on throughput and monitor the backlog warning and job age. Use a staging project and mocked delivery to verify the schedule before enabling it against production.
