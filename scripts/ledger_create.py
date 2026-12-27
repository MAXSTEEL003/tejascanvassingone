"""One reviewed ledger batch only. Never update/delete any existing document."""
from collections import Counter
from contextlib import suppress
from decimal import Decimal
from hashlib import sha256
import json
import os
from datetime import datetime
from pathlib import Path
import re
import sys
import tempfile
from urllib.error import HTTPError
from urllib.request import build_opener, Request

from phase7_backup import ROOT, NoRedirect, access_token
from phase7_review import require, number
from ledger_preflight import candidates, flagged, records, field, load_backup, norm, verify

COLLECTIONS = ('placed_orders', 'ledgers', 'arrival_entries')
PREFIX = ROOT + '/ledgers/'


def ledger_id(side, po, source):
    # Mirror buildDeterministicLedgerDocId in src/utils/poLedgerLinkage.ts.
    text = f"{po.upper()}|{source.lower()}|{side.upper()}"
    a, b = 0x811c9dc5, 0x9e3779b9
    encoded = text.encode('utf-16-le')
    for i in range(len(encoded) // 2):
        ch = int.from_bytes(encoded[2*i:2*i+2], 'little')
        a = ((a ^ ch) * 0x01000193) & 0xffffffff
        b = ((b ^ ((ch + i * 17) & 255)) * 0x85ebca6b) & 0xffffffff
    return f'LEDG-{side[0].upper()}-{a:08X}' + f'{b:04X}'[:4]


def numeric(value):
    n = number(value)
    if n == int(n):
        return {'integerValue': str(int(n))}
    require(Decimal(str(float(n))) == n, 'Unsafe decimal conversion')
    return {'doubleValue': float(n)}


def build_rows(data, rows):
    docs = {d['name']: d['fields'] for d in data['documents'] if 'fields' in d}
    additions = {}
    for _, ref, source, buyer, supplier, side, amount in rows:
        parent = docs[ROOT + '/placed_orders/' + ref]
        lines = [v['mapValue']['fields'] for v in parent['originalOrders']['arrayValue']['values']]
        line, = [v for v in lines if field(v, 'id') == source]
        po = (field(parent, 'id') or ref).removeprefix('#')
        sub = (field(line, 'subOrderId') or source).removeprefix('#')
        require(po and sub and norm(ref) == norm(po) and norm(source) == norm(sub)
                and not re.fullmatch(r'(sub|row|idx)[-_]?\d+', sub, re.I)
                and (len(lines) == 1 or norm(po) != norm(sub)), 'Unstable ledger reference')
        date = field(parent, 'date')
        brand = next((field(obj, k) for obj in (line, parent) for k in ('brand','product','variety')
                      if field(obj, k)), '')
        require(date and brand and buyer and supplier and side in ('buyer','supplier'),
                'Incomplete PO metadata')
        key = ledger_id(side, po, sub)
        fields = {k: {'stringValue': v} for k, v in dict(
            id=key, purchaseOrderNo=po, subOrderId=sub, partyType=side.title(),
            partyName=buyer if side == 'buyer' else supplier, date=date, status='Placed',
            brand=brand, product=brand).items()}
        for k in ('supplierSubOrderNo', 'buyerId'):
            if k in line and (k != 'buyerId' or side == 'buyer') and 'nullValue' not in line[k]:
                require(set(line[k]) <= {'stringValue','integerValue'}, 'Unexpected identifier type')
                if next(iter(line[k].values())):
                    fields[k] = line[k]
        qty, rate = (number(str(next(iter(line[k].values())))) for k in ('qty','rate'))
        require(qty * rate == number(amount), 'Price mismatch')
        fields.update(qty=numeric(str(qty)), amount=numeric(amount))
        name = PREFIX + key
        require(name not in additions and name not in docs, 'Ledger ID collision')
        additions[name] = fields
    return additions


def prepare(old, fresh):
    rows, flags, count = verify(old, fresh)
    require(not any(flags.values()), 'Review flags present')
    require(count == 225 and len(set(r[0] for r in rows)) == 16 and
            Counter(r[5] for r in rows) == {'buyer':58, 'supplier':67}
            and len({(r[1], r[2]) for r in rows}) == 67, 'Batch scope changed')
    return build_rows(fresh, rows)


def versions(data):
    return {d['name']: d['updateTime'] for d in data['documents']
            if d['name'].split('/')[-2] in COLLECTIONS}


def reconcile(old, reviewed, latest):
    approved = prepare(old, reviewed)
    require(datetime.fromisoformat(latest['readTime']) > datetime.fromisoformat(reviewed['readTime']),
            'Need a newer completed backup')
    before, after = records(reviewed), records(latest)
    previous, current = versions(reviewed), versions(latest)
    require(len(previous) == 1514 and all(after.get(k) == before[k] for k in previous),
            'Original PO, ledger or arrival changed')
    delta = current.keys() - previous.keys()
    orders = [k for k in delta if k.startswith(ROOT + '/placed_orders/')]
    entries = [k for k in delta if k.startswith(PREFIX)]
    require(len(delta) == 3 and len(orders) == 1 and len(entries) == 2,
            'Expected exactly one new PO and two ledger entries')
    po = after[orders[0]]['fields']
    ref = orders[0].split('/')[-1]
    lines = po['originalOrders']['arrayValue']['values']
    require(len(lines) in (1, 2) and not flagged(po)
            and field(po, "status").lower() == "awaiting settlement" and
            all(norm(field(po, k)) in ('', norm(ref)) for k in ('id', 'purchaseOrderNo')),
            'New PO identity or status requires review')
    def value(obj, key):
        return number(str(next(iter(obj[key].values()))))

    missing = {}
    for item in lines:
        line = item['mapValue']['fields']
        source = norm(field(line, 'id'))
        supplier = field(line, 'supplier') or field(po, 'supplier')
        buyer = field(line, 'buyer')
        require(source and buyer and supplier and not flagged(line)
                and field(line, 'status').lower() == 'approved'
                and norm(field(line, 'subOrderId')) in ('', source)
                and field(po, 'supplier').casefold() in ('', supplier.casefold())
                and (source, 'buyer') not in missing, 'New PO line requires review')
        qty = value(line, 'qty')
        amount = qty * value(line, 'rate')
        for side, party in [('buyer', buyer), ('supplier', supplier)]:
            missing[source, side] = party.casefold(), qty, amount

    sides = set()
    for key in entries:
        entry = after[key]['fields']
        side = field(entry, 'partyType').lower()
        refs = {norm(field(entry, k)) for k in ('purchaseOrderNo', 'poNumber', 'mainPoNo')} - {''}
        link = (norm(field(entry, 'subOrderId')), side)
        require(link in missing and side not in sides, 'New ledger reference mismatch')
        sides.add(side)
        party, qty, amount = missing.pop(link)
        require(not flagged(entry) and field(entry, 'status').lower() == 'placed'
                and field(entry, 'id') in ('', key.split('/')[-1])
                and refs == {norm(ref)}
                and field(entry, 'partyName').casefold() == party
                and value(entry, 'qty') == qty and value(entry, 'amount') == amount,
                'New ledger linkage, party, status or value mismatch')

    rows, flags, count = candidates(latest)
    # Independently account for gaps on the new PO, outside the approved batch.
    new_rows = [r for r in rows if r[1] == ref]
    original_rows = [r for r in rows if r[1] != ref]
    require(len(new_rows) == len(missing) and
            {(norm(r[2]), r[5]) for r in new_rows} == set(missing),
            'New ledger reference mismatch')
    require(count == 226 and not any(flags.values()) and len(original_rows) == 125
            and build_rows(latest, original_rows) == approved,
            'Missing ledger plan changed')
    print('Separate gaps on new PO (excluded from repair):', len(missing))
    return approved


def read_versions(call, tx):
    result = {}
    for group in COLLECTIONS:
        query = {'from': [{'collectionId': group}], 'select': {'fields': [{'fieldPath': '__name__'}]}}
        for item in call('runQuery', {'transaction': tx, 'structuredQuery': query}):
            if 'document' in item:
                doc = item['document']
                result[doc['name']] = doc['updateTime']
    return result


def transact(call, baseline, additions, create):
    tx = call('beginTransaction', {'options': {'readWrite': {}}})['transaction']
    try:
        current = read_versions(call, tx)
        require(all(current.get(k) == v for k, v in baseline.items()), 'Source changed or missing')
        extra = current.keys() - baseline.keys()
        if extra == additions.keys():
            found = call('batchGet', {'transaction': tx, 'documents': list(additions)})
            require({r['found']['name']: r['found']['fields'] for r in found} == additions,
                    'Existing batch differs')
            return 'verified'
        require(not extra, 'Additional documents found')
        if not create:
            return 'absent'
        require(len(additions) == 125 and not (baseline.keys() & additions.keys()) and
                all(re.fullmatch(r'LEDG-[BS]-[A-F0-9]{12}', k.removeprefix(PREFIX))
                    and k.startswith(PREFIX) and v['id']['stringValue'] == k[len(PREFIX):]
                    for k, v in additions.items()), 'Invalid create targets')
        writes = [{'update': {'name': k, 'fields': v}, 'currentDocument': {'exists': False}}
                  for k, v in additions.items()]
        print('Submitting one atomic create-only commit. Verify the result before retrying.', flush=True)
        response = call('commit', {'transaction': tx, 'writes': writes})
        tx = None
        require(len(response['writeResults']) == 125, 'Unexpected commit result')
        return 'submitted'
    finally:
        if tx:
            with suppress(Exception):
                call('rollback', {'transaction': tx})


def google():
    token = access_token()
    opener = build_opener(NoRedirect)
    def call(method, body):
        req = Request('https://firestore.googleapis.com/v1/' + ROOT + ':' + method,
                      json.dumps(body).encode(), {'Content-Type':'application/json',
                                                   'Authorization':'Bearer ' + token})
        with opener.open(req, timeout=50) as response:
            return json.load(response)
    return call


def main():
    require(len(sys.argv) == 3 and sys.argv[1] in ('--create-125', '--verify'), 'Missing mode or audit digest')
    dirs = list(Path.home().glob('tejas-backup-*'))
    original, = [d for d in dirs if (d/'SHARE-audit.json').is_file()
                 and sha256((d/'SHARE-audit.json').read_bytes()).hexdigest() == sys.argv[2]]
    old = load_backup(original, sys.argv[2])
    folder = max((d for d in dirs if (d/'PRIVATE-review.html').is_file()),
                 key=lambda d: (d/'PRIVATE-review.html').stat().st_mtime)
    reviewed = load_backup(folder)
    folder = max((d for d in dirs if (d/'SHARE-audit.json').is_file()),
                 key=lambda d: (d/'SHARE-audit.json').stat().st_mtime)
    fresh = load_backup(folder)
    additions = reconcile(old, reviewed, fresh)
    print('Backup checked. New PO and both ledger entries match. Same 125 missing entries.')
    baseline = versions(fresh)
    require(len(baseline) == 1517 and len(additions) == 125, 'Unexpected baseline')
    with tempfile.NamedTemporaryFile(mode='w', dir=folder, prefix='PRIVATE-ledger-plan-',
                                     suffix='.json', delete=False) as f:
        json.dump({'snapshot':fresh['readTime'], 'creates': additions}, f)
    print('Private batch manifest saved. Checking live document versions.', flush=True)
    call = google()
    state = transact(call, baseline, additions, sys.argv[1] == '--create-125')
    if state == 'submitted':
        state = transact(call, baseline, additions, False)
    require(state == 'verified', 'Batch absent')
    print('VERIFIED 125 ledger entries. 226 POs and 1291 original ledgers unchanged. Total ledgers 1416.')


if __name__ == '__main__':
    os.umask(0o077)
    try:
        main()
    except (Exception, KeyboardInterrupt) as exc:
        reason = 'HTTP ' + str(exc.code) if isinstance(exc, HTTPError) else type(exc).__name__
        if isinstance(exc, ValueError) and str(exc) in {
            'Need a newer completed backup', 'Original PO, ledger or arrival changed',
            'Expected exactly one new PO and two ledger entries', 'New PO identity or status requires review',
            'New PO line requires review', 'New ledger linkage, party, status or value mismatch',
            'New ledger reference mismatch', 'Missing ledger plan changed', 'Source changed or missing', 'Additional documents found',
            'Existing batch differs', 'Batch absent', 'Backup checksum mismatch'}:
            reason = str(exc)
        sys.exit('HOLD. Verification incomplete (' + reason + '). Check with --verify before any retry.')
