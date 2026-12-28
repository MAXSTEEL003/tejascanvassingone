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

config_dir=$(mktemp -d)
cp firestore.rules "$config_dir/firestore.rules"
printf '%s\n' '{"firestore":{"rules":"firestore.rules"},"emulators":{"firestore":{"host":"127.0.0.1","port":19583,"websocketPort":19584},"hub":{"port":19585},"logging":{"port":19586}}}' > "$config_dir/firebase.json"
npm exec --yes --package=firebase-tools@15.40.0 -- firebase emulators:exec \
  --config "$config_dir/firebase.json" --project demo-tejas-development --only firestore \
  'env -i PATH="$PATH" NODE_ENV=test FIRESTORE_EMULATOR_HOST="$FIRESTORE_EMULATOR_HOST" bash -ec "
    node_modules/.bin/tsx tests/firestoreRulesEmulator.test.ts
    node_modules/.bin/tsx tests/arrivalTransactions.test.ts
    node_modules/.bin/tsx tests/orderPlacement.test.ts
    node_modules/.bin/tsx tests/supplierPortalSyncEmulator.test.ts
    node_modules/.bin/tsx tests/credentialStore.test.ts
    node_modules/.bin/tsx tests/phase10Access.test.ts
    node_modules/.bin/tsx tests/offlineReceipts.test.ts
    node_modules/.bin/tsx tests/notificationPlacementEmulator.test.ts
    node_modules/.bin/tsx tests/buyerPrivacyAndMyOrders.test.ts
    node_modules/.bin/tsx tests/historicalBuyerOwnership.test.ts
  "'
