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
