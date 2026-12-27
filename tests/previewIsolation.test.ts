import assert from "node:assert/strict";
import http from "node:http";

process.env.NODE_ENV = "test";
process.env.AUTH_SECRET = process.env.AUTH_SECRET || "test_auth_secret_preview_isolation_2026";
process.env.META_APP_SECRET = process.env.META_APP_SECRET || "test_meta_app_secret_preview_isolation_2026";

import app, { createSignedToken, verifyMetaSignature, resetDefaultNotificationService } from "../api/index.js";
import {
  DEFAULT_CONFIG,
  EXPECTED_FIREBASE_PROJECT_ID,
  getBackendPreviewIsolationStatus,
  resolveBackendFirebaseConfig,
} from "../backend/firebaseAppletConfig.js";
import { resolveFrontendFirebaseConfig } from "../src/lib/firebaseAppletConfig.js";
import {
  getExpectedFirebaseProjectId,
  getFirebaseAdminApp,
  getLastFirebaseAdminInitError,
  resetFirebaseAdminInitStateForTest,
  validateAdminServiceAccountMatchesProject,
} from "../backend/firebaseTokenVerifier.js";
import { sendEmailViaGmailApi } from "../backend/gmailOAuthService.js";
import {
  NotificationReliabilityService,
  createInMemoryNotificationAdapter,
  createInMemoryNotificationState,
  verifyDurableStorageStatus,
} from "../src/server/notificationReliabilityService.js";
import {
  isNotificationDryRunMode,
  isPreviewEnvironment,
  validatePreviewRecipient,
} from "../src/utils/previewIsolation.js";

