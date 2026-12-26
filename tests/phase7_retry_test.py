import io
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import patch
from urllib.error import HTTPError

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from phase7_backup import ROOT, reader, checkpointed
from ledger_preflight import pending


class Retry(unittest.TestCase):
    @patch('phase7_backup.access_token', side_effect=['old', 'new'])
    @patch('phase7_backup.build_opener')
    def test_refresh(self, opener, token):
        calls = []

        def send(req, timeout):
            calls.append((req.get_header('Authorization'), req.full_url, req.data))
            if len(calls) == 1:
                raise HTTPError('', 401, '', {}, None)
            return io.BytesIO(b'{}')

        opener.return_value.open.side_effect = send
        read = reader()
        read(ROOT + ':listCollectionIds', {'readTime': 'same'}, True)
        read(ROOT + '/ledgers', {})
        self.assertEqual([c[0] for c in calls], ['Bearer old', 'Bearer new', 'Bearer new'])
        self.assertEqual(calls[0][1:], calls[1][1:])

    @patch('phase7_backup.access_token', return_value='mock')
    @patch('phase7_backup.build_opener')
    def test_persistent_denial(self, opener, token):
        opener.return_value.open.side_effect = HTTPError('', 401, '', {}, None)
        with self.assertRaises(HTTPError):
            reader()(ROOT + '/ledgers', {})
        self.assertEqual(token.call_count, 2)

    def test_resume_window(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            folder = home / 'tejas-backup-test'
            folder.mkdir(mode=0o700)
            db = sqlite3.connect(folder / 'PRIVATE-progress.sqlite')
            get = checkpointed(lambda *args: [{'readTime': '1970-01-01T00:00:00Z'}], db)
            get(ROOT + ':batchGet', {}, True)
            db.close()
            self.assertEqual(pending(home, 60), folder)
            self.assertIsNone(pending(home, 3601))
            (folder / 'PRIVATE-firestore.json.gz').touch()
            self.assertIsNone(pending(home, 60))
