import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { doc, updateDoc, type Firestore } from 'firebase/firestore';
import { createManualRequest, placeGroup } from '../src/lib/orderPlacement';

assert.equal(process.env.NODE_ENV, 'test');
assert(!existsSync('.env'));
assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^127\.0\.0\.1:\d+$/);
const projectId = 'demo-portal-' + randomUUID().slice(0,8);
const env = await initializeTestEnvironment({projectId, firestore: {
  host:'127.0.0.1', port:Number(process.env.FIRESTORE_EMULATOR_HOST!.split(':')[1]),
  rules: readFileSync('firestore.rules','utf8'),
}});
const app = initializeApp({projectId});
const db = getFirestore(app);
const secret = randomUUID();
const calls: {key: string, body: any}[] = [];
let reject = false;
const receiver = createServer(async (req, res) => {
  let body = '';
  for await (const part of req) body += part;
  const signature = createHmac('sha256', secret).update(req.headers['x-integration-timestamp'] + '.' + body).digest('hex');
  if (req.method !== 'POST' || req.url !== '/api/integration/receive-po' || signature !== req.headers['x-integration-signature']) {
    res.writeHead(403).end();
    return;
  }
  calls.push({key:String(req.headers['x-idempotency-key']), body:JSON.parse(body)});
  res.writeHead(reject ? 400 : 200, {'Content-Type':'application/json'});
  res.end(JSON.stringify(reject ? {error:'Synthetic rejection'} : {success:true,poId:'supplier-test'}));
}).listen(0,'127.0.0.1');
await once(receiver,'listening');
const address = receiver.address();
assert(address && typeof address !== 'string');
process.env.APP_B_URL = 'http://127.0.0.1:' + address.port;
process.env.INTEGRATION_SHARED_SECRET = secret;
process.env.AUTH_SECRET = randomUUID();
process.env.STAFF_STORE = 'firestore';
const { default: api, createSignedToken, verifySignedToken } = await import('../api/index');
const client = env.authenticatedContext('admin', {role:'admin', admin:true}).firestore() as unknown as Firestore;
const server = api.listen(0,'127.0.0.1');
try {
  await once(server,'listening');
  const addr = server.address();
  assert(addr && typeof addr !== 'string');
  const base = 'http://127.0.0.1:' + addr.port + '/api/integration/';
  const identity = {sub:'admin-tejas-01',username:'test',name:'Test',email:'admin@example.invalid'};
  const token = createSignedToken({...identity, role:'admin'});
  await db.doc('private_access/admin-tejas-01').set({version:verifySignedToken(token)!.adminVersion});
  const headers = {Authorization:'Bearer ' + token, 'Content-Type':'application/json'};
  const sync = (poNumber:string, auth=token) => fetch(base+'sync-po', {
    method:'POST',headers:{...headers,Authorization:'Bearer '+auth},
    body:JSON.stringify({poNumber, supplier:'Ignore browser supplier'}),
  });
  const draftId = 'MO-DRAFT-' + randomUUID();
  const draft = {id:draftId,manualDraftId:draftId,manualNumberHint:755,buyer:'Example',phone:'9000000001',
    supplier:'Test Mill',product:'Rice',qty:10,rate:4000,status:'Pending Approval',isManual:true};
  const request = await createManualRequest(client,draft);
  const line = {...request,status:'Approved',subOrderId:request.id,supplierSubOrderNo:'MIL-0001'};
  await updateDoc(doc(client,'procurement_requests',request.id),line);
  const id = 'TC-' + randomUUID().slice(0,8).toUpperCase();
  await placeGroup(client,{id, supplier:draft.supplier, originalOrders:[line],qty:10,placedAt:new Date().toISOString(),status:'Awaiting Settlement'});
  assert.equal((await sync(id,'')).status,401);
  assert.equal((await sync(id,createSignedToken({...identity,role:'merchant'}))).status,401);
  assert.equal((await sync('TC-MISSING')).ok,false);
  assert.equal((await sync('OFF-PO-1')).ok,false);
  assert.equal(calls.length,0);
  reject = true;
  assert.equal((await sync(id)).status,502);
  assert.equal((await db.doc('supplier_portal_sync/'+id).get()).get('status'),'Failed');
  assert.equal((await db.doc('placed_orders/'+id).get()).get('supplierPortalSynced'),undefined);
  reject = false;
  const result = await sync(id);
  assert.equal(result.status,200,await result.text());
  assert.equal(calls.length,2);
  assert.equal(calls[0].key,calls[1].key);
  assert.equal(calls[1].key,'SYNC_PO_'+id+'_V1');
  assert.equal(calls[1].body.supplierName,draft.supplier);
  assert.equal(calls[1].body.totalOrderedQuantity,10);
  assert.equal((await db.doc('placed_orders/'+id).get()).get('supplierPortalPoId'),'supplier-test');
  assert.equal((await db.doc('supplier_portal_sync/'+id).get()).get('status'),'Synced');
  assert.equal((await sync(id)).status,200);
  const status = await fetch(base+'sync-status/'+id,{headers});
  assert.equal((await status.json()).record.status,'Synced');
  // No local sync record exists for this PO, as on a cold serverless instance.
  const prior = 'TC-' + randomUUID().slice(0,8).toUpperCase();
  await db.doc('placed_orders/' + prior).set({id:prior, supplier:'Mill'});
  await db.doc('supplier_portal_sync/' + prior).set({poNumber:prior, status:'Synced', portalPoId:'prior'});
  assert.equal((await sync(prior)).status,200);
  const coldStatus = await fetch(base+'sync-status/'+prior,{headers});
  assert.equal((await coldStatus.json()).record.portalPoId,'prior');
  assert.equal(calls.length,2);
  assert.equal((await createManualRequest(client,draft)).convertedTo,id);
  console.log('PASS manual draft, approval, PO, authenticated sync, rejection, retry, persistence and duplicate suppression');
} finally {
  receiver.close();
  server.close();
  await env.cleanup();
  await deleteApp(app);
}
