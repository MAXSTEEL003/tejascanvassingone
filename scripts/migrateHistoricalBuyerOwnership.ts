import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";
import { getFirestore } from "firebase-admin/firestore";
import { getFirebaseAdminApp } from "../backend/firebaseTokenVerifier.js";
import {
  createAdminSdkOwnershipAdapter,
  rollbackHistoricalBuyerOwnershipMigration,
  runHistoricalBuyerOwnershipMigration,
} from "../src/server/historicalBuyerOwnershipMigration.js";
import type { AdminConfirmedOwnershipMapping } from "../src/utils/historicalBuyerOwnershipCore.js";

dotenv.config();

function parseArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && idx + 1 < process.argv.length) return process.argv[idx + 1];
  const prefix = `${flag}=`;
  const match = process.argv.find((a) => a.startsWith(prefix));
  return match ? match.slice(prefix.length) : undefined;
}

async function main() {
  const applyMode = process.argv.includes("--apply");
  const rollbackLogId = parseArg("--rollback");
  const confirmationsPath = parseArg("--confirmations");
  const runId = parseArg("--run-id") || `OWNMIG-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  const reason = parseArg("--reason") || "Historical buyer ownership audit and migration";
  const outputPath = parseArg("--out");

  const adminApp = getFirebaseAdminApp();
  if (!adminApp) {
    console.error("Firebase Admin SDK credentials not configured. Aborting safely.");
    process.exit(1);
  }
  const adminDb = getFirestore(adminApp);
  const adapter = createAdminSdkOwnershipAdapter(adminDb, adminApp);
  const actor = {
    uid: process.env.MIGRATION_ACTOR_UID || "admin-tejas-01",
    email: process.env.MIGRATION_ACTOR_EMAIL || "nani@tejasc.in",
    name: "Admin CLI Operator",
  };

  if (rollbackLogId) {
    const rb = await rollbackHistoricalBuyerOwnershipMigration(adapter, {
      migrationLogId: rollbackLogId,
      actor,
      reason,
    });
    console.log(JSON.stringify(rb, null, 2));
    process.exit(rb.success ? 0 : 1);
  }

  let confirmedMappings: AdminConfirmedOwnershipMapping[] = [];
  if (confirmationsPath) {
    const resolved = path.resolve(confirmationsPath);
    const raw = JSON.parse(fs.readFileSync(resolved, "utf8"));
    if (Array.isArray(raw)) confirmedMappings = raw;
  }

  const result = await runHistoricalBuyerOwnershipMigration(adapter, {
    dryRun: !applyMode,
    runId,
    actor,
    reason,
    confirmedMappings,
  });

  if (outputPath) {
    fs.writeFileSync(path.resolve(outputPath), JSON.stringify(result, null, 2), "utf8");
  }

  console.log(
    JSON.stringify(
      {
        dryRun: result.dryRun,
        runId: result.runId,
        summary: result.auditReport.summary,
        appliedCount: result.appliedCount,
        skippedIdempotentCount: result.skippedIdempotentCount,
        conflictCount: result.conflictCount,
        manualReviewQueueCount: result.auditReport.manualReviewQueue.length,
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error("Historical buyer ownership migration failed:", err);
  process.exit(1);
});
