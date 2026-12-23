import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { FieldValue, type Firestore } from 'firebase-admin/firestore';

const derive = promisify(scrypt);
export async function newSecret(password: string) {
  const salt = randomBytes(16).toString('hex');
  const value = await derive(password, salt, 64) as Buffer;
  return { salt, passwordHash: value.toString('hex'), algorithm: 'scrypt' };
}

export async function matchesSecret(password: string, record: FirebaseFirestore.DocumentData) {
  if (record.algorithm !== 'scrypt' || !record.salt || !record.passwordHash) return false;
  const expected = Buffer.from(record.passwordHash, 'hex');
  const actual = await derive(password, record.salt, 64) as Buffer;
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

const sensitive = ['password','assignedPassword','passwordHash','salt','plainPassword'];
export async function savePartnerSecret(db: Firestore, id: string, type: string, password: string, createProfile?: Record<string, unknown>) {
  if (!['buyers','suppliers'].includes(type) || !id || id.includes('/') || !password.trim()) throw new Error('Invalid profile');
  const secret = await newSecret(password.trim());
  const profile = db.collection('stakeholders').doc(id);
  const vault = db.collection('private_partners').doc(id);
  await db.runTransaction(async tx => {
    const current = await tx.get(profile);
    const prior = await tx.get(vault);
    if (createProfile ? current.exists || prior.exists : !current.exists || current.get('type') !== type) {
      throw new Error('Profile conflict');
    }
    if (createProfile) {
      const allowed = ['name','code','username','email','phone','gstin','address','road','status','contact','credit'];
      const data = Object.fromEntries(Object.entries(createProfile).filter(([key]) => allowed.includes(key)));
      tx.create(profile, {...data, id, type});
    }
    if (current.exists) tx.update(profile, {password: FieldValue.delete(), assignedPassword: FieldValue.delete()});
    tx.set(vault, {...secret,type, updatedAt: FieldValue.serverTimestamp()});
  });
}

// Re-read under transaction. Never replace a newer credential from a stale copy.
export async function migratePartner(db: Firestore, id: string) {
  const profile = db.collection('stakeholders').doc(id);
  const vault = db.collection('private_partners').doc(id);
  const registration = db.collection('buyer_registration_requests').doc(id);
  return db.runTransaction(async tx => {
    const [row, stored, pending] = await tx.getAll(profile, vault, registration);
    const type = row.get('type');
    if (!['buyers','suppliers'].includes(type)) return false;
    const password = String(row.get('password') || row.get('assignedPassword') || '').trim();
    if (!password) return false;
    if (stored.exists && !(await matchesSecret(password, stored.data()!))) throw new Error('Credential conflict');
    if (!stored.exists) tx.create(vault, {...await newSecret(password),type,updatedAt:FieldValue.serverTimestamp()});
    for (const record of [row,pending]) {
      if (record.exists) tx.update(record.ref, Object.fromEntries(sensitive.map(key => [key,FieldValue.delete()])));
    }
    return true;
  });
}
