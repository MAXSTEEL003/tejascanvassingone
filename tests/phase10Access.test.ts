import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { existsSync } from 'node:fs';

assert.equal(process.env.NODE_ENV, 'test');
assert.equal(existsSync('.env'), false);
assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^127\.0\.0\.1:\d+$/);
process.env.STAFF_STORE = 'firestore';
const firebase = initializeApp({ projectId: 'demo-access-' + randomUUID().slice(0, 8) });
const db = getFirestore(firebase);
const { default: app, createSignedToken, verifySignedToken } = await import('../api/index');
const server = app.listen(0, '127.0.0.1');
try {
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  for (const route of ['/api/auth/login', '/api?_path=/api/auth/login']) {
    const invalid = await fetch('http://127.0.0.1:' + address.port + route, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roleHint: 'admin', username: 'admin', password: randomUUID() }),
    });
    assert.equal(invalid.status, 401, route);
  }
  const get = (token: string, path = 'verify') =>
    fetch('http://127.0.0.1:' + address.port + '/api/auth/' + path, {
      headers: { Authorization: 'Bearer ' + token },
    });
  const identity = { username: 'test', email: 'demo@example.invalid', name: 'Demo' };
  const admin = createSignedToken({ ...identity, role: 'admin', sub: 'admin-tejas-01' });
  const employee = createSignedToken({ ...identity, role: 'employee', sub: 'ops', staffVersion: 'current' });
  const control = db.doc('private_access/admin-tejas-01');
  await control.create({ version: verifySignedToken(admin)!.adminVersion });
  await db.doc('private_staff/ops').create({ disabled: false, status: 'Active', sessionVersion: 'current' });
  await db
    .doc('placed_orders/demo')
    .create({ buyer: 'Store', qty: 2, paymentHistory: ['private'], rate: 100 });
  assert.equal((await get(admin)).status, 200);
  await control.update({ disabled: true });
  assert.equal((await get(admin)).status, 401);
  await control.update({ disabled: false, version: 'rotated' });
  assert.equal((await get(admin)).status, 401);
  await db.doc('product_inventory/demo').set({name:'Demo',price:50,stock:10,cost:20});
  assert.equal((await get(employee, 'operations-orders')).status, 403);
  const rates = await get(employee, 'daily-rates');
  assert.equal(rates.status, 200);
  assert.deepEqual(await rates.json(), [{id:'demo',name:'Demo',price:50}]);
  assert.equal((await get(employee, 'employees')).status, 403);
  await db.doc('private_staff/ops').update({ disabled: true });
  assert.equal((await get(employee, 'daily-rates')).status, 401);
  console.log('PASS: suspended admin, rotated sessions, employee rate projection and revocation');
} finally {
  server.closeAllConnections();
  server.close();
  await deleteApp(firebase);
}
