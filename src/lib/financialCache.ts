// Preserve owner-specific local history across sign-out. Only the active account
// uses the legacy cache names required by the sheet and Patti views.
const keys = ['arrival_sheets', 'patti_export_history_v1', 'patti_cleared_registry_v1'];
const backup = (owner: string, key: string) => 'tejas_private:' + owner + ':' + key;

export function parkFinancialCache(owner: string) {
  for (const key of keys) {
    const value = localStorage.getItem(key);
    if (value === null) continue;
    const name = backup(owner || 'unassigned', key);
    try {
      localStorage.setItem(name, value);
      localStorage.removeItem(key);
    } catch {
      // A second full copy may not fit. Keep the original available in memory while moving it.
      localStorage.removeItem(key);
      try {
        localStorage.setItem(name, value);
      } catch {
        localStorage.setItem(key, value);
        throw new Error('Insufficient storage to isolate financial history.');
      }
    }
  }
}

export function restoreFinancialCache(owner: string) {
  for (const key of keys) {
    const name = backup(owner, key);
    const value = localStorage.getItem(name);
    if (value === null || localStorage.getItem(key) !== null) continue;
    localStorage.setItem(key, value);
    localStorage.removeItem(name);
  }
}
