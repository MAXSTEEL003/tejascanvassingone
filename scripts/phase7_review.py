"""Offline review of SHARE-audit.json. No Firestore client or database write mode."""
from collections import Counter, defaultdict
from copy import deepcopy
from decimal import Decimal
from hashlib import sha256
from html import escape
import argparse
import json
import os
from pathlib import Path
import re

SIDES = ('buyer', 'supplier')


def require(ok, msg):
    if not ok:
        raise ValueError(msg)


def number(value):
    require(re.fullmatch(r'[0-9]{1,13}(?:\.[0-9]{1,8})?', str(value)), 'Invalid numeric field')
    result = Decimal(value)
    require(result > 0, 'Nonpositive quantity or price')
    return result


def money(value):
    require(value == value.quantize(Decimal('.01')), 'Review fractional paise')
    return format(value, '.2f')


def index(data):
    counts = Counter(r['collection'] for r in data['rows'])
    require(dict(counts) == data['financialCounts'] and len(data['rows']) <= data['totalDocuments'],
            'Incomplete export')
    require(counts['placed_orders'] and counts['ledgers'], 'Missing financial collections')
    require(not counts['arrival_entries'], 'Arrival data present. Reconfirm baseline.')
    groups = defaultdict(dict)
    holds = []
    for row in data['rows']:
        name, path, fields = row['collection'], row['path'], row['fields']
        require(len(path) == 2 and all(type(n) is int and n > 0 for n in path), 'Unresolved path')
        key = path[-1]
        require(fields.get('id', key) == key, 'Document ID mismatch')
        if key in groups[name]:
            require(name in ('orders', 'lifting_entries'), 'Ambiguous financial alias')
            holds.append(f'{name} alias {key} repeats. Verify original IDs privately.')
            continue
        groups[name][key] = fields
    return groups, holds


def replay(groups, journal, reverse=False):
    # Work on a copy. Any failed precondition discards the entire simulation.
    result = deepcopy(groups)
    for change in reversed(journal) if reverse else journal:
        table = result[change['collection']]
        key = change['key']
        old, new = change['before'], change['after']
        if reverse:
            old, new = new, old
        require((key not in table if old is None else table.get(key) == old), 'Stale simulation')
        if new is None:
            require(reverse and str(key).startswith('preview/'), 'Cannot remove source records')
            del table[key]
        else:
            table[key] = deepcopy(new)
    return result


