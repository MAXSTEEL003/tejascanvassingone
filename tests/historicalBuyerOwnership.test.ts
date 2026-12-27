import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  buildHistoricalBuyerOwnershipPlan,
} from "../src/utils/historicalBuyerOwnershipCore.js";
import {
  createAdminSdkOwnershipAdapter,
  rollbackHistoricalBuyerOwnershipMigration,
  runHistoricalBuyerOwnershipMigration,
  type OwnershipMigrationAdapter,
  type OwnershipMigrationTxContext,
} from "../src/server/historicalBuyerOwnershipMigration.js";

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    passed++;
    console.log(`PASS: ${name}`);
  } catch (err: any) {
    failed++;
    console.error(`FAIL: ${name}\n  -> ${err?.message || err}`);
  }
}

function createInMemoryOwnershipAdapter(seed: {
  placed_orders?: any[];
  procurement_requests?: any[];
  stakeholders?: any[];
  ledgers?: any[];
  authUsers?: Array<{ uid: string; email?: string; emailVerified: boolean; disabled?: boolean }>;
}): {
  adapter: OwnershipMigrationAdapter;
  db: Map<string, Map<string, any>>;
} {
  const db = new Map<string, Map<string, any>>();
  for (const col of [
    "placed_orders",
    "procurement_requests",
    "stakeholders",
    "ledgers",
    "historical_ownership_migration_logs",
  ]) {
    db.set(col, new Map());
  }
  for (const doc of seed.placed_orders || []) db.get("placed_orders")!.set(doc.id, structuredClone(doc));
  for (const doc of seed.procurement_requests || []) db.get("procurement_requests")!.set(doc.id, structuredClone(doc));
  for (const doc of seed.stakeholders || []) db.get("stakeholders")!.set(doc.id, structuredClone(doc));
  for (const doc of seed.ledgers || []) db.get("ledgers")!.set(doc.id, structuredClone(doc));

  const DELETE_SENTINEL = { __deleteField: true };
  let versionCounter = 0;

  const adapter: OwnershipMigrationAdapter = {
    async readCollection(name: string) {
      return Array.from((db.get(name) || new Map()).values()).map((d) => structuredClone(d));
    },
    async listAuthUsers() {
      return structuredClone(seed.authUsers || []);
    },
    async runTransaction<T>(fn: (tx: OwnershipMigrationTxContext) => Promise<T>): Promise<T> {
      const staged: Array<{ op: "merge" | "update"; col: string; id: string; data: Record<string, any> }> = [];
      const ctx: OwnershipMigrationTxContext = {
        async getDoc(col: string, id: string) {
          const rec = db.get(col)?.get(id);
          return rec ? structuredClone(rec) : null;
        },
        setDocMerge(col: string, id: string, data: Record<string, any>) {
          staged.push({ op: "merge", col, id, data: structuredClone(data) });
        },
        updateDocFields(col: string, id: string, fields: Record<string, any>) {
          staged.push({ op: "update", col, id, data: structuredClone(fields) });
        },
        deleteFieldSentinel: DELETE_SENTINEL,
        nowIso: `2026-12-16T09:00:${String(++versionCounter).padStart(2, "0")}.000Z`,
      };

      const res = await fn(ctx);
      for (const s of staged) {
        if (!db.has(s.col)) db.set(s.col, new Map());
        const map = db.get(s.col)!;
        const existing = map.get(s.id) || {};
        const next = { ...existing };
        for (const [k, v] of Object.entries(s.data)) {
          if (v && typeof v === "object" && (v as any).__deleteField === true) {
            delete next[k];
          } else {
            next[k] = v;
          }
        }
        map.set(s.id, next);
      }
      return res;
    },
  };

  return { adapter, db };
}

