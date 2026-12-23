import assert from "assert";
import crypto from "crypto";
import http from "http";

process.env.NODE_ENV = "test";
process.env.AUTH_SECRET = process.env.AUTH_SECRET || "test_auth_secret_reliable_notifications_2026";
process.env.META_APP_SECRET = process.env.META_APP_SECRET || "test_meta_app_secret_reliable_notifications_2026";
process.env.META_WHATSAPP_VERIFY_TOKEN = process.env.META_WHATSAPP_VERIFY_TOKEN || "test_verify_token_2026";

import app, { createSignedToken, resetDefaultNotificationService } from "../api/index.js";
import {
  DurableStorageUnavailableError,
  NotificationReliabilityService,
  createInMemoryNotificationAdapter,
  createInMemoryNotificationState,
  getDefaultNotificationAdapter,
  validateIndianMobileForWhatsApp,
  verifyDurableStorageStatus,
  type NotificationProviderExecutors,
} from "../src/server/notificationReliabilityService.js";
import {
  formatTimestampISTWithSeconds,
  getOrderPlacementSortKey,
  resolveOrderPlacementMeta,
  sortOrdersNewestPlacementFirst,
} from "../src/utils/orderChronology.js";
import {
  planPlacedOrderCorrection,
  type VerifiedEditorActor,
} from "../src/utils/placedOrderCorrectionCore.js";
import { planLegacyLedgerLinkRepair } from "../src/utils/poLedgerLinkage.js";

function computeMetaSignature(payload: string, secret: string): string {
  const hmac = crypto.createHmac("sha256", secret).update(Buffer.from(payload, "utf8")).digest("hex");
  return `sha256=${hmac}`;
}

