import { testAdminPassword, testEmployeePassword } from './isolatedLoginFixture';
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

process.env.NODE_ENV = "test";
delete process.env.ENABLE_MILLER_PORTAL;

// Minimal browser storage + fetch interceptor shim for isolated client/server integration testing
const memLocal = new Map<string, string>();
const memSession = new Map<string, string>();
const dispatchedEvents: string[] = [];

(globalThis as any).window = {
  location: { hostname: "localhost", origin: "http://localhost:3000" },
  navigator: { onLine: true },
  dispatchEvent: (ev: any) => {
    dispatchedEvents.push(String(ev?.type || ev));
    return true;
  },
  addEventListener: () => {},
  removeEventListener: () => {},
};
(globalThis as any).CustomEvent = class CustomEventShim {
  type: string;
  detail: any;
  constructor(type: string, init?: { detail?: any }) {
    this.type = type;
    this.detail = init?.detail;
  }
};
(globalThis as any).Event = class EventShim {
  type: string;
  constructor(type: string) {
    this.type = type;
  }
};
(globalThis as any).localStorage = {
  getItem: (k: string) => memLocal.get(k) ?? null,
  setItem: (k: string, v: string) => memLocal.set(k, String(v)),
  removeItem: (k: string) => memLocal.delete(k),
  clear: () => memLocal.clear(),
  key: (i: number) => Array.from(memLocal.keys())[i] ?? null,
  get length() {
    return memLocal.size;
  },
};
(globalThis as any).sessionStorage = {
  getItem: (k: string) => memSession.get(k) ?? null,
  setItem: (k: string, v: string) => memSession.set(k, String(v)),
  removeItem: (k: string) => memSession.delete(k),
  clear: () => memSession.clear(),
  key: (i: number) => Array.from(memSession.keys())[i] ?? null,
  get length() {
    return memSession.size;
  },
};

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
  console.log("=== LOCALHOST AUTHENTICATION & FIRESTORE PERMISSION FIX TESTS ===");

  const originalFetch = globalThis.fetch;
  const authUrlCalls: string[] = [];

  // Wrap fetch to detect relative /api/... routing & count Firebase Auth identitytoolkit calls
  let activeBaseUrl = "";
  globalThis.fetch = (async (input: any, init?: any) => {
    const rawUrl = typeof input === "string" ? input : input?.url || "";
    if (rawUrl.includes("identitytoolkit.googleapis.com") || rawUrl.includes("/identitytoolkit/")) {
      authUrlCalls.push(rawUrl);
    }
    if (rawUrl.startsWith("/") && activeBaseUrl) {
      return originalFetch(`${activeBaseUrl}${rawUrl}`, init);
    }
    return originalFetch(input, init);
  }) as any;

  const {
    loginWithServer,
    establishFirebaseSession,
    clearAuthSession,
    performSecureLogout,
    getAuthToken,
    getAuthUser,
  } = await import("../src/lib/auth.js");
  const {
    auth,
    db,
    getCollectionDocs,
    waitForAuthenticatedFirebaseUser,
    classifyFirestoreError,
    resetFirebaseSessionNoticeState,
    PUBLIC_READ_COLLECTIONS,
  } = await import("../src/lib/firebase.js");
  const apiMod = await import("../api/index.js");
  const app = apiMod.default;
  const { mintFirebaseCustomToken, resetFirebaseAdminInitStateForTest } = await import("../backend/firebaseTokenVerifier.js");

  const server = await new Promise<import("http").Server>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const addr = server.address() as any;
  activeBaseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    await test("1. Static source guarantees no allowCreateAccount: true or offline Admin bypass remains", () => {
      const loginSrc = fs.readFileSync(path.resolve("src/views/LoginView.tsx"), "utf8");
      const authSrc = fs.readFileSync(path.resolve("src/lib/auth.ts"), "utf8");

      assert.ok(!loginSrc.includes("allowCreateAccount: true"), "LoginView must never auto-create accounts during login");
      assert.ok(loginSrc.includes("deferSessionCommit: true"), "LoginView must defer session commit until Firebase Auth succeeds");
      assert.ok(loginSrc.includes("requireCustomToken: true"), "Staff/Admin sign-in must require customToken from backend");
      assert.ok(!authSrc.includes("createUserWithEmailAndPassword"), "establishFirebaseSession must not contain sign-up user creation fallback");
      assert.ok(!authSrc.includes("validAdminOfflinePasswords"), "auth.ts must not fall back to hardcoded offline Admin passwords when server fails");
    });

    await test("2. Deferred loginWithServer does not persist role/token before Firebase Auth succeeds", async () => {
      clearAuthSession();
      memLocal.clear();
      memSession.clear();
      dispatchedEvents.length = 0;

      // Temporarily verify fail-closed behavior without emulator env vars
      const savedAuthEmu = process.env.FIREBASE_AUTH_EMULATOR_HOST;
      const savedKey = process.env.FIREBASE_SERVICE_ACCOUNT_KEY;
      delete process.env.FIREBASE_SERVICE_ACCOUNT_KEY;
      delete process.env.FIREBASE_AUTH_EMULATOR_HOST;
      resetFirebaseAdminInitStateForTest();

      try {
        const res = await loginWithServer("tejasadinarayan", testAdminPassword, "admin", undefined, {
          deferSessionCommit: true,
        });
        assert.strictEqual(res.success, true);
        assert.strictEqual(typeof res.token, "string");
        assert.strictEqual(getAuthToken(), null, "Token must NOT be persisted while deferSessionCommit is enabled");
        assert.strictEqual(getAuthUser(), null, "User must NOT be persisted before Firebase Auth completes");
        assert.ok(!dispatchedEvents.includes("role-changed"), "role-changed must NOT fire prematurely");

        if (!res.firebaseCustomToken) {
          assert.strictEqual(res.firebaseAuthError, "firebase_admin_not_configured");
          assert.ok((res.firebaseAuthMessage || "").includes("FIREBASE_SERVICE_ACCOUNT_KEY"));
        }
      } finally {
        if (savedAuthEmu) process.env.FIREBASE_AUTH_EMULATOR_HOST = savedAuthEmu;
        if (savedKey) process.env.FIREBASE_SERVICE_ACCOUNT_KEY = savedKey;
        resetFirebaseAdminInitStateForTest();
        clearAuthSession();
      }
    });

    await test("3. establishFirebaseSession with requireCustomToken fails closed with zero password/signup calls", async () => {
      const beforeCount = authUrlCalls.length;
      const fbRes = await establishFirebaseSession({
        customToken: undefined,
        email: "nani@tejasc.in",
        password: "wrong-password-test",
        requireCustomToken: true,
      });
      assert.strictEqual(fbRes.success, false);
      assert.strictEqual(fbRes.code, "FIREBASE_CUSTOM_TOKEN_REQUIRED");
      assert.strictEqual(authUrlCalls.length, beforeCount, "Must not make any accounts:signInWithPassword or accounts:signUp calls");
    });

    await test("4. Unreachable backend fails closed in loginWithServer (never creates client-side fake token)", async () => {
      clearAuthSession();
      const origBase = activeBaseUrl;
      activeBaseUrl = "http://127.0.0.1:1"; // unreachable port
      try {
        const res = await loginWithServer("tejasadinarayan", testAdminPassword, "admin");
        assert.strictEqual(res.success, false);
        assert.strictEqual(res.code, "BACKEND_UNAVAILABLE");
        assert.strictEqual(getAuthToken(), null);
        assert.strictEqual(getAuthUser(), null);
      } finally {
        activeBaseUrl = origBase;
        clearAuthSession();
      }
    });

    await test("5. Unauthenticated session skips protected Firestore collection queries instead of triggering PERMISSION_DENIED", async () => {
      clearAuthSession();
      resetFirebaseSessionNoticeState();
      await auth.signOut().catch(() => {});
      memLocal.set("userRole", "admin"); // Stale/legacy session flag with auth.currentUser === null
      dispatchedEvents.length = 0;

      const readiness = await waitForAuthenticatedFirebaseUser(100);
      assert.strictEqual(readiness.authenticated, false);
      assert.strictEqual(readiness.expiredOrMissingFirebaseAuth, true);
      assert.ok(dispatchedEvents.includes("firebase-session-missing"));

      for (const col of ["stakeholders", "placed_orders", "ledgers", "procurement_requests"]) {
        assert.ok(!PUBLIC_READ_COLLECTIONS.has(col));
        const rows = await getCollectionDocs(col, true);
        assert.deepStrictEqual(rows, [], `${col} must return [] safely when unauthenticated`);
      }

      clearAuthSession();
    });

    await test("6. classifyFirestoreError distinguishes Brave Shields ERR_BLOCKED_BY_CLIENT vs PERMISSION_DENIED", () => {
      const blocked = classifyFirestoreError(new Error("net::ERR_BLOCKED_BY_CLIENT on Firestore/Listen/channel"));
      assert.strictEqual(blocked.kind, "blocked_or_unavailable");
      assert.ok(blocked.message.includes("ERR_BLOCKED_BY_CLIENT"));

      const perm = classifyFirestoreError({ code: "permission-denied", message: "Missing or insufficient permissions." });
      assert.strictEqual(perm.kind, "permission_denied");

      const offline = classifyFirestoreError({ code: "unavailable", message: "Failed to get document because the client is offline." });
      assert.strictEqual(offline.kind, "offline");
    });

    // Live Firebase Auth + Firestore Emulator end-to-end verification
    if (process.env.FIREBASE_AUTH_EMULATOR_HOST && process.env.FIRESTORE_EMULATOR_HOST) {
      const rulesText = fs.readFileSync(path.resolve("firestore.rules"), "utf8");
      const { initializeTestEnvironment } = await import("@firebase/rules-unit-testing");
      const [fsHost, fsPortStr] = process.env.FIRESTORE_EMULATOR_HOST.split(":");
      const fsPort = Number(fsPortStr || "8080");
      const emuProjectId = process.env.VITE_FIREBASE_PROJECT_ID || process.env.FIREBASE_PROJECT_ID || "tejascanavssingstore";

      const testEnv = await initializeTestEnvironment({
        projectId: emuProjectId,
        firestore: {
          rules: rulesText,
          host: fsHost,
          port: fsPort,
        },
      });

      try {
        await testEnv.withSecurityRulesDisabled(async (ctx) => {
          const adminSeedDb = ctx.firestore();
          await adminSeedDb.collection("stakeholders").doc("BUY-EMU-1").set({
            id: "BUY-EMU-1",
            type: "buyers",
            name: "Emulator Buyer One",
            email: "buyer1@emu.test",
            phone: "9900112233",
            status: "Active",
          });
          await adminSeedDb.collection("stakeholders").doc("BUY-EMU-2").set({
            id: "BUY-EMU-2",
            type: "buyers",
            name: "Emulator Buyer Two",
            email: "buyer2@emu.test",
            phone: "9900445566",
            status: "Active",
          });
          await adminSeedDb.collection("placed_orders").doc("TC-EMU-900").set({
            id: "TC-EMU-900",
            poNumber: "TC-EMU-900",
            supplier: "Sri Sai Rice Mill",
            date: "18 Dec 2026",
            placedAt: "2026-12-18T10:00:00.000Z",
            officialPlacedAt: "2026-12-18T10:00:00.000Z",
            originalOrders: [
              { id: "ORD-EMU-1", buyer: "Emulator Buyer One", buyerId: "BUY-EMU-1", qty: 150, rate: 5200 },
              { id: "ORD-EMU-2", buyer: "Emulator Buyer Two", buyerId: "BUY-EMU-2", qty: 90, rate: 5100 },
            ],
          });
          await adminSeedDb.collection("ledgers").doc("LD-EMU-900").set({
            id: "LD-EMU-900",
            purchaseOrderNo: "TC-EMU-900",
            buyerName: "Emulator Buyer One",
            buyerId: "BUY-EMU-1",
            orderedQty: 150,
            qty: 150,
            rate: 5200,
            date: "18 Dec 2026",
          });
          await adminSeedDb.collection("procurement_requests").doc("ORD-EMU-1").set({
            id: "ORD-EMU-1",
            buyer: "Emulator Buyer One",
            buyerId: "BUY-EMU-1",
            status: "Approved",
            qty: 150,
            rate: 5200,
          });
          await adminSeedDb.collection("arrival_entries").doc("ARR-EMU-900").set({
            id: "ARR-EMU-900",
            purchaseOrderNo: "TC-EMU-900",
            buyer: "Emulator Buyer One",
            qty: 50,
            date: "18 Dec 2026",
          });
          await adminSeedDb.collection("patti").doc("PAT-EMU-900").set({
            id: "PAT-EMU-900",
            purchaseOrderNo: "TC-EMU-900",
            netAmount: 780000,
          });
        });

        await test("7. [EMULATOR] Admin login via backend customToken authenticates Firebase & authorizes protected Firestore collections", async () => {
          clearAuthSession();
          await auth.signOut().catch(() => {});
          const tStart = Date.now();
          const beforeAuthCalls = authUrlCalls.length;

          process.env.STAFF_STORE = "firestore";
          const loginRes = await loginWithServer("tejasadinarayan", testAdminPassword, "admin", undefined, {
            deferSessionCommit: true,
          });
          assert.strictEqual(loginRes.success, true);
          assert.ok(loginRes.firebaseCustomToken, "Backend must issue customToken in emulator mode");

          const fbSession = await establishFirebaseSession({
            customToken: loginRes.firebaseCustomToken,
            requireCustomToken: true,
          });
          assert.strictEqual(fbSession.success, true);
          assert.strictEqual(fbSession.uid, "admin-tejas-01");
          assert.ok(auth.currentUser, "auth.currentUser must be set after signInWithCustomToken");

          // Verify signInWithCustomToken did NOT call accounts:signInWithPassword or accounts:signUp
          const newCalls = authUrlCalls.slice(beforeAuthCalls);
          assert.ok(!newCalls.some((u) => u.includes("signInWithPassword") || u.includes("signUp")));

          // Commit app session after Firebase Auth
          const { setAuthSession } = await import("../src/lib/auth.js");
          setAuthSession(loginRes.token!, loginRes.user!);

          const readiness = await waitForAuthenticatedFirebaseUser();
          assert.strictEqual(readiness.authenticated, true);
          assert.strictEqual(readiness.role, "admin");

          const [placed, ledgers, proc, stakeholders, arrivals, patti] = await Promise.all([
            getCollectionDocs("placed_orders", true),
            getCollectionDocs("ledgers", true),
            getCollectionDocs("procurement_requests", true),
            getCollectionDocs("stakeholders", true),
            getCollectionDocs("arrival_entries", true),
            getCollectionDocs("patti", true),
          ]);

          assert.strictEqual(placed.length, 1);
          assert.strictEqual(placed[0].id, "TC-EMU-900");
          assert.strictEqual(ledgers.length, 1);
          assert.strictEqual(ledgers[0].orderedQty, 150);
          assert.strictEqual(proc.length, 1);
          assert.strictEqual(stakeholders.length, 2);
          assert.strictEqual(arrivals.length, 1);
          assert.strictEqual(patti.length, 1);

          const elapsedMs = Date.now() - tStart;
          console.log(`  [EMULATOR PERF] Admin login + custom token + 6 protected collections loaded in ${elapsedMs}ms`);
          assert.ok(elapsedMs < 10000, "Admin authenticated Dashboard data load should complete rapidly");
        });

        await test("8. [EMULATOR] Staff login cannot read raw orders, arrivals or financial collections", async () => {
          await performSecureLogout();

          delete process.env.STAFF_STORE;
          const empRes = await loginWithServer("employee", testEmployeePassword, "employee", undefined, {
            deferSessionCommit: true,
          });
          assert.strictEqual(empRes.success, true);
          assert.ok(empRes.firebaseCustomToken);

          const fbSession = await establishFirebaseSession({
            customToken: empRes.firebaseCustomToken,
            requireCustomToken: true,
          });
          assert.strictEqual(fbSession.success, true);

          const { setAuthSession } = await import("../src/lib/auth.js");
          setAuthSession(empRes.token!, empRes.user!);

          const placed = await getCollectionDocs("placed_orders", true);
          const arrivals = await getCollectionDocs("arrival_entries", true);
          assert.strictEqual(placed.length, 0);
          assert.strictEqual(arrivals.length, 0);

          // Staff must remain isolated from corporate ledgers and patti
          const ledgersBlocked = await getCollectionDocs("ledgers", true);
          const pattiBlocked = await getCollectionDocs("patti", true);
          assert.deepStrictEqual(ledgersBlocked, []);
          assert.deepStrictEqual(pattiBlocked, []);
        });

        await test("9. [EMULATOR] Buyer My Orders isolation returns only own slice and blocks direct placed_orders scan", async () => {
          await performSecureLogout();

          const mintedBuyer = await mintFirebaseCustomToken("BUY-EMU-1", { role: "merchant", email: "buyer1@emu.test" });
          assert.ok(mintedBuyer.token);
          const fbSession = await establishFirebaseSession({ customToken: mintedBuyer.token, requireCustomToken: true });
          assert.strictEqual(fbSession.success, true);
          assert.ok(fbSession.idToken);

          // Client guard + Firestore rules prevent direct buyer placed_orders read
          const directPlaced = await getCollectionDocs("placed_orders", true);
          assert.deepStrictEqual(directPlaced, []);

          const myOrdersRes = await fetch(`${activeBaseUrl}/api/buyer/my-orders`, {
            headers: { Authorization: `Bearer ${fbSession.idToken}` },
          });
          assert.strictEqual(myOrdersRes.status, 200);
          const myOrdersJson = await myOrdersRes.json();
          assert.strictEqual(myOrdersJson.success, true);
          assert.ok(Array.isArray(myOrdersJson.orders));
          assert.strictEqual(myOrdersJson.orders.length, 1);
          assert.strictEqual(myOrdersJson.orders[0].id, "ORD-EMU-1");
          assert.strictEqual(myOrdersJson.orders[0].qty, 150);
          assert.strictEqual(myOrdersJson.orders[0].rate, 5200);
          assert.ok(!JSON.stringify(myOrdersJson).includes("BUY-EMU-2"), "Sibling buyer ID must NEVER leak to BUY-EMU-1");
          assert.ok(!JSON.stringify(myOrdersJson).includes("ORD-EMU-2"), "Sibling sub-order must NEVER leak to BUY-EMU-1");
          assert.ok(!JSON.stringify(myOrdersJson).includes("Emulator Buyer Two"), "Sibling buyer name must NEVER leak");
        });

        await test("10. [EMULATOR] performSecureLogout clears Firebase session & cached data across account switch", async () => {
          await performSecureLogout();
          assert.strictEqual(auth.currentUser, null);
          assert.strictEqual(getAuthToken(), null);
          assert.strictEqual(memLocal.get("placed_orders") ?? null, null);
          const afterLogout = await getCollectionDocs("placed_orders", false);
          assert.deepStrictEqual(afterLogout, []);
        });
      } finally {
        await testEnv.cleanup();
      }
    } else {
      console.log("INFO: Set FIREBASE_AUTH_EMULATOR_HOST & FIRESTORE_EMULATOR_HOST (via firebase emulators:exec) to run tests #7-#10.");
    }
  } finally {
    globalThis.fetch = originalFetch;
    await auth.signOut().catch(() => {});
    server.close();
  }

  console.log(`\nSummary: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    process.exitCode = 1;
  }
}

run().catch((err) => {
  console.error("Fatal test runner error:", err);
  process.exitCode = 1;
});
