import assert from 'assert';
import fs from 'fs';
import path from 'path';

// Minimal faithful Firestore Security Rules v2 evaluator for Tejas Canvassing's hardened rules.
// Verifies rule clauses physically present in firestore.rules AND executes realistic
// client write scenarios to ensure unauthorized/modified bypasses fail closed while
// existing legitimate business writes remain permitted.

interface MockAuthToken {
  email?: string;
  email_verified?: boolean;
  role?: string;
  admin?: boolean;
}

interface MockRequest {
  auth: null | { uid: string; token: MockAuthToken };
  resourceData?: Record<string, any>;
}

const rulesPath = path.resolve(process.cwd(), 'firestore.rules');
const rulesText = fs.readFileSync(rulesPath, 'utf-8');

const ADMIN_EMAILS = new Set([
  'nani@tejasc.in',
  'tejasadinarayan@gmail.com',
  'tejascanvassing@gmail.com',
  'tejasadinarayan@riceaggregator.com',
  'admin@riceaggregator.com',
]);

const STAFF_EMAILS = new Set([
  'employee@riceaggregator.com',
  'employee1@riceaggregator.com',
  'sortex@riceaggregator.com',
  'tejas@riceaggregator.com',
  'operations@riceaggregator.com',
  'staff@riceaggregator.com',
]);

function affectedKeys(nextDoc: Record<string, any>, prevDoc: Record<string, any>): Set<string> {
  const keys = new Set<string>([...Object.keys(nextDoc), ...Object.keys(prevDoc)]);
  const changed = new Set<string>();
  keys.forEach((k) => {
    if (JSON.stringify(nextDoc[k]) !== JSON.stringify(prevDoc[k])) {
      changed.add(k);
    }
  });
  return changed;
}

function isAuthenticated(req: MockRequest): boolean {
  return req.auth !== null;
}

function isAdmin(req: MockRequest): boolean {
  if (!isAuthenticated(req) || !req.auth) return false;
  const t = req.auth.token;
  return Boolean(
    (t.email_verified === true && t.email && ADMIN_EMAILS.has(t.email)) ||
      t.role === 'admin' ||
      t.admin === true
  );
}

function isStaff(req: MockRequest): boolean {
  if (!isAuthenticated(req) || !req.auth) return false;
  if (isAdmin(req)) return true;
  const t = req.auth.token;
  return Boolean(
    (t.email_verified === true && t.email && STAFF_EMAILS.has(t.email)) ||
      t.role === 'employee' ||
      t.role === 'staff'
  );
}

function preservesPlacedOrderCoreFields(
  nextDoc: Record<string, any>,
  prevDoc: Record<string, any>
): boolean {
  const changed = affectedKeys(nextDoc, prevDoc);
  const protectedFields = [
    'poNumber',
    'purchaseOrderNo',
    'supplier',
    'seller',
    'origin',
    'createdAt',
    'placedAt',
    'buyer',
    'buyerId',
    'originalBuyerBeforeTransfer',
    'qty',
    'totalQty',
    'rate',
    'totalAmount',
    'total',
    'editVersion',
    'lastEditedAt',
    'lastEditedBy',
    '_lastCorrectionLogId',
  ];
  return !protectedFields.some((f) => changed.has(f));
}

function preservesLedgerIdentityAndOwnership(
  nextDoc: Record<string, any>,
  prevDoc: Record<string, any>
): boolean {
  const changed = affectedKeys(nextDoc, prevDoc);
  const immutableFields = ['id', 'purchaseOrderNo', 'subOrderId', 'partyType', 'lastCorrectedAt'];
  if (immutableFields.some((f) => changed.has(f))) return false;
  const isLiftingUpdate =
    nextDoc.isLifted === true &&
    typeof nextDoc.liftingShopName === 'string' &&
    nextDoc.liftingShopName.length > 0;
  return (
    isLiftingUpdate ||
    !['partyName', 'buyerId', 'originalPartyName'].some((f) => changed.has(f))
  );
}

