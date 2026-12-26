"""Cloud Shell read-only verification. No database mutation or deployment commands."""
import argparse
from collections import Counter, defaultdict
from datetime import datetime
import gzip
from hashlib import sha256
from html import escape
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
import tempfile

from phase7_backup import ROOT, FINANCE, audit
from phase7_review import review, require, number


def load_backup(folder, expected=None):
    compressed = (folder / 'PRIVATE-firestore.json.gz').read_bytes()
    require(sha256(compressed).hexdigest() == (folder / 'PRIVATE.sha256').read_text().split()[0],
            'Backup checksum mismatch')
    data = json.loads(gzip.decompress(compressed))
    require(data['database'] == ROOT, 'Wrong database')
    share = (folder / 'SHARE-audit.json').read_bytes()
    if expected:
        require(sha256(share).hexdigest() == expected, 'Wrong previous audit')
    require(audit(data) == json.loads(share), 'Private backup differs from audit')
    return data


def records(data):
    docs = {}
    for d in data['documents']:
        name = d['name']
        require(name.startswith(ROOT + '/') and name not in docs and d.get('updateTime'),
                'Invalid document')
        docs[name] = d
    return {k: v for k, v in docs.items() if k.split('/')[-2] in FINANCE}


def field(row, key):
    return row.get(key, {}).get('stringValue', '').strip()


def norm(s):
    return s.strip().lstrip('#').casefold()


def flagged(row):
    if any(row.get(k, {}).get('booleanValue') for k in
           ('isTest', 'test', 'isDemo', 'isDeleted', 'isCancelled', 'isArchived', 'isArrived')):
        return True
    return any(re.search(r'(?i)\b(test\w*|dummy|demo|sample|fake|deleted|cancelled|canceled|void|rejected|arrived)\b',
                         field(row, k)) for k in ('id', 'buyer', 'supplier', 'partyName', 'product', 'notes', 'status', 'brand'))


def verify(old, fresh):
    require(datetime.fromisoformat(fresh['readTime'].replace('Z', '+00:00')) >
            datetime.fromisoformat(old['readTime'].replace('Z', '+00:00')), 'Expected newer snapshot')
    require(records(old) == records(fresh), 'Financial documents changed. Reconcile fresh audit first.')
    return candidates(old)


def candidates(old):
    share = audit(old)
    plan = review(share)
    actions = [a for a in plan['actions'] if a['action'] in ('Add buyer', 'Add supplier')]
    # Match the old audit in its original traversal order. Never reuse aliases from a newer export.
    raw = [d for d in old['documents'] if d['name'].split('/')[-2] in FINANCE]
    pos, ledger, notes = {}, [], defaultdict(set)
    for doc, summary in zip(raw, share['rows'], strict=True):
        group = summary['collection']
        if group == 'placed_orders':
            pos[summary['path'][-1]] = (doc, summary['fields'])
        if group == 'ledgers':
            ledger.append(doc['fields'])
    counts = Counter(norm(d['name'].split('/')[-1]) for d, _ in pos.values())
    targets = {a['po'] for a in actions}
    result = []
    for po in targets:
        doc, summary = pos[po]
        parent = doc['fields']
        ref = doc['name'].split('/')[-1]
        if (counts[norm(ref)] != 1 or flagged(parent) or
                any(norm(field(parent, k)) not in ('', norm(ref)) for k in ('id', 'purchaseOrderNo'))):
            notes[po].add('Check PO identity or status')
        children = parent['originalOrders']['arrayValue']['values']
        lines = {}
        for value, alias in zip(children, summary['originalOrders'], strict=True):
            line = value['mapValue']['fields']
            source = field(line, 'id')
            buyer = field(line, 'buyer')
            supplier = field(line, 'supplier') or field(parent, 'supplier')
            if (not source or not buyer or not supplier or flagged(line)
                    or field(line, 'status').casefold() != 'approved'
                    or norm(field(line, 'subOrderId')) not in ('', norm(source))
                    or any(v.casefold() in ('standard buyer', 'direct mill', 'general merchant', 'unknown')
                           for v in (buyer, supplier))):
                notes[po].add('Test marker, uncertain status, identity or missing party')
            if field(parent, 'supplier') and supplier.casefold() != field(parent, 'supplier').casefold():
                notes[po].add('Supplier differs from PO')
            lines[alias['id']] = (source, buyer, supplier, alias)
        lookup = {norm(v[0]): v for v in lines.values()}
        require(len(lookup) == len(lines), 'Duplicate original IDs')
        seen = set()
        for item in ledger:
            refs = {norm(field(item, k)) for k in ('purchaseOrderNo', 'poNumber', 'mainPoNo')} - {''}
            sub = norm(field(item, 'subOrderId'))
            if norm(ref) not in refs:
                if sub in lookup:
                    notes[po].add('Line linked to another PO')
                continue
            side = field(item, 'partyType').casefold()
            if len(refs) != 1 or sub not in lookup or (sub, side) in seen or flagged(item):
                notes[po].add('Legacy, aggregated or conflicting ledger')
                continue
            seen.add((sub, side))
            expected = lookup[sub][1 if side == 'buyer' else 2]
            if field(item, 'partyName').casefold() != expected.casefold():
                notes[po].add('Existing party name differs')
        for a in actions:
            if a['po'] != po:
                continue
            row = a['after']
            source, buyer, supplier, line = lines[row['subOrderId']]
            side = row['partyType']
            require((norm(source), side) not in seen and number(line['qty']) * number(line['rate'])
                    == number(row['amount']), 'Existing coverage or value mismatch')
            result.append((po, ref, source, buyer, supplier, side, row['amount']))
    return result, notes, len(pos)