def review(data):
    g, holds = index(data)
    journal, summary, links = [], [], {}
    pos, ledgers = g['placed_orders'], g['ledgers']
    by_po = defaultdict(list)

    def suggest(action, name, key, fields, po=None):
        before = g[name].get(key)
        require(before is not None or str(key).startswith('preview/'), 'Unknown target')
        journal.append(dict(action=action, collection=name, key=key, po=po,
                            before=before, after={**(before or {}), **fields}))

    for key, row in ledgers.items():
        po = row['purchaseOrderNo']
        require(row['partyType'] in SIDES, 'Unknown ledger side')
        if po not in pos:
            holds.append(f'Ledger {key} references absent PO {po}. Trace the original before isolating.')
            continue
        by_po[po].append((key, row))

    for po, order in sorted(pos.items()):
        require(order.get('purchaseOrderNo', po) == po, 'Conflicting PO references')
        lines = {}
        for line in order['originalOrders']:
            sub = line['id']
            require(type(sub) is int and sub > 0 and sub not in links
                    and line.get('subOrderId', sub) == sub, 'Ambiguous source line')
            qty, rate = number(line['qty']), number(line['rate'])
            lines[sub] = (qty, number(money(qty * rate)))
            links[sub] = (po, qty, rate)
        require(lines, 'Empty PO')
        gross = sum(a for q, a in lines.values())
        if 'qty' not in order:
            holds.append(f'PO {po} header quantity unavailable. Check the original before editing.')
        else:
            require(number(order['qty']) == sum(q for q, a in lines.values()), 'Quantity conflict')
        gaps = {}
        patterns = {}
        for side in SIDES:
            remaining = lines.copy()
            legacy = []
            patterns[side] = Counter()
            for key, row in by_po[po]:
                if row['partyType'] != side:
                    continue
                pair = (number(row['qty']), number(row['amount']))
                sub = row.get('subOrderId')
                patterns[side][(sub, pair)] += 1
                if sub is None:
                    legacy.append(pair)
                else:
                    require(remaining.pop(sub, None) == pair, 'Conflicting or duplicate ledger line')
                require(row['status'] in ('placed', 'arrived'), 'Unexpected ledger state')
                if row['status'] == 'arrived':
                    suggest('Reset arrival', 'ledgers', key, {'status': 'placed'}, po)
            # Unlinked rows may account for multiple identical lines. Never guess which one is absent.
            for pair, count in Counter(legacy).items():
                candidates = [k for k, entry in remaining.items() if entry == pair]
                require(len(candidates) == count, 'Ambiguous legacy ledger coverage')
                for k in candidates:
                    remaining.pop(k)
            gaps[side] = money(sum((a for q, a in remaining.values()), Decimal(0)))
            if remaining:
                require(order.get('status') == 'awaiting settlement', 'Check inactive PO before repair')
            for sub, (qty, amount) in remaining.items():
                suggest('Add ' + side, 'ledgers', f'preview/{po}/{sub}/{side}',
                        dict(purchaseOrderNo=po, subOrderId=sub, partyType=side,
                             status='placed', qty=str(qty), amount=money(amount)), po)
        if patterns['buyer'] != patterns['supplier'] and not any(map(Decimal, gaps.values())):
            holds.append(f'PO {po} totals agree but line references differ. Do not add entries.')
        summary.append(dict(po=po, gross=money(gross), **gaps))

    for key, row in g['procurement_requests'].items():
        if key in links and row.get('status') == 'approved':
            po, qty, rate = links[key]
            require((number(row['qty']), number(row['rate'])) == (qty, rate), 'Request mismatch')
            suggest('Block repeat placement', 'procurement_requests', key,
                    dict(status='converted', convertedTo=po, isArchived=True), po)
    for key, row in g['patti_cleared_registry'].items():
        if not row.get('reversed'):
            suggest('Exclude test Patti', 'patti_cleared_registry', key, dict(reviewOnlyTest=True))
    for name in ('patti_history', 'patti_exports'):
        for key in g[name]:
            holds.append(f'{name} {key} retained for history. Never infer settlement from an export.')

    simulation = replay(g, journal)
    require(simulation['placed_orders'] == pos and replay(simulation, journal, True) == g,
            'Rollback verification failed')
    totals = Counter()
    for row in simulation['ledgers'].values():
        totals[row['purchaseOrderNo'], row['partyType']] += number(row['amount'])
    for row in summary:
        for side in SIDES:
            require(totals[row['po'], side] == Decimal(row['gross']), 'Projection mismatch')
    return dict(mode='offline preview only', readTime=data['readTime'], actions=journal,
                holds=holds, summary=summary, rollbackVerified=True)


