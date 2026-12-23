#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

# The app loads .env with override enabled, so a local file could replace
# synthetic settings or point tests at real providers.
if [[ -e .env || -L .env ]]; then
  echo "Use a development checkout without a .env file for these emulator tests." >&2
  exit 1
fi

if [[ ! -x node_modules/.bin/tsx ]]; then
  echo "Run npm ci before starting emulator tests." >&2
  exit 1
fi

export npm_config_cache="${npm_config_cache:-/tmp/tejas-npm}"
export FIREBASE_EMULATORS_PATH="${FIREBASE_EMULATORS_PATH:-/tmp/tejas-firebase-emulators}"
export XDG_CONFIG_HOME="${XDG_CONFIG_HOME:-/tmp/tejas-firebase-config}"

config_args=()
if [[ -n "${TEJAS_FIREBASE_TEST_CONFIG:-}" ]]; then
  config_args=(--config "$TEJAS_FIREBASE_TEST_CONFIG")
fi

npm exec --yes --package=firebase-tools@15.40.0 -- firebase emulators:exec "${config_args[@]}" \
  --project demo-tejas-development --only firestore \
  'env -i PATH="$PATH" NODE_ENV=test FIRESTORE_EMULATOR_HOST="$FIRESTORE_EMULATOR_HOST" bash -ec "
    node_modules/.bin/tsx tests/firestoreRulesEmulator.test.ts
    node_modules/.bin/tsx tests/buyerPrivacyAndMyOrders.test.ts
    node_modules/.bin/tsx tests/historicalBuyerOwnership.test.ts
  "'
