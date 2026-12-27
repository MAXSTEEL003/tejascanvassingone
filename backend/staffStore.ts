import { randomUUID } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';

export type StaffRecord = {
  id: string; name: string; username: string; email: string; role: string;
  phone?: string; status?: string; disabled?: boolean; passwordHash: string;
  salt: string; updatedAt: string; sessionVersion?: string; deleted?: boolean;
};

export function staffBlocked(user: StaffRecord) {
  return user.deleted || user.disabled || ['disabled','suspended','revoked','inactive','blocked'].includes(String(user.status).trim().toLowerCase());
}

function keys(user: StaffRecord) {
  const phone = (user.phone || '').replace(/\D/g,'');
  return [...new Set([user.username, user.id, user.email, phone, phone.slice(-10)]
    .map(value => value?.trim().toLowerCase()).filter(Boolean))];
}

function serialize(user: StaffRecord) {
  const {id, username, email, name, role, phone, status, passwordHash, salt, updatedAt} = user;
  if (!id || id.includes('/') || !username || !passwordHash || !salt) throw new Error('Invalid staff record');
  return { id, username, email: email || '', name: name || '', role: role || '', phone: phone || '',
    status: status || '', disabled: !!user.disabled, passwordHash, salt, updatedAt: updatedAt || new Date().toISOString(),
    sessionVersion: String(randomUUID()), loginKeys: keys(user) };
}

export async function findStaff(db: Firestore, input: string) {
  const value = input.trim().toLowerCase();
  const digits = value.replace(/\D/g,'');
  const key = /^[+0-9 ()-]+$/.test(value) && digits.length >= 10 ? digits.slice(-10) : value;
  const matches = await db.collection('private_staff').where('loginKeys','array-contains',key).get();
  const rows = matches.docs.map(d => d.data() as StaffRecord);
  return rows.find(row => row.username.toLowerCase() === value) || (rows.length === 1 ? rows[0] : undefined);
}

export async function activeStaff(db: Firestore, id: string, version?: string) {
  if (!id || id.includes('/') || !version) return false;
  const row = (await db.collection('private_staff').doc(id).get()).data() as StaffRecord | undefined;
  return !!row && !staffBlocked(row) && row.sessionVersion === version;
}

// Write only after rereading the account inside the transaction. A tombstone
// prevents a removed account's old Firebase token from regaining staff access.
export async function changeStaff(db: Firestore, action: string, username: string, input: any, password?: {hash:string; salt:string}) {
  const collection = db.collection('private_staff');
  return db.runTransaction(async tx => {
    const matches = await tx.get(collection.where('loginKeys','array-contains',username));
    const id = input.id || matches.docs.find(doc => doc.data().username.toLowerCase() === username)?.id || randomUUID();
    if (typeof id !== 'string' || id.includes('/') || id.length > 128) return null;
    const ref = collection.doc(id);
    const existing = (await tx.get(ref)).data() as StaffRecord | undefined;
    if (action === 'delete') {
      if (!existing || existing.deleted) return null;
      tx.set(ref,{id, deleted:true, disabled:true, sessionVersion:randomUUID()});
      return {id};
    }
    if (matches.docs.some(doc => doc.id !== id) || (action === 'create' && existing) ||
        (action === 'update' && (!existing || existing.deleted)) || (!password && !existing)) return null;
    const row = serialize({
      id, username, name: input.name || existing?.name || 'Operations Staff',
      email: input.email || existing?.email || username + '@tejasc.in',
      role: input.role || existing?.role || 'Operations Staff', phone: input.phone ?? existing?.phone,
      status: input.status || existing?.status, disabled: typeof input.disabled === 'boolean' ? input.disabled : existing?.disabled,
      updatedAt: new Date().toISOString(), passwordHash: password?.hash || existing!.passwordHash, salt: password?.salt || existing!.salt,
    });
    if (existing && !password && existing.role === row.role && !staffBlocked(row) && !staffBlocked(existing)) {
      row.sessionVersion = existing.sessionVersion || row.sessionVersion;
    }
    tx.set(ref, row);
    return {id, username, name: row.name, email: row.email, role: row.role, updatedAt: row.updatedAt};
  });
}

export async function importStaff(db: Firestore, records: StaffRecord[]) {
  const rows = records.map(serialize);
  if (!rows.length || new Set(rows.map(r=>r.id)).size !== rows.length ||
      new Set(rows.map(r=>r.username.toLowerCase())).size !== rows.length) throw new Error('Invalid or duplicate staff accounts');
  await db.runTransaction(async tx => {
    const collection = db.collection('private_staff');
    if (!(await tx.get(collection.limit(1))).empty) throw new Error('Destination already contains accounts');
    for (const row of rows) tx.create(collection.doc(row.id),row);
  });
}