def report(folder, rows, notes, count):
    require(count == 225 and len({r[0] for r in rows}) == 16 and
            Counter(r[5] for r in rows) == {'buyer': 58, 'supplier': 67}, 'Unexpected batch scope')
    parties = {side: {r[3 if side == 'buyer' else 4].casefold() for r in rows
                      if r[5] == side and r[3 if side == 'buyer' else 4]} for side in ('buyer', 'supplier')}
    with (folder / 'PRIVATE-review.html').open('x', encoding='utf8') as out:
        out.write('<meta charset=utf-8><title>Private ledger review</title><h1>Private review only</h1>'
                  '<p>Check every party and PO against your records. No changes made.</p>'
                  '<table border=1 cellpadding=6><tr><th>Alias<th>PO<th>Line<th>Buyer<th>Supplier<th>Missing side<th>INR<th>Checks</tr>')
        for r in sorted(rows):
            reason = ', '.join(sorted(notes[r[0]])) or 'Manual verification required'
            out.write('<tr>' + ''.join('<td>' + escape(str(v)) + '</td>' for v in (*r, reason)) + '</tr>')
        out.write('</table>')
    print('CHECKED', count, 'unchanged POs and', len(rows), 'candidate entries. Zero writes.')
    print('Distinct candidate names by side', {k: len(v) for k, v in parties.items()})
    print('Review flags by PO alias', {k: sorted(v) for k, v in notes.items() if v})
    print('Keep the report private. Download with')
    print('cloudshell download ' + str(folder / 'PRIVATE-review.html'))


def pending(home, now):
    candidates = []
    for path in home.glob('tejas-backup-*/PRIVATE-progress.sqlite'):
        if (path.is_symlink() or path.parent.is_symlink() or path.parent.stat().st_mode & 0o077
                or (path.parent / 'PRIVATE-firestore.json.gz').exists()):
            continue
        db = sqlite3.connect(path.as_uri() + '?mode=ro', uri=True)
        try:
            first = db.execute('SELECT key, body FROM pages ORDER BY rowid LIMIT 1').fetchone()
        finally:
            db.close()
        if not first or json.loads(first[0])[0] != ROOT + ':batchGet':
            continue
        stamp = json.loads(first[1])[0]['readTime']
        age = now - datetime.fromisoformat(stamp.replace('Z', '+00:00')).timestamp()
        if 0 <= age < 3300:
            candidates.append(path.parent)
    require(len(candidates) <= 1, 'Multiple checkpoints. Select one manually.')
    return candidates[0] if candidates else None


if __name__ == '__main__':
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('original', type=Path)
    parser.add_argument('digest')
    parser.add_argument('--fresh', type=Path)
    parser.add_argument('--retry', action='store_true')
    args = parser.parse_args()
    try:
        if str(args.original) == 'auto':
            matches = [f.parent for f in Path.home().glob('tejas-backup-*/SHARE-audit.json')
                       if sha256(f.read_bytes()).hexdigest() == args.digest]
            require(len(matches) == 1, 'Cannot uniquely identify the previous snapshot')
            args.original = matches[0]
        original = load_backup(args.original, args.digest)
        print('Original verified. Checking current snapshot.', flush=True)
        folder = args.fresh
        if not folder and args.retry:
            folder = pending(Path.home(), datetime.now().timestamp())
            if folder:
                print('Resuming the saved snapshot.', flush=True)
                subprocess.run([sys.executable, str(Path(__file__).with_name('phase7_backup.py')),
                                '--resume', str(folder)], check=True)
            else:
                print('No recent checkpoint. BACKUP will start a new snapshot.', flush=True)
        if not folder:
            before = set(Path.home().glob('tejas-backup-*'))
            subprocess.run([sys.executable, str(Path(__file__).with_name('phase7_backup.py'))], check=True)
            new = set(Path.home().glob('tejas-backup-*')) - before
            require(len(new) == 1, 'Expected one new backup')
            folder = new.pop()
        report(folder, *verify(original, load_backup(folder)))
    except (KeyboardInterrupt, Exception) as exc:
        sys.exit('HOLD. No database writes. ' + (str(exc) if type(exc) is ValueError else type(exc).__name__))
