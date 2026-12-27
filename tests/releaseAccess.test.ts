import { syncAcceptedOrdersFromAppB } from '../backend/millerUpdatesService';
import { syncPoToSupplierPortal } from '../backend/supplierPortalService';
import { verifyIntegrationSignature } from '../backend/millerUpdatesService';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import app, { createSignedToken } from '../api/index';

const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
try {
  const secret = process.env.INTEGRATION_SHARED_SECRET;
  try {
    delete process.env.INTEGRATION_SHARED_SECRET;
    assert.equal(verifyIntegrationSignature('', {}, '', '').code, 503);
    process.env.INTEGRATION_SHARED_SECRET = 'test-only';
    assert.equal(verifyIntegrationSignature('{}', {}, 'a'.repeat(64), '1').code, 401);
  } finally {
    if (secret === undefined) delete process.env.INTEGRATION_SHARED_SECRET;
    else process.env.INTEGRATION_SHARED_SECRET = secret;
  }
  const original = process.env.FORCE_PREVIEW_ISOLATION;
  try {
    process.env.FORCE_PREVIEW_ISOLATION = "true";
    assert.equal((await syncAcceptedOrdersFromAppB()).success, false);
    assert.equal((await syncPoToSupplierPortal("TEST-1")).success, false);
  } finally {
    if (original === undefined) delete process.env.FORCE_PREVIEW_ISOLATION;
    else process.env.FORCE_PREVIEW_ISOLATION = original;
  }
  const address = server.address();
  assert(address && typeof address !== 'string');
  const base = 'http://127.0.0.1:' + address.port;
  const token = (role: 'admin' | 'merchant') => createSignedToken({ role, sub: 'audit', name: 'Audit', username: 'audit', email: 'audit@example.test' });
  for (const path of ['integration/miller-updates', 'integration/miller-updates/mark-read', 'integration/miller-updates/mark-all-read', 'integration/sync-app-b', 'po-tracking', 'po-tracking/check-bounces', 'po-tracking/OFF-PO-1', 'po-tracking/OFF-PO-1/mark-sent', 'integration/sync-status/test', 'integration/sync-records', 'auth/gmail/status', 'auth/gmail/authorize', 'auth/gmail/test']) {
    for (const auth of ['', 'Bearer ' + token('merchant')]) {
      const res = await fetch(base + '/api/' + path, {method: path.endsWith('mark-sent') || path.includes('/mark-') ? 'POST' : 'GET', headers: {Authorization: auth}});
      assert.equal(res.status, 401, path);
      assert.match(res.headers.get('cache-control') || '', /no-store/);
    }
  }
  assert.equal((await fetch(base + '/api/auth/gmail/status', {headers:{Authorization: 'Bearer ' + token('admin')}})).status, 200);
  assert.equal((await fetch(base + '/api/auth/gmail/callback?code=untrusted&state=invalid', {redirect:'manual'})).status,403);
  console.log('PASS: protected tracking, integration and mailbox routes, authorized status and OAuth state');
} finally {
  server.close();
}
