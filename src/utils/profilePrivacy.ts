const fields = new Set(['password', 'assignedPassword', 'passwordHash', 'salt', 'plainPassword']);
export function publicProfile<T extends Record<string, unknown>>(profile: T) {
  return Object.fromEntries(Object.entries(profile).filter(([key]) => !fields.has(key))) as Partial<T>;
}

export function clearLegacyProfileSecrets(storage: Storage) {
  for (const key of ['stakeholders_v2', 'registered_suppliers', 'buyer_registration_requests',
    'firestore_cache_stakeholders', 'firestore_cache_buyer_registration_requests', 'firestore_cache_suppliers']) {
    const raw = storage.getItem(key);
    if (!raw || !/"(?:password|assignedPassword|passwordHash|salt|plainPassword)"\s*:/.test(raw)) continue;
    try {
      const safe = JSON.parse(raw, (field, value) => fields.has(field) ? undefined : value);
      storage.setItem(key, JSON.stringify(safe));
    } catch {
      storage.removeItem(key);
    }
  }
}
