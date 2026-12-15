/**
 * Pure isomorphic formatting & supplier-name helpers safe for both Vite browser bundles
 * and Node.js ESM serverless functions (Vercel /var/task) without DOM, JSON, or CSS imports.
 */

export function formatINR(amount: number | string | undefined | null): string {
  if (amount === undefined || amount === null || amount === '') return '';

  let sign = '';
  let input = String(amount).trim();

  if (input.startsWith('+')) {
    sign = '+ ';
    input = input.substring(1).trim();
  } else if (input.startsWith('-')) {
    sign = '- ';
    input = input.substring(1).trim();
  }

  const numericAmount = parseFloat(input.replace(/[₹, ]/g, ''));

  if (isNaN(numericAmount)) return String(amount);

  const formatted = new Intl.NumberFormat('en-IN', {
    minimumFractionDigits: input.includes('.') ? 2 : 0,
    maximumFractionDigits: 2,
  }).format(numericAmount);

  return sign + formatted;
}

export function getRegisteredSuppliers(): Array<{ id: string; name: string; phone?: string; email?: string; code?: string }> {
  try {
    if (typeof localStorage === 'undefined') return [];

    const rawDel = localStorage.getItem('deleted_stakeholder_ids');
    const deletedIds: string[] = rawDel ? JSON.parse(rawDel) : [];
    const deletedSet = new Set(
      deletedIds
        .map(id => String(id).trim().toLowerCase().replace(/^#/, ''))
        .filter(id => id !== 'sup-01' && id !== 'buy-01')
    );

    const raw = localStorage.getItem('stakeholders_v2');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed.suppliers) && parsed.suppliers.length > 0) {
        return parsed.suppliers
          .filter((s: any) => s && s.name && s.status !== 'Inactive' && !deletedSet.has(String(s.id || '').toLowerCase()))
          .map((s: any) => ({
            id: s.id || '',
            name: String(s.name).trim(),
            phone: s.phone || '',
            email: s.email || '',
            code: s.code || s.supplierCode || ''
          }));
      }
    }

    const rawReg = localStorage.getItem('registered_suppliers');
    if (rawReg) {
      const parsed = JSON.parse(rawReg);
      if (Array.isArray(parsed)) {
        return parsed
          .filter((s: any) => s && s.name && s.status !== 'Inactive' && !deletedSet.has(String(s.id || '').toLowerCase()))
          .map((s: any) => ({
            id: s.id || '',
            name: String(s.name).trim(),
            phone: s.phone || '',
            email: s.email || '',
            code: s.code || s.supplierCode || ''
          }));
      }
    }
  } catch (e) {}
  return [];
}

export function getPrimaryRegisteredSupplier(fallback = 'DIRECT MILL'): string {
  const list = getRegisteredSuppliers();
  if (list.length > 0 && list[0].name) {
    return list[0].name;
  }
  return fallback;
}

export function sanitizeSupplierName(rawSupplier?: string, fallback = 'DIRECT MILL'): string {
  const list = getRegisteredSuppliers();
  // If exactly 1 supplier is registered in admin, all operations and products belong to that 1 supplier
  if (list.length === 1 && list[0].name) {
    return list[0].name;
  }

  const clean = (rawSupplier || '').trim();
  if (!clean) {
    return list.length > 0 ? list[0].name : fallback;
  }

  // Check if it matches a registered supplier ID or name
  const match = list.find(s => s.id === clean || s.name.toLowerCase() === clean.toLowerCase());
  if (match) return match.name;

  return clean;
}