async function runTests() {
  console.log("=== TEJAS CANVASSING: RELIABLE NOTIFICATIONS & CHRONOLOGICAL LOGS TESTS ===\n");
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

  const adminActor = {
    uid: "admin-nani-01",
    email: "nani@tejasc.in",
    name: "Tejas Adinarayan",
    authMethod: "server-hmac",
  };

  await test("Offline POs bypass durable dispatch, retry and recovery", async () => {
    const legacyId = "TC-OFFLINE1";
    const newId = "OFF-PO-20260706-A1B2C3";
    const state = createInMemoryNotificationState({
      placedOrders: {
        [legacyId]: { id: legacyId, source: "offline-direct" },
        [newId]: { id: newId, isOfflineOrder: true },
      },
    });
    let calls = 0;
    const service = new NotificationReliabilityService({
      sendEmail: async () => { calls++; throw new Error("Unexpected provider call"); },
      sendWhatsApp: async () => { calls++; throw new Error("Unexpected provider call"); },
    }, createInMemoryNotificationAdapter(state));
    const request = {
      emailRequest: { to: "mill@example.org", subject: "Synthetic PO", html: "<p>Fixture</p>", supplierName: "Fixture Mill", poNumber: newId },
      whatsappRequests: [{ to: "919876543210", buyerName: "Fixture", brand: "Rice", qty: "10", rate: "100", poNumber: newId }],
    };
    for (const orderId of [legacyId, newId]) {
      const result = await service.dispatchOrderNotificationsDurable({ ...request, orderId, orderSnapshot: { id: orderId } });
      assert.equal(result.overallEmailStatus, "Not Sent");
      await service.dispatchOrderNotificationsDurable({ ...request, orderId, isRetry: true, forceResendEmail: true });
    }
    assert.equal(state.jobs.size, 0);
    state.jobs.set("legacy-job", {
      id: "legacy-job", orderId: legacyId, poNumber: legacyId, channel: "email", status: "Queued",
      emailPayload: request.emailRequest,
    } as import("../src/server/notificationReliabilityService.js").NotificationJobRecord);
    await service.recoverStalledJobs(undefined);
    assert.equal(calls, 0);
  });

  await test("Direct offline notification endpoints require an explicit manual send", async () => {
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert(address && typeof address !== "string");
    try {
      for (const path of ["dispatch-po", "dispatch-whatsapp"]) {
        const response = await fetch(`http://127.0.0.1:${address.port}/api/${path}`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer test-admin-token" },
          body: JSON.stringify({ orderId: "OFF-PO-20260706-A1B2C3" }),
        });
        assert.equal(response.status, 409);
      }
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  // 1. Gmail succeeds / WhatsApp fails independently
  await test("1. Gmail succeeds / WhatsApp fails: independent execution, durable records, order preserved", async () => {
    const officialPlacedAt = "2026-11-25T09:15:30.000Z";
    const state = createInMemoryNotificationState({
      placedOrders: {
        "TC-REL-001": {
          id: "TC-REL-001",
          poNumber: "TC-REL-001",
          supplier: "Sri Laxmi Rice Mill",
          officialPlacedAt,
          placedAt: officialPlacedAt,
          createdAt: officialPlacedAt,
          originalOrders: [
            {
              id: "ORD-1",
              supplierSubOrderNo: "SL-1",
              buyer: "Ananda Agro",
              product: "Keshar Kali",
              qty: 50,
              rate: 8400,
              phone: "919876543210",
            },
          ],
        },
      },
    });
    const adapter = createInMemoryNotificationAdapter(state);

    const service = new NotificationReliabilityService(
      {
        sendEmail: async () => ({
          success: true,
          status: "Sent",
          messageId: "gmail_msg_001",
          threadId: "thr_001",
          method: "gmail_api",
        }),
        sendWhatsApp: async () => ({
          success: false,
          status: "Failed",
          errorCode: "131026",
          errorMessage: "Message undeliverable",
          retryable: false,
          uncertain: false,
        }),
      },
      adapter
    );

    const res = await service.dispatchOrderNotificationsDurable({
      orderId: "TC-REL-001",
      poNumber: "TC-REL-001",
      actor: adminActor,
      emailRequest: {
        to: "supplier@mill.com",
        subject: "PO TC-REL-001",
        html: "<p>PO HTML</p>",
        supplierName: "Sri Laxmi Rice Mill",
        poNumber: "TC-REL-001",
      },
      whatsappRequests: [
        {
          to: "919876543210",
          buyerName: "Ananda Agro",
          brand: "Keshar Kali",
          qty: "50",
          rate: "8400",
          subOrderId: "ORD-1",
          supplierSubOrderNo: "SL-1",
          poNumber: "TC-REL-001",
        },
      ],
    });

    assert.strictEqual(res.emailResult?.status, "Sent");
    assert.strictEqual(res.whatsappResults[0]?.status, "Failed");
    assert.strictEqual(res.overallEmailStatus, "Sent");
    assert.strictEqual(res.overallWaStatus, "Failed");

    const persisted = state.placedOrders.get("TC-REL-001");
    assert.strictEqual(persisted.purchaseOrderSent, true);
    assert.strictEqual(persisted.whatsappSent, false);
    assert.strictEqual(persisted.officialPlacedAt, officialPlacedAt);

    const hist = await service.getOrderNotificationHistory("TC-REL-001");
    assert.ok(hist.logs.some((l) => l.eventType === "ORDER_PLACED" && l.timestampIso === officialPlacedAt));
    assert.ok(hist.logs.some((l) => l.eventType === "EMAIL_SENT" && l.providerMessageId === "gmail_msg_001"));
    assert.ok(hist.logs.some((l) => l.eventType === "WHATSAPP_FAILED" && l.errorCode === "131026"));
  });

  // 2. WhatsApp succeeds / Gmail fails
  await test("2. WhatsApp succeeds / Gmail fails: WhatsApp preserved when retrying only Gmail", async () => {
    const state = createInMemoryNotificationState({
      placedOrders: {
        "TC-REL-002": {
          id: "TC-REL-002",
          poNumber: "TC-REL-002",
          officialPlacedAt: "2026-11-25T10:00:00.000Z",
          placedAt: "2026-11-25T10:00:00.000Z",
          createdAt: "2026-11-25T10:00:00.000Z",
          originalOrders: [
            {
              id: "ORD-2",
              supplierSubOrderNo: "SL-2",
              buyer: "Rama Traders",
              product: "Sona Masoori",
              qty: 30,
              rate: 7200,
              phone: "919845098450",
            },
          ],
        },
      },
    });
    const adapter = createInMemoryNotificationAdapter(state);
    let waSendCount = 0;
    let failEmail = true;

    const service = new NotificationReliabilityService(
      {
        sendEmail: async () => {
          if (failEmail) {
            return {
              success: false,
              status: "Failed",
              errorCode: "HTTP_503",
              errorMessage: "Gmail temporary upstream unavailable",
              retryable: true,
            };
          }
          return { success: true, status: "Sent", messageId: "gmail_retry_002", method: "gmail_api" };
        },
        sendWhatsApp: async () => {
          waSendCount++;
          return { success: true, status: "Accepted", messageId: "wamid.REL002" };
        },
      },
      adapter
    );

    const emailPayload = {
      to: "miller@mill.com",
      subject: "PO TC-REL-002",
      html: "<p>PO</p>",
      supplierName: "Mill",
      poNumber: "TC-REL-002",
    };
    const waPayload = {
      to: "919845098450",
      buyerName: "Rama Traders",
      brand: "Sona Masoori",
      qty: "30",
      rate: "7200",
      subOrderId: "ORD-2",
      supplierSubOrderNo: "SL-2",
      poNumber: "TC-REL-002",
    };

    const first = await service.dispatchOrderNotificationsDurable({
      orderId: "TC-REL-002",
      actor: adminActor,
      emailRequest: emailPayload,
      whatsappRequests: [waPayload],
    });
    assert.strictEqual(first.emailResult?.status, "Failed");
    assert.strictEqual(first.whatsappResults[0]?.status, "Accepted");
    assert.strictEqual(waSendCount, 1);

    // Retry ONLY failed channels -> Gmail retries and succeeds, WhatsApp is NOT resent!
    failEmail = false;
    const retry = await service.dispatchOrderNotificationsDurable({
      orderId: "TC-REL-002",
      actor: adminActor,
      isRetry: true,
      retryChannel: "all",
      emailRequest: emailPayload,
      whatsappRequests: [waPayload],
    });
    assert.strictEqual(retry.emailResult?.status, "Sent");
    assert.strictEqual(retry.whatsappResults[0]?.skipped, true);
    assert.strictEqual(retry.whatsappResults[0]?.skipReason, "ALREADY_SUCCEEDED");
    assert.strictEqual(waSendCount, 1, "WhatsApp already Accepted must NOT be resent during general retry");
  });

  // 3. Both notifications fail -> PO preserved cleanly
  await test("3. Both notifications fail: PO and placement timestamp preserved with structured failure reasons", async () => {
    const state = createInMemoryNotificationState({
      placedOrders: {
        "TC-REL-003": {
          id: "TC-REL-003",
          poNumber: "TC-REL-003",
          officialPlacedAt: "2026-11-25T11:00:00.000Z",
          placedAt: "2026-11-25T11:00:00.000Z",
          createdAt: "2026-11-25T11:00:00.000Z",
          originalOrders: [{ id: "ORD-3", supplierSubOrderNo: "SL-3", buyer: "Kiran Foods", product: "Steam Rice", qty: 40, rate: 6000 }],
        },
      },
    });
    const service = new NotificationReliabilityService(
      {
        sendEmail: async () => ({ success: false, status: "Failed", errorCode: "OAUTH_ERROR", errorMessage: "Token revoked", retryable: false }),
        sendWhatsApp: async () => ({ success: false, status: "Failed", errorCode: "132001", errorMessage: "Template mismatch", retryable: false }),
      },
      createInMemoryNotificationAdapter(state)
    );

    const res = await service.dispatchOrderNotificationsDurable({
      orderId: "TC-REL-003",
      actor: adminActor,
      emailRequest: { to: "a@b.com", subject: "PO", html: "<p>PO</p>", supplierName: "Mill", poNumber: "TC-REL-003" },
      whatsappRequests: [{ to: "919900112233", buyerName: "Kiran Foods", brand: "Steam Rice", qty: "40", rate: "6000", subOrderId: "ORD-3", supplierSubOrderNo: "SL-3", poNumber: "TC-REL-003" }],
    });

    assert.strictEqual(res.overallEmailStatus, "Failed");
    assert.strictEqual(res.overallWaStatus, "Failed");
    assert.ok(state.placedOrders.get("TC-REL-003"), "Placed order must remain persisted");
    assert.strictEqual(state.placedOrders.get("TC-REL-003").poEmailErrorCode, "OAUTH_ERROR");
  });

  // 4. Browser closes immediately after saving PO + stale lease recovery worker
  await test("4. Browser disconnects right after saving PO & stale-lease worker completes durable jobs", async () => {
    const state = createInMemoryNotificationState();
    const adapter = createInMemoryNotificationAdapter(state);
    let sentViaWorker = 0;

    // Seed an order snapshot persisted right before browser closed and a crashed lambda left a stale Sending lease
    state.placedOrders.set("TC-REL-004", {
      id: "TC-REL-004",
      poNumber: "TC-REL-004",
      officialPlacedAt: "2026-11-25T11:30:00.000Z",
      placedAt: "2026-11-25T11:30:00.000Z",
      createdAt: "2026-11-25T11:30:00.000Z",
      originalOrders: [{ id: "ORD-4", supplierSubOrderNo: "SL-4", buyer: "Megha Agro", qty: 20, rate: 5000, phone: "919988776655" }],
    });
    state.jobs.set("TC-REL-004__email__supplier", {
      id: "TC-REL-004__email__supplier",
      orderId: "TC-REL-004",
      poNumber: "TC-REL-004",
      channel: "email",
      targetKey: "supplier",
      recipient: "sup@mill.com",
      recipientName: "Mill",
      status: "Sending",
      attemptCount: 1,
      leaseOwner: "crashed_lambda",
      leaseAcquiredAt: "2026-11-25T11:30:01.000Z",
      leaseExpiresAt: "2026-11-25T11:31:00.000Z", // Already expired!
      providerMessageId: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      retryable: true,
      uncertain: false,
      emailPayload: { to: "sup@mill.com", subject: "PO", html: "<p>PO</p>", supplierName: "Mill", poNumber: "TC-REL-004" },
      createdAt: "2026-11-25T11:30:00.000Z",
      updatedAt: "2026-11-25T11:30:01.000Z",
    });

    const recoveryService = new NotificationReliabilityService(
      {
        sendEmail: async () => {
          sentViaWorker++;
          return { success: true, status: "Sent", messageId: "gmail_rec_004" };
        },
        sendWhatsApp: async () => ({ success: true, status: "Accepted", messageId: "wa_rec_004" }),
      },
      adapter
    );

    const recSummary = await recoveryService.recoverStalledJobs(adminActor);
    assert.strictEqual(recSummary.scanned, 1);
    assert.strictEqual(recSummary.recovered, 1);
    assert.strictEqual(sentViaWorker, 1);
    assert.strictEqual(state.placedOrders.get("TC-REL-004").poEmailStatus, "Sent");

    const hist = await recoveryService.getOrderNotificationHistory("TC-REL-004");
    assert.ok(hist.logs.some((l) => l.eventType === "LEASE_RECOVERED"));
  });

  // 5. Provider timeout with uncertain delivery
  await test("5. Provider timeout marks job Uncertain (never claims guaranteed delivery or falsely discards uncertainty)", async () => {
    const state = createInMemoryNotificationState({
      placedOrders: {
        "TC-REL-005": {
          id: "TC-REL-005",
          poNumber: "TC-REL-005",
          officialPlacedAt: "2026-11-25T12:00:00.000Z",
          originalOrders: [{ id: "ORD-5", supplierSubOrderNo: "SL-5", buyer: "B5", qty: 10, rate: 5000, phone: "919845112233" }],
        },
      },
    });

    let waCalls = 0;
    const service = new NotificationReliabilityService(
      {
        sendEmail: async () => {
          const err: any = new Error("The operation timed out");
          err.name = "TimeoutError";
          throw err;
        },
        sendWhatsApp: async () => {
          waCalls++;
          const err: any = new Error("AbortError: request timed out");
          err.name = "AbortError";
          throw err;
        },
      },
      createInMemoryNotificationAdapter(state)
    );

    const res = await service.dispatchOrderNotificationsDurable({
      orderId: "TC-REL-005",
      actor: adminActor,
      emailRequest: { to: "s@mill.com", subject: "PO", html: "<p>PO</p>", supplierName: "Mill", poNumber: "TC-REL-005" },
      whatsappRequests: [{ to: "919845112233", buyerName: "B5", brand: "Rice", qty: "10", rate: "5000", subOrderId: "ORD-5", supplierSubOrderNo: "SL-5", poNumber: "TC-REL-005" }],
    });

    assert.strictEqual(res.emailResult?.status, "Uncertain");
    assert.strictEqual(res.emailResult?.uncertain, true);
    assert.strictEqual(res.whatsappResults[0]?.status, "Uncertain");
    assert.strictEqual(waCalls, 1, "Timeouts must NOT auto-retry blindly inside the same attempt");
  });

  // 6. Double-click duplicate prevention via active lease lock
  await test("6. Double-click duplicate prevention: concurrent dispatches only call providers once", async () => {
    const state = createInMemoryNotificationState({
      placedOrders: {
        "TC-REL-006": {
          id: "TC-REL-006",
          poNumber: "TC-REL-006",
          officialPlacedAt: "2026-11-25T13:00:00.000Z",
          originalOrders: [{ id: "ORD-6", supplierSubOrderNo: "SL-6", buyer: "B6", qty: 10, rate: 5000, phone: "919845223344" }],
        },
      },
    });
    let emailCalls = 0;
    let waCalls = 0;

    const executors: NotificationProviderExecutors = {
      sendEmail: async () => {
        emailCalls++;
        await new Promise((r) => setTimeout(r, 40));
        return { success: true, status: "Sent", messageId: "em_006" };
      },
      sendWhatsApp: async () => {
        waCalls++;
        await new Promise((r) => setTimeout(r, 40));
        return { success: true, status: "Accepted", messageId: "wa_006" };
      },
    };
    const service = new NotificationReliabilityService(executors, createInMemoryNotificationAdapter(state));

    const req = {
      orderId: "TC-REL-006",
      actor: adminActor,
      emailRequest: { to: "s@mill.com", subject: "PO", html: "<p>PO</p>", supplierName: "Mill", poNumber: "TC-REL-006" },
      whatsappRequests: [{ to: "919845223344", buyerName: "B6", brand: "Rice", qty: "10", rate: "5000", subOrderId: "ORD-6", supplierSubOrderNo: "SL-6", poNumber: "TC-REL-006" }],
    };

    const [r1, r2] = await Promise.all([
      service.dispatchOrderNotificationsDurable(req),
      service.dispatchOrderNotificationsDurable(req),
    ]);

    assert.strictEqual(emailCalls, 1, "Gmail must be sent exactly once under concurrent double-click");
    assert.strictEqual(waCalls, 1, "Meta WhatsApp must be sent exactly once under concurrent double-click");
    assert.ok(r1.emailResult?.skipped || r2.emailResult?.skipped, "Second request must be skipped");
  });

  // 7 & 8. Resend older PO does NOT change officialPlacedAt or Placed Orders sort order
  await test("7 & 8. Resending older PO never moves it above newer POs; Admin retry identity logged", async () => {
    const state = createInMemoryNotificationState({
      placedOrders: {
        "TC-OLD": {
          id: "TC-OLD",
          poNumber: "TC-OLD",
          officialPlacedAt: "2026-11-25T08:00:00.000Z",
          placedAt: "2026-11-25T08:00:00.000Z",
          createdAt: "2026-11-25T08:00:00.000Z",
        },
        "TC-NEW": {
          id: "TC-NEW",
          poNumber: "TC-NEW",
          officialPlacedAt: "2026-11-25T16:30:00.000Z",
          placedAt: "2026-11-25T16:30:00.000Z",
          createdAt: "2026-11-25T16:30:00.000Z",
        },
      },
    });
    const service = new NotificationReliabilityService(
      {
        sendEmail: async () => ({ success: true, status: "Sent", messageId: "gmail_resend_old" }),
        sendWhatsApp: async () => ({ success: true, status: "Accepted", messageId: "wa_resend_old" }),
      },
      createInMemoryNotificationAdapter(state)
    );

    await service.dispatchOrderNotificationsDurable({
      orderId: "TC-OLD",
      actor: adminActor,
      isRetry: true,
      forceResendEmail: true,
      retryChannel: "email",
      emailRequest: { to: "sup@mill.com", subject: "PO Resend", html: "<p>PO</p>", supplierName: "Mill", poNumber: "TC-OLD" },
    });

    const oldDoc = state.placedOrders.get("TC-OLD");
    assert.strictEqual(oldDoc.officialPlacedAt, "2026-11-25T08:00:00.000Z");
    assert.ok(oldDoc.lastEmailDispatchedAt, "Resend time stored in lastEmailDispatchedAt, not placement fields");

    const sorted = sortOrdersNewestPlacementFirst([oldDoc, state.placedOrders.get("TC-NEW")]);
    assert.strictEqual(sorted[0].id, "TC-NEW", "Newer PO must remain at top even after resending older PO");
    assert.strictEqual(sorted[1].id, "TC-OLD");

    const hist = await service.getOrderNotificationHistory("TC-OLD");
    assert.ok(hist.logs.some((l) => l.eventType === "MANUAL_RETRY" && l.actorEmail === "nani@tejasc.in"));
  });

  // 9. Multiple POs placed on the same day + legacy historical POs without fabricated timestamps
  await test("9. Same-day POs sort accurately down to exact seconds; legacy records never fabricate timestamps", () => {
    const poMorning = { id: "TC-A1", officialPlacedAt: "2026-11-25T04:30:10.000Z" }; // 10:00:10 AM IST
    const poAfternoon = { id: "TC-A2", officialPlacedAt: "2026-11-25T09:15:45.000Z" }; // 02:45:45 PM IST
    const poEvening = { id: "TC-A3", officialPlacedAt: "2026-11-25T13:59:59.000Z", purchaseOrderSentAt: "2026-11-26T10:00:00.000Z" };
    const poLegacyOnlyDate = { id: "TC-LEG", date: "10-Nov-2026", purchaseOrderSentAt: "2026-11-30T10:00:00.000Z" };

    const sorted = sortOrdersNewestPlacementFirst([poLegacyOnlyDate, poMorning, poEvening, poAfternoon]);
    assert.deepStrictEqual(
      sorted.map((o) => o.id),
      ["TC-A3", "TC-A2", "TC-A1", "TC-LEG"],
      "Legacy order with newer purchaseOrderSentAt must NOT overtake newer placed orders"
    );

    const legMeta = resolveOrderPlacementMeta(poLegacyOnlyDate);
    assert.strictEqual(legMeta.officialPlacedAtIso, null, "Must never fabricate officialPlacedAt for legacy date-only PO");
    assert.strictEqual(getOrderPlacementSortKey(poLegacyOnlyDate) > 0, true, "Legacy date-only fallback still sortable");

    const istDisplay = formatTimestampISTWithSeconds("2026-11-25T09:15:45.000Z");
    assert.ok(istDisplay.includes("IST"), `Expected IST label, got: ${istDisplay}`);
    assert.ok(istDisplay.includes("45"), `Expected explicit seconds '45' in IST formatting, got: ${istDisplay}`);
  });

  // 10. Placement timestamps remain immutable across Buyer Transfer & Ledger Repair
  await test("10. Buyer Transfer and Ledger Repair never mutate officialPlacedAt / sort position", () => {
    const immutablePlacedAt = "2026-11-20T06:10:05.000Z";
    const order = {
      id: "TC-EDIT-1",
      poNumber: "TC-EDIT-1",
      purchaseOrderNo: "TC-EDIT-1",
      date: "20-Nov-2026",
      supplier: "Sri Sai Mill",
      buyer: "Old Buyer",
      officialPlacedAt: immutablePlacedAt,
      placedAt: immutablePlacedAt,
      createdAt: immutablePlacedAt,
      editVersion: 0,
      qty: 50,
      rate: 8000,
      totalAmount: 400000,
      originalOrders: [
        {
          id: "REQ-1001",
          buyerRequestNo: "REQ-1001",
          supplierSubOrderNo: "SSM-1001",
          subOrderNo: "SSM-1001",
          orderNo: "SSM-1001",
          buyer: "Old Buyer",
          buyerId: "BUY-OLD",
          supplier: "Sri Sai Mill",
          brand: "Rice",
          product: "Rice",
          qty: 50,
          rate: 8000,
          amount: 400000,
        },
      ],
    };

    const editor: VerifiedEditorActor = {
      uid: "admin-1",
      email: "nani@tejasc.in",
      name: "Tejas",
      authMethod: "server-hmac",
    };

    const corr = planPlacedOrderCorrection(
      order,
      [
        {
          id: "LED-1",
          purchaseOrderNo: "TC-EDIT-1",
          subOrderId: "REQ-1001",
          buyer: "Old Buyer",
          buyerId: "BUY-OLD",
          partyName: "Old Buyer",
          partyType: "Buyer",
          brand: "Rice",
          product: "Rice",
          qty: 50,
          rate: 8000,
          amount: 400000,
          status: "Placed",
        },
        {
          id: "LED-S-1",
          purchaseOrderNo: "TC-EDIT-1",
          subOrderId: "REQ-1001",
          partyName: "Sri Sai Mill",
          partyType: "Supplier",
          brand: "Rice",
          product: "Rice",
          qty: 50,
          rate: 8000,
          amount: 400000,
          status: "Placed",
        },
      ],
      {
        actionType: "BUYER_TRANSFERRED",
        subOrderTarget: { id: "REQ-1001", subOrderId: "REQ-1001", supplierSubOrderNo: "SSM-1001" },
        transferDestinationBuyer: { id: "BUY-NEW", name: "New Buyer Agro" },
        reason: "Transferred buyer lot accurately",
        expectedEditVersion: 0,
      },
      editor,
      { timestampValue: "2026-11-26T12:00:00.000Z", timestampIso: "2026-11-26T12:00:00.000Z" }
    );

    assert.strictEqual(corr.ok, true, corr.ok === false ? corr.error : "");
    if (corr.ok) {
      assert.strictEqual(corr.plan.mergedOrderData.officialPlacedAt, immutablePlacedAt);
      assert.strictEqual(corr.plan.mergedOrderData.placedAt, immutablePlacedAt);
      assert.strictEqual(corr.plan.mergedOrderData.createdAt, immutablePlacedAt);
      assert.strictEqual(getOrderPlacementSortKey(corr.plan.mergedOrderData), Date.parse(immutablePlacedAt));
    }

    const legacyUnlinkedOrder = {
      ...order,
      originalOrders: [
        {
          supplierSubOrderNo: "SSM-1001",
          subOrderNo: "SSM-1001",
          buyer: "Old Buyer",
          buyerId: "BUY-OLD",
          brand: "Rice",
          product: "Rice",
          qty: 50,
          rate: 8000,
          amount: 400000,
        },
      ],
    };

    const repair = planLegacyLedgerLinkRepair(
      legacyUnlinkedOrder,
      [
        {
          id: "LED-1",
          purchaseOrderNo: "TC-EDIT-1",
          buyer: "Old Buyer",
          partyName: "Old Buyer",
          partyType: "Buyer",
          brand: "Rice",
          product: "Rice",
          qty: 50,
          rate: 8000,
          amount: 400000,
          status: "Placed",
        },
        {
          id: "LED-S-1",
          purchaseOrderNo: "TC-EDIT-1",
          partyName: "Sri Sai Mill",
          partyType: "Supplier",
          brand: "Rice",
          product: "Rice",
          qty: 50,
          rate: 8000,
          amount: 400000,
          status: "Placed",
        },
      ],
      {
        orderId: "TC-EDIT-1",
        reason: "Backfill missing subOrderId",
        buyerMappings: [
          {
            ledgerId: "LED-1",
            subOrderTarget: { supplierSubOrderNo: "SSM-1001", fallbackSubIndex: 0 },
          },
        ],
        supplierMappings: [
          {
            ledgerId: "LED-S-1",
            subOrderTarget: { supplierSubOrderNo: "SSM-1001", fallbackSubIndex: 0 },
          },
        ],
      },
      editor,
      { timestampValue: "2026-11-26T13:00:00.000Z", timestampIso: "2026-11-26T13:00:00.000Z" }
    );
    assert.strictEqual(repair.ok, true, repair.ok === false ? repair.error : "");
    if (repair.ok) {
      assert.strictEqual(repair.plan.mergedOrderData.officialPlacedAt, immutablePlacedAt);
    }
  });

  // 11. Persistence across simulated serverless cold restarts
  await test("11. Serverless restart persistence: fresh service instance retains jobs, logs, and duplicate guards", async () => {
    const sharedFirestoreState = createInMemoryNotificationState({
      placedOrders: {
        "TC-COLD-1": {
          id: "TC-COLD-1",
          poNumber: "TC-COLD-1",
          officialPlacedAt: "2026-11-25T14:00:00.000Z",
        },
      },
    });

    const instance1 = new NotificationReliabilityService(
      {
        sendEmail: async () => ({ success: true, status: "Sent", messageId: "cold_msg_1" }),
        sendWhatsApp: async () => ({ success: true, status: "Accepted", messageId: "wamid.COLD1" }),
      },
      createInMemoryNotificationAdapter(sharedFirestoreState)
    );

    await instance1.dispatchOrderNotificationsDurable({
      orderId: "TC-COLD-1",
      actor: adminActor,
      emailRequest: { to: "s@mill.com", subject: "PO", html: "<p>PO</p>", supplierName: "Mill", poNumber: "TC-COLD-1" },
    });

    // Simulate cold start with brand-new NotificationReliabilityService instance sharing only persistent state
    let instance2EmailCalls = 0;
    const instance2 = new NotificationReliabilityService(
      {
        sendEmail: async () => {
          instance2EmailCalls++;
          return { success: true, status: "Sent", messageId: "should_not_send" };
        },
        sendWhatsApp: async () => ({ success: true, status: "Accepted" }),
      },
      createInMemoryNotificationAdapter(sharedFirestoreState)
    );

    const dupAfterRestart = await instance2.dispatchOrderNotificationsDurable({
      orderId: "TC-COLD-1",
      actor: adminActor,
      emailRequest: { to: "s@mill.com", subject: "PO", html: "<p>PO</p>", supplierName: "Mill", poNumber: "TC-COLD-1" },
    });

    assert.strictEqual(instance2EmailCalls, 0, "Cold-restarted instance must still prevent duplicate PO email send");
    assert.strictEqual(dupAfterRestart.emailResult?.skipped, true);
    const histAfterRestart = await instance2.getOrderNotificationHistory("TC-COLD-1");
    assert.strictEqual(histAfterRestart.jobs.length, 1);
    assert.ok(histAfterRestart.logs.some((l) => l.providerMessageId === "cold_msg_1"));
  });

  // 12. Duplicate and delayed/out-of-order Meta webhooks
  await test("12. Duplicate & out-of-order delayed Meta webhooks progress monotonically in Firestore", async () => {
    const state = createInMemoryNotificationState({
      placedOrders: {
        "TC-WH-1": {
          id: "TC-WH-1",
          poNumber: "TC-WH-1",
          officialPlacedAt: "2026-11-25T15:00:00.000Z",
          originalOrders: [{ id: "ORD-WH", supplierSubOrderNo: "WH-1", buyer: "Buyer WH", qty: 25, rate: 8000, phone: "919845334455" }],
        },
      },
    });
    const service = new NotificationReliabilityService(
      {
        sendEmail: async () => ({ success: true, status: "Sent", messageId: "em_wh" }),
        sendWhatsApp: async () => ({ success: true, status: "Accepted", messageId: "wamid.WH_MONO_01" }),
      },
      createInMemoryNotificationAdapter(state)
    );

    await service.dispatchOrderNotificationsDurable({
      orderId: "TC-WH-1",
      actor: adminActor,
      whatsappRequests: [{ to: "919845334455", buyerName: "Buyer WH", brand: "Rice", qty: "25", rate: "8000", subOrderId: "ORD-WH", supplierSubOrderNo: "WH-1", poNumber: "TC-WH-1" }],
    });

    // 1. Delivered arrives
    const rDeliv = await service.handleMetaWebhookStatusEvent({
      metaMessageId: "wamid.WH_MONO_01",
      status: "delivered",
      metaTimestamp: "1764083000",
    });
    assert.strictEqual(rDeliv.foundJob, true);
    assert.strictEqual(rDeliv.applied, true);
    assert.strictEqual(rDeliv.resultingStatus, "Delivered");

    // 2. Duplicate Delivered arrives -> idempotent skip
    const rDelivDup = await service.handleMetaWebhookStatusEvent({
      metaMessageId: "wamid.WH_MONO_01",
      status: "delivered",
      metaTimestamp: "1764083000",
    });
    assert.strictEqual(rDelivDup.duplicate, true);
    assert.strictEqual(rDelivDup.applied, false);

    // 3. Delayed `sent` arrives out of order -> must NOT downgrade Delivered back to Sent
    const rDelayedSent = await service.handleMetaWebhookStatusEvent({
      metaMessageId: "wamid.WH_MONO_01",
      status: "sent",
      metaTimestamp: "1764082990",
    });
    assert.strictEqual(rDelayedSent.applied, false);
    assert.strictEqual(rDelayedSent.resultingStatus, "Delivered");

    // 4. Delayed `failed` arrives after `delivered` -> must NOT overwrite Delivered
    const rDelayedFailed = await service.handleMetaWebhookStatusEvent({
      metaMessageId: "wamid.WH_MONO_01",
      status: "failed",
      metaTimestamp: "1764082995",
      errors: [{ code: 131026, message: "Delayed failure notice" }],
    });
    assert.strictEqual(rDelayedFailed.applied, false);
    assert.strictEqual(state.placedOrders.get("TC-WH-1").whatsappStatus, "Delivered");

    // 5. `read` arrives -> upgrades job status cleanly to Read while order stays Delivered
    const rRead = await service.handleMetaWebhookStatusEvent({
      metaMessageId: "wamid.WH_MONO_01",
      status: "read",
      metaTimestamp: "1764083100",
    });
    assert.strictEqual(rRead.applied, true);
    assert.strictEqual(rRead.resultingStatus, "Read");

    // Also verify HTTP webhook endpoint accepts valid signed webhook
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as any).port;
    try {
      const payload = JSON.stringify({
        object: "whatsapp_business_account",
        entry: [{ id: "WABA", changes: [{ field: "messages", value: { statuses: [{ id: "wamid.UNKNOWN_999", status: "delivered", timestamp: "1764083200", recipient_id: "919845334455" }] } }] }],
      });
      const res = await fetch(`http://127.0.0.1:${port}/api/webhooks/whatsapp`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Hub-Signature-256": computeMetaSignature(payload, process.env.META_APP_SECRET!),
        },
        body: payload,
      });
      assert.strictEqual(res.status, 200);
    } finally {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  // 13. Unauthorized access to notification logs & dispatch/retry endpoints
  await test("13. Unauthorized & buyer requests rejected (401/403); invalid phone validation never falls back", async () => {
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const base = `http://127.0.0.1:${(server.address() as any).port}`;

    try {
      const unauthLogs = await fetch(`${base}/api/orders/TC-SEC-1/notification-logs`);
      assert.strictEqual(unauthLogs.status, 401);

      const buyerToken = createSignedToken({ sub: "buyer-1", username: "buyer1", role: "merchant", email: "buyer1@example.com", name: "Buyer One" });
      const buyerLogs = await fetch(`${base}/api/orders/TC-SEC-1/notification-logs`, {
        headers: { Authorization: `Bearer ${buyerToken}` },
      });
      assert.strictEqual(buyerLogs.status, 401);

      const buyerRetry = await fetch(`${base}/api/orders/TC-SEC-1/notifications/retry`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${buyerToken}` },
        body: JSON.stringify({ channel: "all" }),
      });
      assert.ok(buyerRetry.status === 401 || buyerRetry.status === 403);

      const staffToken = createSignedToken({ sub: "staff-1", username: "staff1", role: "employee", email: "staff@tejasc.in", name: "Staff" });
      const staffLogs = await fetch(`${base}/api/orders/TC-SEC-1/notification-logs`, {
        headers: { Authorization: `Bearer ${staffToken}` },
      });
      assert.strictEqual(staffLogs.status, 200);

      const adminToken = createSignedToken({ sub: "admin-1", username: "nani", role: "admin", email: "nani@tejasc.in", name: "Admin" });
      const badPhoneWa = await fetch(`${base}/api/dispatch-whatsapp`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ to: "12345", buyerName: "Bad Phone Buyer", brand: "Rice", qty: "10", rate: "5000" }),
      });
      assert.strictEqual(badPhoneWa.status, 400, "Invalid phone must be rejected cleanly with HTTP 400, NEVER fallback number");
      const badPhoneData = await badPhoneWa.json();
      assert.strictEqual(badPhoneData.errorCode, "INVALID_PHONE");
      assert.strictEqual(validateIndianMobileForWhatsApp("911234567890").valid, false);
    } finally {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  // 14. Simultaneous recovery invocations, expired Sending leases, serverless termination & unattended recovery
  await test("14. Unattended recovery: simultaneous sweeps deduplicate, crashed mid-call leases become Uncertain (no double send), transient retries recover", async () => {
    const state = createInMemoryNotificationState({
      placedOrders: {
        "TC-REC-Q1": {
          id: "TC-REC-Q1",
          poNumber: "TC-REC-Q1",
          officialPlacedAt: "2026-11-25T16:00:00.000Z",
          originalOrders: [{ id: "REQ-Q1", supplierSubOrderNo: "SQ-1", buyer: "Buyer Q", qty: 20, rate: 7500, phone: "919845445566" }],
        },
        "TC-REC-MID": {
          id: "TC-REC-MID",
          poNumber: "TC-REC-MID",
          officialPlacedAt: "2026-11-25T16:05:00.000Z",
        },
        "TC-REC-PERM": {
          id: "TC-REC-PERM",
          poNumber: "TC-REC-PERM",
          officialPlacedAt: "2026-11-25T16:10:00.000Z",
        },
      },
    });

    // Job A: Queued job saved before browser disconnected
    state.jobs.set("TC-REC-Q1__email__supplier", {
      id: "TC-REC-Q1__email__supplier",
      orderId: "TC-REC-Q1",
      poNumber: "TC-REC-Q1",
      channel: "email",
      targetKey: "supplier",
      recipient: "mill-q1@example.com",
      recipientName: "Mill Q1",
      status: "Queued",
      attemptCount: 0,
      leaseOwner: null,
      leaseAcquiredAt: null,
      leaseExpiresAt: null,
      providerMessageId: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      retryable: true,
      uncertain: false,
      emailPayload: {
        to: "mill-q1@example.com",
        subject: "PO TC-REC-Q1",
        html: "<p>Queued PO</p>",
        supplierName: "Mill Q1",
        poNumber: "TC-REC-Q1",
      },
      createdAt: "2026-11-25T16:00:01.000Z",
      updatedAt: "2026-11-25T16:00:01.000Z",
    });

    // Job B: Expired Sending lease AFTER externalCallDispatchedAt (serverless crashed mid-provider HTTP request!)
    state.jobs.set("TC-REC-MID__whatsapp__REQ-MID", {
      id: "TC-REC-MID__whatsapp__REQ-MID",
      orderId: "TC-REC-MID",
      poNumber: "TC-REC-MID",
      channel: "whatsapp",
      targetKey: "REQ-MID",
      recipient: "919845778899",
      recipientName: "Mid Crash Buyer",
      status: "Sending",
      attemptCount: 1,
      leaseOwner: "dead_lambda",
      leaseAcquiredAt: "2026-11-25T16:05:01.000Z",
      leaseExpiresAt: "2026-11-25T16:05:45.000Z",
      externalCallDispatchedAt: "2026-11-25T16:05:02.000Z",
      providerMessageId: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      retryable: true,
      uncertain: false,
      whatsappPayload: {
        to: "919845778899",
        buyerName: "Mid Crash Buyer",
        brand: "Rice",
        qty: "10",
        rate: "8000",
        poNumber: "TC-REC-MID",
      },
      createdAt: "2026-11-25T16:05:00.000Z",
      updatedAt: "2026-11-25T16:05:02.000Z",
    });

    // Job C: Permanent non-retryable failure (e.g. template 132001)
    state.jobs.set("TC-REC-PERM__whatsapp__REQ-P", {
      id: "TC-REC-PERM__whatsapp__REQ-P",
      orderId: "TC-REC-PERM",
      poNumber: "TC-REC-PERM",
      channel: "whatsapp",
      targetKey: "REQ-P",
      recipient: "919845001122",
      recipientName: "Perm Buyer",
      status: "Failed",
      attemptCount: 1,
      leaseOwner: null,
      leaseAcquiredAt: null,
      leaseExpiresAt: null,
      providerMessageId: null,
      lastErrorCode: "132001",
      lastErrorMessage: "Template does not exist",
      retryable: false,
      uncertain: false,
      whatsappPayload: {
        to: "919845001122",
        buyerName: "Perm Buyer",
        brand: "Rice",
        qty: "10",
        rate: "8000",
        poNumber: "TC-REC-PERM",
      },
      createdAt: "2026-11-25T16:10:00.000Z",
      updatedAt: "2026-11-25T16:10:05.000Z",
    });

    let q1EmailSent = 0;
    let midWaResent = 0;
    let permWaRetried = 0;

    const adapter = createInMemoryNotificationAdapter(state);
    const makeWorker = () =>
      new NotificationReliabilityService(
        {
          sendEmail: async (p) => {
            if (p.poNumber === "TC-REC-Q1") {
              q1EmailSent++;
              await new Promise((r) => setTimeout(r, 35));
              return { success: true, status: "Sent", messageId: "rec_q1_sent" };
            }
            return { success: false, status: "Failed", errorMessage: "Unexpected email call" };
          },
          sendWhatsApp: async (p) => {
            if (p.poNumber === "TC-REC-MID") midWaResent++;
            if (p.poNumber === "TC-REC-PERM") permWaRetried++;
            return { success: true, status: "Accepted", messageId: "unexpected" };
          },
        },
        adapter
      );

    // Run two simultaneous recovery sweeps simulating overlapping cron / worker invocations
    const [w1, w2] = await Promise.all([
      makeWorker().recoverStalledJobs({ uid: "cron-1", name: "Cron Worker 1" }),
      makeWorker().recoverStalledJobs({ uid: "cron-2", name: "Cron Worker 2" }),
    ]);

    assert.strictEqual(q1EmailSent, 1, "Queued job must be dispatched exactly ONCE even under simultaneous recovery sweeps");
    assert.strictEqual(midWaResent, 0, "Crashed mid-provider-call Sending lease must NEVER be auto-resent");
    assert.strictEqual(permWaRetried, 0, "Permanent failure (132001) must NEVER be auto-retried");
    assert.strictEqual(state.jobs.get("TC-REC-Q1__email__supplier")?.status, "Sent");
    assert.strictEqual(state.jobs.get("TC-REC-MID__whatsapp__REQ-MID")?.status, "Uncertain");
    assert.strictEqual(state.jobs.get("TC-REC-MID__whatsapp__REQ-MID")?.lastErrorCode, "LEASE_EXPIRED_UNCERTAIN");
    assert.ok(w1.recovered + w2.recovered >= 1);
    assert.ok(w1.markedUncertain + w2.markedUncertain >= 1);
  });

  // 15. Fail-closed persistent storage in Production + CRON_SECRET recovery endpoint auth
  await test("15. Fail-closed persistent storage refuses in-memory fallback in Production; /api/cron/recover-notifications enforces CRON_SECRET", async () => {
    const prodEnv = {
      NODE_ENV: "production",
      VERCEL: "1",
      VERCEL_ENV: "production",
    } as unknown as NodeJS.ProcessEnv;

    const statusCheck = verifyDurableStorageStatus(prodEnv);
    assert.strictEqual(statusCheck.adapterKind, "unavailable");
    assert.strictEqual(statusCheck.failClosedProtected, true);
    assert.throws(
      () => getDefaultNotificationAdapter(prodEnv),
      (err: any) => err instanceof DurableStorageUnavailableError && err.code === "DURABLE_STORAGE_UNAVAILABLE"
    );

    const prevNodeEnv = process.env.NODE_ENV;
    const prevVercel = process.env.VERCEL;
    const prevVercelEnv = process.env.VERCEL_ENV;
    const prevCronSecret = process.env.CRON_SECRET;

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const base = `http://127.0.0.1:${(server.address() as any).port}`;

    try {
      // Simulate Vercel production missing FIREBASE_SERVICE_ACCOUNT_KEY -> HTTP 503 DURABLE_STORAGE_UNAVAILABLE
      process.env.NODE_ENV = "production";
      process.env.VERCEL = "1";
      process.env.VERCEL_ENV = "production";
      resetDefaultNotificationService();

      const adminToken = createSignedToken({ sub: "admin-1", username: "nani", role: "admin", email: "nani@tejasc.in", name: "Admin" });
      const failClosedRes = await fetch(`${base}/api/orders/TC-FC-1/notification-logs`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.strictEqual(failClosedRes.status, 503, `Expected 503 when durable storage missing in Production, got ${failClosedRes.status}`);
      const failClosedData = await failClosedRes.json();
      assert.strictEqual(failClosedData.code, "DURABLE_STORAGE_UNAVAILABLE");

      // Switch back to test mode to verify CRON_SECRET authentication cleanly
      process.env.NODE_ENV = prevNodeEnv;
      if (prevVercel === undefined) delete process.env.VERCEL;
      else process.env.VERCEL = prevVercel;
      if (prevVercelEnv === undefined) delete process.env.VERCEL_ENV;
      else process.env.VERCEL_ENV = prevVercelEnv;
      process.env.CRON_SECRET = "test_cron_secret_abc123";
      resetDefaultNotificationService();

      const noAuthCron = await fetch(`${base}/api/cron/recover-notifications`);
      assert.strictEqual(noAuthCron.status, 401);

      const wrongCron = await fetch(`${base}/api/cron/recover-notifications`, {
        headers: { Authorization: "Bearer wrong_secret" },
      });
      assert.strictEqual(wrongCron.status, 401);

      const validCron = await fetch(`${base}/api/cron/recover-notifications`, {
        headers: { Authorization: "Bearer test_cron_secret_abc123" },
      });
      assert.strictEqual(validCron.status, 200);
      const cronJson = await validCron.json();
      assert.strictEqual(cronJson.success, true);

      // General Admin recovery endpoint still rejects unauthenticated or non-admin calls
      const unauthAdminRec = await fetch(`${base}/api/admin/notifications/recover`, { method: "POST" });
      assert.strictEqual(unauthAdminRec.status, 401);
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      if (prevVercel === undefined) delete process.env.VERCEL;
      else process.env.VERCEL = prevVercel;
      if (prevVercelEnv === undefined) delete process.env.VERCEL_ENV;
      else process.env.VERCEL_ENV = prevVercelEnv;
      if (prevCronSecret === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = prevCronSecret;
      resetDefaultNotificationService();
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  console.log(`\n=== SUMMARY: ${passed} passed, ${failed} failed (total ${passed + failed}) ===`);
  process.exitCode = failed > 0 ? 1 : 0;
}

runTests().catch((err) => {
  console.error("Fatal error running test suite:", err);
  process.exitCode = 1;
});
