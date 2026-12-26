import { acknowledgeDrafts, type Draft } from '../src/lib/arrivalWrites';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buyerPayments } from '../src/lib/buyerPayments';
import { importId, prepareEdit } from '../src/lib/arrivalWrites';
import { createFirebaseAdminNotificationAdapter } from '../src/server/notificationReliabilityService';

test('imports preserve bill punctuation and ignore volatile row positions and timestamps', async () => {
  const row = { sheetId: 'sheet', partyName: 'Demo', qty: 50, billNo: 'A/1' };
  assert.notEqual(await importId(row), await importId({ ...row, billNo: 'A1' }));
  for (const billNo of ['A/1', ''])
    assert.equal(
      await importId({ ...row, billNo, id: 'a' }),
      await importId({ ...row, billNo, id: 'b', lastUpdated: 5 }),
    );
});
test('drafts preserve unrelated edits and reject changed payment revisions, conflicts and deletion', () => {
  const before = { id: '1', partyName: 'Demo', amount: 100, lastUpdated: 1 };
  const draft = { before, row: { ...before, partyName: 'New' }, sheetId: 's', sheetName: 'Demo' };
  const saved = prepareEdit(draft, { ...before, amount: 200, lastUpdated: 2 });
  assert.equal(saved.amount, 200);
  assert.equal(saved.partyName, 'New');
  assert.ok(saved.lastUpdated > 2);
  assert.throws(() => prepareEdit(draft));
  assert.throws(() => prepareEdit(draft, { ...before, partyName: 'Other' }));
  assert.throws(() => prepareEdit(draft, { ...before, paymentRevision: 1 }));
  assert.throws(() => prepareEdit({ ...draft, before: null }, before));
});
test('buyer debt counts each owned delivery once and uses outstanding paise', () => {
  const row = { id: 'a', partyName: 'Demo', amount: 1000, buyerId: 'one' };
  const paid = { ...row, paymentRevision: 1, paymentBaseline: { amount: 1000 }, chqAm: 1, outstanding: 999 };
  const result = buyerPayments(
    [paid, row, { ...row, id: 'b', partyName: 'Demo East' }, { ...row, id: 'c', buyerId: 'two' }],
    'demo',
    'one',
  );
  assert.deepEqual(
    result.map((r) => [r.amount, r.paid]),
    [[999, 1]],
  );
});
test('admin recovery scans beyond an exhausted page without provider calls', async () => {
  const now = '2026-01-01T00:00:00Z';
  const jobs = Array.from({ length: 26 }, (_, i) => ({
    id: String(i),
    data: () => ({ orderId: 'demo', status: 'Failed', attemptCount: i === 25 ? 1 : 3, retryable: true }),
  }));
  const fake = {
    collection: (name: string) => ({
      doc: () => ({ get: async () => ({ data: () => ({}) }) }),
      where: (_k: string, _op: string, status: string) => ({
        limit: (n: number) => {
          const page = (start: number) => ({
            get: async () => {
              const docs = status === 'Failed' ? jobs.slice(start, start + n) : [];
              return { docs, size: docs.length };
            },
          });
          return { ...page(0), startAfter: (last: any) => page(Number(last.id) + 1) };
        },
      }),
    }),
  };
  const adapter = createFirebaseAdminNotificationAdapter(fake as any)!;
  assert.deepEqual(
    (await adapter.listRecoverableJobs(now, 10)).map((j) => j.id),
    ['25'],
  );
});
test('readiness and liveness reach API before the SPA fallback', () => {
  const { rewrites } = JSON.parse(readFileSync('vercel.json', 'utf8'));
  for (const [path, target] of [
    ['/readyz', 'readyz'],
    ['/livez', 'health'],
  ])
    assert.equal(
      rewrites.find((r: any) => new RegExp('^' + r.source + '$').test(path)).destination,
      '/api?_path=/api/' + target,
    );
});

test('readiness fails closed with JSON when durable storage is absent', async () => {
  const { default: app } = await import('../api/index');
  const { createServer } = await import('node:http');
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const response = await fetch('http://127.0.0.1:' + address.port + '/api?_path=/api/readyz');
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { status: 'not_ready', durableNotificationStorage: false });
  } finally {
    server.close();
  }
});
test('a slow commit retains later edits and unsent work on the next sheet', () => {
  const first = { sheetId: 'one', sheetName: 'One', before: null, row: { id: 'a', notes: 'first' } };
  const other = { ...first, sheetId: 'two', sheetName: 'Two', row: { id: 'b', notes: 'unsent' } };
  const newest = { ...first, row: { id: 'a', notes: 'second' } };
  const queue = new Map<string, Draft>([
    ['a', newest],
    ['b', other],
  ]);
  const saved = { ...first.row, amount: 450, lastUpdated: 23 };
  acknowledgeDrafts(queue, [first], [saved]);
  assert.equal(queue.get('a')?.before, saved);
  assert.deepEqual(queue.get('a')?.row, { ...saved, notes: 'second' });
  assert.equal(queue.get('b'), other);
  acknowledgeDrafts(queue, [queue.get('a')!], [{ ...saved, notes: 'second', lastUpdated: 24 }]);
  assert.deepEqual([...queue.keys()], ['b']);
});
