import json
import os
import re
import sys
import unittest
from unittest.mock import patch
from copy import deepcopy
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import ProxyHandler, build_opener, Request
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import ledger_create as ledger

HOST = os.getenv('FIRESTORE_EMULATOR_HOST', '')


def fixture(extra=False):
    docs = []

    def fields(**values):
        return {k: {'stringValue': str(v)} for k, v in values.items()}

    def add(group, key, data):
        docs.append(dict(name=f'{ledger.ROOT}/{group}/{key}', fields=fields(id=key) | data))

    i = 0
    for p, count in enumerate([5]*3 + [4]*13 + [4]*12 + [3]*197):
        po = f'PO-{p}'
        lines = []
        for _ in range(count):
            i += 1
            source = f'MO-{i}'
            line = fields(id=source, buyer='Buyer A', supplier='Mill A', status='Approved', qty=2, rate=500)
            lines.append({'mapValue': {'fields': line}})
            for side, party in [('Buyer', 'Buyer A'), ('Supplier', 'Mill A')]:
                if i > 67 or (i <= 9 and side == 'Buyer'):
                    add('ledgers', side+source, fields(purchaseOrderNo=po, subOrderId=source,
                        partyType=side, partyName=party, status='Placed', qty=2, amount=1000))
        add('placed_orders', po, fields(date='01-Jan-2026', brand='Rice', status='Awaiting Settlement')
            | {'originalOrders': {'arrayValue': {'values': lines}}})
    for key in ('A', 'B'):
        add('ledgers', key, fields(purchaseOrderNo='missing', partyType='Buyer', qty=2, amount=1000))
    if extra:
        for side, name in [('Buyer', 'Buyer A'), ('Supplier', 'Mill A')]:
            add('ledgers', side+'New', fields(purchaseOrderNo='New', subOrderId='MO-New',
                partyType=side, partyName=name, status='Placed', qty=2, amount=1000))
        line = line | fields(id='MO-New')
        add('placed_orders', 'New', fields(status='Awaiting Settlement', supplier='Mill A')
            | {'originalOrders': {'arrayValue': {'values': [{'mapValue': {'fields': line}}]}}})
    return docs


def grouped():
    docs = fixture(True)
    lines = docs[-1]['fields']['originalOrders']['arrayValue']['values']
    second = deepcopy(lines[0])
    second['mapValue']['fields']['id']['stringValue'] = 'MO-Second'
    lines.append(second)
    return docs


def plan(docs):
    old = dict(database=ledger.ROOT, documents=docs, readTime='2026-01-01T00:00:00Z')
    return ledger.prepare(old, dict(old, readTime='2026-01-02T00:00:00Z'))


def revised(docs):
    old = dict(database=ledger.ROOT, documents=docs[:-3], readTime='2026-01-01T00:00:00Z')
    return ledger.reconcile(old, dict(old, readTime='2026-01-02T00:00:00Z'),
                            dict(old, documents=docs, readTime='2026-01-03T00:00:00Z'))


def expanded(split=False):
    docs = grouped()
    order = deepcopy(docs[-1])
    order['name'] += 'Next'
    order['fields']['id']['stringValue'] = 'NewNext'
    lines = order['fields']['originalOrders']['arrayValue']['values']
    if split:
        lines.pop()
    added = []
    for i in range(2):
        new = not split or i == 0
        source = 'MO-Next' + str(i) if new else 'MO-Second'
        if new:
            lines[i]['mapValue']['fields']['id']['stringValue'] = source
        for entry in deepcopy(docs[-3:-1]):
            entry['name'] += source
            fields = entry['fields']
            fields['id']['stringValue'] += source
            fields['subOrderId']['stringValue'] = source
            if new:
                fields['purchaseOrderNo']['stringValue'] = 'NewNext'
            added.append(entry)
    return docs + added + [order]


def advance(docs, change=None):
    old = dict(database=ledger.ROOT, documents=docs[:-8], readTime='2026-01-01T00:00:00Z')
    reviewed = dict(old, readTime='2026-01-02T00:00:00Z')
    prior = dict(old, documents=deepcopy(docs[:-5]), readTime='2026-01-03T00:00:00Z')
    latest = dict(old, documents=docs, readTime='2026-01-04T00:00:00Z')
    if change:
        change(prior['documents'])
    return ledger.advance(old, reviewed, prior, latest)


