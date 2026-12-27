/**
 * Staging rehearsal. No production target, no credential output, no automatic
 * migration on application startup. Supply only synthetic staff data here.
 */
import { readFileSync } from 'node:fs';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { importStaff } from '../backend/staffStore';
import { migratePartner } from '../backend/partnerCredentials';

const projectId = process.env.FIREBASE_PROJECT_ID || '';
if (!/^demo-[a-z0-9-]+$/.test(projectId) || !/^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST || '')) {
  throw new Error('Only a local Firebase emulator and demo project are supported.');
}
const apply = process.argv.includes('--apply');
const app = initializeApp({projectId});
try {
  const db = getFirestore(app);
  const file = process.env.SYNTHETIC_STAFF_FILE;
  const records = file ? JSON.parse(readFileSync(file,'utf8')) : [];
  const candidates = (await db.collection('stakeholders').get()).docs.filter(doc =>
    ['buyers','suppliers'].includes(doc.get('type')) && (doc.get('password') || doc.get('assignedPassword')));
  console.log({apply,staff:records.length,partners:candidates.length});
  if (apply) {
    if (records.length) await importStaff(db,records);
    for (const doc of candidates) await migratePartner(db,doc.id);
  }
} finally {
  await deleteApp(app);
}
