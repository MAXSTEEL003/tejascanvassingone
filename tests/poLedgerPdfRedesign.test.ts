import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { buildPoLedgerPdfDocument, buildPendingLoadingsPdfDocument } from '../src/utils/poLedgerPdfGenerator';
import { buildPoPdfDocument } from '../src/utils/poPdfGenerator';
import type { OperationalPO } from '../src/utils/orderOperations';

const ARTIFACT_DIR = path.join(os.tmpdir(), 'tejas-canvassing-po-ledger-pdf-tests');
const SAMPLE_SINGLE_PDF = path.join(ARTIFACT_DIR, 'PO_Ledger_Sample_SinglePage.pdf');
const SAMPLE_MULTI_PDF = path.join(ARTIFACT_DIR, 'PO_Ledger_Sample_MultiPage.pdf');
const SAMPLE_PENDING_SINGLE_PDF = path.join(ARTIFACT_DIR, 'Pending_Loadings_Sample_SinglePage.pdf');
const SAMPLE_PENDING_MULTI_PDF = path.join(ARTIFACT_DIR, 'Pending_Loadings_Sample_MultiPage.pdf');

function makeEntry(
  idx: number,
  overrides: Partial<OperationalPO> = {}
): OperationalPO {
  const poQtl = overrides.poQtl ?? 36;
  const arrivalQtl = overrides.arrivalQtl ?? 0;
  const rate = overrides.rate ?? 9500;
  return {
    id: `ORD-${idx}`,
    poNumber: overrides.poNumber || `TC-YRK${String(idx).padStart(3, '0')}`,
    date: overrides.date || '7 Dec 2026',
    dateShort: overrides.dateShort || '7 Dec',
    dateTimestamp: new Date('2026-12-07T10:00:00Z').getTime() - idx * 86400000,
    dateGroupKey: '2026-12-07',
    buyer: overrides.buyer || 'BABA TRADERS',
    supplier: overrides.supplier || 'BHAGWATHI RICE AND AGRO INDUSTRIES',
    brand: overrides.brand || 'KESHAR',
    poQtl,
    arrivalQtl,
    rate,
    difference: arrivalQtl - poQtl,
    status: arrivalQtl === 0 ? 'Pending Loading' : arrivalQtl < poQtl ? 'Partial Arrival' : 'Arrived',
    ...overrides,
  };
}

function summarize(entries: OperationalPO[]) {
  return entries.reduce(
    (acc, e) => {
      acc.count += 1;
      acc.totalPoQtl += Number(e.poQtl || 0);
      acc.totalArrivalQtl += Number(e.arrivalQtl || 0);
      acc.totalEstimatedValue += Number(e.poQtl || 0) * Number(e.rate || 0);
      return acc;
    },
    { count: 0, totalPoQtl: 0, totalArrivalQtl: 0, totalEstimatedValue: 0 }
  );
}