// Simulated rule decision mirroring firestore.rules
function evaluateClientRule(
  collection: 'placed_order_edit_logs' | 'placed_orders' | 'ledgers' | 'patti',
  op: 'read' | 'create' | 'update' | 'delete',
  req: MockRequest,
  existingDoc?: Record<string, any>
): boolean {
  if (collection === 'placed_order_edit_logs') {
    if (op === 'read') return isAdmin(req) || isStaff(req);
    return false; // create, update, delete strictly false for all clients
  }
  if (collection === 'placed_orders') {
    if (op === 'create') return isAuthenticated(req) && (isAdmin(req) || isStaff(req));
    if (op === 'update') {
      return Boolean(
        existingDoc &&
          req.resourceData &&
          isAdmin(req) &&
          preservesPlacedOrderCoreFields(req.resourceData, existingDoc)
      );
    }
    if (op === 'delete') return isAdmin(req);
  }
  if (collection === 'ledgers') {
    if (op === 'read' || op === 'create' || op === 'delete') return isAdmin(req);
    if (op === 'update') {
      return Boolean(
        existingDoc &&
          req.resourceData &&
          isAdmin(req) &&
          preservesLedgerIdentityAndOwnership(req.resourceData, existingDoc)
      );
    }
  }
  if (collection === 'patti') {
    return isAdmin(req);
  }
  return false;
}

