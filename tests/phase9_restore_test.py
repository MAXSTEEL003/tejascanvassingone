"""Synthetic restore drill. Only the loopback Firestore emulator is reachable."""
import gzip
import hashlib
import http.client
import json
from pathlib import Path
import secrets
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import phase7_backup as backup


class RestoreDrill(unittest.TestCase):
    def test_create_only_round_trip(self):
        root = f"projects/demo-drill-{secrets.token_hex(5)}/databases/(default)/documents"

        def request(method, suffix, body=None):
            client = http.client.HTTPConnection("127.0.0.1", 18371, timeout=8)
            try:
                client.request(method, "/v1/" + root + suffix, json.dumps(body) if body else None,
                               {"Content-Type": "application/json", "Authorization": "Bearer owner"})
                response = client.getresponse()
                return response.status, json.loads(response.read())
            finally:
                client.close()

        rows = {
            "placed_orders/p": {"qty": {"integerValue": "20"}},
            "ledgers/l": {"po": {"stringValue": "p"}},
            "arrival_entries/a": {"amount": {"integerValue": "92000"}},
            "arrival_entries/a/history/h": {"paid": {"booleanValue": True}, "blob": {"bytesValue": "YWJj"}},
        }
        docs = [{"name": f"{root}/{key}", "fields": fields} for key, fields in rows.items()]
        with tempfile.TemporaryDirectory() as directory, patch.object(backup, "ROOT", root):
            folder = Path(directory)
            backup.save({"database": root, "readTime": "2026-01-01T00:00:00Z", "documents": docs}, folder)
            raw = (folder / "PRIVATE-firestore.json.gz").read_bytes()
            digest = (folder / "PRIVATE.sha256").read_text().split()[0]
            self.assertEqual(hashlib.sha256(raw).hexdigest(), digest)
            self.assertNotEqual(hashlib.sha256(raw[:-1]).hexdigest(), digest)
            restored = json.loads(gzip.decompress(raw))["documents"]
            self.assertEqual(restored, docs)

        batch = {"writes": [{"update": doc, "currentDocument": {"exists": False}} for doc in restored]}
        self.assertEqual(request("POST", ":commit", batch)[0], 200)
        self.assertEqual(request("POST", ":commit", batch)[0], 409)
        for key, fields in rows.items():
            status, doc = request("GET", "/" + key)
            self.assertEqual(status, 200)
            self.assertEqual(doc["fields"], fields)


if __name__ == "__main__":
    unittest.main()
