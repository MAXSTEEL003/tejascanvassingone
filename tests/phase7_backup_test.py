import gzip
import json
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from phase7_backup import ROOT, snapshot, save


class BackupTest(unittest.TestCase):
    def test_snapshot(self):
        parent = ROOT + '/arrival_sheets/private-name'
        child = parent + '/arrival_entries/private-id'
        fields = {'chqAm': {'integerValue': '200'}, 'sheetId': {'stringValue': 'private-name'},
                  'secret': {'stringValue': 'private-secret'}, 'blob': {'bytesValue': 'YWJj'}}
        doc = {'name': child, 'updateTime': 't', 'fields': fields}
        def read(path, params, post):
            if path == ROOT + ':batchGet':
                self.assertTrue(post)
                return [{'readTime': 't'}]
            self.assertEqual(params['readTime'], 't')
            if post:
                self.assertTrue(path.endswith(':listCollectionIds'))
                if path == ROOT + ':listCollectionIds':
                    return {'collectionIds': ['arrival_sheets']}
                return {'collectionIds': ['arrival_entries']} if path == parent + ':listCollectionIds' else {}
            self.assertEqual(params['showMissing'], 'true')
            if path == ROOT + '/arrival_sheets':
                if 'pageToken' not in params:
                    return {'documents': [{'name': parent}], 'nextPageToken': '2'}
                return {'documents': [{'name': path + '/empty', 'createTime': 't'}]}
            self.assertEqual(path, parent + '/arrival_entries')
            return {'documents': [doc]}

        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            save(snapshot(read), folder)
            private = folder / 'PRIVATE-firestore.json.gz'
            docs = json.loads(gzip.decompress(private.read_bytes()))['documents']
            self.assertEqual(len(docs), 2)
            self.assertEqual(docs[0], doc)
            share = (folder / 'SHARE-audit.json').read_text()
            self.assertNotIn('private-', share)
            self.assertNotIn('YWJj', share)
            row = json.loads(share)['rows'][0]
            self.assertEqual(row['fields'], {'chqAm': '200', 'sheetId': row['path'][1]})
            with self.assertRaises(FileExistsError):
                save(snapshot(read), folder)


if __name__ == '__main__':
    unittest.main()
