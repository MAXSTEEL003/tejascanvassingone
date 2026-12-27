import * as XLSX from 'xlsx';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import type {
  AnalyticsSnapshot,
  AnalyticsTabId,
  BuyerProfileSummary,
} from './types';
import { formatCurrencyINR, formatQtlValue } from './normalizers';

export interface HeaderExportState {
  excelMode: 'arrivals' | 'po_operations';
  excelLabel: string;
  excelDisabled: boolean;
  excelTitle: string;
  pdfLabel: string;
  pdfDisabled: boolean;
  pdfTitle: string;
}

/**
 * Resolves dataset-accurate header export behavior so the Purchase Orders tab exports PO data
 * rather than Arrival data, and unavailable exports are disabled cleanly.
 */
export function resolveHeaderExportState(
  activeTab: AnalyticsTabId,
  arrivalsCount: number,
  poCount: number
): HeaderExportState {
  if (activeTab === 'purchase_orders') {
    return {
      excelMode: 'po_operations',
      excelLabel: 'Export PO Excel',
      excelDisabled: poCount <= 0,
      excelTitle: poCount <= 0 ? 'No portal PO records match current filters' : 'Export Portal Purchase Orders workbook',
      pdfLabel: 'Arrival PDF (Tabs 1–5)',
      pdfDisabled: true,
      pdfTitle: 'Arrival BI PDF is available on tabs 1–5; use Export PO Excel on Purchase Orders tab',
    };
  }
  return {
    excelMode: 'arrivals',
    excelLabel: 'Export Excel',
    excelDisabled: arrivalsCount <= 0,
    excelTitle: arrivalsCount <= 0 ? 'No arrival records match current filters' : 'Export Arrival BI Excel workbook',
    pdfLabel: 'Executive PDF',
    pdfDisabled: arrivalsCount <= 0,
    pdfTitle: arrivalsCount <= 0 ? 'No arrival records match current filters' : 'Download Arrival-based Executive BI PDF',
  };
}

/**
 * Exports filtered Arrival-based BI sheets (Executive, Arrivals, Buyers, Suppliers, Varieties, Payments)
 * strictly keeping Purchase Order Operations separate from actual trade totals.
 */
export function exportArrivalAnalyticsExcel(
  snapshot: AnalyticsSnapshot,
  periodLabel: string
): void {
  const wb = XLSX.utils.book_new();

  const summaryRows = [
    { Metric: 'Reporting Period', Value: periodLabel },
    { Metric: 'Data Source', Value: 'Arrival Entry Records (Independent of Portal POs)' },
    { Metric: 'Actual Trade Value (INR)', Value: Math.round(snapshot.executive.actualTradeValue) },
    { Metric: 'Actual Rice Volume (QTL)', Value: snapshot.executive.actualRiceVolumeQtl },
    { Metric: 'Arrival Transactions', Value: snapshot.executive.transactionCount },
    { Metric: 'Weighted Avg Rate (INR/QTL)', Value: snapshot.executive.weightedAvgRate !== null ? Math.round(snapshot.executive.weightedAvgRate) : 'Data unavailable' },
    { Metric: 'Verified Brokerage Income (INR)', Value: snapshot.executive.hasVerifiedBrokerage ? Math.round(snapshot.executive.brokerageEarned ?? 0) : 'Not configured / No verified brokerage records' },
    { Metric: 'Cleared Settlements (INR)', Value: Number(snapshot.payments.clearedAmount.toFixed(2)) },
    { Metric: 'Outstanding Payments (INR)', Value: Number(snapshot.payments.outstandingAmount.toFixed(2)) },
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(summaryRows), 'Executive Summary');

  const arrivalRows = snapshot.arrivals.map(a => ({
    'Date': a.date || 'Unspecified',
    'Sheet': a.sheetName,
    'Bill No': a.billNo || '—',
    'Buyer': a.buyerName,
    'Supplier / Miller': a.supplierName,
    'Rice Variety': a.variety,
    'Area': a.area,
    'Volume (QTL)': a.qty,
    'Rate (INR/QTL)': a.rate,
    'Actual Trade Value (INR)': Math.round(a.grossAmount),
    'Net Settlement (INR)': a.netAmount,
    'Paid (INR)': a.isCleared ? a.netAmount : (a.partialPaid ?? 0),
    'Outstanding (INR)': a.isCleared ? 0 : Number((a.netAmount - (a.partialPaid ?? 0)).toFixed(2)),
    'Verified Brokerage (INR)': a.hasVerifiedBrokerage ? a.verifiedBrokerageAmount : '',
    'Payment Status': a.paymentStatus,
    'Age / Settled Days': a.daysPendingOrSettled ?? '',
    'Explicit PO Link': a.linkedPoNumber || 'Direct / Non-PO',
  }));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(arrivalRows), 'Arrival Transactions');

  const buyerRows = snapshot.buyers.map((b, i) => ({
    'Rank': i + 1,
    'Buyer Name': b.buyerName,
    'Total Arrival QTL': b.totalQty,
    'Actual Trade Value (INR)': Math.round(b.totalTradeValue),
    'Transactions': b.transactionCount,
    'Weighted Avg Rate (INR)': b.weightedAvgRate !== null ? Math.round(b.weightedAvgRate) : '',
    'Preferred Varieties': b.preferredVarieties.slice(0, 3).map(v => `${v.variety} (${v.qty} QTL)`).join(', '),
    'Top Supplier': b.topSuppliers[0]?.supplierName || '—',
    'Last Transaction': b.lastTransactionDate || '—',
    'Outstanding Payment (INR)': Number(b.outstandingAmount.toFixed(2)),
  }));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(buyerRows), 'Buyer Intelligence');

  const supplierRows = snapshot.suppliers.map((s, i) => ({
    'Rank': i + 1,
    'Supplier / Miller': s.supplierName,
    'Supplied QTL (Arrivals)': s.totalQty,
    'Trade Value (INR)': Math.round(s.totalTradeValue),
    'Arrival Transactions': s.transactionCount,
    'Weighted Avg Rate (INR)': s.weightedAvgRate !== null ? Math.round(s.weightedAvgRate) : '',
    'Buyers Served': s.buyersServedCount,
    'Main Varieties': s.mainVarieties.slice(0, 3).map(v => `${v.variety} (${v.qty} QTL)`).join(', '),
    'Portal PO Count (Separate)': s.poOperations.poCount,
    'Portal Pending QTL (Separate)': s.poOperations.pendingQtl,
  }));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(supplierRows), 'Supplier Intelligence');

  const varietyRows = snapshot.varieties.map(v => ({
    'Rice Variety': v.variety,
    'Volume Traded (QTL)': v.qty,
    'Market Share %': Number(v.pctOfVolume.toFixed(1)),
    'Trade Value (INR)': Math.round(v.tradeValue),
    'Weighted Avg Rate (INR/QTL)': v.weightedAvgRate !== null ? Math.round(v.weightedAvgRate) : '',
    'Min Rate (INR)': v.minRate ?? '',
    'Max Rate (INR)': v.maxRate ?? '',
    'Active Buyers': v.buyerCount,
    'Active Suppliers': v.supplierCount,
  }));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(varietyRows), 'Variety & Pricing');

  const slug = periodLabel.replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_|_$/g, '');
  XLSX.writeFile(wb, `TejasCanvassing_Arrival_BI_${slug || 'Report'}.xlsx`);
}