class Create(unittest.TestCase):
    def test_cancelled_batch(self):
        with patch.object(sys, 'argv', ['ledger_create.py', '--create-125']), patch.object(ledger, 'access_token') as token:
            with self.assertRaisesRegex(SystemExit, 'Cancelled repair'):
                ledger.main()
            token.assert_not_called()
            with self.assertRaisesRegex(ValueError, 'Verification only'):
                ledger.google()('commit', {})

    def test_prepare(self):
        docs = fixture()
        for d in docs:
            d['updateTime'] = '2025-01-01T00:00:00Z'
        before = deepcopy(docs)
        self.assertEqual(len(plan(docs)), 125)
        self.assertEqual(before, docs)
        self.assertEqual(ledger.ledger_id('buyer','TC-123','MO-456'), 'LEDG-B-D717E47EC958')
        self.assertEqual(ledger.ledger_id('supplier','TC-123','MO-456'), 'LEDG-S-D0660AF37AFD')

    def test_revised(self):
        docs = fixture(True)
        for d in docs:
            d['updateTime'] = '2025-01-01T00:00:00Z'
        self.assertEqual(revised(docs), plan(docs[:-3]))
        for key in ('partyType', 'partyName', 'qty', 'amount', 'purchaseOrderNo', 'subOrderId'):
            bad = deepcopy(docs)
            bad[-2]['fields'][key] = {'stringValue': '999'}
            with self.subTest(key=key), self.assertRaises(ValueError):
                revised(bad)

    def test_grouped(self):
        docs = grouped()
        for doc in docs:
            doc['updateTime'] = '2025-01-01T00:00:00Z'
        expected = plan(docs[:-3])
        self.assertEqual(revised(docs), expected)
        docs[-2]['fields']['subOrderId']['stringValue'] = 'MO-Second'
        self.assertEqual(revised(docs), expected)
        docs[-2]['fields']['amount']['stringValue'] = '999'
        with self.assertRaises(ValueError):
            revised(docs)
        lines = docs[-1]['fields']['originalOrders']['arrayValue']['values']
        lines[1] = deepcopy(lines[0])
        with self.assertRaisesRegex(ValueError, 'New PO line'):
            revised(docs)

    def test_dispatch(self):
        def change(docs):
            fields = docs[-1]['fields']
            fields['poEmailStatus'] = {'stringValue': 'Pending'}
            line = fields['originalOrders']['arrayValue']['values'][0]['mapValue']['fields']
            line['whatsappSent'] = {'booleanValue': False}

        for split in (True, False):
            docs = expanded(split)
            for doc in docs:
                doc['updateTime'] = '2025-01-01T00:00:00Z'
            self.assertEqual(advance(docs, change), plan(docs[:-8]))

        def financial(prior):
            change(prior)
            fields = prior[-1]['fields']
            line = fields['originalOrders']['arrayValue']['values'][0]['mapValue']['fields']
            line['rate'] = {'integerValue': '1'}

        with self.assertRaisesRegex(ValueError, 'Non-dispatch'):
            advance(docs, financial)
        docs[-2]['fields']['amount']['stringValue'] = '99'
        with self.assertRaisesRegex(ValueError, 'mismatch'):
            advance(docs)

    @unittest.skipUnless(re.fullmatch(r'127\.0\.0\.1:\d+', HOST), 'requires loopback emulator')
    def test_atomic(self):
        root = f'projects/demo-{uuid4().hex[:12]}/databases/(default)/documents'
        opener = build_opener(ProxyHandler({}), ledger.NoRedirect)

        def call(method, body):
            req = Request(f'http://{HOST}/v1/{root}:{method}',
                          json.dumps(body).replace(ledger.ROOT, root).encode(),
                          {'Content-Type':'application/json', 'Authorization':'Bearer owner'})
            with opener.open(req, timeout=30) as response:
                return json.loads(response.read().decode().replace(root, ledger.ROOT))

        docs = expanded()
        for offset in range(0, len(docs), 300):
            chunk = docs[offset:offset+300]
            results = call('commit', {'writes': [{'update': d, 'currentDocument': {'exists': False}}
                                                for d in chunk]})['writeResults']
            for doc, result in zip(chunk, results, strict=True):
                doc['updateTime'] = result['updateTime']
        base = ledger.versions({'documents': docs})
        additions = advance(docs)
        self.assertEqual(len(base), 1522)
        stale = dict(base)
        stale[ledger.ROOT+'/placed_orders/PO-0'] = 'old'
        with self.assertRaisesRegex(ValueError, 'Source changed'):
            ledger.transact(call, stale, additions, True)

        def conflict(method, body):
            if method == 'commit':
                body['writes'][-1]['update']['name'] = ledger.PREFIX+'A'
            return call(method, body)

        with self.assertRaises(HTTPError):
            ledger.transact(conflict, base, additions, True)
        self.assertEqual(ledger.transact(call, base, additions, False), 'absent')
        self.assertEqual(ledger.transact(call, base, additions, True), 'submitted')
        for create in (False, True):
            self.assertEqual(ledger.transact(call, base, additions, create), 'verified')


if __name__ == '__main__':
    unittest.main()