def dashboard(plan):
    def rupees(value):
        whole, fraction = money(Decimal(value)).split('.')
        head, tail = whole[:-3], whole[-3:]
        while head:
            head, tail = head[:-2], head[-2:] + ',' + tail
        return '₹' + tail + ('.' + fraction if fraction != '00' else '')

    def table(headers, rows):
        return '<div><table><thead><tr>' + ''.join('<th>'+escape(h)+'</th>' for h in headers) + (
            '</tr></thead><tbody>' + ''.join('<tr>' + ''.join('<td>'+escape(str(v))+'</td>'
            for v in row) + '</tr>' for row in rows) + '</tbody></table></div>')

    summary = plan['summary']
    gaps = [r for r in summary if Decimal(r['buyer']) or Decimal(r['supplier'])]
    actions = plan['actions']
    def total(key):
        return rupees(sum(Decimal(r[key]) for r in summary))

    page = """<!doctype html><html lang=en><meta charset=utf-8>
<meta name=viewport content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Tejas · Financial review</title>
<style>
body{background:#f4f6f5;color:#142e35;font:16px/1.55 system-ui;margin:4% auto;padding:0 4%;max-width:1080px}
header{background:#133b43;color:white;border-radius:14px;padding:24px}small{letter-spacing:.1em;color:#9bead7}
h1{font-size:clamp(24px,4vw,36px);margin:6px 0}section,details{background:white;padding:16px;margin:14px 0;border-radius:12px}
summary{font-weight:650;cursor:pointer}div{overflow:auto;max-height:65vh}
table{width:100%;font-size:14px;border-collapse:collapse;white-space:nowrap;font-variant-numeric:tabular-nums}
td,th{text-align:right;padding:8px;border-bottom:1px solid #dee6e6}td:first-child,th:first-child{text-align:left}
th{position:sticky;top:0;background:#e2efed}h2{font-size:20px}b{color:#a0461a}
</style><header><small>TEJAS CANVASSING · PHASE 7A · OFFLINE</small>
<h1>Financial reconciliation</h1>"""
    page += f"{len(summary)} POs preserved · {total('gross')} order value · No database changes</header>"
    page += f"""<p>Snapshot {escape(plan['readTime'])}. All current POs genuine, zero genuine arrivals
    or clearances. References are aliases specific to this export. Do not use them as live IDs.</p>
    <section><b>Awaiting review</b> · {len(actions)} proposed changes. In-memory rollback verified.
    No private identifiers or live balances verified. Validate original IDs, parties, quantities,
    dates and versions against a fresh backup before approval.</section>
    <h2>Ledger gaps on {len(gaps)} POs</h2>
    <p>Buyer {total('buyer')} · Supplier {total('supplier')}. These sides describe the same trade.
    Do not add them together or treat them as payments due.</p>"""
    page += table(['PO alias','Order value','Buyer gap','Supplier gap'],
                  [[r['po'],rupees(r['gross']),rupees(r['buyer']),rupees(r['supplier'])] for r in gaps])
    page += '<h2>Proposed changes</h2>'
    notes = {'Add buyer':'Create missing buyer lines only after checking party identity and existing legacy entries.',
             'Add supplier':'Verify each supplier against the original PO. Never overwrite an existing ledger.',
             'Reset arrival':'Arrived → Placed. Retain amount and quantity. Check live arrival history first.',
             'Block repeat placement':'Approved → Converted and archived with a link to the existing PO. Keep the source.',
             'Exclude test Patti':'Flag as test in the review copy. Preserve the original receipt and export history.'}
    for name, note in notes.items():
        rows = []
        for a in actions:
            if a['action'] != name:
                continue
            f = a['after']
            amount = f.get('amount', f.get('chqAm'))
            if not amount and 'rate' in f:
                amount = number(f['rate']) * number(f['qty'])
            rows.append([a['po'] or '—', a['key'], f.get('subOrderId','—'), f.get('qty','—'),
                         rupees(amount) if amount else '—'])
        page += f'<details><summary>{name} · {len(rows)}</summary><p>{note}</p>'
        page += table(['PO alias','Review key','Line alias','Qty','Value'],rows) + '</details>'
    page += '<h2>Held for inspection</h2><section><ul>'
    page += ''.join('<li>'+escape(item)+'</li>' for item in plan['holds'])
    return page + '</ul></section></html>'


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('audit', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--confirmed-sha256', required=True,
                        help='Digest of reviewed snapshot with zero real arrivals and only test clearances')
    args = parser.parse_args()
    raw = args.audit.read_bytes()
    require(sha256(raw).hexdigest() == args.confirmed_sha256, 'Snapshot changed. Review baseline again.')
    plan = review(json.loads(raw))
    plan['sourceSHA256'] = args.confirmed_sha256
    html = dashboard(plan)
    os.umask(0o077)
    args.output.mkdir(mode=0o700)
    for name, content in [('review.html', html), ('journal.json', json.dumps(plan, indent=2))]:
        with (args.output / name).open('x', encoding='utf8') as file:
            file.write(content)
    print('Offline preview only. Rollback verified.', Counter(a['action'] for a in plan['actions']))