/**
 * Exports a single buyer's filtered transaction ledger & profile.
 */
export function exportSingleBuyerExcel(buyer: BuyerProfileSummary, periodLabel: string): void {
  const wb = XLSX.utils.book_new();
  const rows = buyer.transactions.map(t => ({
    'Date': t.date || 'Unspecified',
    'Bill No': t.billNo || '—',
    'Supplier / Miller': t.supplierName,
    'Variety': t.variety,
    'Area': t.area,
    'QTL': t.qty,
    'Rate (INR)': t.rate,
    'Trade Value (INR)': Math.round(t.grossAmount),
    'Net Amount (INR)': t.netAmount,
    'Paid (INR)': t.isCleared ? t.netAmount : (t.partialPaid ?? 0),
    'Outstanding (INR)': t.isCleared ? 0 : Number((t.netAmount - (t.partialPaid ?? 0)).toFixed(2)),
    'Status': t.paymentStatus,
    'Days': t.daysPendingOrSettled ?? '',
    'PO Ref': t.linkedPoNumber || 'Non-PO Arrival',
  }));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Buyer Ledger');
  const safeName = buyer.buyerName.replace(/[^a-zA-Z0-9]+/g, '_').slice(0, 32);
  const safePeriod = periodLabel.replace(/[^a-zA-Z0-9]+/g, '_');
  XLSX.writeFile(wb, `Buyer_BI_${safeName}_${safePeriod}.xlsx`);
}

/**
 * Exports Purchase Order Operations separately (Portal Records Only).
 */
export function exportPoOperationsExcel(snapshot: AnalyticsSnapshot, periodLabel: string): void {
  const wb = XLSX.utils.book_new();
  const rows = snapshot.purchaseOrders.map(po => ({
    'PO Number': po.poNumber,
    'Sub-Order ID': po.subOrderId || '',
    'Date': po.date,
    'Buyer': po.buyer,
    'Supplier': po.supplier,
    'Variety': po.variety,
    'PO QTL': po.poQtl,
    'Arrived QTL (Linked)': po.arrivalQtl,
    'Pending Loading QTL': po.pendingQtl,
    'Rate (INR)': po.rate || '',
    'PO Value (INR)': po.poValue > 0 ? Math.round(po.poValue) : '',
    'Status': po.status,
    'Age (Days)': po.ageingDays ?? '',
    'Bill No': po.billNo || '',
  }));
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'PO Operations (Portal)');
  const slug = periodLabel.replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_|_$/g, '');
  XLSX.writeFile(wb, `TejasCanvassing_PO_Operations_${slug || 'Report'}.xlsx`);
}

