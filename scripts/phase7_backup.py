"""Read-only Firestore snapshot for Cloud Shell. Only SHARE-audit.json may be shared."""
import collections
import gzip
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sqlite3
import sys
import tempfile
import time
from urllib.error import HTTPError, URLError
from http.client import IncompleteRead
from urllib.parse import quote, urlencode
from urllib.request import Request, HTTPRedirectHandler, build_opener

PROJECT = "tejascanavssingstore"
ROOT = f"projects/{PROJECT}/databases/(default)/documents"
FINANCE = set("orders placed_orders procurement_requests ledgers arrival_entries arrival_sheets "
              "patti_cleared_registry patti_history patti_exports financial_archive lifting_entries".split())
AMOUNTS = set("amount netAmt chqAm qty rate lh cc shortage tds diffIn paidAmount amountPaid outstanding".split())
LINKS = set("id mainPoNo purchaseOrderNo subOrderId billNo actualSupplierBillNo sheetId "
            "arrivalId sourceId orderId buyerId supplierId".split())
STATES = set("cleared paid clear settled received partial pending approved arrived placed "
             "converted reversed buyer supplier unpaid".split()) | {"not cleared", "awaiting settlement"}


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def access_token():
    token = subprocess.check_output(["gcloud", "auth", "print-access-token"],
                                    stderr=subprocess.DEVNULL, text=True).strip()
    if not token:
        raise ValueError()
    return token


def reader():
    token = access_token()
    client = build_opener(NoRedirect)
    start = time.monotonic()
    calls = 0

    def read(path, params, post=False):
        nonlocal calls, token
        calls += 1
        if calls > 12000 or time.monotonic() - start > 3000:
            raise TimeoutError()
        if post and not path.endswith((':listCollectionIds', ':batchGet')):
            raise ValueError()
        url = 'https://firestore.googleapis.com/v1/' + quote(path, safe='/():')
        if not post:
            url += '?' + urlencode(params)
        req = Request(url, json.dumps(params).encode() if post else None,
                      {'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json'})
        refreshed = False
        for attempt in range(3):
            try:
                with client.open(req, timeout=25) as response:
                    return json.load(response)
            except HTTPError as exc:
                if exc.code == 401 and not refreshed and attempt < 2:
                    print('Refreshing Cloud Shell authorization...', flush=True)
                    token = access_token()
                    req.add_header('Authorization', 'Bearer ' + token)
                    refreshed = True
                    continue
                if exc.code not in (500, 502, 503, 504) or attempt == 2:
                    raise
            except (TimeoutError, ConnectionError, URLError, IncompleteRead):
                if attempt == 2:
                    raise
            print('Temporary connection problem. Retrying...', flush=True)
            time.sleep(2 ** attempt)
    return read


def checkpointed(read, db):
    # Cache only responses, never request headers. The timestamp is part of
    # every page key. Never silently mix different Firestore snapshots.
    db.execute("CREATE TABLE IF NOT EXISTS pages (key TEXT PRIMARY KEY, body TEXT)")
    count = 0
    last = 0

    def fetch(path, params, post):
        nonlocal count, last
        key = json.dumps([path, params, post], sort_keys=True)
        hit = db.execute("SELECT body FROM pages WHERE key=?", (key,)).fetchone()
        if hit:
            page = json.loads(hit[0])
        else:
            now = time.monotonic()
            if now - last >= 5 or not count:
                print(f'Checking Firestore, {count} documents saved so far...', flush=True)
                last = now
            page = read(path, params, post)
            with db:
                db.execute("INSERT INTO pages VALUES (?, ?)", (key, json.dumps(page)))
        if not post:
            count += sum('updateTime' in x or 'createTime' in x for x in page.get('documents', []))
            print(f'Page saved. {count} documents so far.', flush=True)
        return page
    return fetch


def snapshot(read):
    # Anchor every page to one server timestamp, even when the anchor document is absent.
    stamp = read(ROOT + ':batchGet', {'documents': [ROOT + '/app_metadata/deleted_arrival_sheets'],
                                     'mask': {'fieldPaths': ['updatedAt']}}, True)[0]['readTime']
    if not stamp:
        raise ValueError()
    docs = {}

    def pages(path, key, post):
        params = {'readTime': stamp, 'pageSize': 100}
        if not post:
            params['showMissing'] = 'true'
        while True:
            page = read(path, params.copy(), post)
            yield from page.get(key, [])
            if not page.get('nextPageToken'):
                break
            params['pageToken'] = page['nextPageToken']

    def visit(parent):
        for cid in pages(parent + ':listCollectionIds', 'collectionIds', True):
            prefix = parent + '/' + cid
            for doc in pages(prefix, 'documents', False):
                name = doc['name']
                if name.rsplit('/', 1)[0] != prefix or name in docs:
                    raise ValueError()
                # Missing parent placeholders still have to be traversed.
                if 'createTime' in doc or 'updateTime' in doc:
                    docs[name] = doc
                    if len(docs) > 5000:
                        raise OverflowError()
                    if len(docs) % 100 == 0:
                        print(len(docs), 'documents read', flush=True)
                elif 'fields' in doc:
                    raise ValueError()
                visit(name)
    visit(ROOT)
    if not docs:
        raise ValueError()
    return {'database': ROOT, 'readTime': stamp, 'documents': list(docs.values())}


