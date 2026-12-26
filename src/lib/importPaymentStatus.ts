// Payment terms and cheque metadata do not confirm settlement.
export function derivePaymentStatus(row: Record<string, any>): {
  effectiveStatus: 'Cleared' | 'Not Cleared' | string;
  originalPayment: string;
} {
  let rawNoOfDays = row.noOfDays !== undefined && row.noOfDays !== null ? String(row.noOfDays).trim() : '';
  let rawNoOfDayRec =
    row.noOfDayRec !== undefined && row.noOfDayRec !== null ? String(row.noOfDayRec).trim() : '';

  const isDaysStatusWord = /^(cleared|clear|paid|pending|not cleared|not-cleared|unpaid)$/i.test(rawNoOfDays);
  const isRecDayCount =
    /^\d+\s*days?$/i.test(rawNoOfDayRec) ||
    (!isNaN(Number(rawNoOfDayRec)) && Number(rawNoOfDayRec) > 0 && Number(rawNoOfDayRec) < 1000);

  // If columns are reversed (e.g. noOfDays has 'Cleared' and noOfDayRec has '17 days'), swap them
  if (isDaysStatusWord && isRecDayCount) {
    const temp = rawNoOfDays;
    rawNoOfDays = rawNoOfDayRec;
    rawNoOfDayRec = temp;
    row.noOfDays = rawNoOfDays;
    row.noOfDayRec = rawNoOfDayRec;
  } else if (isDaysStatusWord && !rawNoOfDayRec) {
    rawNoOfDayRec = rawNoOfDays;
    rawNoOfDays = '';
    row.noOfDays = '';
    row.noOfDayRec = rawNoOfDayRec;
  } else if (isRecDayCount && !rawNoOfDays) {
    rawNoOfDays = rawNoOfDayRec;
    row.noOfDays = rawNoOfDays;
  }

  // 1. Extract raw payment terms / history (must NOT be a status word)
  const rawPayment =
    row.payment !== undefined && row.payment !== null
      ? String(row.payment).trim()
      : !isDaysStatusWord && rawNoOfDays
        ? rawNoOfDays
        : '';

  // 2. Extract raw status from any available alias
  const rawStatus =
    rawNoOfDayRec !== ''
      ? rawNoOfDayRec
      : row.paymentStatus !== undefined &&
          row.paymentStatus !== null &&
          String(row.paymentStatus).trim() !== ''
        ? String(row.paymentStatus).trim()
        : row.status !== undefined && row.status !== null
          ? String(row.status).trim()
          : '';

  const statusLower = rawStatus.toLowerCase();
  const isExplicitCleared = ['cleared', 'clear', 'paid', 'settled', 'received'].includes(statusLower);
  const isExplicitPending = ['pending', 'not cleared', 'not-cleared', 'unpaid', 'due'].includes(statusLower);

  // If status contains a days pattern like "19 days" or "25 days", treat it as payment value, NOT status
  let finalPayment = rawPayment;
  if (/^\d+\s*days?$/i.test(statusLower) || /^\d+$/.test(statusLower)) {
    if (!finalPayment) finalPayment = rawStatus;
  }

  if (isExplicitCleared) return { effectiveStatus: 'Cleared', originalPayment: finalPayment };
  if (!rawStatus || /^\d+(?:\s*days?)?$/i.test(statusLower))
    return { effectiveStatus: 'Not Cleared', originalPayment: finalPayment };
  if (isExplicitPending) {
    return { effectiveStatus: 'Not Cleared', originalPayment: finalPayment };
  }

  // Preserve other explicit statuses such as Partial.
  if (rawStatus && !isExplicitPending && !/^\d+\s*days?$/i.test(statusLower)) {
    return { effectiveStatus: rawStatus, originalPayment: finalPayment };
  }

  return { effectiveStatus: 'Not Cleared', originalPayment: finalPayment };
}