/**
 * Generates an accurate read-only Executive Intelligence PDF from filtered Arrival BI metrics.
 * Does NOT alter Ledger PDF or Pending Loadings PDF generators.
 */
export function exportExecutiveAnalyticsPdf(
  snapshot: AnalyticsSnapshot,
  periodLabel: string
): void {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const navy: [number, number, number] = [27, 43, 72];
  const maroon: [number, number, number] = [168, 32, 62];
  const slate: [number, number, number] = [71, 85, 105];

  doc.setFillColor(...navy);
  doc.rect(0, 0, 210, 28, 'F');
  doc.setFillColor(...maroon);
  doc.rect(0, 28, 210, 1.5, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15);
  doc.text('TEJAS CANVASSING — EXECUTIVE BI STATEMENT', 14, 13);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.text(`Reporting Period: ${periodLabel}   |   Source: Verified Arrival Entry Transactions`, 14, 21);

  doc.setTextColor(...navy);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.text('1. ARRIVAL-BASED BUSINESS PERFORMANCE', 14, 38);

  autoTable(doc, {
    startY: 42,
    head: [['Metric', 'Verified Value', 'Metric', 'Verified Value']],
    body: [
      [
        'Actual Trade Value',
        formatCurrencyINR(snapshot.executive.actualTradeValue),
        'Actual Rice Volume',
        `${formatQtlValue(snapshot.executive.actualRiceVolumeQtl)} QTL`,
      ],
      [
        'Brokerage Income',
        snapshot.executive.hasVerifiedBrokerage
          ? formatCurrencyINR(snapshot.executive.brokerageEarned)
          : 'Not configured',
        'Outstanding Payments',
        formatCurrencyINR(snapshot.executive.outstandingPayments),
      ],
      [
        'Weighted Avg Rate',
        snapshot.executive.weightedAvgRate !== null
          ? `${formatCurrencyINR(Math.round(snapshot.executive.weightedAvgRate))} / QTL`
          : 'Data unavailable',
        'Active Buyers / Suppliers',
        `${snapshot.executive.activeBuyers} Buyers / ${snapshot.executive.activeSuppliers} Suppliers`,
      ],
    ],
    theme: 'grid',
    headStyles: { fillColor: navy, textColor: [255, 255, 255], fontSize: 8 },
    styles: { fontSize: 8, textColor: slate },
    margin: { left: 14, right: 14 },
  });

  const afterKpisY = ((doc as any).lastAutoTable?.finalY || 72) + 8;
  doc.setTextColor(...navy);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.text('2. RICE VARIETY PERFORMANCE (WEIGHTED BY QTL)', 14, afterKpisY);

  autoTable(doc, {
    startY: afterKpisY + 3,
    head: [['Variety', 'Volume (QTL)', 'Share %', 'Weighted Rate', 'Trade Value']],
    body: snapshot.varieties.slice(0, 12).map(v => [
      v.variety,
      formatQtlValue(v.qty),
      `${v.pctOfVolume.toFixed(1)}%`,
      v.weightedAvgRate !== null ? formatCurrencyINR(Math.round(v.weightedAvgRate)) : '—',
      formatCurrencyINR(Math.round(v.tradeValue)),
    ]),
    theme: 'striped',
    headStyles: { fillColor: navy, textColor: [255, 255, 255], fontSize: 8 },
    styles: { fontSize: 8 },
    margin: { left: 14, right: 14 },
  });

  const afterVarY = ((doc as any).lastAutoTable?.finalY || 120) + 8;
  doc.setTextColor(...navy);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.text('3. PORTAL PURCHASE ORDER OPERATIONS SUMMARY (SEPARATE DATASET)', 14, afterVarY);

  autoTable(doc, {
    startY: afterVarY + 3,
    body: [[
      `Placed POs: ${snapshot.poOperations.totalPlacedPos}`,
      `Total PO QTL: ${formatQtlValue(snapshot.poOperations.totalPoQtl)}`,
      `Pending Loading QTL: ${formatQtlValue(snapshot.poOperations.pendingLoadingQtl)}`,
      `Completed Orders: ${snapshot.poOperations.completedCount}`,
    ]],
    theme: 'grid',
    styles: { fontSize: 8, fontStyle: 'bold', textColor: navy },
    margin: { left: 14, right: 14 },
  });

  const slug = periodLabel.replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_|_$/g, '');
  doc.save(`TejasCanvassing_Executive_BI_${slug || 'Report'}.pdf`);
}
