import { testAdminPassword, testEmployeePassword } from './isolatedLoginFixture';
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

// Ensure isolated test mode without touching live production
process.env.NODE_ENV = "test";
delete process.env.ENABLE_MILLER_PORTAL;

// Minimal browser storage shim for frontend auth helpers
const memLocal = new Map<string, string>();
const memSession = new Map<string, string>();
(globalThis as any).window = {
  dispatchEvent: () => true,
  addEventListener: () => {},
  removeEventListener: () => {},
};
(globalThis as any).localStorage = {
  getItem: (k: string) => memLocal.get(k) ?? null,
  setItem: (k: string, v: string) => memLocal.set(k, String(v)),
  removeItem: (k: string) => memLocal.delete(k),
  clear: () => memLocal.clear(),
  key: (i: number) => Array.from(memLocal.keys())[i] ?? null,
  get length() { return memLocal.size; },
};
(globalThis as any).sessionStorage = {
  getItem: (k: string) => memSession.get(k) ?? null,
  setItem: (k: string, v: string) => memSession.set(k, String(v)),
  removeItem: (k: string) => memSession.delete(k),
  clear: () => memSession.clear(),
  key: (i: number) => Array.from(memSession.keys())[i] ?? null,
  get length() { return memSession.size; },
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
  console.log("=== MAIN APP SECURITY & MILLER PORTAL DEFERRAL TESTS ===");

  const {
    ENABLE_MILLER_PORTAL,
    getAuthorizedAdminGoogleEmails,
    isAuthorizedAdminGoogleAccount,
    getVerifiedUserRole,
    setAuthSession,
    clearAuthSession,
    loginWithServer, verifyServerSession, discardRejectedSession, getAuthToken,
  } = await import("../src/lib/auth.js");

  const apiMod = await import("../api/index.js");
  const app = apiMod.default;
  const { isMillerPortalEnabled } = apiMod;
  const { mintFirebaseCustomToken } = await import("../backend/firebaseTokenVerifier.js");

  // Start ephemeral Express server for endpoint tests
  const server = await new Promise<import("http").Server>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const addr = server.address() as any;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    await test("1. Miller Portal flag defaults to disabled on frontend and backend", () => {
      assert.strictEqual(ENABLE_MILLER_PORTAL, false);
      assert.strictEqual(isMillerPortalEnabled(), false);
    });

    await test("2. Admin Google allowlist includes verified owner emails and resists localStorage spoofing", () => {
      memLocal.set("admin_trusted_employee_email", "attacker@evil.example");
      const allowed = getAuthorizedAdminGoogleEmails();
      assert.ok(allowed.includes("tejasadinarayan@gmail.com"));
      assert.ok(allowed.includes("tejascanvassing@gmail.com"));
      assert.ok(allowed.includes("nani@tejasc.in"));
      assert.strictEqual(isAuthorizedAdminGoogleAccount("attacker@evil.example"), false);
      memLocal.delete("admin_trusted_employee_email");
    });

    await test("3. Stale cached 'miller' role cannot grant access when Miller Portal is disabled", () => {
      clearAuthSession();
      setAuthSession("header.eyJyb2xlIjoibWlsbGVyIiwidXNlcm5hbWUiOiJiaGFnd2F0aSJ9.sig", {
        sub: "SUP-1",
        username: "bhagwati",
        role: "miller",
        name: "Bhagwati Mill",
        email: "bhagwati@mill.tejasc.in",
      });
      assert.strictEqual(getVerifiedUserRole(), null);
      clearAuthSession();
    });

    await test("4. POST /api/auth/login rejects Miller Portal logins (HTTP 503) while disabled", async () => {
      const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "bhagwati", password: "any", roleHint: "miller" }),
      });
      assert.strictEqual(res.status, 503);
      const data = await res.json();
      assert.strictEqual(data.success, false);
      assert.strictEqual(data.code, "MILLER_PORTAL_DISABLED");
    });

    await test("5. Frontend loginWithServer also blocks 'miller' portal requests cleanly", async () => {
      const res = await loginWithServer("bhagwati", "secret", "miller");
      assert.strictEqual(res.success, false);
      assert.ok((res.error || "").toLowerCase().includes("temporarily disabled"));
    });

    await test("6. Admin & Employee logins authenticate cleanly and report custom token metadata", async () => {
      const adminRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "tejasadinarayan", password: testAdminPassword, roleHint: "admin" }),
      });
      assert.strictEqual(adminRes.status, 200);
      const adminJson = await adminRes.json();
      assert.strictEqual(adminJson.success, true);
      assert.strictEqual(adminJson.user.role, "admin");
      assert.strictEqual(adminJson.user.sub, "admin-tejas-01");
      assert.strictEqual(typeof adminJson.token, "string");
      assert.strictEqual(typeof adminJson.firebaseAuthAvailable, "boolean");

      // Use the live test server for both the initial guard and a dashboard reload.
      const originalFetch = globalThis.fetch;
      globalThis.fetch = (url, init) => originalFetch(new URL(String(url), baseUrl), init);
      const previousEpoch = process.env.ADMIN_SESSION_EPOCH;
      try {
        setAuthSession(adminJson.token, adminJson.user);
        assert.equal((await verifyServerSession())?.role, 'admin');
        memSession.clear();
        assert.equal((await verifyServerSession())?.role, 'admin');
        process.env.ADMIN_SESSION_EPOCH = crypto.randomUUID();
        assert.equal(await verifyServerSession(getAuthToken(), discardRejectedSession), null);
        assert.equal(getVerifiedUserRole(), null);
        assert.equal(getAuthToken(), null);
        memSession.set('tejas_auth_token_v1', adminJson.token);
        memLocal.set('tejas_auth_token_v1', 'newer-session');
        discardRejectedSession(adminJson.token);
        assert.equal(getAuthToken(), 'newer-session');
        discardRejectedSession(adminJson.token);
        assert.equal(getAuthToken(), 'newer-session');
      } finally {
        if (previousEpoch === undefined) delete process.env.ADMIN_SESSION_EPOCH;
        else process.env.ADMIN_SESSION_EPOCH = previousEpoch;
        globalThis.fetch = originalFetch;
        clearAuthSession();
      }

      const empRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "employee", password: testEmployeePassword, roleHint: "employee" }),
      });
      assert.strictEqual(empRes.status, 200);
      const empJson = await empRes.json();
      assert.strictEqual(empJson.success, true);
      assert.strictEqual(empJson.user.role, "employee");
      assert.strictEqual(empJson.user.sub, "EMP-01");

      for (const path of ["employees","operations-orders","daily-rates"]) {
        const result = await fetch(baseUrl + "/api/auth/" + path, {headers:{Authorization:"Bearer "+empJson.token}});
        assert.equal(result.status,403);
      }
      assert.equal(apiMod.verifySignedToken(adminJson.token)?.role,"admin");
      try {
        process.env.ADMIN_SESSION_EPOCH = crypto.randomUUID();
        assert.equal(apiMod.verifySignedToken(adminJson.token),null);
        assert.equal(apiMod.verifySignedToken(empJson.token)?.role,"employee");
        delete process.env.ADMIN_SESSION_EPOCH;
        process.env.ADMIN_LOGIN_DISABLED = "true";
        assert.equal(apiMod.verifySignedToken(adminJson.token),null);
      } finally {
        delete process.env.ADMIN_SESSION_EPOCH;
        delete process.env.ADMIN_LOGIN_DISABLED;
      }

      // Wrong admin username/password without roleHint must NOT fall through to merchant
      const badAdminRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "nani@tejasc.in", password: "wrong-password" }),
      });
      assert.strictEqual(badAdminRes.status, 401);
    });

    await test("7. Merchant login strictly rejects nonexistent/unverified accounts with 401 and NEVER mints tokens", async () => {
      const nonExistentRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "nonexistent_audit_buyer_00", password: "some-password", roleHint: "merchant" }),
      });
      assert.strictEqual(nonExistentRes.status, 401);
      const nonExistentJson = await nonExistentRes.json();
      assert.strictEqual(nonExistentJson.success, false);
      assert.strictEqual(nonExistentJson.token, undefined);
      assert.strictEqual(nonExistentJson.firebaseCustomToken, undefined);

      const unverifiedPhoneRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "9876543210", password: "some-password", roleHint: "merchant" }),
      });
      assert.strictEqual(unverifiedPhoneRes.status, 401);
      const unverifiedPhoneJson = await unverifiedPhoneRes.json();
      assert.strictEqual(unverifiedPhoneJson.success, false);
      assert.strictEqual(unverifiedPhoneJson.token, undefined);
      assert.strictEqual(unverifiedPhoneJson.firebaseCustomToken, undefined);

      const forgedIdTokenRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: "forged@buyer.example",
          password: "",
          roleHint: "merchant",
          firebaseIdToken: "not.a.valid.firebase.jwt",
        }),
      });
      assert.strictEqual(forgedIdTokenRes.status, 401);
      const forgedJson = await forgedIdTokenRes.json();
      assert.strictEqual(forgedJson.success, false);
      assert.strictEqual(forgedJson.token, undefined);
    });

    await test("8. mintFirebaseCustomToken handles missing Admin SDK gracefully and validates UIDs", async () => {
      const invalidUid = await mintFirebaseCustomToken("", { role: "admin" });
      assert.strictEqual(invalidUid.token, null);
      const noCreds = await mintFirebaseCustomToken("admin-tejas-01", { role: "admin", admin: true });
      assert.strictEqual(noCreds.token, null);
      assert.strictEqual(noCreds.error, "firebase_admin_not_configured");
    });

    await test("9. App A <-> App B integration (/api/integration/miller-updates) remains active while Miller Portal is disabled", async () => {
      const url = `${baseUrl}/api/integration/miller-updates`;
      assert.strictEqual((await fetch(url)).status, 401);
      const token = apiMod.createSignedToken({sub: 'staff-test', username: 'staff', role: 'employee', name: 'Test Staff', email: 'staff@example.test'});
      assert.equal((await fetch(url, {headers: {Authorization: 'Bearer ' + token}})).status,401);
      const admin = apiMod.createSignedToken({sub:'admin-test',username:'admin',role:'admin',name:'Demo',email:'admin@example.test'});
      const res = await fetch(url, {headers: {Authorization: 'Bearer ' + admin}});
      assert.strictEqual(res.status, 200);
      const json = await res.json();
      assert.strictEqual(json.success, true);
      assert.ok(Array.isArray(json.updates));
    });

    await test("10. CheckoutView & OrdersDashboard preserve buyer ownership metadata without affecting WhatsApp/Gmail triggers", () => {
      const checkoutSrc = fs.readFileSync(path.join(process.cwd(), "src", "views", "CheckoutView.tsx"), "utf8");
      assert.ok(checkoutSrc.includes("buyerId: activeUid"), "CheckoutView must attach buyerId for Firestore owner rules");
      assert.ok(!checkoutSrc.includes("auth.currentUser?.email || localStorage.getItem('userEmail')"), "CheckoutView must not put mismatched localStorage email into verified buyerEmail");
      const dashSrc = fs.readFileSync(path.join(process.cwd(), "src", "views", "OrdersDashboard.tsx"), "utf8");
      assert.ok(dashSrc.includes("buyerIds: orderBuyerIds"), "OrdersDashboard must preserve buyerIds on grouped orders");
      const placedSrc = fs.readFileSync(path.join(process.cwd(), "src", "views", "PlacedOrders.tsx"), "utf8");
      assert.ok(placedSrc.includes("/api/buyer/my-orders"), "PlacedOrders Buyer My Orders must read via server projection");
      assert.ok(!placedSrc.includes("query(collection(db, 'placed_orders'), where('buyerIds', 'array-contains', uid))"), "PlacedOrders must not attach direct buyer placed_orders listener");
    });

    await test("11. Disabled employee account cannot obtain HMAC or Custom Token (HTTP 403)", async () => {
      // Login as admin first, create a disabled employee, attempt login, then clean up
      const adminRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "tejasadinarayan", password: testAdminPassword, roleHint: "admin" }),
      });
      const adminJson = await adminRes.json();
      await fetch(`${baseUrl}/api/auth/manage-employee`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminJson.token}`,
        },
        body: JSON.stringify({
          action: "create",
          employee: { id: "EMP-TEMP-DIS", username: "tempdisabled", password: testEmployeePassword, name: "Temp Staff" },
        }),
      });
      const disabled = await fetch(`${baseUrl}/api/auth/manage-employee`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminJson.token}` },
        body: JSON.stringify({action: "update", employee: {username: "tempdisabled", disabled: true, password: testEmployeePassword}}),
      });
      assert.equal(disabled.status, 200);
      const denied = await fetch(`${baseUrl}/api/auth/login`, {
        method: "POST", headers: {"Content-Type":"application/json"},
        body: JSON.stringify({username: "tempdisabled", password: testEmployeePassword, roleHint: "employee"}),
      });
      assert.equal(denied.status, 403);
      assert.equal((await denied.json()).firebaseCustomToken, undefined);
      // Also verify deletion revokes login.
      await fetch(`${baseUrl}/api/auth/manage-employee`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminJson.token}`,
        },
        body: JSON.stringify({ action: "delete", employee: { username: "tempdisabled" } }),
      });
      const revRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "tempdisabled", password: testEmployeePassword, roleHint: "employee" }),
      });
      assert.strictEqual(revRes.status, 401);
    });

    await test("12. Non-admin HMAC token cannot obtain Custom Token or access verify-action admin confirmation", async () => {
      const empRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "employee", password: testEmployeePassword, roleHint: "employee" }),
      });
      const empJson = await empRes.json();
      const verifyActionRes = await fetch(`${baseUrl}/api/auth/verify-action`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${empJson.token}`,
        },
        body: JSON.stringify({ action: "delete_order" }),
      });
      assert.strictEqual(verifyActionRes.status, 403);
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  console.log(`\n=== SUMMARY: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error("Fatal test error:", err);
  process.exit(1);
});