async function run() {
  console.log("=== HISTORICAL BUYER OWNERSHIP & FIREBASE EMULATOR TESTS ===");

  const baseStakeholders = [
    { id: "uid-alpha", name: "ALPHA TRADERS", phone: "9811111111", email: "alpha@verified.example", type: "buyers", status: "Active" },
    { id: "BUY-BETA", name: "BETA GRAINS", phone: "9822222222", email: "beta@tejasc.in", type: "buyers", status: "Active" },
    { id: "BUY-DUP-1", name: "SHREE TRADERS", phone: "9833333333", email: "", type: "buyers", status: "Active" },
    { id: "BUY-DUP-2", name: "SHREE GANESH TRADERS", phone: "9833333333", email: "", type: "buyers", status: "Active" },
    { id: "uid-kanika", name: "KANNIKA TRADERS", phone: "9844444444", email: "kannika@verified.example", type: "buyers", status: "Active" },
  ];

  const baseAuthUsers = [
    { uid: "uid-alpha", email: "alpha@verified.example", emailVerified: true },
    { uid: "uid-kanika", email: "kannika@verified.example", emailVerified: true },
    { uid: "uid-beta-unverified", email: "beta@tejasc.in", emailVerified: false },
  ];

  await test("1. Rejects inferring ownership from name alone, shared phone, unverified @tejasc.in email, or conflicts", () => {
    const plan = buildHistoricalBuyerOwnershipPlan({
      stakeholders: baseStakeholders,
      authUsers: baseAuthUsers,
      ledgers: [],
      procurementRequests: [
        { id: "PR-UNVERIFIED-EMAIL", buyer: "BETA GRAINS", phone: "9822222222", buyerEmail: "beta@tejasc.in" },
        { id: "PR-DUP-PHONE", buyer: "SHREE TRADERS", phone: "9833333333" },
        { id: "PR-CONFLICT", buyer: "ALPHA TRADERS", phone: "9822222222" },
        { id: "PR-UNKNOWN", buyer: "MYSTERY BUYER" },
      ],
      placedOrders: [
        {
          id: "TC-NAME-ONLY",
          poNumber: "TC-NAME-ONLY",
          buyer: "BETA GRAINS",
          originalOrders: [{ id: "SUB-NAME", buyer: "BETA GRAINS", phone: "9822222222", qty: 50, rate: 5000 }],
        },
        {
          id: "TC-AUTH-VERIFIED",
          poNumber: "TC-AUTH-VERIFIED",
          buyer: "ALPHA TRADERS",
          originalOrders: [{ id: "SUB-ALPHA", buyer: "ALPHA TRADERS", email: "alpha@verified.example", qty: 40, rate: 6000 }],
        },
      ],
    });

    assert.strictEqual(plan.summary.procurementReadyToLink, 0);
    assert.strictEqual(plan.summary.procurementRequiringManualReview, 4);
    assert.strictEqual(plan.summary.procurementHighConfidenceDualCandidate, 1); // PR-UNVERIFIED-EMAIL has dual name+unique phone candidate but still requires review
    assert.strictEqual(plan.placedOrderPlans.find((p) => p.orderId === "TC-NAME-ONLY")?.action, "MANUAL_REVIEW_ONLY");
    assert.strictEqual(plan.placedOrderPlans.find((p) => p.orderId === "TC-AUTH-VERIFIED")?.action, "UPDATE_OWNERSHIP");
    assert.deepStrictEqual(plan.placedOrderPlans.find((p) => p.orderId === "TC-AUTH-VERIFIED")?.targetRootBuyerIds, ["uid-alpha"]);
  });

  await test("2. Grouped PO assigns per-sub-order verified buyerIds without polluting unrelated siblings or setting wrong root buyerId", () => {
    const plan = buildHistoricalBuyerOwnershipPlan({
      stakeholders: baseStakeholders,
      authUsers: baseAuthUsers,
      ledgers: [
        { id: "LEDG-B-1", purchaseOrderNo: "TC-GRP-1", subOrderId: "SUB-LEDGER-BETA", partyType: "Buyer", buyerId: "BUY-BETA" },
      ],
      procurementRequests: [],
      placedOrders: [
        {
          id: "TC-GRP-1",
          poNumber: "TC-GRP-1",
          isGroupedBatch: true,
          buyer: "ALPHA TRADERS & 2 others",
          supplier: "MAHENDRA RICE INDUSTRIES",
          total: "Rs 15,00,000",
          originalOrders: [
            { id: "SUB-ALPHA-1", buyer: "ALPHA TRADERS", email: "alpha@verified.example", qty: 30, rate: 5000 },
            { id: "SUB-LEDGER-BETA", buyer: "BETA GRAINS", qty: 40, rate: 5200 },
            { id: "SUB-DUP-SHREE", buyer: "SHREE TRADERS", phone: "9833333333", qty: 20, rate: 4800 },
          ],
        },
      ],
    });

    const grp = plan.placedOrderPlans[0];
    assert.strictEqual(grp.action, "UPDATE_OWNERSHIP");
    assert.deepStrictEqual(grp.targetRootBuyerIds, ["BUY-BETA", "uid-alpha"]);
    assert.strictEqual(grp.targetRootBuyerId, undefined); // Grouped multi-buyer PO must NOT get a single parent buyerId
    assert.strictEqual(grp.manualReviewCount, 1);
    assert.deepStrictEqual(
      grp.targetSubOrderUpdates.map((u) => [u.subOrderId, u.buyerId]),
      [
        ["SUB-ALPHA-1", "uid-alpha"],
        ["SUB-LEDGER-BETA", "BUY-BETA"],
      ]
    );
  });

  await test("3. TC-9643 is strictly protected and never mutated by dry-run, apply, or rollback", async () => {
    const tc9643Orig = {
      id: "TC-9643",
      poNumber: "TC-9643",
      editVersion: 2,
      buyer: "HIRA TRADER & 1 other",
      supplier: "MAHENDRA RICE INDUSTRIES",
      totalAmount: 628680,
      originalOrders: [
        { id: "MA-7148", subOrderId: "MA-7148", buyer: "HIRA TRADER", qty: 15.6, rate: 9300 },
        { id: "MA-7800", subOrderId: "MA-7800", buyer: "KANNIKA TRADERS", buyerId: "uid-kanika", originalBuyerBeforeTransfer: "KANNI TRADERS", qty: 52, rate: 9300 },
      ],
    };
    const { adapter, db } = createInMemoryOwnershipAdapter({
      stakeholders: baseStakeholders,
      authUsers: baseAuthUsers,
      placed_orders: [tc9643Orig],
    });

    const res = await runHistoricalBuyerOwnershipMigration(adapter, {
      dryRun: false,
      runId: "RUN-PROT-TEST",
      actor: { uid: "admin-tejas-01", email: "nani@tejasc.in" },
    });

    assert.strictEqual(res.auditReport.summary.protectedPosSkipped, 1);
    assert.strictEqual(res.appliedCount, 0);
    assert.deepStrictEqual(db.get("placed_orders")!.get("TC-9643"), tc9643Orig);
  });

  await test("4. Dry-run writes 0 docs; Apply preserves financial/business fields; Idempotency & Concurrency & Rollback work atomically", async () => {
    const samplePo = {
      id: "TC-HIST-1",
      poNumber: "TC-HIST-1",
      buyer: "ALPHA TRADERS",
      supplier: "BHAGWATI RICE AND AGRO INDUSTRIES",
      qty: 100,
      rate: 9500,
      total: "Rs 9,50,000",
      poEmailStatus: "Sent",
      whatsappStatus: "Sent",
      originalOrders: [
        { id: "SUB-A1", subOrderId: "SUB-A1", buyer: "ALPHA TRADERS", email: "alpha@verified.example", qty: 100, rate: 9500 },
      ],
    };
    const { adapter, db } = createInMemoryOwnershipAdapter({
      stakeholders: baseStakeholders,
      authUsers: baseAuthUsers,
      placed_orders: [samplePo],
    });

    // Dry-run
    const dryRes = await runHistoricalBuyerOwnershipMigration(adapter, {
      dryRun: true,
      runId: "RUN-DR-1",
      actor: { uid: "admin-tejas-01", email: "nani@tejasc.in" },
    });
    assert.strictEqual(dryRes.dryRun, true);
    assert.strictEqual(dryRes.appliedCount, 0);
    assert.strictEqual(db.get("placed_orders")!.get("TC-HIST-1").buyerIds, undefined);
    assert.strictEqual(db.get("historical_ownership_migration_logs")!.size, 0);

    // Apply
    const applyRes = await runHistoricalBuyerOwnershipMigration(adapter, {
      dryRun: false,
      runId: "RUN-APPLY-1",
      actor: { uid: "admin-tejas-01", email: "nani@tejasc.in" },
      reason: "Test verified backfill",
    });
    assert.strictEqual(applyRes.appliedCount, 1);
    const updatedPo = db.get("placed_orders")!.get("TC-HIST-1");
    assert.deepStrictEqual(updatedPo.buyerIds, ["uid-alpha"]);
    assert.strictEqual(updatedPo.buyerId, "uid-alpha");
    assert.strictEqual(updatedPo.originalOrders[0].buyerId, "uid-alpha");
    // Unchanged business/financial/notification fields
    assert.strictEqual(updatedPo.buyer, "ALPHA TRADERS");
    assert.strictEqual(updatedPo.qty, 100);
    assert.strictEqual(updatedPo.rate, 9500);
    assert.strictEqual(updatedPo.poEmailStatus, "Sent");
    assert.strictEqual(updatedPo.whatsappStatus, "Sent");

    // Idempotent retry with same runId
    const retryRes = await runHistoricalBuyerOwnershipMigration(adapter, {
      dryRun: false,
      runId: "RUN-APPLY-1",
      actor: { uid: "admin-tejas-01", email: "nani@tejasc.in" },
    });
    assert.strictEqual(retryRes.appliedCount, 0);
    assert.strictEqual(retryRes.skippedIdempotentCount, 1);

    // Rollback
    const logId = applyRes.appliedLogs[0].logId;
    const rbRes = await rollbackHistoricalBuyerOwnershipMigration(adapter, {
      migrationLogId: logId,
      actor: { uid: "admin-tejas-01", email: "nani@tejasc.in" },
      reason: "Rollback verification",
    });
    assert.strictEqual(rbRes.success, true);
    assert.strictEqual(rbRes.status, "ROLLED_BACK");
    const restoredPo = db.get("placed_orders")!.get("TC-HIST-1");
    assert.strictEqual(restoredPo.buyerId, undefined);
    assert.strictEqual(restoredPo.buyerIds, undefined);
    assert.strictEqual(restoredPo.originalOrders[0].buyerId, undefined);
    assert.strictEqual(restoredPo.ownershipMigrationVersion, 0);

    // Double rollback blocked
    const rbAgain = await rollbackHistoricalBuyerOwnershipMigration(adapter, {
      migrationLogId: logId,
      actor: { uid: "admin-tejas-01", email: "nani@tejasc.in" },
    });
    assert.strictEqual(rbAgain.success, false);
    assert.strictEqual(rbAgain.status, "ALREADY_ROLLED_BACK");
  });

  await test("5. Concurrency conflict aborts transaction cleanly when ownershipMigrationVersion drifts", async () => {
    const samplePo = {
      id: "TC-CONC-1",
      poNumber: "TC-CONC-1",
      buyer: "ALPHA TRADERS",
      originalOrders: [{ id: "SUB-C1", buyer: "ALPHA TRADERS", email: "alpha@verified.example", qty: 10, rate: 5000 }],
    };
    const { adapter, db } = createInMemoryOwnershipAdapter({
      stakeholders: baseStakeholders,
      authUsers: baseAuthUsers,
      placed_orders: [samplePo],
    });
    const origRunTx = adapter.runTransaction.bind(adapter);
    adapter.runTransaction = async (fn) => {
      // Simulate another admin migrating the doc right before this tx runs
      const doc = db.get("placed_orders")!.get("TC-CONC-1");
      doc.ownershipMigrationVersion = 99;
      return origRunTx(fn);
    };
    const res = await runHistoricalBuyerOwnershipMigration(adapter, {
      dryRun: false,
      runId: "RUN-CONC",
      actor: { uid: "admin-tejas-01", email: "nani@tejasc.in" },
    });
    assert.strictEqual(res.appliedCount, 0);
    assert.strictEqual(res.conflictCount, 1);
  });

  await test("6. PlacedOrders buildMerchantOrders enforces strict sub-order buyerId isolation (no shared-phone/substring leakage)", () => {
    const placedSrc = fs.readFileSync(path.join(process.cwd(), "src", "views", "PlacedOrders.tsx"), "utf8");
    assert.ok(placedSrc.includes("if (uid && callerIds.length > 0) {\n        return callerIds.includes(uid);") || placedSrc.includes("if (uid && callerIds.length > 0) {\r\n        return callerIds.includes(uid);"));
  });

  // Real Firebase Firestore Emulator Integration Tests (runs when FIRESTORE_EMULATOR_HOST is active)
  if (process.env.FIRESTORE_EMULATOR_HOST) {
    await test("7. [REAL EMULATOR] Admin SDK migration + firestore.rules whole-document Buyer My Orders compatibility & isolation", async () => {
      const { initializeTestEnvironment, assertSucceeds, assertFails } = await import("@firebase/rules-unit-testing");
      const { getApps, initializeApp, deleteApp } = await import("firebase-admin/app");
      const { getFirestore: getAdminFs } = await import("firebase-admin/firestore");
      const { collection, doc, getDoc, getDocs, query, updateDoc, where } = await import("firebase/firestore");

      const [host, portStr] = process.env.FIRESTORE_EMULATOR_HOST!.split(":");
      const rules = fs.readFileSync(path.join(process.cwd(), "firestore.rules"), "utf8");
      const projectId = "tejascanavssingstore";

      const testEnv = await initializeTestEnvironment({
        projectId,
        firestore: { rules, host, port: Number(portStr) || 8080 },
      });

      const appName = `hist-mig-emu-${Date.now()}`;
      const adminApp = initializeApp({ projectId }, appName);
      const adminDb = getAdminFs(adminApp);

      try {
        await testEnv.clearFirestore();
        // Seed real historical fixtures in Firestore Emulator
        await adminDb.collection("stakeholders").doc("uid-buyer-a").set({
          id: "uid-buyer-a", name: "SHREE TRADERS", type: "buyers", phone: "9833333333", status: "Active",
        });
        await adminDb.collection("stakeholders").doc("uid-buyer-b").set({
          id: "uid-buyer-b", name: "SHREE GANESH TRADERS", type: "buyers", phone: "9833333333", status: "Active",
        });
        await adminDb.collection("ledgers").doc("LEDG-B-1").set({
          id: "LEDG-B-1", purchaseOrderNo: "TC-EMU-GRP", subOrderId: "SUB-A", partyType: "Buyer", buyerId: "uid-buyer-a",
        });
        await adminDb.collection("ledgers").doc("LEDG-B-2").set({
          id: "LEDG-B-2", purchaseOrderNo: "TC-EMU-GRP", subOrderId: "SUB-B", partyType: "Buyer", buyerId: "uid-buyer-b",
        });
        await adminDb.collection("placed_orders").doc("TC-EMU-GRP").set({
          id: "TC-EMU-GRP",
          poNumber: "TC-EMU-GRP",
          isGroupedBatch: true,
          buyer: "SHREE TRADERS & 1 other",
          supplier: "MAHENDRA RICE INDUSTRIES",
          qty: 90,
          rate: 9000,
          total: "Rs 8,10,000",
          originalOrders: [
            { id: "SUB-A", subOrderId: "SUB-A", buyer: "SHREE TRADERS", phone: "9833333333", qty: 40, rate: 9000 },
            { id: "SUB-B", subOrderId: "SUB-B", buyer: "SHREE GANESH TRADERS", phone: "9833333333", qty: 50, rate: 9000 },
          ],
        });
        await adminDb.collection("placed_orders").doc("TC-EMU-PRIV-B").set({
          id: "TC-EMU-PRIV-B",
          poNumber: "TC-EMU-PRIV-B",
          buyer: "SHREE GANESH TRADERS",
          buyerId: "uid-buyer-b",
          userId: "uid-buyer-b",
          buyerIds: ["uid-buyer-b"],
          originalOrders: [
            { id: "SUB-B2", subOrderId: "SUB-B2", buyer: "SHREE GANESH TRADERS", buyerId: "uid-buyer-b", qty: 20, rate: 8000 },
          ],
        });
        await adminDb.collection("placed_orders").doc("TC-EMU-UNLINKED").set({
          id: "TC-EMU-UNLINKED",
          poNumber: "TC-EMU-UNLINKED",
          buyer: "SHREE TRADERS",
          originalOrders: [{ id: "SUB-UNL", buyer: "SHREE TRADERS", phone: "9833333333", qty: 10, rate: 7000 }],
        });

        const emuAdapter = createAdminSdkOwnershipAdapter(adminDb);
        emuAdapter.listAuthUsers = async () => []; // Rely ONLY on verified Ledger IDs & explicit Admin confirmation

        // Buyer A CANNOT read TC-EMU-GRP before migration
        const buyerADb = testEnv.authenticatedContext("uid-buyer-a", { role: "merchant" }).firestore();
        await assertFails(getDoc(doc(buyerADb, "placed_orders", "TC-EMU-GRP")));

        // Apply Admin SDK migration on Emulator
        const migRes = await runHistoricalBuyerOwnershipMigration(emuAdapter, {
          dryRun: false,
          runId: "EMU-RUN-1",
          actor: { uid: "admin-tejas-01", email: "nani@tejasc.in" },
        });
        assert.strictEqual(migRes.appliedCount, 1); // Only TC-EMU-GRP has verified Ledger links; TC-EMU-UNLINKED stays manual review!

        // Under privacy-hardened firestore.rules, direct client reads of placed_orders are DENIED for ALL Buyers
        // (even after migration, preventing whole-document sibling exposure on grouped POs)
        await assertFails(getDoc(doc(buyerADb, "placed_orders", "TC-EMU-GRP")));
        await assertFails(
          getDocs(query(collection(buyerADb, "placed_orders"), where("buyerIds", "array-contains", "uid-buyer-a")))
        );

        // Only the current admin may read raw grouped orders
        await adminDb.doc("private_access/admin-tejas-01").set({version:"current"});
        const adminClientDb = testEnv.authenticatedContext("admin-tejas-01", { adminVersion:"current", role: "admin", admin: true, firebase: { sign_in_provider: "custom" } }).firestore();
        const staffClientDb = testEnv.authenticatedContext("EMP-01", { role: "employee", staff: true, firebase: { sign_in_provider: "custom" } }).firestore();
        await assertSucceeds(getDoc(doc(adminClientDb, "placed_orders", "TC-EMU-GRP")));
        await assertFails(getDoc(doc(staffClientDb, "placed_orders", "TC-EMU-GRP")));

        // Verify Admin SDK migration correctly wrote per-sub-order buyerId + parent buyerIds[] without altering totals/supplier
        const emuMigratedSnap = await adminDb.collection("placed_orders").doc("TC-EMU-GRP").get();
        const migratedData = emuMigratedSnap.data()!;
        assert.deepStrictEqual(migratedData.buyerIds, ["uid-buyer-a", "uid-buyer-b"]);
        assert.strictEqual(migratedData.originalOrders[0].buyerId, "uid-buyer-a");
        assert.strictEqual(migratedData.originalOrders[1].buyerId, "uid-buyer-b");
        assert.strictEqual(migratedData.buyerId, undefined); // Parent keeps buyerIds[] array without misassigning single buyerId

        // Buyer A CANNOT read Buyer B's private PO or unlinked PO or migration logs
        await assertFails(getDoc(doc(buyerADb, "placed_orders", "TC-EMU-PRIV-B")));
        await assertFails(getDoc(doc(buyerADb, "placed_orders", "TC-EMU-UNLINKED")));
        await assertFails(getDocs(collection(buyerADb, "historical_ownership_migration_logs")));

        // Unauthenticated caller CANNOT read placed_orders or migration logs
        const anonDb = testEnv.unauthenticatedContext().firestore();
        await assertFails(getDoc(doc(anonDb, "placed_orders", "TC-EMU-GRP")));

        // Modified Admin client CANNOT bypass server audit log or tamper with buyerIds directly via client SDK
        await assertFails(updateDoc(doc(adminClientDb, "placed_orders", "TC-EMU-GRP"), { buyerIds: ["attacker-uid"] }));

        // Rollback removes migrated ownership cleanly in real Emulator
        const rbRes = await rollbackHistoricalBuyerOwnershipMigration(emuAdapter, {
          migrationLogId: migRes.appliedLogs[0].logId,
          actor: { uid: "admin-tejas-01", email: "nani@tejasc.in" },
        });
        assert.strictEqual(rbRes.success, true);
        await assertFails(getDoc(doc(buyerADb, "placed_orders", "TC-EMU-GRP")));
      } finally {
        await deleteApp(adminApp).catch(() => {});
        await testEnv.cleanup();
      }
    });
  } else {
    console.log("INFO: Set FIRESTORE_EMULATOR_HOST to execute Test #7 (real Firebase Emulator integration).");
  }

  console.log(`\n=== SUMMARY: ${passed} passed, ${failed} failed ===`);
  process.exit(failed > 0 ? 1 : 0);
}

run().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
