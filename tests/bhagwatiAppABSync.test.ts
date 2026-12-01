import assert from "assert";
import crypto from "crypto";

process.env.NODE_ENV = "test";
process.env.VERCEL = "1";
process.env.INTEGRATION_SHARED_SECRET = "test_integration_shared_secret_2026";
process.env.AUTH_SECRET = "test_auth_secret_key_tejas_2026";

import {
  BHAGWATI_CANONICAL_NAME,
  canonicalizeSupplierName,
  deriveSupplierCode,
  isBhagwatiSupplier,
  resolveSubOrderNumber,
} from "../api/orderNumbering.js";
import {
  isBhagwatiSupplier as isBhagwatiFrontend,
  canonicalizeSupplierName as canonicalizeFrontend,
  deriveSupplierCode as deriveSupplierCodeFrontend,
} from "../src/utils/orderOperations.js";
import {
  buildSupplierPortalPayload,
  syncPoToSupplierPortal,
} from "../api/supplierPortalService.js";
import { getSyncRecord, clearAllSyncRecords } from "../api/supplierPortalSyncStore.js";
import {
  processSupplierUpdateWebhook,
  syncAcceptedOrdersFromAppB,
  buildWebhookPlacedOrderPatch,
  isQuarantinedDisputedEvent,
} from "../api/millerUpdatesService.js";
import {
  clearAllMillerUpdates,
  getAllMillerUpdates,
  addMillerUpdate,
  deduplicateMillerUpdates,
} from "../api/millerUpdatesStore.js";

function computeSignature(payload: any, secret: string, timestamp: string): string {
  const bodyString = typeof payload === "string" ? payload : JSON.stringify(payload);
  return crypto
    .createHmac("sha256", secret)
    .update(`${timestamp}.${bodyString}`)
    .digest("hex");
}

function mockJsonResponse(status: number, body: any): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: String(status),
    text: async () => JSON.stringify(body),
    json: async () => body,
  } as unknown as Response;
}