def audit(data):
    aliases = {}
    counts = collections.Counter()
    rows = []

    def alias(value):
        return aliases.setdefault(value.strip().lstrip('#'), len(aliases) + 1)

    def extract(fields):
        result = {}
        for key, raw in fields.items():
            val = str(next(iter(raw.values()), '')).strip()
            if key in LINKS and val:
                result[key] = alias(val)
            elif key in AMOUNTS and re.fullmatch(r'-?[0-9]{1,13}(?:\.[0-9]{1,8})?', val):
                result[key] = val
            elif key in ('noOfDayRec', 'noOfDays', 'paymentStatus', 'status', 'partyType'):
                result[key] = val.lower() if val.lower() in STATES else 'other'
            elif key in ('reversed', 'isPaid', 'isCleared') and 'booleanValue' in raw:
                result[key] = raw['booleanValue']
            elif key in ('originalOrders', 'paymentHistory', 'data', 'rows', 'items'):
                result[key] = [extract(v['mapValue'].get('fields', {}))
                               for v in raw.get('arrayValue', {}).get('values', []) if 'mapValue' in v]
        return result

    for doc in data['documents']:
        parts = doc['name'][len(ROOT)+1:].split('/')
        if parts[-2] in FINANCE:
            counts[parts[-2]] += 1
            rows.append({'collection': parts[-2], 'path': [alias(p) for p in parts],
                         'fields': extract(doc.get('fields', {}))})
    return {'readTime': data['readTime'], 'totalDocuments': len(data['documents']),
            'financialCounts': counts, 'rows': rows}


def save(data, folder):
    private = folder / 'PRIVATE-firestore.json.gz'
    raw = json.dumps(data, separators=(',', ':'), allow_nan=False).encode()
    with gzip.open(private, 'xb') as out:
        out.write(raw)
    with gzip.open(private, 'rb') as src:
        if src.read() != raw:
            raise ValueError()
    digest = hashlib.sha256(private.read_bytes()).hexdigest()
    with (folder / 'PRIVATE.sha256').open('x') as out:
        print(digest, ' ', private.name, sep='', file=out)
    with (folder / 'SHARE-audit.json').open('x') as out:
        json.dump(audit(data), out, indent=2)
    print('Verified', len(data['documents']), 'documents. Private backup SHA256', digest)


if __name__ == '__main__':
    os.umask(0o077)
    print('Read-only export of', PROJECT, '(default). Uses read quota including subcollection discovery.')
    print('Stops above 5000 documents or 12000 API calls. These are not billing limits.')
    if input('Type BACKUP to start or press Enter to cancel: ') != 'BACKUP':
        sys.exit(0)
    if len(sys.argv) == 3 and sys.argv[1] == '--resume':
        folder = Path(sys.argv[2]).resolve()
        if (folder.parent != Path.home() or not re.fullmatch(r'tejas-backup-[a-z0-9_]+', folder.name)
                or not (folder / 'PRIVATE-progress.sqlite').is_file()
                or (folder / 'PRIVATE-progress.sqlite').is_symlink()
                or folder.stat().st_mode & 0o077 or time.time() - folder.stat().st_mtime > 3600):
            sys.exit('Invalid or expired checkpoint. Start a new backup.')
    elif len(sys.argv) == 1:
        folder = Path(tempfile.mkdtemp(prefix='tejas-backup-', dir=Path.home()))
    else:
        sys.exit('Usage: python3 phase7_backup.py [--resume FOLDER]')
    print('Private folder', folder)
    try:
        print('Authorizing read-only requests...', flush=True)
        db = sqlite3.connect(folder / 'PRIVATE-progress.sqlite')
        try:
            data = snapshot(checkpointed(reader(), db))
        finally:
            db.close()
        save(data, folder)
    except (KeyboardInterrupt, TimeoutError, ConnectionError, URLError, IncompleteRead) as exc:
        if isinstance(exc, HTTPError):
            sys.exit(f'Incomplete. Google returned HTTP {exc.code}. Do not share partial files.')
        print('Incomplete. Keep all files private. Within one hour of starting, retry with:')
        sys.exit(f'python3 {Path(__file__).name} --resume ~/{folder.name}')
    except Exception as exc:
        sys.exit('Incomplete. ' + type(exc).__name__ + '. Do not share partial files.')
    print('COMPLETE. Download the private files for safekeeping. Only SHARE-audit.json is for review.')
