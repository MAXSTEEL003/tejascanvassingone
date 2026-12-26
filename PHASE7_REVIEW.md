# Offline financial review

Run from the repository root with Python 3.10 or later. Use a private directory
outside the checkout for both input and output. The only input is the
pseudonymous SHARE-audit.json from scripts/phase7_backup.py. Keep the private
backup and checkpoint out of this tool and out of Git.

Use only for a snapshot where the owner has confirmed all current POs are genuine,
no business arrivals or payments have occurred, and all existing Patti clearances
are tests. Do not carry those assumptions forward after trading begins.

Compare the snapshot hash with the one reviewed. Substitute the confirmed digest
below. A digest identifies the exact file and does not establish its provenance.

```sh
python3 -B scripts/phase7_review.py "$HOME/SHARE-audit.json" "$HOME/phase7A" --confirmed-sha256 REVIEWED_DIGEST
```

The output directory must be new. Open review.html offline. journal.json contains
before and after values for the simulation. No connection, credentials, write mode
or import endpoint is provided. The journal is sensitive. Neither the aliases nor
the preview keys are database document IDs.

The planner compares quantity times rate for each source line separately with
each ledger side. Explicit references take priority. Legacy lines must match a
complete remaining group by quantity and amount within that PO and side.
Conflicting amounts, ambiguous links or a changed snapshot abort the preview.
Unmatched PO references stay on hold. Equal totals alone cannot verify the
correct party. Review the original party, document ID, date, conversion history,
deleted-order history and live revisions privately before approving any repair.

Replay and inverse replay are tested on an in-memory copy only. They cannot undo
live Firestore writes. A later production repair needs a verified independent
backup, exact live IDs, current version checks, explicit approval, transactional
before-images and a tested recovery path. Never upload this journal to Firestore.

Grouped placement checks existing originalOrders IDs against the server before
the normal atomic conversion. This incurs one collection read per attempt because
older POs lack a queryable source-ID index. It protects this app path only.
Concurrent placements through this path also contend on the same request document.

## Private preflight in Cloud Shell

Run `python3 scripts/ledger_preflight.py auto REVIEWED_DIGEST` where the previous
Cloud Shell backup still exists. Use the SHA-256 of the exact reviewed audit JSON.
The previous compressed file is checked against its saved checksum and its
sanitized projection is compared with the reviewed audit. Keep an independent
copy of both snapshots. Checksums alone do not establish authenticity.

Type BACKUP for a fresh read-only export. Normal quota and time limits apply.
After a successful resumed export, use `--fresh PATH_TO_NEW_BACKUP_FOLDER`
to compare without reading Firestore again. This flag checks snapshot order,
not age. Never treat these files as proof of current live versions at write time.

This check compares all exported financial documents including update times,
regenerates the line proposals and flags likely tests, missing parties and
ambiguous ledger links. It is specific to the first reviewed batch. Names
are not unique identifiers. Check the private HTML locally against original
invoices or business records. Never share that report or the private backups.
No check deploys, creates ledger entries or edits orders.
