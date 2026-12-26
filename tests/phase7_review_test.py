from pathlib import Path
import sys
import unittest
from copy import deepcopy

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from phase7_review import review, index, replay, dashboard


def fixture():
    line = dict(id=8, qty='2.5', rate='12.24', status='approved')
    rows = [
        ('placed_orders', 1, dict(status='awaiting settlement', originalOrders=[line])),
        ('ledgers', 2, dict(purchaseOrderNo=1, subOrderId=8, qty='2.5', amount='30.60',
                            partyType='buyer', status='arrived')),
        ('procurement_requests', 8, line.copy()),
        ('patti_cleared_registry', 9, dict(chqAm='12')),
    ]
    return dict(readTime='example', totalDocuments=4, financialCounts={name: 1 for name, _, _ in rows},
                rows=[dict(collection=name, path=[10, key], fields=f) for name, key, f in rows])


class ReviewTest(unittest.TestCase):
    def test_projection_and_rollback(self):
        data = fixture()
        original = deepcopy(data)
        plan = review(data)
        self.assertEqual(data, original)
        self.assertEqual(plan['summary'][0]['supplier'], '30.60')
        self.assertEqual(plan['summary'][0]['buyer'], '0.00')
        groups, _ = index(data)
        projected = replay(groups, plan['actions'])
        self.assertEqual(projected['ledgers'][2]['status'], 'placed')
        self.assertEqual(projected['procurement_requests'][8]['convertedTo'], 1)
        self.assertTrue(projected['patti_cleared_registry'][9]['reviewOnlyTest'])
        self.assertEqual(replay(projected, plan['actions'], True), groups)
        with self.assertRaises(ValueError):
            replay(projected, plan['actions'])
        projected['ledgers'][2]['qty'] = '3'
        with self.assertRaises(ValueError):
            replay(projected, plan['actions'], True)
        self.assertNotIn('<script', dashboard(plan))

    def test_currency_grouping_preserves_all_digits(self):
        plan = review(fixture())
        plan['summary'][0].update(gross='123456789.00', buyer='12345678.90')
        html = dashboard(plan)
        self.assertIn('₹12,34,56,789', html)
        self.assertIn('₹1,23,45,678.90', html)

    def test_legacy_ambiguity(self):
        d = fixture()
        d['rows'][1]['fields'].pop('subOrderId')
        d['rows'][0]['fields']['originalOrders'].append(dict(id=12, qty='2.5', rate='12.24'))
        with self.assertRaisesRegex(ValueError, 'Ambiguous legacy'):
            review(d)

    def test_mismatch(self):
        for idx, change in [(1, {'amount': '31'}), (2, {'rate': '12.25'}), (0, {'qty': '5'})]:
            d = fixture()
            d['rows'][idx]['fields'].update(change)
            with self.assertRaises(ValueError):
                review(d)

    def test_incomplete_or_new_arrival(self):
        d = fixture()
        d['financialCounts']['arrival_entries'] = 1
        with self.assertRaisesRegex(ValueError, 'Incomplete'):
            review(d)
        d['rows'].append(dict(collection='arrival_entries', path=[12, 13], fields={}))
        d['totalDocuments'] += 1
        with self.assertRaisesRegex(ValueError, 'Arrival data'):
            review(d)

    def test_orphan_is_held(self):
        d = fixture()
        d['rows'][1]['fields']['purchaseOrderNo'] = 999
        plan = review(d)
        self.assertIn('absent PO', plan['holds'][0])
        self.assertFalse(any(a['key'] == 2 for a in plan['actions']))


if __name__ == '__main__':
    unittest.main()