async function runTests() {
  console.log("=== TEJAS CANVASSING: SAFE PREVIEW ENVIRONMENT ISOLATION TESTS ===\n");
  let passed = 0;
  let failed = 0;

  async function test(name: string, fn: () => Promise<void> | void) {
    try {
      await fn();
      console.log(`✅ PASS: ${name}`);
      passed++;
    } catch (err: any) {
      console.error(`❌ FAIL: ${name} ->`, err?.message || err);
      failed++;
    }
  }

  // 1. Production defaults safely to tejascanavssingstore without Preview leakage
  await test("1. Production environment defaults safely to existing production Firebase configuration", () => {
    const prodEnv = { NODE_ENV: "production", VERCEL_ENV: "production" };
    assert.strictEqual(isPreviewEnvironment(prodEnv), false);
    assert.strictEqual(isNotificationDryRunMode(prodEnv), false);

    const backendProd = resolveBackendFirebaseConfig(prodEnv);
    assert.strictEqual(backendProd.projectId, EXPECTED_FIREBASE_PROJECT_ID);

    const frontendProd = resolveFrontendFirebaseConfig(prodEnv);
    assert.strictEqual(frontendProd.projectId, EXPECTED_FIREBASE_PROJECT_ID);
  });

  // 2. Preview missing explicit staging Firebase config fails closed
  await test("2. Preview without staging Firebase env vars fails closed cleanly (never falls back to Production)", () => {
    const emptyPreviewEnv = { VERCEL_ENV: "preview" };
    assert.strictEqual(isPreviewEnvironment(emptyPreviewEnv), true);

    assert.throws(
      () => resolveBackendFirebaseConfig(emptyPreviewEnv),
      /\[Preview Isolation Error\].*Missing:/
    );
    assert.throws(
      () => resolveFrontendFirebaseConfig(emptyPreviewEnv),
      /\[Preview Isolation Error\].*Missing:/
    );

    const status = getBackendPreviewIsolationStatus(emptyPreviewEnv);
    assert.strictEqual(status.isPreview, true);
    assert.strictEqual(status.valid, false);
    assert.strictEqual(status.projectId, "");
  });

  // 3. Preview targeting Production Firebase project/domain/key is rejected
  await test("3. Preview targeting production projectId, authDomain, or API key is strictly blocked", () => {
    const stagingBase = {
      VERCEL_ENV: "preview",
      PREVIEW_FIREBASE_PROJECT_ID: "tejas-staging-preview",
      PREVIEW_FIREBASE_APP_ID: "1:999999999:web:stagingapp123",
      PREVIEW_FIREBASE_API_KEY: "AIzaSyStagingTestKey1234567890",
      PREVIEW_FIREBASE_AUTH_DOMAIN: "tejas-staging-preview.firebaseapp.com",
      VITE_PREVIEW_FIREBASE_PROJECT_ID: "tejas-staging-preview",
      VITE_PREVIEW_FIREBASE_APP_ID: "1:999999999:web:stagingapp123",
      VITE_PREVIEW_FIREBASE_API_KEY: "AIzaSyStagingTestKey1234567890",
      VITE_PREVIEW_FIREBASE_AUTH_DOMAIN: "tejas-staging-preview.firebaseapp.com",
    };

    assert.throws(
      () =>
        resolveBackendFirebaseConfig({
          ...stagingBase,
          PREVIEW_FIREBASE_PROJECT_ID: "tejascanavssingstore",
          VITE_PREVIEW_FIREBASE_PROJECT_ID: "tejascanavssingstore",
        }),
      /cannot target production Firebase project/
    );

    assert.throws(
      () =>
        resolveFrontendFirebaseConfig({
          ...stagingBase,
          VITE_PREVIEW_FIREBASE_AUTH_DOMAIN: DEFAULT_CONFIG.authDomain,
        }),
      /points to Production/
    );

    assert.throws(
      () =>
        resolveFrontendFirebaseConfig({
          ...stagingBase,
          VITE_PREVIEW_FIREBASE_API_KEY: DEFAULT_CONFIG.apiKey,
        }),
      /cannot reuse the Production Firebase web API key/
    );
  });

  // 4. Valid isolated Preview staging config resolves cleanly on both backend and frontend
  await test("4. Isolated Preview staging Firebase config resolves cleanly on backend and frontend", () => {
    const validPreviewEnv = {
      VERCEL_ENV: "preview",
      PREVIEW_FIREBASE_PROJECT_ID: "tejas-staging-preview",
      PREVIEW_FIREBASE_APP_ID: "1:999999999:web:stagingapp123",
      PREVIEW_FIREBASE_API_KEY: "AIzaSyStagingTestKey1234567890",
      PREVIEW_FIREBASE_AUTH_DOMAIN: "tejas-staging-preview.firebaseapp.com",
      VITE_PREVIEW_FIREBASE_PROJECT_ID: "tejas-staging-preview",
      VITE_PREVIEW_FIREBASE_APP_ID: "1:999999999:web:stagingapp123",
      VITE_PREVIEW_FIREBASE_API_KEY: "AIzaSyStagingTestKey1234567890",
      VITE_PREVIEW_FIREBASE_AUTH_DOMAIN: "tejas-staging-preview.firebaseapp.com",
    };

    const be = resolveBackendFirebaseConfig(validPreviewEnv);
    const fe = resolveFrontendFirebaseConfig(validPreviewEnv);
    assert.strictEqual(be.projectId, "tejas-staging-preview");
    assert.strictEqual(fe.projectId, "tejas-staging-preview");
    assert.strictEqual(getExpectedFirebaseProjectId(validPreviewEnv), "tejas-staging-preview");
  });

  // 5. Preview Firebase Admin service account mismatch rejection
  await test("5. Preview Firebase Admin credentials reject Production or mismatched project_id (fail closed)", () => {
    const prodSaCheck = validateAdminServiceAccountMatchesProject(
      { project_id: "tejascanavssingstore", client_email: "firebase-adminsdk@tejascanavssingstore.iam.gserviceaccount.com" },
      "tejas-staging-preview",
      { VERCEL_ENV: "preview", PREVIEW_FIREBASE_PROJECT_ID: "tejas-staging-preview" }
    );
    assert.strictEqual(prodSaCheck.valid, false);
    assert.ok(prodSaCheck.error?.includes("Production project"));

    const otherProjCheck = validateAdminServiceAccountMatchesProject(
      { project_id: "unrelated-project", client_email: "sa@unrelated-project.iam.gserviceaccount.com" },
      "tejas-staging-preview",
      { VERCEL_ENV: "preview", PREVIEW_FIREBASE_PROJECT_ID: "tejas-staging-preview" }
    );
    assert.strictEqual(otherProjCheck.valid, false);

    const matchingCheck = validateAdminServiceAccountMatchesProject(
      { project_id: "tejas-staging-preview", client_email: "sa@tejas-staging-preview.iam.gserviceaccount.com" },
      "tejas-staging-preview",
      { VERCEL_ENV: "preview", PREVIEW_FIREBASE_PROJECT_ID: "tejas-staging-preview" }
    );
    assert.strictEqual(matchingCheck.valid, true);

    const storageStatus = verifyDurableStorageStatus({
      NODE_ENV: "production",
      VERCEL: "1",
      VERCEL_ENV: "preview",
    } as unknown as NodeJS.ProcessEnv);
    assert.strictEqual(storageStatus.adapterKind, "unavailable");
    assert.strictEqual(storageStatus.failClosedProtected, true);
  });

  // 6 & 7. Server-enforced Preview dry-run blocks live Gmail/Meta HTTP calls and clearly logs Simulated status
  await test("6 & 7. Preview dry-run blocks all outbound Gmail/Meta network calls and logs clearly as Simulated", async () => {
    const prevVercelEnv = process.env.VERCEL_ENV;
    const prevMetaPhone = process.env.META_WHATSAPP_PHONE_NUMBER_ID;
    const prevMetaTok = process.env.META_WHATSAPP_TOKEN;
    const realFetch = global.fetch;

    const externalCalls: string[] = [];
    global.fetch = (async (url: any, init?: any) => {
      const u = String(url);
      if (u.includes("gmail.googleapis.com") || u.includes("oauth2.googleapis.com") || u.includes("graph.facebook.com")) {
        externalCalls.push(u);
        throw new Error(`SECURITY VIOLATION: Preview attempted outbound provider request to ${u}`);
      }
      return realFetch(url, init);
    }) as any;

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const base = `http://127.0.0.1:${(server.address() as any).port}`;

    try {
      process.env.VERCEL_ENV = "preview";
      process.env.META_WHATSAPP_PHONE_NUMBER_ID = "123456789";
      process.env.META_WHATSAPP_TOKEN = "fake_meta_token_that_must_never_be_used";
      resetDefaultNotificationService();

      await assert.rejects(
        () =>
          sendEmailViaGmailApi({
            to: "supplier@example.com",
            subject: "Preview Direct Call",
            htmlContent: "<p>PO</p>",
            textContent: "PO",
          }),
        /Dry-Run Guard/
      );

      const adminToken = createSignedToken({
        sub: "admin-prev-1",
        username: "nani",
        role: "admin",
        email: "nani@tejasc.in",
        name: "Preview Admin",
      });

      const dryOrderId = `TC-PREV-DRY-${Date.now()}`;
      const poRes = await fetch(`${base}/api/dispatch-po`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          to: "supplier-qa@example.com",
          supplierName: "QA Synthetic Mill",
          orderId: dryOrderId,
          poNumber: dryOrderId,
          subject: `PO ${dryOrderId}`,
          htmlContent: "<p>PO</p>",
        }),
      });
      assert.strictEqual(poRes.status, 200);
      const poJson = await poRes.json();
      assert.strictEqual(poJson.simulated, true);
      assert.strictEqual(poJson.isLiveSent, false);
      assert.strictEqual(poJson.status, "Simulated");

      // Second invocation in Preview dry-run must also report Simulated (never "already_sent" / "isLiveSent: true")
      const poResSecond = await fetch(`${base}/api/dispatch-po`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          to: "supplier-qa@example.com",
          supplierName: "QA Synthetic Mill",
          orderId: dryOrderId,
          poNumber: dryOrderId,
          subject: `PO ${dryOrderId}`,
          htmlContent: "<p>PO</p>",
        }),
      });
      assert.strictEqual(poResSecond.status, 200);
      const poJsonSecond = await poResSecond.json();
      assert.strictEqual(poJsonSecond.simulated, true);
      assert.strictEqual(poJsonSecond.isLiveSent, false);

      const waRes = await fetch(`${base}/api/dispatch-whatsapp`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          to: "919999901234",
          buyerName: "QA Synthetic Buyer",
          brand: "Keshar Kali",
          qty: "10",
          rate: "8400",
          orderId: dryOrderId,
          poNumber: dryOrderId,
        }),
      });
      assert.strictEqual(waRes.status, 200);
      const waJson = await waRes.json();
      assert.strictEqual(waJson.simulated, true);
      assert.strictEqual(waJson.isLiveSent, false);
      assert.strictEqual(waJson.status, "Simulated");

      // Also verify NotificationReliabilityService commits Simulated without claiming Sent/Accepted
      const state = createInMemoryNotificationState({
        placedOrders: {
          "TC-PREV-DUR-1": {
            id: "TC-PREV-DUR-1",
            poNumber: "TC-PREV-DUR-1",
            officialPlacedAt: "2026-11-25T17:00:00.000Z",
          },
        },
      });
      const service = new NotificationReliabilityService(
        {
          sendEmail: async () => ({
            success: true,
            simulated: true,
            status: "Simulated",
            messageId: "sim_email_preview_999",
            method: "preview_dry_run",
          }),
          sendWhatsApp: async () => ({
            success: true,
            simulated: true,
            status: "Simulated",
            messageId: "sim_wamid_preview_999",
          }),
        },
        createInMemoryNotificationAdapter(state)
      );

      const durRes = await service.dispatchOrderNotificationsDurable({
        orderId: "TC-PREV-DUR-1",
        actor: { uid: "admin-prev", email: "nani@tejasc.in", name: "Preview Admin" },
        emailRequest: {
          to: "supplier@example.com",
          subject: "Dry PO",
          html: "<p>Dry</p>",
          supplierName: "Synthetic Mill",
          poNumber: "TC-PREV-DUR-1",
        },
        whatsappRequests: [
          {
            to: "919999905678",
            buyerName: "Synthetic Buyer",
            brand: "Rice",
            qty: "20",
            rate: "8000",
            subOrderId: "REQ-PREV-1",
            supplierSubOrderNo: "SP-1",
            poNumber: "TC-PREV-DUR-1",
          },
        ],
      });

      assert.strictEqual(durRes.emailResult?.status, "Simulated");
      assert.strictEqual(durRes.whatsappResults[0]?.status, "Simulated");
      const savedOrder = state.placedOrders.get("TC-PREV-DUR-1");
      assert.strictEqual(savedOrder.purchaseOrderSent, false, "Simulated PO email must NOT claim purchaseOrderSent: true");
      assert.strictEqual(savedOrder.poEmailStatus, "Simulated");
      assert.strictEqual(savedOrder.whatsappSent, false, "Simulated WhatsApp must NOT claim whatsappSent: true");
      assert.strictEqual(savedOrder.whatsappStatus, "Simulated");

      const hist = await service.getOrderNotificationHistory("TC-PREV-DUR-1");
      const simLogs = hist.logs.filter(
        (l) => l.eventType === "EMAIL_SIMULATED" || l.eventType === "WHATSAPP_SIMULATED"
      );
      assert.strictEqual(simLogs.length, 2);
      assert.ok(simLogs.every((l) => l.details.includes("[DRY-RUN / SIMULATED — NOT SENT]")));
      assert.strictEqual(externalCalls.length, 0, "Zero outbound Gmail/Meta HTTP calls allowed in Preview");
    } finally {
      global.fetch = realFetch;
      if (prevVercelEnv === undefined) delete process.env.VERCEL_ENV;
      else process.env.VERCEL_ENV = prevVercelEnv;
      if (prevMetaPhone === undefined) delete process.env.META_WHATSAPP_PHONE_NUMBER_ID;
      else process.env.META_WHATSAPP_PHONE_NUMBER_ID = prevMetaPhone;
      if (prevMetaTok === undefined) delete process.env.META_WHATSAPP_TOKEN;
      else process.env.META_WHATSAPP_TOKEN = prevMetaTok;
      resetDefaultNotificationService();
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  // 8. Real customer recipient data rejected in Preview
  await test("8. Real customer emails and mobile numbers are blocked in Preview flows", async () => {
    const prevVercelEnv = process.env.VERCEL_ENV;
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const base = `http://127.0.0.1:${(server.address() as any).port}`;

    try {
      process.env.VERCEL_ENV = "preview";
      resetDefaultNotificationService();

      assert.strictEqual(validatePreviewRecipient("email", "nani@tejasc.in", { VERCEL_ENV: "preview" }).allowed, false);
      assert.strictEqual(validatePreviewRecipient("email", "realbuyer@gmail.com", { VERCEL_ENV: "preview" }).allowed, false);
      assert.strictEqual(validatePreviewRecipient("email", "qa-test@example.com", { VERCEL_ENV: "preview" }).allowed, true);
      assert.strictEqual(validatePreviewRecipient("whatsapp", "919845123456", { VERCEL_ENV: "preview" }).allowed, false);
      assert.strictEqual(validatePreviewRecipient("whatsapp", "919999901234", { VERCEL_ENV: "preview" }).allowed, true);

      const adminToken = createSignedToken({
        sub: "admin-prev-1",
        username: "nani",
        role: "admin",
        email: "nani@tejasc.in",
        name: "Preview Admin",
      });

      const realEmailRes = await fetch(`${base}/api/dispatch-po`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          to: "real-mill@gmail.com",
          supplierName: "Real Mill",
          orderId: "TC-REAL-BLK-1",
          subject: "Blocked Real Email",
          htmlContent: "<p>PO</p>",
        }),
      });
      assert.strictEqual(realEmailRes.status, 400);
      const realEmailData = await realEmailRes.json();
      assert.strictEqual(realEmailData.code, "PREVIEW_REAL_RECIPIENT_BLOCKED");

      const realWaRes = await fetch(`${base}/api/dispatch-whatsapp`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          to: "919845123456",
          buyerName: "Real Customer",
          brand: "Rice",
          qty: "10",
          rate: "8000",
        }),
      });
      assert.strictEqual(realWaRes.status, 400);
      const realWaData = await realWaRes.json();
      assert.strictEqual(realWaData.errorCode, "PREVIEW_REAL_RECIPIENT_BLOCKED");
    } finally {
      if (prevVercelEnv === undefined) delete process.env.VERCEL_ENV;
      else process.env.VERCEL_ENV = prevVercelEnv;
      resetDefaultNotificationService();
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  // 9. Preview Meta webhook signature fail-closed when META_APP_SECRET missing
  await test("9. Preview webhook signature check fails closed when META_APP_SECRET is missing", () => {
    const prevVercelEnv = process.env.VERCEL_ENV;
    const prevSecret = process.env.META_APP_SECRET;
    try {
      process.env.VERCEL_ENV = "preview";
      delete process.env.META_APP_SECRET;
      const result = verifyMetaSignature(Buffer.from("{}"), undefined, undefined);
      assert.strictEqual(result.valid, false);
      assert.strictEqual(result.code, 500);
    } finally {
      if (prevVercelEnv === undefined) delete process.env.VERCEL_ENV;
      else process.env.VERCEL_ENV = prevVercelEnv;
      if (prevSecret === undefined) delete process.env.META_APP_SECRET;
      else process.env.META_APP_SECRET = prevSecret;
    }
  });

  // 10. Incomplete staging config & frontend/backend staging project mismatch fail closed
  await test("10. Incomplete staging config and frontend/backend staging project mismatch fail closed", () => {
    assert.throws(
      () =>
        resolveFrontendFirebaseConfig({
          VERCEL_ENV: "preview",
          VITE_PREVIEW_FIREBASE_PROJECT_ID: "tejas-staging-preview",
          VITE_PREVIEW_FIREBASE_API_KEY: "AIzaSyStagingTestKey1234567890",
          VITE_PREVIEW_FIREBASE_AUTH_DOMAIN: "tejas-staging-preview.firebaseapp.com",
        }),
      /PREVIEW_FIREBASE_APP_ID/
    );

    assert.throws(
      () =>
        resolveBackendFirebaseConfig({
          VERCEL_ENV: "preview",
          PREVIEW_FIREBASE_PROJECT_ID: "tejas-staging-alpha",
          VITE_PREVIEW_FIREBASE_PROJECT_ID: "tejas-staging-beta",
          PREVIEW_FIREBASE_APP_ID: "1:999:web:abc",
          PREVIEW_FIREBASE_API_KEY: "AIzaSyStagingTestKey1234567890",
          PREVIEW_FIREBASE_AUTH_DOMAIN: "tejas-staging-alpha.firebaseapp.com",
        }),
      /must target the same staging Firebase project/
    );
  });

  // 11. Preview refuses Production Firebase Admin initialization even if Production credentials are present
  await test("11. Preview refuses Production Firebase Admin initialization even if Production credentials are present", () => {
    const prevVercel = process.env.VERCEL_ENV;
    const prevProj = process.env.FIREBASE_PROJECT_ID;
    const prevPreProj = process.env.PREVIEW_FIREBASE_PROJECT_ID;
    const prevVitePreProj = process.env.VITE_PREVIEW_FIREBASE_PROJECT_ID;
    const prevGac = process.env.GOOGLE_APPLICATION_CREDENTIALS;
    const prevSa = process.env.FIREBASE_SERVICE_ACCOUNT_KEY;

    try {
      process.env.VERCEL_ENV = "preview";
      process.env.FIREBASE_PROJECT_ID = "tejascanavssingstore";
      delete process.env.PREVIEW_FIREBASE_PROJECT_ID;
      delete process.env.VITE_PREVIEW_FIREBASE_PROJECT_ID;
      process.env.GOOGLE_APPLICATION_CREDENTIALS = "/tmp/prod-sa.json";
      process.env.FIREBASE_SERVICE_ACCOUNT_KEY = JSON.stringify({
        project_id: "tejascanavssingstore",
        client_email: "firebase-adminsdk@tejascanavssingstore.iam.gserviceaccount.com",
      });

      assert.strictEqual(getExpectedFirebaseProjectId(process.env), "");
      resetFirebaseAdminInitStateForTest();
      const adminApp = getFirebaseAdminApp();
      assert.strictEqual(adminApp, null);
      assert.ok(getLastFirebaseAdminInitError()?.includes("Preview isolation error"));
    } finally {
      if (prevVercel === undefined) delete process.env.VERCEL_ENV;
      else process.env.VERCEL_ENV = prevVercel;
      if (prevProj === undefined) delete process.env.FIREBASE_PROJECT_ID;
      else process.env.FIREBASE_PROJECT_ID = prevProj;
      if (prevPreProj === undefined) delete process.env.PREVIEW_FIREBASE_PROJECT_ID;
      else process.env.PREVIEW_FIREBASE_PROJECT_ID = prevPreProj;
      if (prevVitePreProj === undefined) delete process.env.VITE_PREVIEW_FIREBASE_PROJECT_ID;
      else process.env.VITE_PREVIEW_FIREBASE_PROJECT_ID = prevVitePreProj;
      if (prevGac === undefined) delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
      else process.env.GOOGLE_APPLICATION_CREDENTIALS = prevGac;
      if (prevSa === undefined) delete process.env.FIREBASE_SERVICE_ACCOUNT_KEY;
      else process.env.FIREBASE_SERVICE_ACCOUNT_KEY = prevSa;
      resetFirebaseAdminInitStateForTest();
    }
  });

  // 12. Vite Preview build-time config forwards ONLY non-secret web config and rejects missing/Production values
  await test("12. Vite config exposes only non-secret Preview web config, blocks service account keys, and preserves Production", async () => {
    const { loadConfigFromFile } = await import("vite");
    const path = await import("node:path");
    const configPath = path.resolve("vite.config.ts");
    const prevEnv = { ...process.env };

    try {
      // Production mode: no VITE_PREVIEW_FIREBASE_* injected
      delete process.env.VERCEL_ENV;
      delete process.env.FORCE_PREVIEW_ISOLATION;
      delete process.env.PREVIEW_FIREBASE_PROJECT_ID;
      const prodLoaded = await loadConfigFromFile({ mode: "production", command: "build" }, configPath);
      assert.ok(prodLoaded?.config?.define);
      assert.strictEqual(prodLoaded.config.define["import.meta.env.VITE_PREVIEW_FIREBASE_PROJECT_ID"], undefined);

      // Preview mode with missing staging config: fails closed
      process.env.VERCEL_ENV = "preview";
      await assert.rejects(
        () => loadConfigFromFile({ mode: "production", command: "build" }, configPath),
        /Preview Isolation Error/
      );

      // Preview mode with valid PREVIEW_FIREBASE_* and a server SA key: exposes ONLY non-secret web fields
      process.env.PREVIEW_FIREBASE_PROJECT_ID = "tejas-staging-preview-check";
      process.env.PREVIEW_FIREBASE_APP_ID = "1:999:web:staging";
      process.env.PREVIEW_FIREBASE_API_KEY = "AIzaSyStagingWebKey123";
      process.env.PREVIEW_FIREBASE_AUTH_DOMAIN = "tejas-staging-preview-check.firebaseapp.com";
      process.env.PREVIEW_FIREBASE_SERVICE_ACCOUNT_KEY = JSON.stringify({
        project_id: "tejas-staging-preview-check",
        private_key: "-----BEGIN PRIVATE KEY-----\nTEST_ONLY_SECRET\n-----END PRIVATE KEY-----\n",
      });

      const previewLoaded = await loadConfigFromFile({ mode: "production", command: "build" }, configPath);
      assert.ok(previewLoaded?.config?.define);
      assert.strictEqual(
        previewLoaded.config.define["import.meta.env.VITE_PREVIEW_FIREBASE_PROJECT_ID"],
        JSON.stringify("tejas-staging-preview-check")
      );
      assert.strictEqual(
        previewLoaded.config.define["import.meta.env.VITE_PREVIEW_FIREBASE_AUTH_DOMAIN"],
        JSON.stringify("tejas-staging-preview-check.firebaseapp.com")
      );
      const serializedDefine = JSON.stringify(previewLoaded.config.define);
      assert.ok(!serializedDefine.includes("SERVICE_ACCOUNT_KEY"));
      assert.ok(!serializedDefine.includes("TEST_ONLY_SECRET"));
    } finally {
      for (const k of Object.keys(process.env)) {
        if (!(k in prevEnv)) delete process.env[k];
      }
      Object.assign(process.env, prevEnv);
    }
  });

  console.log(`\n=== SUMMARY: ${passed} passed, ${failed} failed (total ${passed + failed}) ===`);
  process.exitCode = failed > 0 ? 1 : 0;
}

runTests().catch((err) => {
  console.error("Fatal error:", err);
  process.exitCode = 1;
});
