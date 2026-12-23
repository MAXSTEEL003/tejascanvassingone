#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
if [[ -e .env || -L .env || -e .env.local || -L .env.local || -e .env.development || -L .env.development || -e .env.development.local || -L .env.development.local ]]; then
  echo "Use an isolated checkout without dotenv files to keep production settings out of the preview." >&2
  exit 1
fi

exec env -i PATH="$PATH" PORT="${PORT:-4173}" \
  FORCE_PREVIEW_ISOLATION=true NOTIFICATION_DRY_RUN=true \
  PREVIEW_FIREBASE_PROJECT_ID=demo-tejas-review PREVIEW_FIREBASE_APP_ID=1:123:web:review \
  PREVIEW_FIREBASE_API_KEY=demo-review-key PREVIEW_FIREBASE_AUTH_DOMAIN=demo-tejas-review.firebaseapp.com \
  FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:19099 FIRESTORE_EMULATOR_HOST=127.0.0.1:18080 \
  VITE_FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:19099 VITE_FIRESTORE_EMULATOR_HOST=127.0.0.1:18080 \
  npm run dev