async function runTests() {
  console.log("=== STARTING BHAGWATI APP A <-> APP B INTEGRATION TESTS ===\n");
  let passed = 0;
  let failed = 0;

  async function test(name: string, fn: () => Promise<void>) {
    try {
      await fn();
      console.log(`[PASS] ${name}`);
      passed++;
    } catch (err: any) {
      console.error(`[FAIL] ${name}`);
      console.error(err);
      failed++;
    }
  }

  // Clear local /tmp test stores before starting
  clearAllMillerUpdates();
  clearAllSyncRecords();

  // 1 & 2. New Bhagwathi grouped PO with multiple buyers syncing A -> B
  await test("1-2. Grouped Bhagwathi PO builds canonical payload, valid HMAC, and syncs A -> B", async () => {
    const groupedOrder = {
      id: "TC-9PYTEST",
      poNumber: "TC-9PYTEST",
      date: "25-Nov-2026",
      supplier: "Bhagwathi Rice and Agro Industries",
      buyer: "MOOKAMBIKA TRADING CO & 2 others",
      brand: "KESHAR KALI",
      product: "KESHAR KALI",
      originalOrders: [
        { id: "MO-0164", supplierSubOrderNo: "BRI-0069", buyer: "MOOKAMBIKA TRADING CO", qty: 100, rate: 9950, product: "KESHAR KALI", supplier: "Bhagwathi Rice and Agro Industries" },
        { id: "MO-0165", supplierSubOrderNo: "BRI-0068", buyer: "GSS CASH BUSINESS", qty: 75, rate: 9700, product: "KESHAR KALI", supplier: "BHAGWATI RICE AND AGRO INDUSTRIES" },
        { id: "MO-0166", supplierSubOrderNo: "BRI-0067", buyer: "NATIONAL TRADING COMPANY", qty: 45, rate: 9700, product: "KESHAR KALI", supplier: "BHAGWATHI RICE & AGRO INDUSTRIES" },
      ],
    };

    let capturedRequest: any = null;
    const mockFetch: any = async (url: string, init: any) => {
      capturedRequest = { url, init };
      return mockJsonResponse(200, { success: true, poId: 99, poNumber: "TC-9PYTEST" });
    };

    const res = await syncPoToSupplierPortal("TC-9PYTEST", {
      orderDataOverride: groupedOrder,
      fetchFn: mockFetch,
    });

    assert.strictEqual(res.success, true);
    assert.strictEqual(res.status, "Synced");
    assert.strictEqual(res.portalPoId, 99);
    assert.ok(capturedRequest, "Expected fetch to App B to be called");
    assert.ok(capturedRequest.url.endsWith("/api/integration/receive-po"));

    const sentBody = JSON.parse(capturedRequest.init.body);
    assert.strictEqual(sentBody.poNumber, "TC-9PYTEST");
    assert.strictEqual(sentBody.supplierName, BHAGWATI_CANONICAL_NAME);
    assert.strictEqual(sentBody.totalOrderedQuantity, 220);
    assert.strictEqual(sentBody.subOrders.length, 3);
    assert.deepStrictEqual(
      sentBody.subOrders.map((s: any) => s.subOrderNo),
      ["BRI-0069", "BRI-0068", "BRI-0067"]
    );

    const ts = capturedRequest.init.headers["x-integration-timestamp"];
    const sig = capturedRequest.init.headers["x-integration-signature"];
    assert.strictEqual(
      sig,
      computeSignature(capturedRequest.init.body, process.env.INTEGRATION_SHARED_SECRET!, ts)
    );
  });

  // 3. Repeated sync of already-synced PO is idempotent
  await test("3. Repeated sync of already-synced PO does not duplicate outbound call; manual retry honors duplicate ack", async () => {
    let calls = 0;
    const resNoRetry = await syncPoToSupplierPortal("TC-9PYTEST", {
      fetchFn: (async () => {
        calls++;
        return mockJsonResponse(200, { success: true, poId: 99 });
      }) as any,
    });
    assert.strictEqual(resNoRetry.success, true);
    assert.strictEqual(resNoRetry.status, "Synced");
    assert.strictEqual(calls, 0, "Already-synced PO should skip redundant HTTP POST when not manual retry");

    const resRetry = await syncPoToSupplierPortal("TC-9PYTEST", {
      isManualRetry: true,
      orderDataOverride: {
        id: "TC-9PYTEST",
        date: "25-Nov-2026",
        supplier: "BHAGWATI RICE AND AGRO INDUSTRIES",
        originalOrders: [{ id: "MO-0164", buyer: "MOOKAMBIKA TRADING CO", qty: 100, rate: 9950 }],
      },
      fetchFn: (async () => {
        calls++;
        return mockJsonResponse(200, { success: true, duplicate: true, poId: 99 });
      }) as any,
    });
    assert.strictEqual(resRetry.success, true);
    assert.strictEqual(calls, 1);
    assert.ok(resRetry.message?.includes("Idempotent duplicate"));
  });

  // 4-7. App B polling B -> A captures PO_ACCEPTED, inline sub_orders BILL_UPLOADED, LOADING_ADDED, /api/documents, including TC-5693*
  await test("4-7 & 10. App B sync captures acceptance, inline sub-order bill, loading, document bill, and does NOT skip *5693* POs", async () => {
    clearAllMillerUpdates();
    const mockAppBFetch: any = async (url: string) => {
      if (url.endsWith("/api/purchase-orders")) {
        return mockJsonResponse(200, {
          purchaseOrders: [
            {
              id: 2,
              po_number: "TC-5693",
              is_accepted: 1,
              status: "Accepted",
              customer_name: "MUDIT AGRO FOODS",
              notes: "Supplier: Bhagwathi Rice and Agro Industries",
              sub_orders: [
                {
                  sub_order_no: "BRI-0003",
                  buyer_name: "MUDIT AGRO FOODS",
                  bill_no: "1300",
                  bill_url: "/uploads/bills/1300.pdf",
                },
              ],
            },
            {
              id: 21,
              po_number: "TC-569301",
              is_accepted: 1,
              status: "Accepted",
              customer_name: "RAJA TRADERS",
              notes: "Supplier: Bhagwathi Rice",
              sub_orders: [
                {
                  sub_order_no: "BRI-0099",
                  buyer_name: "RAJA TRADERS",
                  bill_no: "BILL-SUB-99",
                  bill_url: "/uploads/bills/bill-sub-99.pdf",
                },
              ],
            },
          ],
        });
      }
      if (url.endsWith("/api/loading-register")) {
        return mockJsonResponse(200, {
          loadingEntries: [
            {
              id: "load-77",
              po_number: "TC-569301",
              sub_order_no: "BRI-0099",
              vehicle_number: "KA-05-ZZ-9988",
              loaded_quantity: 25,
              loading_date: "2026-12-01",
              supplier_name: "Bhagwathi Rice",
              customer_name: "RAJA TRADERS",
            },
          ],
        });
      }
      if (url.endsWith("/api/documents")) {
        return mockJsonResponse(200, {
          documents: [
            {
              id: "doc-88",
              po_number: "TC-569301",
              sub_order_no: "BRI-0099",
              bill_no: "BILL-88",
              file_url: "/uploads/bills/bill-88.pdf",
              supplier_name: "BHAGWATHI RICE & AGRO INDUSTRIES",
              customer_name: "RAJA TRADERS",
            },
          ],
        });
      }
      return mockJsonResponse(404, {});
    };

    const syncRes = await syncAcceptedOrdersFromAppB({ fetchFn: mockAppBFetch });
    assert.strictEqual(syncRes.success, true);
    assert.strictEqual(syncRes.countAccepted, 2);
    assert.strictEqual(syncRes.countLoadings, 1);
    assert.strictEqual(syncRes.countBills, 2); // 1 inline sub-order bill (TC-569301) + 1 doc bill (TC-569301); TC-5693 bill 1300 quarantined!

    const updates = getAllMillerUpdates(false); // production filter active!
    assert.ok(updates.some((u) => u.poNumber === "TC-5693" && u.type === "PO_ACCEPTED"));
    assert.strictEqual(
      updates.some((u) => u.poNumber === "TC-5693" && u.type === "BILL_UPLOADED" && u.billNo === "1300"),
      false,
      "Disputed TC-5693 / BRI-0003 bill 1300 must be quarantined and never auto-reimported"
    );
    assert.ok(updates.some((u) => u.poNumber === "TC-569301" && u.type === "BILL_UPLOADED" && u.billNo === "BILL-SUB-99"));
    assert.ok(updates.some((u) => u.poNumber === "TC-569301" && u.type === "TRUCK_LOADED" && u.vehicleNumber === "KA-05-ZZ-9988"));
    assert.ok(updates.every((u) => u.millerName === BHAGWATI_CANONICAL_NAME));
  });

  // 7b & 8. Repeated identical webhook deliveries are idempotent; failed/rejected outbound & invalid webhooks handled properly
  await test("7b-8. Repeated webhook events remain idempotent; outbound 400/500/missing-secret and App B sync failure are never masked", async () => {
    clearAllMillerUpdates();
    const secret = process.env.INTEGRATION_SHARED_SECRET!;
    const payload = {
      poNumber: "TC-9PYCSW",
      eventType: "SUB_ORDER_BILL_UPLOADED",
      eventPayload: {
        subOrderNo: "BRI-0069",
        billNo: "INV-9001",
        billUrl: "/bills/inv9001.pdf",
        buyerName: "MOOKAMBIKA TRADING CO",
      },
      actor: "Bhagwathi Rice and Agro Industries",
    };

    const ts = Date.now().toString();
    const sig = computeSignature(payload, secret, ts);
    const r1 = await processSupplierUpdateWebhook(payload, { "x-integration-signature": sig, "x-integration-timestamp": ts }, JSON.stringify(payload));
    const r2 = await processSupplierUpdateWebhook(payload, { "x-integration-signature": sig, "x-integration-timestamp": ts }, JSON.stringify(payload));
    assert.strictEqual(r1.success, true);
    assert.strictEqual(r2.success, true);
    assert.strictEqual(r1.update?.id, r2.update?.id, "Repeated identical webhook must share deterministic ID");
    assert.strictEqual(getAllMillerUpdates(false).filter((u) => u.poNumber === "TC-9PYCSW").length, 1);

    // Outbound 400 rejection -> Rejected without retry
    let rejectCalls = 0;
    const rejRes = await syncPoToSupplierPortal("TC-REJ1", {
      orderDataOverride: { id: "TC-REJ1", supplier: "BHAGWATI RICE AND AGRO INDUSTRIES", date: "1-Dec-2026", originalOrders: [{ id: "MO-1", buyer: "A", qty: 10, rate: 9000 }] },
      fetchFn: (async () => {
        rejectCalls++;
        return mockJsonResponse(400, { success: false, error: "Invalid subOrders" });
      }) as any,
    });
    assert.strictEqual(rejRes.success, false);
    assert.strictEqual(rejRes.status, "Rejected");
    assert.strictEqual(rejectCalls, 1);

    // Outbound 500 -> retries once and reports Failed
    let failCalls = 0;
    const failRes = await syncPoToSupplierPortal("TC-FAIL1", {
      orderDataOverride: { id: "TC-FAIL1", supplier: "BHAGWATI RICE AND AGRO INDUSTRIES", date: "1-Dec-2026", originalOrders: [{ id: "MO-2", buyer: "B", qty: 10, rate: 9000 }] },
      fetchFn: (async () => {
        failCalls++;
        return mockJsonResponse(503, { error: "Upstream unavailable" });
      }) as any,
    });
    assert.strictEqual(failRes.success, false);
    assert.strictEqual(failRes.status, "Failed");
    assert.strictEqual(failCalls, 2);

    // Missing INTEGRATION_SHARED_SECRET halts safely with Failed
    const prevSecret = process.env.INTEGRATION_SHARED_SECRET;
    process.env.INTEGRATION_SHARED_SECRET = "";
    try {
      const noSecRes = await syncPoToSupplierPortal("TC-NOSEC", {
        orderDataOverride: { id: "TC-NOSEC", supplier: "BHAGWATI RICE AND AGRO INDUSTRIES", date: "1-Dec-2026", originalOrders: [{ id: "MO-3", buyer: "C", qty: 10, rate: 9000 }] },
        fetchFn: (async () => {
          throw new Error("Should not transmit when secret missing");
        }) as any,
      });
      assert.strictEqual(noSecRes.success, false);
      assert.strictEqual(noSecRes.status, "Failed");
      assert.ok(noSecRes.error?.includes("INTEGRATION_SHARED_SECRET"));
    } finally {
      process.env.INTEGRATION_SHARED_SECRET = prevSecret;
    }

    // App B GET failure returns success: false instead of masking failure
    const failedPull = await syncAcceptedOrdersFromAppB({
      fetchFn: (async () => mockJsonResponse(500, { error: "App B down" })) as any,
    });
    assert.strictEqual(failedPull.success, false);
    assert.ok((failedPull.errors || []).length >= 3);
  });

  // 9. Supplier identity matching & non-Bhagwati rejection
  await test("9. Supplier matching unifies Bhagwati/Bhagwathi variants and blocks other/unknown mills from portal", async () => {
    for (const v of [
      "BHAGWATI RICE AND AGRO INDUSTRIES",
      "Bhagwathi Rice and Agro Industries",
      "BHAGWATHI RICE & AGRO INDUSTRIES",
      "Bhagwathi Rice",
      "bhagwati rice mills",
      "BRI",
    ]) {
      assert.strictEqual(isBhagwatiSupplier(v), true, `Backend should match ${v}`);
      assert.strictEqual(isBhagwatiFrontend(v), true, `Frontend should match ${v}`);
      assert.strictEqual(canonicalizeSupplierName(v), BHAGWATI_CANONICAL_NAME);
      assert.strictEqual(canonicalizeFrontend(v), BHAGWATI_CANONICAL_NAME);
      assert.strictEqual(deriveSupplierCode(v), "BRI");
      assert.strictEqual(deriveSupplierCodeFrontend(v), "BRI");
    }

    assert.strictEqual(
      resolveSubOrderNumber({ id: "MO-999" }, 0, "Bhagwathi Rice and Agro Industries"),
      "BRI-0001"
    );

    for (const other of [
      "SAI TEJA PARBOILED RICE MILLS (P) LTD",
      "ANNAPURNA RICE & AGRO INDUSTRIES",
      "MAHENDRA RICE INDUSTRIES",
      "NIDHI AGROS",
      "Unknown Mill",
      "",
    ]) {
      assert.strictEqual(isBhagwatiSupplier(other), false, `Must reject ${other}`);
      assert.strictEqual(isBhagwatiFrontend(other), false, `Frontend must reject ${other}`);
    }

    let transmitted = false;
    const otherRes = await syncPoToSupplierPortal("TC-OTHER1", {
      orderDataOverride: {
        id: "TC-OTHER1",
        date: "1-Dec-2026",
        supplier: "SAI TEJA PARBOILED RICE MILLS (P) LTD",
        originalOrders: [{ id: "MO-10", buyer: "SHREE ESHWAR", qty: 50, rate: 8000, supplier: "SAI TEJA PARBOILED RICE MILLS (P) LTD" }],
      },
      fetchFn: (async () => {
        transmitted = true;
        return mockJsonResponse(200, { success: true });
      }) as any,
    });
    assert.strictEqual(transmitted, false, "Non-Bhagwati PO must never reach Keshar Kali endpoint");
    assert.strictEqual(otherRes.success, false);
    assert.strictEqual(otherRes.status, "Rejected");
    assert.strictEqual(getSyncRecord("TC-OTHER1")?.status, "Rejected");
  });

  // 10b & 11. TC-5693 restored 5 buyers preserved during PO_ACCEPTED / single-sub-order webhook & historical synthetic flood collapses cleanly
  await test("10b-11. TC-5693 5 buyers/187 QTL preserved; Nov-23 synthetic flood filtered without blocking TC-5693", async () => {
    clearAllMillerUpdates();
    // Simulate historical Nov-23 synthetic flood + legitimate App B acceptance
    addMillerUpdate({
      id: "upd_1795462472925_0iklh",
      type: "TRUCK_LOADED",
      poNumber: "TC-5693",
      subOrderNo: "BRI-0003",
      vehicleNumber: "KA-01-AB-1234",
      weighbridgeSlip: "WB-1002",
      millerName: "Bhagwathi Rice and Agro Industries",
      timestamp: "2026-11-23T19:34:32.925Z",
      read: false,
      createdAt: "2026-11-23T19:34:32.925Z",
    });
    addMillerUpdate({
      id: "upd_1795462474140_meg5v",
      type: "PO_ACCEPTED",
      poNumber: "TC-5693",
      millerName: "Bhagwathi Rice and Agro Industries",
      status: "Accepted",
      timestamp: "2026-11-23T19:34:34.140Z",
      read: false,
      createdAt: "2026-11-23T19:34:34.140Z",
    });
    addMillerUpdate({
      id: "appb_accept_TC-5693",
      type: "PO_ACCEPTED",
      poNumber: "TC-5693",
      millerName: BHAGWATI_CANONICAL_NAME,
      status: "Accepted",
      timestamp: "2026-12-01T11:42:58.000Z",
      read: false,
      createdAt: "2026-12-01T11:42:58.000Z",
    });

    const prodView = getAllMillerUpdates(false);
    assert.strictEqual(prodView.some((u) => u.id === "upd_1795462472925_0iklh"), false, "Synthetic Nov-23 test truck flood suppressed");
    const tcAccepts = prodView.filter((u) => u.poNumber === "TC-5693" && u.type === "PO_ACCEPTED");
    assert.strictEqual(tcAccepts.length, 1, "Duplicate PO_ACCEPTED collapses to 1 canonical entry");
    assert.strictEqual(tcAccepts[0].id, "appb_accept_TC-5693");

    // Verify grouped PO patch preserves all 5 buyers & 187 QTL
    const tc5693Order = {
      id: "TC-5693",
      status: "Approved",
      qty: 187,
      supplier: "Bhagwathi Rice and Agro Industries",
      originalOrders: [
        { id: "MA-4482", subOrderNo: "BRI-0003", buyer: "MUDIT AGRO FOODS", qty: 18, rate: 10700, status: "Approved" },
        { id: "MA-9814", subOrderNo: "BRI-0004", buyer: "P.V.N ENTERPRISES", qty: 36, rate: 10700, status: "Accepted" },
        { id: "MA-9705", subOrderNo: "BRI-0005", buyer: "NICE RICE TRADERS", qty: 36, rate: 10700, status: "Accepted" },
        { id: "MA-6353", subOrderNo: "BRI-0006", buyer: "S.R TRADERS", qty: 37, rate: 10700, status: "Accepted" },
        { id: "MA-6570", subOrderNo: "BRI-0007", buyer: "SLNM TRADING CO", qty: 60, rate: 10700, status: "Accepted" },
      ],
    };

    assert.strictEqual(isQuarantinedDisputedEvent({ type: "BILL_UPLOADED", poNumber: "TC-5693", subOrderNo: "BRI-0003", billNo: "1300" }), true);
    assert.strictEqual(isQuarantinedDisputedEvent({ type: "BILL_UPLOADED", poNumber: "TC-5693", buyerName: "MUDIT AGRO FOODS", billNo: "1300" }), true);
    assert.strictEqual(isQuarantinedDisputedEvent({ type: "BILL_UPLOADED", poNumber: "TC-5693", subOrderNo: "BRI-0004", billNo: "9999" }), false);

    const siblingBillPatch = buildWebhookPlacedOrderPatch(tc5693Order, {
      id: "wh_BILL_UPLOADED_TC-5693_BRI-0004_9999",
      type: "BILL_UPLOADED",
      poNumber: "TC-5693",
      subOrderNo: "BRI-0004",
      billNo: "9999",
      millerName: BHAGWATI_CANONICAL_NAME,
      timestamp: new Date().toISOString(),
      read: false,
      createdAt: new Date().toISOString(),
    });
    assert.ok(siblingBillPatch);
    assert.strictEqual(siblingBillPatch.originalOrders.length, 5);
    assert.strictEqual(
      siblingBillPatch.originalOrders.reduce((s: number, o: any) => s + o.qty, 0),
      187
    );
    assert.strictEqual(siblingBillPatch.originalOrders[0].billNo, undefined);
    assert.strictEqual(siblingBillPatch.originalOrders[1].billNo, "9999");
  });

  console.log(`\n=== RESULTS: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
  process.exit(0);
}

runTests().catch((err) => {
  console.error("Test suite error:", err);
  process.exit(1);
});
