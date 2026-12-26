import contextlib
from copy import deepcopy
from hashlib import sha256
import io
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from phase7_backup import ROOT, save
from ledger_preflight import verify, load_backup


def sample():
    def s(v):
        return {'stringValue': v}
    def doc(name, **fields):
        return {'name': ROOT + '/' + name, 'fields': fields, 'updateTime': '2026-01-01T00:00:00Z'}
    item = dict(id=s('source'), buyer=s('Buyer A'), supplier=s('Supplier A'), status=s('Approved'),
                rate=s('500'), qty=s('2'))
    orders = {'arrayValue': {'values': [{'mapValue': {'fields': item}}]}}
    documents = [doc('placed_orders/PO', id=s('PO'), originalOrders=orders, status=s('Awaiting Settlement')),
                 doc('ledgers/B', id=s('B'), purchaseOrderNo=s('PO'), subOrderId=s('source'),
                     partyName=s('Buyer A'), partyType=s('Buyer'), status=s('Placed'), qty=s('2'), amount=s('1000'))]
    old = dict(database=ROOT, readTime='2026-01-01T00:00:00Z', documents=documents)
    new = deepcopy(old)
    new['readTime'] = '2026-01-02T00:00:00Z'
    new['documents'].reverse()
    return old, new


class Preflight(unittest.TestCase):
    def test_private_source(self):
        old, new = sample()
        before = deepcopy(new)
        rows, flags, count = verify(old, new)
        self.assertEqual(count, 1)
        self.assertFalse(any(flags.values()))
        self.assertEqual(rows[0][1:], ('PO', 'source', 'Buyer A', 'Supplier A', 'supplier', '1000.00'))
        self.assertEqual(before, new)

    def test_test_party_or_name_conflict(self):
        for name in ('Test customer', 'Other buyer'):
            old, new = sample()
            for obj in [old, new]:
                doc = next(d for d in obj['documents'] if '/ledgers/' in d['name'])
                doc['fields']['partyName']['stringValue'] = name
            self.assertTrue(any(verify(old, new)[1].values()))

    def test_version_drift(self):
        old, new = sample()
        with self.assertRaises(ValueError):
            verify(old, old)
        new['documents'][1]['updateTime'] = new['readTime']
        with self.assertRaises(ValueError):
            verify(old, new)

    def test_mismatched_backup(self):
        with tempfile.TemporaryDirectory() as d, contextlib.redirect_stdout(io.StringIO()):
            folder = Path(d)
            save(sample()[0], folder)
            digest = sha256((folder/'SHARE-audit.json').read_bytes()).hexdigest()
            load_backup(folder, digest)
            with self.assertRaises(ValueError):
                load_backup(folder, 'wrong')
            (folder/'PRIVATE.sha256').write_text('wrong')
            with self.assertRaises(ValueError):
                load_backup(folder, digest)
