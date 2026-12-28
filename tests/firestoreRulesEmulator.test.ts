import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { initializeTestEnvironment, assertFails, assertSucceeds } from "@firebase/rules-unit-testing";
import { doc, getDoc, setDoc, updateDoc, deleteDoc, collection, getDocs, query, where, serverTimestamp } from "firebase/firestore";

async function runEmulatorRulesTests() {
  console.log("=== TEJAS CANVASSING: LIVE FIRESTORE EMULATOR SECURITY RULES TESTS ===");

  const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST;
  if (!emulatorHost) {
    throw new Error(
      "FIRESTORE_EMULATOR_HOST is not set. Run via `firebase emulators:exec --only firestore`."
    );
  }

  const [host, portStr] = emulatorHost.split(":");
  assert.equal(host, "127.0.0.1");
  const rules = fs.readFileSync(path.resolve(process.cwd(), "firestore.rules"), "utf8");
  const testEnv = await initializeTestEnvironment({
    projectId: "demo-access-ten",
    firestore: {
      rules,
      host,
      port: Number(portStr) || 8080,
    },
  });

  let passed = 0;
  let failed = 0;

  async function test(name: string, fn: () => Promise<void>) {
    try {
      await fn();
      console.log(`✅ PASS: ${name}`);
      passed++;
    } catch (err: any) {
      console.error(`❌ FAIL: ${name} ->`, err?.message || err);
      failed++;
    }
  }

  try {
    await testEnv.clearFirestore();

    // Seed baseline production-shaped records bypassing rules (simulating backend Admin SDK)
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db,"private_staff","uid-staff-1"),{disabled:false,status:"Active",sessionVersion:"v1"});
      await setDoc(doc(db,"private_access","admin-tejas-01"),{version:"v2"});
      await setDoc(doc(db,"schedules","other"),{status:"Pending",assigneeUid:"other"});
      await setDoc(doc(db,"schedules","task"),{status:"Pending",assigneeUid:"uid-staff-1"});
      await setDoc(doc(db,"product_inventory","rice"),{price:100,stock:10});
      await setDoc(doc(db,"suppliers","mill"),{name:"Mill"});
      await setDoc(doc(db, "placed_orders", "TC-EMU-100"), {
        id: "TC-EMU-100",
        poNumber: "TC-EMU-100",
        purchaseOrderNo: "TC-EMU-100",
        supplier: "MAHENDRA RICE INDUSTRIES",
        seller: "MAHENDRA RICE INDUSTRIES",
        origin: "MAHENDRA RICE INDUSTRIES",
        officialPlacedAt: "2026-11-25T10:00:00.000Z",
        placedAt: "2026-11-25T10:00:00.000Z",
        createdAt: "2026-11-25T10:00:00.000Z",
        buyer: "BUYER ALPHA TRADERS",
        buyerId: "uid-buyer-a",
        buyerIds: ["uid-buyer-a", "uid-buyer-b"],
        qty: 100,
        rate: 8500,
        totalAmount: 850000,
        status: "Approved",
        poEmailStatus: "Sent",
        purchaseOrderSent: true,
      });

      await setDoc(doc(db, "notification_jobs", "TC-EMU-100__email__supplier"), {
        id: "TC-EMU-100__email__supplier",
        orderId: "TC-EMU-100",
        poNumber: "TC-EMU-100",
        channel: "email",
        status: "Sent",
        recipient: "miller@example.com",
      });

      await setDoc(doc(db, "notification_logs", "log_emu_1"), {
        id: "log_emu_1",
        orderId: "TC-EMU-100",
        poNumber: "TC-EMU-100",
        channel: "email",
        eventType: "EMAIL_SENT",
        status: "Sent",
        timestampIso: "2026-11-25T10:00:05.000Z",
      });

      await setDoc(doc(db, "placed_order_edit_logs", "edit_emu_1"), {
        id: "edit_emu_1",
        parentOrderId: "TC-EMU-100",
        poNumber: "TC-EMU-100",
        actionType: "BUYER_TRANSFERRED",
        timestampIso: "2026-11-25T11:00:00.000Z",
      });

      await setDoc(doc(db, "ledgers", "LED-EMU-1"), {
        id: "LED-EMU-1",
        purchaseOrderNo: "TC-EMU-100",
        subOrderId: "SUB-A",
        partyType: "Buyer",
        partyName: "BUYER ALPHA TRADERS",
        buyerId: "uid-buyer-a",
        qty: 50,
        rate: 8500,
        amount: 425000,
        isLifted: false,
      });

      await setDoc(doc(db, "orders", "ORD-BUYER-A"), {
        id: "ORD-BUYER-A",
        buyerId: "uid-buyer-a",
        buyer: "BUYER ALPHA TRADERS",
        status: "Pending Approval",
      });

      await setDoc(doc(db, "procurement_requests", "PROC-BUYER-A"), {
        id: "PROC-BUYER-A",
        buyerId: "uid-buyer-a",
        buyer: "BUYER ALPHA TRADERS",
        status: "Pending Approval",
      });
    });

    const unauthDb = testEnv.unauthenticatedContext().firestore();
    const adminDb = testEnv
      .authenticatedContext("uid-admin-1", {
        email: "nani@tejasc.in",
        email_verified: true,
        role: "admin",
        admin: true,
      })
      .firestore();
    const staffDb = testEnv
      .authenticatedContext("uid-staff-1", {
        email: "operations@riceaggregator.com",
        email_verified: true,
        role: "employee", staffVersion: "v1",
      })
      .firestore();
    const buyerADb = testEnv
      .authenticatedContext("uid-buyer-a", {
        email: "buyerA@example.com",
        email_verified: true,
        role: "merchant",
      })
      .firestore();
    const buyerBDb = testEnv
      .authenticatedContext("uid-buyer-b", {
        email: "buyerB@example.com",
        email_verified: true,
        role: "merchant",
      })
      .firestore();

    await test("Merchant catalog requires explicit publication and keeps stock private", async () => {
      const stock = doc(adminDb, 'product_inventory', 'TEST-CATALOG');
      const listing = doc(adminDb, 'store_catalog', stock.id);
      await assertSucceeds(setDoc(stock, { name: 'Test rice', status: 'Active', price: 100 }));
      await assertSucceeds(getDoc(listing));
      await assertFails(getDoc(doc(staffDb, 'product_inventory', stock.id)));
      for (const client of [unauthDb, buyerADb]) {
        await assertFails(getDoc(doc(client, 'product_inventory', stock.id)));
        await assertFails(getDocs(collection(client, 'product_inventory')));
      }
      const data = { id: stock.id, name: 'Test rice', status: 'Active', price: 150 };
      for (const client of [unauthDb, buyerADb, staffDb]) {
        await assertFails(setDoc(doc(client, 'store_catalog', stock.id), data));
      }
      await assertFails(setDoc(listing, { ...data, cost: 100 }));
      await assertFails(setDoc(listing, { ...data, price: 0 }));
      await assertFails(setDoc(doc(adminDb, 'store_catalog', 'MISSING'), { ...data, id: 'MISSING' }));
      for (const status of ['Active', 'Restocking', 'Hidden']) {
        await assertSucceeds(setDoc(listing, { ...data, status }));
        for (const client of [unauthDb, buyerADb]) {
          const rows = await assertSucceeds(getDocs(query(collection(client, 'store_catalog'),
            where('status', 'in', ['Active', 'Restocking']))));
          assert.equal(rows.docs.some(row => row.id === stock.id), status !== 'Hidden');
          if (status === 'Hidden') await assertFails(getDoc(doc(client, 'store_catalog', stock.id)));
          await assertFails(getDocs(collection(client, 'store_catalog')));
        }
      }
      assert.equal((await getDoc(stock)).get('price'), 100);
      await deleteDoc(listing);
      await deleteDoc(stock);
    });

    await test("1. Admin can read notification_jobs, notification_logs, and placed_order_edit_logs", async () => {
      await assertSucceeds(getDoc(doc(adminDb, "notification_jobs", "TC-EMU-100__email__supplier")));
      await assertSucceeds(getDoc(doc(adminDb, "notification_logs", "log_emu_1")));
      await assertSucceeds(getDoc(doc(adminDb, "placed_order_edit_logs", "edit_emu_1")));
    });

    await test("2. Staff (employee) cannot read logs or raw grouped orders", async () => {
      await assertFails(getDoc(doc(staffDb, "notification_jobs", "TC-EMU-100__email__supplier")));
      await assertFails(getDoc(doc(staffDb, "notification_logs", "log_emu_1")));
      await assertFails(getDoc(doc(staffDb, "placed_orders", "TC-EMU-100")));
    });

    await test("Employees can only update their own schedule status", async () => {
      await assertFails(getDocs(collection(staffDb, 'schedules')));
      await assertFails(getDoc(doc(staffDb, 'schedules', 'other')));
      await assertFails(updateDoc(doc(staffDb, 'schedules', 'other'), {status:'Completed'}));
      await assertSucceeds(getDocs(query(collection(staffDb,'schedules'),where('assigneeUid','==','uid-staff-1'))));
      const product = doc(staffDb,"product_inventory","rice");
      await assertFails(updateDoc(product,{price:105,stock:9}));
      await assertFails(updateDoc(product,{name:"wrong"}));
      await assertFails(deleteDoc(product));
      await assertSucceeds(updateDoc(doc(staffDb,"schedules","task"),{status:"Completed"}));
      await assertFails(updateDoc(doc(staffDb,"schedules","task"),{assignee:"other"}));
      for (const kind of ["Arrival","Loading","Dispatch"]) {
        const ref = doc(staffDb,"operation_submissions",kind);
        const event = {kind,po:"TC-EMU-100",actor:"uid-staff-1",details:"Demo",createdAt:serverTimestamp()};
        await assertFails(setDoc(ref,{...event,actor:"other"}));
        await assertFails(setDoc(ref,{...event,paid:true}));
        await assertFails(setDoc(ref,event));
        await assertFails(updateDoc(ref,{details:"changed"}));
        await assertFails(deleteDoc(ref));
      }
      for (const name of ["placed_orders","procurement_requests","orders","arrival_entries","arrival_sheets",
        "arrival_membership","suppliers","store_config","broadcast_notifications","ledgers","patti",
        "app_metadata","stakeholders","users","notification_logs","private_access"]) {
        const ref = doc(staffDb,name,name === "suppliers" ? "mill" : "restricted");
        await assertFails(setDoc(ref,{status:"Approved"}));
        await assertFails(deleteDoc(ref));
      }
      await assertSucceeds(getDoc(doc(adminDb,"suppliers","mill")));
      await assertSucceeds(deleteDoc(doc(adminDb,"suppliers","mill")));
    });

    await test("Administrator version and emergency suspension apply to Firestore", async () => {
      const access = (adminVersion:string) => doc(testEnv.authenticatedContext("admin-tejas-01",
        {admin:true,role:"admin",adminVersion}).firestore(),"ledgers","LED-EMU-1");
      await assertFails(getDoc(access("v1")));
      await assertSucceeds(getDoc(access("v2")));
      await testEnv.withSecurityRulesDisabled(async ctx => {
        await ctx.firestore().doc("private_access/admin-tejas-01").update({disabled:true});
      });
      await assertFails(getDoc(access("v2")));
    });

    await test("3. Buyers and unauthenticated callers CANNOT read notification_jobs, notification_logs, or placed_orders", async () => {
      await assertFails(getDoc(doc(buyerADb, "notification_jobs", "TC-EMU-100__email__supplier")));
      await assertFails(getDoc(doc(buyerADb, "notification_logs", "log_emu_1")));
      await assertFails(getDoc(doc(buyerADb, "placed_orders", "TC-EMU-100")));
      await assertFails(getDoc(doc(buyerADb, "placed_order_edit_logs", "edit_emu_1")));
      await assertFails(getDocs(collection(buyerADb, "notification_logs")));
      await assertFails(getDoc(doc(unauthDb, "notification_logs", "log_emu_1")));
    });

    await test("4. Direct client writes (create/update/delete) to notification_jobs, notification_logs, and edit_logs are rejected even for Admin & Staff", async () => {
      await assertFails(setDoc(doc(adminDb, "notification_jobs", "FORGED-JOB"), { status: "Sent" }));
      await assertFails(updateDoc(doc(adminDb, "notification_jobs", "TC-EMU-100__email__supplier"), { status: "Failed" }));
      await assertFails(setDoc(doc(adminDb, "notification_logs", "FORGED-LOG"), { eventType: "EMAIL_SENT" }));
      await assertFails(deleteDoc(doc(adminDb, "notification_logs", "log_emu_1")));
      await assertFails(setDoc(doc(staffDb, "notification_logs", "FORGED-STAFF"), { status: "Sent" }));
      await assertFails(setDoc(doc(buyerADb, "notification_logs", "FORGED-BUYER"), { status: "Sent" }));
    });

    await test("5. Immutability of officialPlacedAt, placedAt, and createdAt is enforced on placed_orders while operational status updates succeed", async () => {
      await assertFails(
        updateDoc(doc(adminDb, "placed_orders", "TC-EMU-100"), {
          officialPlacedAt: "2026-12-01T00:00:00.000Z",
        })
      );
      await assertFails(
        updateDoc(doc(adminDb, "placed_orders", "TC-EMU-100"), {
          placedAt: "2026-12-01T00:00:00.000Z",
        })
      );
      await assertFails(
        updateDoc(doc(adminDb, "placed_orders", "TC-EMU-100"), {
          createdAt: "2026-12-01T00:00:00.000Z",
        })
      );
      await assertSucceeds(
        updateDoc(doc(adminDb, "placed_orders", "TC-EMU-100"), {
          poEmailStatus: "Sent",
          lastEmailDispatchedAt: "2026-11-26T08:00:00.000Z",
        })
      );
    });

    await test("6. Existing Buyer Privacy rules isolate Buyers on orders & procurement_requests and deny direct Ledger access", async () => {
      await assertSucceeds(getDoc(doc(buyerADb, "orders", "ORD-BUYER-A")));
      await assertSucceeds(getDoc(doc(buyerADb, "procurement_requests", "PROC-BUYER-A")));
      await assertFails(getDoc(doc(buyerBDb, "orders", "ORD-BUYER-A")));
      await assertFails(getDoc(doc(buyerBDb, "procurement_requests", "PROC-BUYER-A")));
      await assertFails(getDoc(doc(buyerADb, "ledgers", "LED-EMU-1")));
    });

    await test("7. Existing Ledger permissions preserve Admin lifting while denying Staff/Buyer access and tampered buyer ownership", async () => {
      await assertSucceeds(getDoc(doc(adminDb, "ledgers", "LED-EMU-1")));
      await assertFails(getDoc(doc(staffDb, "ledgers", "LED-EMU-1")));
      await assertFails(getDoc(doc(buyerADb, "ledgers", "LED-EMU-1")));
      await assertSucceeds(
        updateDoc(doc(adminDb, "ledgers", "LED-EMU-1"), {
          isLifted: true,
          liftingShopName: "SRI SAI TRADERS",
          partyName: "SRI SAI TRADERS",
        })
      );
      await assertFails(
        updateDoc(doc(adminDb, "ledgers", "LED-EMU-1"), {
          buyerId: "uid-hijacked",
        })
      );
    });
    await test("8. Credential documents stay private and revoked staff cannot read orders", async () => {
      await testEnv.withSecurityRulesDisabled(async ctx => {
        await ctx.firestore().doc("schedules/assigned").set({assigneeUid:"versioned",status:"Pending"});
        await ctx.firestore().doc("private_staff/versioned").set({sessionVersion:"new",disabled:false,status:"Active"});
      });
      const access = (version:string) => testEnv.authenticatedContext("versioned", {
        role:"employee", staffVersion:version, admin:false, email_verified:false, email:"staff@example.test"
      }).firestore();
      await assertSucceeds(getDoc(doc(access("new"), "schedules", "assigned")));
      await assertFails(getDoc(doc(access("old"), "schedules", "assigned")));
      await assertFails(getDoc(doc(access("old"), "placed_orders", "TC-EMU-100")));
      await assertFails(getDoc(doc(adminDb, "private_staff", "versioned")));
      await assertFails(getDoc(doc(adminDb, "private_partners", "example")));
      await assertFails(setDoc(doc(adminDb, "stakeholders", "example"), {type:"buyers", password:"synthetic"}));
    });
  } finally {
    await testEnv.cleanup();
  }

  console.log(`\n=== FIRESTORE EMULATOR RULES SUMMARY: ${passed} passed, ${failed} failed ===`);
  process.exitCode = failed > 0 ? 1 : 0;
}

runEmulatorRulesTests().catch((err) => {
  console.error("Fatal emulator rules test error:", err);
  process.exitCode = 1;
});