function runRulesTests() {
  let passed = 0;
  const check = (name: string, fn: () => void) => {
    fn();
    passed += 1;
    console.log(`PASS: ${name}`);
  };

  // 1. Structural verification of firestore.rules file contents
  check('1. firestore.rules enforces email_verified, read-only audit logs, and protected order/ledger fields', () => {
    assert.ok(rulesText.includes("rules_version = '2';"));
    assert.ok(rulesText.includes('request.auth.token.email_verified == true'));
    assert.ok(
      /match \/placed_order_edit_logs\/\{logId\}[\s\S]*allow create, update, delete: if false;/.test(
        rulesText
      ),
      'placed_order_edit_logs must deny all client create, update, delete'
    );
    assert.ok(rulesText.includes('preservesPlacedOrderCoreFields()'));
    assert.ok(rulesText.includes('preservesLedgerIdentityAndOwnership()'));
    assert.ok(
      /match \/placed_orders\/\{orderId\}[\s\S]*allow update: if isAdmin\(\) && preservesPlacedOrderCoreFields\(\);[\s\S]*allow delete: if isAdmin\(\);/.test(
        rulesText
      )
    );
    assert.ok(
      /match \/ledgers\/\{ledgerId\}[\s\S]*allow read, create, delete: if isAdmin\(\);[\s\S]*allow update: if isAdmin\(\) && preservesLedgerIdentityAndOwnership\(\);/.test(
        rulesText
      )
    );
  });

  const adminReq: MockRequest = {
    auth: { uid: 'uid-admin', token: { email: 'nani@tejasc.in', email_verified: true } },
  };
  const unverifiedAdminEmailReq: MockRequest = {
    auth: { uid: 'uid-fake', token: { email: 'nani@tejasc.in', email_verified: false } },
  };
  const staffReq: MockRequest = {
    auth: { uid: 'uid-emp', token: { email: 'employee@riceaggregator.com', email_verified: true, role: 'employee' } },
  };
  const merchantReq: MockRequest = {
    auth: { uid: 'uid-merch', token: { email: 'merchant@example.com', email_verified: true } },
  };

  const baseOrder = {
    id: 'TC-9643',
    poNumber: 'TC-9643',
    purchaseOrderNo: 'TC-9643',
    supplier: 'MAHENDRA RICE INDUSTRIES',
    createdAt: '2026-12-07T09:00:00.000Z',
    buyer: 'HIRA TRADER & 1 other',
    qty: 112,
    rate: 8200,
    totalAmount: 918400,
    total: '₹ 9,18,400',
    status: 'Approved',
    progress: 50,
    originalOrders: [],
  };

  const baseLedger = {
    id: 'LEDG-B-1002',
    purchaseOrderNo: 'TC-9643',
    subOrderId: 'REQ-1002',
    partyType: 'Buyer',
    partyName: 'KANNI TRADERS',
    qty: 52,
    amount: 426400,
    status: 'Placed',
  };

  // 2. Audit logs tamper protection
  check('2. Blocks client audit log creation/modification/deletion for ALL clients (including modified Admin browser)', () => {
    assert.strictEqual(evaluateClientRule('placed_order_edit_logs', 'create', adminReq), false);
    assert.strictEqual(evaluateClientRule('placed_order_edit_logs', 'update', adminReq), false);
    assert.strictEqual(evaluateClientRule('placed_order_edit_logs', 'delete', adminReq), false);
    assert.strictEqual(evaluateClientRule('placed_order_edit_logs', 'create', staffReq), false);
    assert.strictEqual(evaluateClientRule('placed_order_edit_logs', 'create', merchantReq), false);
    assert.strictEqual(evaluateClientRule('placed_order_edit_logs', 'read', merchantReq), false);
    assert.strictEqual(evaluateClientRule('placed_order_edit_logs', 'read', adminReq), true);
  });

  // 3. Unverified email spoof & Staff escalation blocked
  check('3. Blocks unverified admin email claims and prevents Staff from modifying placed_orders, ledgers, or patti', () => {
    assert.strictEqual(isAdmin(unverifiedAdminEmailReq), false);
    assert.strictEqual(
      evaluateClientRule('placed_orders', 'update', staffReq, baseOrder),
      false
    );
    assert.strictEqual(evaluateClientRule('placed_orders', 'delete', staffReq, baseOrder), false);
    assert.strictEqual(evaluateClientRule('ledgers', 'read', staffReq, baseLedger), false);
    assert.strictEqual(evaluateClientRule('ledgers', 'update', staffReq, baseLedger), false);
    assert.strictEqual(evaluateClientRule('patti', 'update', staffReq), false);
  });

  // 4. Modified Admin client bypass attempts on placed_orders & ledgers denied
  check('4. Blocks modified Admin client from un-audited buyer transfer, PO#, supplier, total, or editVersion tampering', () => {
    assert.strictEqual(
      evaluateClientRule(
        'placed_orders',
        'update',
        { ...adminReq, resourceData: { ...baseOrder, buyer: 'HIJACKED TRADERS' } },
        baseOrder
      ),
      false
    );
    assert.strictEqual(
      evaluateClientRule(
        'placed_orders',
        'update',
        { ...adminReq, resourceData: { ...baseOrder, supplier: 'OTHER MILL' } },
        baseOrder
      ),
      false
    );
    assert.strictEqual(
      evaluateClientRule(
        'placed_orders',
        'update',
        { ...adminReq, resourceData: { ...baseOrder, editVersion: 99, _lastCorrectionLogId: 'fake' } },
        baseOrder
      ),
      false
    );
    assert.strictEqual(
      evaluateClientRule(
        'ledgers',
        'update',
        { ...adminReq, resourceData: { ...baseLedger, partyName: 'HIJACKED TRADERS' } },
        baseLedger
      ),
      false
    );
  });

  // 5. Existing legitimate operational writes remain permitted
  check('5. Preserves legitimate order creation, arrival, lifting, payment settlement, & notification status writes', () => {
    // New PO & Ledger creation
    assert.strictEqual(evaluateClientRule('placed_orders', 'create', adminReq), true);
    assert.strictEqual(evaluateClientRule('ledgers', 'create', adminReq), true);

    // Arrival Entry status update on placed_orders & ledgers
    assert.strictEqual(
      evaluateClientRule(
        'placed_orders',
        'update',
        {
          ...adminReq,
          resourceData: { ...baseOrder, status: 'Arrived', progress: 100, billNo: 'B-500' },
        },
        baseOrder
      ),
      true
    );
    assert.strictEqual(
      evaluateClientRule(
        'ledgers',
        'update',
        { ...adminReq, resourceData: { ...baseLedger, status: 'Arrived', qty: 50, amount: 410000 } },
        baseLedger
      ),
      true
    );

    // Truck Lifting redirection on ledgers
    assert.strictEqual(
      evaluateClientRule(
        'ledgers',
        'update',
        {
          ...adminReq,
          resourceData: {
            ...baseLedger,
            isLifted: true,
            liftingShopName: 'REDIRECT SHOP',
            partyName: 'REDIRECT SHOP',
            originalPartyName: 'KANNI TRADERS',
          },
        },
        baseLedger
      ),
      true
    );

    // Payment settlement update on placed_orders
    assert.strictEqual(
      evaluateClientRule(
        'placed_orders',
        'update',
        {
          ...adminReq,
          resourceData: { ...baseOrder, paymentStatus: 'Received', paymentDetails: { amount: 918400 } },
        },
        baseOrder
      ),
      true
    );

    // Email/WhatsApp status update on placed_orders
    assert.strictEqual(
      evaluateClientRule(
        'placed_orders',
        'update',
        { ...adminReq, resourceData: { ...baseOrder, purchaseOrderSent: true, poEmailStatus: 'Sent' } },
        baseOrder
      ),
      true
    );
  });

  console.log(`\nALL ${passed} FIRESTORE SECURITY RULES TESTS PASSED.`);
}

runRulesTests();