async function runTests() {
  console.log('=== PO LEDGER PDF REDESIGN TESTS ===');

  // 1. Single-page representative sample (matching real data + long names + positive/zero/negative diff)
  const singlePageEntries: OperationalPO[] = [
    makeEntry(1, { poNumber: 'TC-YRKSAH', buyer: 'BABA TRADERS', supplier: 'BHAGWATHI RICE AND AGRO INDUSTRIES', brand: 'KESHAR', poQtl: 36, arrivalQtl: 0, rate: 9500 }),
    makeEntry(2, { poNumber: 'TC-YRKSAH', buyer: 'CATER PURE ESSENTIALS PVT LTD', supplier: 'BHAGWATHI RICE AND AGRO INDUSTRIES', brand: 'KESHAR', poQtl: 45, arrivalQtl: 0, rate: 9500 }),
    makeEntry(3, { poNumber: 'TC-6L2BHG', buyer: 'KANNIKA TRADERS', supplier: 'MAHENDRA RICE INDUSTRIES', brand: 'COW KOLAM', poQtl: 52, arrivalQtl: 0, rate: 8200 }),
    makeEntry(4, { poNumber: 'TC-YRKSAH', buyer: 'MASTER TRADING CO', supplier: 'BHAGWATHI RICE AND AGRO INDUSTRIES', brand: 'KESHAR', poQtl: 33, arrivalQtl: 0, rate: 9500 }),
    makeEntry(5, { poNumber: 'TC-6L2BHG', buyer: 'NANJUNDESHWARA PROVISION STORES', supplier: 'MAHENDRA RICE INDUSTRIES', brand: 'COW KOLAM', poQtl: 130, arrivalQtl: 0, rate: 9200 }),
    makeEntry(6, { poNumber: 'TC-VJG6YJ', buyer: 'NANJUNDESHWARA ENTERPRISES', supplier: 'MAHENDRA RICE INDUSTRIES', brand: 'COW KOLAM', poQtl: 260, arrivalQtl: 0, rate: 9200 }),
    makeEntry(7, { poNumber: 'TC-YRKSAH', buyer: 'NANJUNDESHWARA PROVISION STORES', supplier: 'BHAGWATHI RICE AND AGRO INDUSTRIES', brand: 'KESHAR', poQtl: 120, arrivalQtl: 0, rate: 9500 }),
    makeEntry(8, { poNumber: 'TC-YRKSAH', buyer: 'PRINCE TRADING CO', supplier: 'BHAGWATHI RICE AND AGRO INDUSTRIES', brand: 'KESHAR', poQtl: 36, arrivalQtl: 0, rate: 9500 }),
    makeEntry(9, { poNumber: 'TC-YRKSAH', buyer: 'SHIVA COMMERCIALS', supplier: 'BHAGWATHI RICE AND AGRO INDUSTRIES', brand: 'KESHAR', poQtl: 45, arrivalQtl: 0, rate: 9500 }),
    makeEntry(10, { poNumber: 'TC-6L2BHG', buyer: 'SHIVAYOGI TRADERS', supplier: 'MAHENDRA RICE INDUSTRIES', brand: 'COW KOLAM', poQtl: 31.2, arrivalQtl: 0, rate: 8200 }),
    makeEntry(11, { poNumber: 'TC-JFESC7', buyer: 'SRI NANJUNDESHWARA RICE TRADERS', supplier: 'MAHENDRA RICE INDUSTRIES', brand: 'COW KOLAM', poQtl: 260, arrivalQtl: 0, rate: 9200 }),
    makeEntry(12, { poNumber: 'TC-6L2BHG', buyer: 'STC TRADERS', supplier: 'MAHENDRA RICE INDUSTRIES', brand: 'COW KOLAM', poQtl: 52, arrivalQtl: 0, rate: 8200 }),
    makeEntry(13, { poNumber: 'TC-YRKSAH', buyer: 'SUPREME TRADERS', supplier: 'BHAGWATHI RICE AND AGRO INDUSTRIES', brand: 'KESHAR', poQtl: 30, arrivalQtl: 0, rate: 9500 }),
  ];

  const singleSummary = summarize(singlePageEntries);
  const singleDoc = buildPoLedgerPdfDocument({
    entries: singlePageEntries,
    buyerLabel: 'All Buyers',
    supplierLabel: 'All Suppliers',
    dateFilterLabel: 'Yesterday (7 Dec 2026)',
    sortLabel: 'Buyer (A-Z)',
    summaryMetrics: singleSummary,
  });

  // Verify A4 portrait dimensions (210mm x 297mm)
  assert.strictEqual(Math.round(singleDoc.internal.pageSize.getWidth()), 210, 'Width must be 210mm A4');
  assert.strictEqual(Math.round(singleDoc.internal.pageSize.getHeight()), 297, 'Height must be 297mm A4');
  assert.strictEqual(singleDoc.getNumberOfPages(), 1, '13-row sample must fit cleanly on 1 page');

  const singleBuf = Buffer.from(singleDoc.output('arraybuffer'));
  assert(singleBuf.toString('latin1', 0, 5) === '%PDF-', 'Valid PDF magic header');
  const singleText = singleBuf.toString('latin1');
  assert(!singleText.includes('CATER PURE ESSEN...'), 'Long buyer name must not be truncated with ellipsis');
  assert(singleText.includes('/Subtype /Image'), 'Must embed official company logo image');

  fs.mkdirSync(ARTIFACT_DIR, { recursive: true });
  fs.writeFileSync(SAMPLE_SINGLE_PDF, singleBuf);
  console.log(`PASS: Generated single-page A4 PDF (${singleBuf.length} bytes) -> ${SAMPLE_SINGLE_PDF}`);

  // 2. Multi-page sample (45 rows with mixed arrivals, long names, filtered labels, large values)
  const multiEntries: OperationalPO[] = Array.from({ length: 45 }, (_, i) =>
    makeEntry(i + 1, {
      poNumber: `TC-${String(100000 + i).slice(-6)}`,
      dateShort: `${(i % 28) + 1} Nov`,
      buyer: i % 3 === 0 ? 'SRI LAKSHMI VENKATESWARA AGRO FOOD PRODUCTS PVT LTD' : `MERCHANT HOUSE ${i + 1} TRADERS`,
      supplier: i % 2 === 0 ? 'BHAGWATHI RICE AND AGRO INDUSTRIES' : 'SAI TEJA PARBOILED RICE MILLS PVT LTD',
      brand: i % 2 === 0 ? 'KESHAR KALI SUPERFINE' : 'SONA MASOORI STEAM',
      poQtl: 125.5 + i * 2,
      arrivalQtl: i % 4 === 0 ? 125.5 + i * 2 : i % 4 === 1 ? 130.5 + i * 2 : i % 4 === 2 ? 40 : 0,
      rate: 8450 + (i % 5) * 200,
    })
  );

  const multiDoc = buildPoLedgerPdfDocument({
    entries: multiEntries,
    buyerLabel: 'All Buyers',
    supplierLabel: 'BHAGWATHI RICE AND AGRO INDUSTRIES',
    dateFilterLabel: 'November 2026',
    sortLabel: 'Value (High-Low)',
    summaryMetrics: summarize(multiEntries),
  });

  const multiPages = multiDoc.getNumberOfPages();
  assert(multiPages >= 2, `45-row ledger must span multiple pages (got ${multiPages})`);
  const multiBuf = Buffer.from(multiDoc.output('arraybuffer'));
  assert(multiBuf.toString('latin1', 0, 5) === '%PDF-', 'Valid multi-page PDF magic header');
  fs.writeFileSync(SAMPLE_MULTI_PDF, multiBuf);
  console.log(`PASS: Generated multi-page A4 PDF (${multiPages} pages, ${multiBuf.length} bytes) -> ${SAMPLE_MULTI_PDF}`);

  // 3. Pending Loadings Single-Page & Multi-Page PDFs (Rose-900 / Rose-600 theme)
  const pendingSummarySingle = {
    count: singlePageEntries.length,
    totalPoQtl: singleSummary.totalPoQtl,
    totalArrivalQtl: singleSummary.totalArrivalQtl,
    totalPendingQtl: singlePageEntries.reduce((s, e) => s + Math.max(0, e.poQtl - e.arrivalQtl), 0),
    totalEstimatedValue: singlePageEntries.reduce((s, e) => s + Math.max(0, e.poQtl - e.arrivalQtl) * e.rate, 0),
  };
  const pendingSingleDoc = buildPendingLoadingsPdfDocument({
    entries: singlePageEntries,
    buyerLabel: 'All Buyers',
    supplierLabel: 'All Suppliers',
    dateFilterLabel: 'Yesterday (7 Dec 2026)',
    sortLabel: 'Buyer (A-Z)',
    summaryMetrics: pendingSummarySingle,
  });
  assert.strictEqual(Math.round(pendingSingleDoc.internal.pageSize.getWidth()), 210);
  assert.strictEqual(Math.round(pendingSingleDoc.internal.pageSize.getHeight()), 297);
  assert.strictEqual(pendingSingleDoc.getNumberOfPages(), 1);
  const pendingSingleBuf = Buffer.from(pendingSingleDoc.output('arraybuffer'));
  assert(pendingSingleBuf.toString('latin1', 0, 5) === '%PDF-');
  fs.writeFileSync(SAMPLE_PENDING_SINGLE_PDF, pendingSingleBuf);
  console.log(`PASS: Generated Pending Loadings single-page A4 PDF (${pendingSingleBuf.length} bytes) -> ${SAMPLE_PENDING_SINGLE_PDF}`);

  const pendingSummaryMulti = {
    count: multiEntries.length,
    totalPoQtl: multiEntries.reduce((s, e) => s + e.poQtl, 0),
    totalArrivalQtl: multiEntries.reduce((s, e) => s + e.arrivalQtl, 0),
    totalPendingQtl: multiEntries.reduce((s, e) => s + Math.max(0, e.poQtl - e.arrivalQtl), 0),
    totalEstimatedValue: multiEntries.reduce((s, e) => s + Math.max(0, e.poQtl - e.arrivalQtl) * e.rate, 0),
  };
  const pendingMultiDoc = buildPendingLoadingsPdfDocument({
    entries: multiEntries,
    buyerLabel: 'All Buyers',
    supplierLabel: 'BHAGWATHI RICE AND AGRO INDUSTRIES',
    dateFilterLabel: 'November 2026',
    sortLabel: 'Value (High-Low)',
    summaryMetrics: pendingSummaryMulti,
  });
  const pendingMultiPages = pendingMultiDoc.getNumberOfPages();
  assert(pendingMultiPages >= 2, `45-row pending loadings must span multiple pages (got ${pendingMultiPages})`);
  const pendingMultiBuf = Buffer.from(pendingMultiDoc.output('arraybuffer'));
  fs.writeFileSync(SAMPLE_PENDING_MULTI_PDF, pendingMultiBuf);
  console.log(`PASS: Generated Pending Loadings multi-page A4 PDF (${pendingMultiPages} pages, ${pendingMultiBuf.length} bytes) -> ${SAMPLE_PENDING_MULTI_PDF}`);

  // 4. Verify existing Purchase Order PDF generator (excluded) still works unchanged
  const excludedPoDoc = buildPoPdfDocument(
    {
      id: 'TC-999999',
      supplier: 'BHAGWATHI RICE AND AGRO INDUSTRIES',
      date: '2026-12-07',
      buyer: 'BABA TRADERS',
      product: 'KESHAR KALI',
      qty: 50,
      rate: 9500,
    },
    []
  );
  const excludedBuf = Buffer.from(excludedPoDoc.output('arraybuffer'));
  assert(excludedBuf.toString('latin1', 0, 5) === '%PDF-', 'Excluded buildPoPdfDocument still produces valid PDF');
  console.log('PASS: Excluded PO PDF generator unchanged and healthy');
}

runTests().catch((err) => {
  console.error('FAILED:', err);
  process.exitCode = 1;
});
