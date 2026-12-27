import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import express from "express";
import { createSignedToken, verifySignedToken } from "../api/index.js";
import { readBuyerMatches, handleBuyerMyOrdersRequest, type BuyerMyOrdersDeps } from "../src/server/buyerMyOrdersHandler.js";
import { projectBuyerMyOrders } from "../src/utils/buyerMyOrdersCore.js";

process.env.NODE_ENV = "test";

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

async function run() {
  console.log("=== BUYER PRIVACY, MY-ORDERS PROJECTION & AUTH TESTS ===");

  // Shared grouped PO dataset: TWO buyers on the exact same PO with different rates, destinations, phones
  const sharedPlacedOrders = [
    {
      id: "TC-SHARED-01",
      poNumber: "TC-SHARED-01",
      isGroupedBatch: true,
      buyer: "BUYER ALPHA TRADERS & 1 other",
      buyerIds: ["BUY-A", "BUY-B"],
      supplier: "MAHENDRA RICE INDUSTRIES",
      total: "₹ 17,60,000",
      totalAmount: 1760000,
      qty: 200,
      status: "Approved",
      createdAt: "2026-12-10T10:00:00Z",
      originalOrders: [
        {
          id: "SUB-ALPHA",
          subOrderId: "SUB-ALPHA",
          supplierSubOrderNo: "MA-101",
          buyer: "BUYER ALPHA TRADERS",
          buyerId: "BUY-A",
          phone: "9811111111",
          product: "Sona Masoori",
          brand: "SONA",
          qty: 100,
          rate: 9200,
          total: 920000,
          destination: "APMC Yard Block-1, Bengaluru",
          loadingDays: 3,
          status: "Approved",
          billNo: "BILL-ALPHA-1",
        },
        {
          id: "SUB-BETA",
          subOrderId: "SUB-BETA",
          supplierSubOrderNo: "MA-102",
          buyer: "BUYER ALPHA ENTERPRISES", // Similar substring name + same phone to test strict isolation!
          buyerId: "BUY-B",
          phone: "9811111111",
          product: "Broken Rice",
          brand: "BROKEN",
          qty: 100,
          rate: 8400,
          total: 840000,
          destination: "Secret Hub Tumkur",
          loadingDays: 5,
          status: "In Transit",
          billNo: "BILL-BETA-SECRET",
        },
      ],
    },
    {
      id: "TC-UNVERIFIED-NAME-ONLY",
      poNumber: "TC-UNVERIFIED-NAME-ONLY",
      buyer: "BUYER ALPHA TRADERS",
      supplier: "DIRECT MILL",
      qty: 40,
      rate: 7000,
      total: 280000,
      // No buyerId / userId / verified email! Must NEVER be exposed to BUY-A or impersonator
      originalOrders: [
        {
          id: "SUB-UNVERIFIED",
          buyer: "BUYER ALPHA TRADERS",
          phone: "9811111111",
          qty: 40,
          rate: 7000,
        },
      ],
    },
  ];

  const app = express();
  app.use(express.json());

  const deps: BuyerMyOrdersDeps = {
    verifyHmacToken: (token) => verifySignedToken(token),
    verifyFirebaseBuyerToken: async (token) => {
      if (token === "fb-valid-google-a") {
        return { valid: true, uid: "uid-google-a", email: "alpha@verified.example", emailVerified: true };
      }
      if (token === "fb-impersonator-x") {
        return { valid: true, uid: "uid-impersonator", email: "evil@gmail.com", emailVerified: true };
      }
      if (token === "fb-disabled-user") {
        return { valid: false, disabledOrRevoked: true, error: "Firebase account disabled or revoked." };
      }
      return { valid: false, error: "Invalid Firebase ID token." };
    },
    lookupStakeholderAndAuthStatus: async ({ uid, verifiedExternalEmail }) => {
      if (uid === "BUY-DISABLED") return { disabled: true, roleMismatch: false };
      if (uid === "BUY-A") return { disabled: false, roleMismatch: false, stakeholderId: "BUY-A" };
      if (uid === "BUY-B") return { disabled: false, roleMismatch: false, stakeholderId: "BUY-B" };
      if (uid === "uid-google-a" && verifiedExternalEmail === "alpha@verified.example") {
        return { disabled: false, roleMismatch: false, stakeholderId: "BUY-A" };
      }
      return { disabled: false, roleMismatch: false };
    },
    fetchBuyerScopedRecords: async (caller, fetchLimit) => {
      // Simulate bounded Admin SDK queries scoped strictly to caller UID / stakeholderId
      const callerIds = new Set([caller.uid, caller.stakeholderId].filter(Boolean));
      const matchedPlaced = sharedPlacedOrders
        .filter((po) => (po.buyerIds || []).some((id) => callerIds.has(id)))
        .slice(0, fetchLimit);
      return {
        placedOrders: matchedPlaced,
        procurementRequests: [],
        storeOrders: [],
        arrivals: [],
      };
    },
  };

  app.get("/api/buyer/my-orders", (req, res) => handleBuyerMyOrdersRequest(req, res, deps));

  const server = await new Promise<import("http").Server>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${(server.address() as any).port}`;

  try {
    const tokenBuyerA = createSignedToken({
      sub: "BUY-A",
      username: "buyera",
      role: "merchant",
      email: "a@tejasc.in",
      name: "BUYER ALPHA TRADERS",
    });
    const tokenBuyerB = createSignedToken({
      sub: "BUY-B",
      username: "buyerb",
      role: "merchant",
      email: "b@tejasc.in",
      name: "BUYER ALPHA ENTERPRISES",
    });
    const tokenDisabled = createSignedToken({
      sub: "BUY-DISABLED",
      username: "disabled",
      role: "merchant",
      email: "d@tejasc.in",
      name: "DISABLED BUYER",
    });
    const tokenEmployee = createSignedToken({
      sub: "EMP-01",
      username: "employee",
      role: "employee",
      email: "employee@tejasc.in",
      name: "Employee",
    });

    await test("1. Rejects unauthenticated, forged, expired, disabled, and non-buyer callers", async () => {
      assert.strictEqual((await fetch(`${baseUrl}/api/buyer/my-orders`)).status, 401);
      assert.strictEqual(
        (await fetch(`${baseUrl}/api/buyer/my-orders`, { headers: { Authorization: "Bearer invalid.jwt.token" } })).status,
        401
      );
      assert.strictEqual(
        (await fetch(`${baseUrl}/api/buyer/my-orders`, { headers: { Authorization: "Bearer fb-disabled-user" } })).status,
        403
      );
      assert.strictEqual(
        (await fetch(`${baseUrl}/api/buyer/my-orders`, { headers: { Authorization: `Bearer ${tokenDisabled}` } })).status,
        403
      );
      assert.strictEqual(
        (await fetch(`${baseUrl}/api/buyer/my-orders`, { headers: { Authorization: `Bearer ${tokenEmployee}` } })).status,
        403
      );
    });

    await test("2. Rejects browser-supplied buyerId, userId, or x-buyer-id overrides (400)", async () => {
      const r1 = await fetch(`${baseUrl}/api/buyer/my-orders?buyerId=BUY-B`, {
        headers: { Authorization: `Bearer ${tokenBuyerA}` },
      });
      assert.strictEqual(r1.status, 400);

      const r2 = await fetch(`${baseUrl}/api/buyer/my-orders?userId=BUY-B`, {
        headers: { Authorization: `Bearer ${tokenBuyerA}` },
      });
      assert.strictEqual(r2.status, 400);

      const r3 = await fetch(`${baseUrl}/api/buyer/my-orders`, {
        headers: { Authorization: `Bearer ${tokenBuyerA}`, "x-buyer-id": "BUY-B" },
      });
      assert.strictEqual(r3.status, 400);
    });

    await test("3. Grouped PO projection isolates Buyer A vs Buyer B with ZERO sibling data or batch totals + private no-store headers", async () => {
      const resA = await fetch(`${baseUrl}/api/buyer/my-orders`, {
        headers: { Authorization: `Bearer ${tokenBuyerA}` },
      });
      assert.strictEqual(resA.status, 200);
      assert.ok((resA.headers.get("cache-control") || "").includes("no-store"));
      assert.ok((resA.headers.get("cache-control") || "").includes("private"));

      const bodyAText = await resA.text();
      const bodyA = JSON.parse(bodyAText);
      assert.strictEqual(bodyA.success, true);
      assert.strictEqual(bodyA.orders.length, 1);
      assert.strictEqual(bodyA.orders[0].id, "SUB-ALPHA");
      assert.strictEqual(bodyA.orders[0].qty, 100);
      assert.strictEqual(bodyA.orders[0].rate, 9200);
      assert.strictEqual(bodyA.orders[0].destination, "APMC Yard Block-1, Bengaluru");

      // Zero sibling Buyer B details, zero unverified legacy PO, zero batch total (1760000)
      assert.ok(!bodyAText.includes("SUB-BETA"));
      assert.ok(!bodyAText.includes("BUYER ALPHA ENTERPRISES"));
      assert.ok(!bodyAText.includes("BILL-BETA-SECRET"));
      assert.ok(!bodyAText.includes("Secret Hub Tumkur"));
      assert.ok(!bodyAText.includes("8400"));
      assert.ok(!bodyAText.includes("1760000"));
      assert.ok(!bodyAText.includes("SUB-UNVERIFIED"));
      assert.strictEqual((bodyA.orders[0] as any).originalOrders, undefined);
      assert.strictEqual((bodyA.orders[0] as any).buyerIds, undefined);

      // Now query as Buyer B -> receives ONLY SUB-BETA
      const resB = await fetch(`${baseUrl}/api/buyer/my-orders`, {
        headers: { Authorization: `Bearer ${tokenBuyerB}` },
      });
      assert.strictEqual(resB.status, 200);
      const bodyBText = await resB.text();
      const bodyB = JSON.parse(bodyBText);
      assert.strictEqual(bodyB.orders.length, 1);
      assert.strictEqual(bodyB.orders[0].id, "SUB-BETA");
      assert.strictEqual(bodyB.orders[0].rate, 8400);
      assert.ok(!bodyBText.includes("SUB-ALPHA"));
      assert.ok(!bodyBText.includes("BILL-ALPHA-1"));
      assert.ok(!bodyBText.includes("APMC Yard Block-1"));
    });

    await test("4. Valid Firebase identity cannot impersonate unrelated buyer or read unverified name-matched legacy orders", async () => {
      const impRes = await fetch(`${baseUrl}/api/buyer/my-orders`, {
        headers: { Authorization: "Bearer fb-impersonator-x" },
      });
      assert.strictEqual(impRes.status, 200);
      const impBody = await impRes.json();
      assert.strictEqual(impBody.orders.length, 0);

      // Even direct projection refuses matching solely by buyer name or phone
      const directProj = projectBuyerMyOrders({
        caller: { uid: "uid-impersonator", verifiedExternalEmail: "evil@gmail.com" },
        placedOrders: sharedPlacedOrders,
        procurementRequests: [
          { id: "PR-NAME", buyer: "BUYER ALPHA TRADERS", phone: "9811111111", buyerEmail: "a@tejasc.in", qty: 50 },
        ],
      });
      assert.strictEqual(directProj.orders.length, 0);
    });

    await test("Parent placement wins over sub-order creation, edits and arrivals", () => {
      const result = projectBuyerMyOrders({
        caller: { uid: "BUY-A" },
        placedOrders: [
          { id: "old", buyerId: "BUY-A", date: "31-Dec-2025", updatedAt: "2028-01-01T00:00:00Z" },
          { id: "direct", buyerId: "BUY-A", placedAt: "2026-01-01T00:00:00Z" },
          { id: "batch", officialPlacedAt: { seconds: Date.parse("2026-02-01T00:00:00Z") / 1000 },
            createdAt: "2025-01-01T00:00:00Z", originalOrders: [
              { id: "mine", buyerId: "BUY-A", createdAt: "2024-01-01T00:00:00Z" },
              { id: "other", buyerId: "BUY-B" },
            ] },
        ],
        arrivals: [{ purchaseOrderNo: "batch", dateOfArrival: "2027-01-01" }],
        procurementRequests: [{ id: "mine", buyerId: "BUY-A" }],
      });
      assert.deepEqual(result.orders.map(row => row.id), ["mine", "direct", "old"]);
      assert.equal(result.orders[0].status, "Arrived");
    });

    await test("Resume across ties and a new insert without losing any of 1,025 orders", () => {
      const placedOrders = Array.from({ length: 1025 }, (_, i) => ({
        id: String(i).padStart(4, "0"), buyerId: "BUY-A", placedAt: "2026-01-01T00:00:00Z",
      }));
      const expected = placedOrders.map(row => row.id).reverse();
      const seen: string[] = [];
      let after: [number, string] | undefined;
      for (let page = 0; page < 22; page++) {
        const result = projectBuyerMyOrders({
          caller: { uid: "BUY-A" }, placedOrders, procurementRequests: [], limit: 50, after,
        });
        seen.push(...result.orders.map(row => row.id));
        if (!result.nextAfter) break;
        after = JSON.parse(result.nextAfter);
        if (!page) placedOrders.push({ id: "new", buyerId: "BUY-A", placedAt: "2027-01-01T00:00:00Z" });
        placedOrders.reverse();
      }
      assert.deepEqual(seen, expected);
    });

    await test("API rejects malformed page boundaries", async () => {
      const res = await fetch(`${baseUrl}/api/buyer/my-orders?after=bad`, {
        headers: { Authorization: `Bearer ${tokenBuyerA}` },
      });
      assert.equal(res.status, 400);
    });

    await test("Buyer search and status apply before pagination, including arrival-only delivery status", () => {
      const records = {
        caller: { uid: "BUY-A" },
        procurementRequests: [],
        placedOrders: [
          ...Array.from({ length: 52 }, (_, i) => ({
            id: `pending-${i}`, buyerId: "BUY-A", product: "Test Basmati",
            status: "Pending Approval", progress: 15, placedAt: "2026-06-01T00:00:00Z",
          })),
          {
            id: "older-batch", placedAt: "2026-01-01T00:00:00Z",
            originalOrders: [
              { id: "mine", buyerId: "BUY-A", product: "Test Basmati" },
              { id: "sibling", buyerId: "BUY-B", product: "Test Basmati", status: "Delivered" },
            ],
          },
          {
            id: "oldest", buyerId: "BUY-A", product: "Test Basmati",
            status: "Delivered", placedAt: "2025-01-01T00:00:00Z",
          },
        ],
        arrivals: [{ purchaseOrderNo: "mine", dateOfArrival: "2026-02-01", billNo: "TEST-BILL" }],
      };

      assert.equal(projectBuyerMyOrders({ ...records, limit: 50 }).orders.some(row => row.id === "mine"), false);
      const filters = { search: "test basmati", status: "DELIVERED", limit: 1 } as const;
      const first = projectBuyerMyOrders({ ...records, ...filters });
      assert.equal(first.totalCount, 2);
      assert.deepEqual(first.orders.map(row => row.id), ["mine"]);
      assert.ok(first.nextAfter);
      const second = projectBuyerMyOrders({ ...records, ...filters, after: JSON.parse(first.nextAfter) });
      assert.deepEqual(second.orders.map(row => row.id), ["oldest"]);
      assert.equal(second.nextAfter, null);
      const byBill = projectBuyerMyOrders({ ...records, search: "test-bill" });
      assert.deepEqual(byBill.orders.map(row => row.id), ["mine"]);
    });

    await test("5. Bounded pagination limits page size to max 50 and iterates cursor deterministically", () => {
      const manyProcs = Array.from({ length: 65 }, (_, i) => ({
        id: `PR-${i + 1}`,
        buyerId: "BUY-A",
        buyer: "BUYER ALPHA TRADERS",
        qty: 10 + i,
        rate: 5000,
        createdAt: `2026-12-01T00:${String(i % 60).padStart(2, "0")}:00Z`,
      }));
      const p1 = projectBuyerMyOrders({
        caller: { uid: "BUY-A" },
        placedOrders: [],
        procurementRequests: manyProcs,
        limit: 999, // Must clamp to 50
        cursor: 0,
      });
      assert.strictEqual(p1.limit, 50);
      assert.strictEqual(p1.orders.length, 50);
      assert.strictEqual(p1.hasMore, true);
      assert.strictEqual(p1.nextCursor, 50);

      const p2 = projectBuyerMyOrders({
        caller: { uid: "BUY-A" },
        placedOrders: [],
        procurementRequests: manyProcs,
        limit: 50,
        cursor: 50,
      });
      assert.strictEqual(p2.orders.length, 15);
      assert.strictEqual(p2.hasMore, false);
      assert.strictEqual(p2.nextCursor, null);
    });

    await test("6. Anti-impersonation check: LoginView Sign-Up no longer merges another buyer's profile by phone number", () => {
      const loginSrc = fs.readFileSync(path.join(process.cwd(), "src", "views", "LoginView.tsx"), "utf8");
      assert.ok(!loginSrc.includes("allowCreateAccount: Boolean(matchedBuyer)"));
      assert.ok(loginSrc.includes("allowCreateAccount: false"));
      assert.ok(!loginSrc.includes("const bDigits = (b.phone || '').replace(/\\D/g, '')"));
    });

    // Real Firebase Firestore Emulator dual-buyer grouped PO test when FIRESTORE_EMULATOR_HOST is active
    if (process.env.FIRESTORE_EMULATOR_HOST) {
      await test("7. [REAL EMULATOR] Two buyers sharing grouped PO fail direct SDK reads while server projection returns isolated orders", async () => {
        const { initializeTestEnvironment, assertSucceeds, assertFails } = await import("@firebase/rules-unit-testing");
        const { initializeApp, deleteApp } = await import("firebase-admin/app");
        const { getFirestore: getAdminFs } = await import("firebase-admin/firestore");
        const { collection, doc, getDoc, getDocs, query, where } = await import("firebase/firestore");

        const [host, portStr] = process.env.FIRESTORE_EMULATOR_HOST!.split(":");
        const rules = fs.readFileSync(path.join(process.cwd(), "firestore.rules"), "utf8");
        const projectId = "tejascanavssingstore";

        const testEnv = await initializeTestEnvironment({
          projectId,
          firestore: { rules, host, port: Number(portStr) || 8080 },
        });
        const adminApp = initializeApp({ projectId }, `buyer-priv-emu-${Date.now()}`);
        const adminDb = getAdminFs(adminApp);

        try {
          await testEnv.clearFirestore();
          await adminDb.collection("stakeholders").doc("uid-emu-a").set({
            id: "uid-emu-a", name: "BUYER A", type: "buyers", status: "Active",
          });
          await adminDb.collection("stakeholders").doc("uid-emu-b").set({
            id: "uid-emu-b", name: "BUYER B", type: "buyers", status: "Active",
          });
          await adminDb.collection("placed_orders").doc("TC-SHARED-EMU").set({
            id: "TC-SHARED-EMU",
            poNumber: "TC-SHARED-EMU",
            isGroupedBatch: true,
            buyer: "BUYER A & 1 other",
            buyerIds: ["uid-emu-a", "uid-emu-b"],
            supplier: "MAHENDRA RICE INDUSTRIES",
            total: "₹ 15,00,000",
            originalOrders: [
              { id: "SUB-EA", subOrderId: "SUB-EA", buyer: "BUYER A", buyerId: "uid-emu-a", qty: 50, rate: 9500, phone: "9900000001" },
              { id: "SUB-EB", subOrderId: "SUB-EB", buyer: "BUYER B", buyerId: "uid-emu-b", qty: 100, rate: 8900, phone: "9900000002" },
            ],
          });

          const buyerADb = testEnv.authenticatedContext("uid-emu-a", { role: "merchant" }).firestore();
          const buyerBDb = testEnv.authenticatedContext("uid-emu-b", { role: "merchant" }).firestore();

          // Direct Firestore SDK reads MUST FAIL for BOTH buyers on the shared grouped PO
          await assertFails(getDoc(doc(buyerADb, "placed_orders", "TC-SHARED-EMU")));
          await assertFails(getDoc(doc(buyerBDb, "placed_orders", "TC-SHARED-EMU")));
          await assertFails(getDocs(query(collection(buyerADb, "placed_orders"), where("buyerIds", "array-contains", "uid-emu-a"))));
          await assertFails(getDocs(query(collection(buyerBDb, "placed_orders"), where("buyerIds", "array-contains", "uid-emu-b"))));

          // Admin CAN still read directly
          await adminDb.doc("private_access/admin-tejas-01").set({version:"current"});
        const adminDbClient = testEnv.authenticatedContext("admin-tejas-01", { adminVersion:"current", role: "admin", admin: true, firebase: { sign_in_provider: "custom" } }).firestore();
          await assertSucceeds(getDoc(doc(adminDbClient, "placed_orders", "TC-SHARED-EMU")));

          // Live server projection querying real Firestore Emulator Admin SDK serves strictly isolated projections
          const emuServerApp = express();
          const emuDeps: BuyerMyOrdersDeps = {
            verifyHmacToken: (token) => verifySignedToken(token),
            lookupStakeholderAndAuthStatus: async ({ uid }) => ({ disabled: false, roleMismatch: false, stakeholderId: uid }),
            fetchBuyerScopedRecords: async (caller, fetchLimit) => {
              const query = adminDb.collection("placed_orders").where("buyerIds", "array-contains", caller.uid);
              return {
                placedOrders: await readBuyerMatches(query, fetchLimit),
                procurementRequests: [],
                storeOrders: [],
                arrivals: [],
              };
            },
          };
          emuServerApp.get("/api/buyer/my-orders", (req, res) => handleBuyerMyOrdersRequest(req, res, emuDeps));
          emuServerApp.get("/api/buyer/planned-orders", (req, res) => handleBuyerMyOrdersRequest(req, res, {
            verifyHmacToken: emuDeps.verifyHmacToken,
            lookupStakeholderAndAuthStatus: emuDeps.lookupStakeholderAndAuthStatus,
          }));
          const emuSrv = await new Promise<import("http").Server>((r) => {
            const s = emuServerApp.listen(0, "127.0.0.1", () => r(s));
          });
          const emuUrl = `http://127.0.0.1:${(emuSrv.address() as any).port}`;

          try {
            const tokA = createSignedToken({ sub: "uid-emu-a", username: "a", role: "merchant", email: "a@tejasc.in", name: "BUYER A" });
            const tokB = createSignedToken({ sub: "uid-emu-b", username: "b", role: "merchant", email: "b@tejasc.in", name: "BUYER B" });

            const resAText = await (await fetch(`${emuUrl}/api/buyer/my-orders`, { headers: { Authorization: `Bearer ${tokA}` } })).text();
            const resBText = await (await fetch(`${emuUrl}/api/buyer/my-orders`, { headers: { Authorization: `Bearer ${tokB}` } })).text();

            const jsonA = JSON.parse(resAText);
            const jsonB = JSON.parse(resBText);

            assert.strictEqual(jsonA.orders.length, 1);
            assert.strictEqual(jsonA.orders[0].id, "SUB-EA");
            assert.ok(!resAText.includes("SUB-EB") && !resAText.includes("9900000002") && !resAText.includes("8900"));

            assert.strictEqual(jsonB.orders.length, 1);
            assert.strictEqual(jsonB.orders[0].id, "SUB-EB");
            assert.ok(!resBText.includes("SUB-EA") && !resBText.includes("9900000001") && !resBText.includes("9500"));

            // The newest PO sorts last by Firestore document ID, beyond the first batch.
            const batch = adminDb.batch();
            for (let i = 0; i <= 250; i++) {
              batch.set(adminDb.collection("placed_orders").doc("Z-" + String(i).padStart(3, "0")), {
                buyerIds: ["uid-emu-a"], buyerId: "uid-emu-a", placedAt: 1700000000000 + i,
              });
            }
            await batch.commit();
            const page = await fetch(`${emuUrl}/api/buyer/my-orders?limit=1`, {
              headers: { Authorization: `Bearer ${tokA}` },
            }).then(res => res.json());
            assert.equal(page.totalCount, 252);
            assert.equal(page.orders[0].id, "Z-250");

            const getPlanned = (after?: string) => fetch(
              `${emuUrl}/api/buyer/planned-orders?limit=1${after ? `&after=${encodeURIComponent(after)}` : ""}`,
              { headers: { Authorization: `Bearer ${tokA}` } },
            ).then(res => res.json());
            const first = await getPlanned();
            assert.equal(first.orders[0].id, "Z-250");
            assert.equal(first.totalCount, 252);
            await assertFails(getDoc(doc(buyerADb, "buyer_order_page_plans", "uid-emu-a_newest")));

            // A new order after the initial scan does not change the short-lived plan.
            await adminDb.collection("placed_orders").doc("Z-NEW").set({
              buyerId: "uid-emu-a", placedAt: 1700000000500,
            });
            const second = await getPlanned(first.nextAfter);
            assert.equal(second.orders[0].id, "Z-249");
            assert.equal(second.totalCount, 252);

            // Re-check ownership against the live document even while the plan is valid.
            await adminDb.collection("placed_orders").doc("Z-249").update({
              buyerId: "uid-emu-b", buyerIds: ["uid-emu-b"],
            });
            const afterTransfer = await getPlanned(first.nextAfter);
            assert.equal(afterTransfer.orders[0].id, "Z-248");
            assert.ok(!JSON.stringify(afterTransfer.orders).includes("Z-249"));
          } finally {
            await new Promise<void>((r) => emuSrv.close(() => r()));
          }
        } finally {
          await deleteApp(adminApp).catch(() => {});
          await testEnv.cleanup();
        }
      });
    } else {
      console.log("INFO: Set FIRESTORE_EMULATOR_HOST to execute Test #7 (real Firebase Emulator check).");
    }

    await test("8. sortOrder=oldest|newest with nextAfter cursor handles complete history, ties, legacy dates, missing dates & privacy", () => {
      const orders = [
        { id: "PO-MISSING", buyerId: "BUY-A", buyer: "BUYER A", qty: 5, rate: 4000 },
        { id: "PO-LEGACY", buyerId: "BUY-A", buyer: "BUYER A", date: "2026-02-01", qty: 10, rate: 4100 },
        { id: "PO-TIE-B", buyerId: "BUY-A", buyer: "BUYER A", officialPlacedAt: "2026-05-10T10:00:00Z", qty: 15, rate: 4200 },
        { id: "PO-TIE-A", buyerId: "BUY-A", buyer: "BUYER A", officialPlacedAt: "2026-05-10T10:00:00Z", qty: 20, rate: 4300 },
        { id: "PO-NEW", buyerId: "BUY-A", buyer: "BUYER A", officialPlacedAt: "2026-12-20T10:00:00Z", qty: 25, rate: 4400 },
        { id: "PO-OTHER", buyerId: "BUY-B", buyer: "BUYER B", officialPlacedAt: "2026-12-21T10:00:00Z", qty: 99, rate: 9999 },
      ];

      // Paginate oldest-first 2 items at a time using nextAfter
      const oldestCollected: string[] = [];
      let after: [number, string] | undefined = undefined;
      for (let i = 0; i < 4; i++) {
        const res = projectBuyerMyOrders({
          caller: { uid: "BUY-A" },
          placedOrders: [],
          procurementRequests: orders,
          limit: 2,
          sortOrder: "oldest",
          after,
        });
        assert.strictEqual(res.sortOrder, "oldest");
        assert.strictEqual(res.totalCount, 5);
        oldestCollected.push(...res.orders.map((o) => o.id));
        if (!res.hasMore) break;
        assert.ok(res.nextAfter, "nextAfter must be set when hasMore is true");
        after = JSON.parse(res.nextAfter);
      }
      assert.deepStrictEqual(oldestCollected, ["PO-MISSING", "PO-LEGACY", "PO-TIE-A", "PO-TIE-B", "PO-NEW"]);

      // Paginate newest-first 2 items at a time using nextAfter
      const newestCollected: string[] = [];
      after = undefined;
      for (let i = 0; i < 4; i++) {
        const res = projectBuyerMyOrders({
          caller: { uid: "BUY-A" },
          placedOrders: [],
          procurementRequests: orders,
          limit: 2,
          sortOrder: "newest",
          after,
        });
        assert.strictEqual(res.sortOrder, "newest");
        newestCollected.push(...res.orders.map((o) => o.id));
        if (!res.hasMore) break;
        assert.ok(res.nextAfter);
        after = JSON.parse(res.nextAfter);
      }
      assert.deepStrictEqual(newestCollected, ["PO-NEW", "PO-TIE-B", "PO-TIE-A", "PO-LEGACY", "PO-MISSING"]);
    });

    await test("9. PlacedOrders.tsx preserves remote nextAfter/race guards and exposes Newest/Oldest sorting", () => {
      const placedSrc = fs.readFileSync(path.join(process.cwd(), "src", "views", "PlacedOrders.tsx"), "utf8");
      assert.ok(placedSrc.includes("sortOrdersByPlacement(list, sortOrder)"));
      assert.ok(placedSrc.includes("sortOrder: activeSort"));
      assert.ok(placedSrc.includes("payload.nextAfter"));
      assert.ok(placedSrc.includes("stillCurrent()"));
      assert.ok(placedSrc.includes("sortOrderRef.current = nextSort"));
    });
    } finally {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }

  console.log(`\n=== SUMMARY: ${passed} passed, ${failed} failed ===`);
  process.exitCode = failed > 0 ? 1 : 0;
}

run().catch((err) => {
  console.error("Fatal error:", err);
  process.exitCode = 1;
});
