import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { TC_COMPANY_LOGO_BASE64 } from './logoBase64';
import { OperationalPO } from './orderOperations';

// Robust constructor resolution across browser Vite, Node.js ESM/CJS, and tsx runners
const jsPdfConstructor: typeof jsPDF =
  (jsPDF as any)?.jsPDF ||
  (jsPDF as any)?.default?.jsPDF ||
  (jsPDF as any)?.default ||
  jsPDF;

const applyAutoTable: typeof autoTable =
  (autoTable as any)?.default ||
  autoTable;

export interface PoLedgerPdfSummary {
  count: number;
  totalPoQtl: number;
  totalArrivalQtl: number;
  totalPendingQtl?: number;
  totalEstimatedValue: number;
}

export interface PoLedgerPdfOptions {
  entries: OperationalPO[];
  buyerLabel: string;
  supplierLabel: string;
  dateFilterLabel: string;
  sortLabel: string;
  summaryMetrics: PoLedgerPdfSummary;
}

interface PdfThemePalette {
  primaryDark: [number, number, number];
  accent: [number, number, number];
  decoOuter: [number, number, number];
  decoInner: [number, number, number];
  filterPanelBg: [number, number, number];
  filterPanelBorder: [number, number, number];
  statsRowBg: [number, number, number];
  rowAltBg: [number, number, number];
  borderLight: [number, number, number];
  footerBarSeparator: [number, number, number];
  footerAlertText: [number, number, number];
}

const SLATE_DARK: [number, number, number] = [30, 41, 59];
const SLATE_MUTED: [number, number, number] = [71, 85, 105];
const NEGATIVE_RED_BODY: [number, number, number] = [185, 28, 28];
const POSITIVE_GREEN_BODY: [number, number, number] = [5, 150, 105];
const POSITIVE_GREEN_FOOTER: [number, number, number] = [110, 231, 183];

const PO_LEDGER_THEME: PdfThemePalette = {
  primaryDark: [27, 43, 72],
  accent: [168, 32, 62],
  decoOuter: [246, 248, 251],
  decoInner: [239, 243, 248],
  filterPanelBg: [244, 246, 250],
  filterPanelBorder: [219, 226, 236],
  statsRowBg: [237, 241, 248],
  rowAltBg: [248, 250, 252],
  borderLight: [226, 232, 240],
  footerBarSeparator: [67, 88, 122],
  footerAlertText: [248, 113, 113],
};

// Preserves the existing Pending Loadings Rose-900 / Rose-600 color palette
const PENDING_LOADINGS_THEME: PdfThemePalette = {
  primaryDark: [159, 18, 57],     // Rose-900
  accent: [225, 29, 72],          // Rose-600
  decoOuter: [253, 245, 247],
  decoInner: [250, 236, 241],
  filterPanelBg: [253, 247, 249],
  filterPanelBorder: [243, 214, 223],
  statsRowBg: [249, 238, 242],
  rowAltBg: [253, 249, 250],
  borderLight: [241, 224, 230],
  footerBarSeparator: [195, 65, 98],
  footerAlertText: [254, 205, 211],
};

const numberFormatter = new Intl.NumberFormat('en-IN', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export function formatLedgerPdfNumber(value: number | null | undefined): string {
  const numericValue = Number(value ?? 0);
  return Number.isFinite(numericValue) ? numberFormatter.format(numericValue) : '0.00';
}

function drawTopHeaderDecoration(doc: jsPDF, pageWidth: number, theme: PdfThemePalette): void {
  doc.setFillColor(...theme.decoOuter);
  doc.triangle(82, 0, pageWidth, 0, pageWidth, 23, 'F');

  doc.setFillColor(...theme.decoInner);
  doc.triangle(122, 0, pageWidth, 0, pageWidth, 16, 'F');
}

interface StatCellConfig {
  label: string;
  value: string;
  width: number;
  valueColor?: [number, number, number];
}

function drawFirstPageHeader(
  doc: jsPDF,
  options: PoLedgerPdfOptions,
  theme: PdfThemePalette,
  eyebrowText: string,
  statementTitle: string,
  statsItems: StatCellConfig[]
): number {
  const pageWidth = doc.internal.pageSize.getWidth(); // 210mm A4 Portrait
  const leftMargin = 7;
  const rightEdge = pageWidth - 7; // 203mm
  const contentWidth = rightEdge - leftMargin; // 196mm

  drawTopHeaderDecoration(doc, pageWidth, theme);

  // 1. Official Company TC Logo (from repository logoBase64.ts / public/logo.png)
  try {
    doc.addImage(TC_COMPANY_LOGO_BASE64, 'PNG', 8, 6.0, 12.0, 12.0, undefined, 'FAST');
  } catch (err) {
    console.warn('[poLedgerPdfGenerator] Could not embed company logo:', err);
    doc.setFillColor(194, 36, 36);
    doc.roundedRect(8, 6.0, 12.0, 12.0, 1.5, 1.5, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.text('TC', 14, 13.4, { align: 'center' });
  }

  // Vertical divider bar between logo and company title
  doc.setDrawColor(148, 163, 184);
  doc.setLineWidth(0.35);
  doc.line(22.2, 6.8, 22.2, 17.2);

  // Top-left company title centered cleanly beside logo
  doc.setTextColor(...theme.primaryDark);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14.5);
  doc.text('Tejas Canvassing', 25.0, 13.6);

  // Top-right statement heading & short accent underline
  doc.setTextColor(...theme.primaryDark);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.2);
  doc.text(eyebrowText, rightEdge, 9.8, { align: 'right' });

  doc.setFontSize(13.8);
  doc.text(statementTitle, rightEdge, 15.6, { align: 'right' });

  doc.setFillColor(...theme.accent);
  doc.rect(rightEdge - 14.0, 17.6, 14.0, 0.8, 'F');

  // Subtle horizontal rule separating header & contact strip
  doc.setDrawColor(...theme.borderLight);
  doc.setLineWidth(0.25);
  doc.line(leftMargin, 20.6, rightEdge, 20.6);

  // 2. Contact & GSTIN bar (location pin, phone, GST badge)
  const contactY = 24.8;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.4);
  doc.setTextColor(...SLATE_DARK);

  // Address with subtle pin glyph
  let cursorX = leftMargin + 1;
  doc.setDrawColor(...SLATE_MUTED);
  doc.setFillColor(...SLATE_MUTED);
  doc.circle(cursorX + 1.1, contactY - 1.25, 0.95, 'S');
  doc.circle(cursorX + 1.1, contactY - 1.25, 0.32, 'F');
  cursorX += 3.4;
  const addrText = 'APMC Yard, Yeshwanthpur, Bangalore - 560022';
  doc.text(addrText, cursorX, contactY);
  cursorX += doc.getTextWidth(addrText) + 4.5;

  // Separator |
  doc.setTextColor(148, 163, 184);
  doc.text('|', cursorX, contactY);
  cursorX += 5.5;

  // Phone with compact handset glyph
  doc.setDrawColor(...SLATE_MUTED);
  doc.setLineWidth(0.32);
  doc.line(cursorX + 0.1, contactY - 2.1, cursorX + 0.1, contactY - 1.25);
  doc.line(cursorX + 0.1, contactY - 1.25, cursorX + 1.25, contactY - 0.1);
  doc.line(cursorX + 1.25, contactY - 0.1, cursorX + 2.1, contactY - 0.1);
  doc.setFillColor(...SLATE_MUTED);
  doc.rect(cursorX + 0.0, contactY - 2.3, 0.58, 0.7, 'F');
  doc.rect(cursorX + 1.5, contactY - 0.65, 0.7, 0.58, 'F');
  cursorX += 3.5;

  doc.setTextColor(...SLATE_DARK);
  const phoneText = '+91 99453 51166';
  doc.text(phoneText, cursorX, contactY);
  cursorX += doc.getTextWidth(phoneText) + 4.5;

  // Separator |
  doc.setTextColor(148, 163, 184);
  doc.text('|', cursorX, contactY);
  cursorX += 5.0;

  // Compact GST badge box + GSTIN text
  doc.setFillColor(100, 116, 139);
  doc.roundedRect(cursorX, contactY - 2.5, 6.5, 3.0, 0.45, 0.45, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(5.1);
  doc.text('GST', cursorX + 3.25, contactY - 0.45, { align: 'center' });
  cursorX += 8.0;

  doc.setTextColor(...SLATE_DARK);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.4);
  doc.text('GSTIN: 29AAGCV7712M1ZP', cursorX, contactY);

  // 3. Compact inline filter strip + 5-column executive summary stats row
  const panelTop = 27.8;
  const accentStripW = 1.2;
  const padX = 3.5;
  const innerLeft = leftMargin + accentStripW + padX;
  const innerWidth = contentWidth - accentStripW - padX * 2;

  const compactFilterLine = `Buyer: ${options.buyerLabel || '-'}   •   Supplier: ${options.supplierLabel || '-'}   •   Date: ${options.dateFilterLabel || '-'}   •   Sort: ${options.sortLabel || '-'}`;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.3);
  const wrappedFilterLines = doc.splitTextToSize(compactFilterLine, innerWidth) as string[];
  const filterRowHeight = 2.0 + wrappedFilterLines.length * 2.8 + 1.4;
  const statsRowHeight = 10.6;
  const panelHeight = filterRowHeight + statsRowHeight;

  doc.setFillColor(...theme.filterPanelBg);
  doc.setDrawColor(...theme.filterPanelBorder);
  doc.setLineWidth(0.25);
  doc.roundedRect(leftMargin, panelTop, contentWidth, panelHeight, 1.3, 1.3, 'FD');

  const statsTop = panelTop + filterRowHeight;
  doc.setFillColor(...theme.statsRowBg);
  doc.rect(leftMargin + 0.15, statsTop, contentWidth - 0.3, statsRowHeight - 0.3, 'F');

  doc.setDrawColor(...theme.filterPanelBorder);
  doc.setLineWidth(0.2);
  doc.line(leftMargin + accentStripW, statsTop, rightEdge, statsTop);

  doc.setFillColor(...theme.accent);
  doc.rect(leftMargin, panelTop, accentStripW, panelHeight, 'F');

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(6.3);
  doc.setTextColor(...SLATE_MUTED);
  doc.text(wrappedFilterLines, innerLeft, panelTop + 3.6);

  let statX = innerLeft;
  statsItems.forEach((stat, i) => {
    if (i > 0) {
      doc.setDrawColor(...theme.filterPanelBorder);
      doc.setLineWidth(0.2);
      doc.line(statX - 2.0, statsTop + 1.8, statX - 2.0, statsTop + statsRowHeight - 1.8);
    }

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(5.7);
    doc.setTextColor(...SLATE_MUTED);
    doc.text(stat.label, statX, statsTop + 3.8);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(...(stat.valueColor || theme.primaryDark));
    doc.text(stat.value, statX, statsTop + 8.3);

    statX += stat.width;
  });

  return panelTop + panelHeight + 3.4;
}

function drawDocumentFooters(doc: jsPDF, theme: PdfThemePalette): void {
  const totalPages = doc.getNumberOfPages();
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const leftMargin = 7;
  const rightEdge = pageWidth - 7;
  const footerLineY = pageHeight - 11.5; // 285.5mm on A4
  const footerTextY = pageHeight - 7.0;  // 290.0mm on A4

  for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
    doc.setPage(pageNum);

    doc.setDrawColor(...theme.accent);
    doc.setLineWidth(0.35);
    doc.line(leftMargin, footerLineY, rightEdge, footerLineY);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.4);
    doc.setTextColor(...theme.primaryDark);
    doc.text('Tejas Canvassing', leftMargin, footerTextY);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.4);
    doc.setTextColor(...SLATE_MUTED);
    doc.text(`Page ${pageNum} of ${totalPages}`, rightEdge, footerTextY, { align: 'right' });
  }
}

function renderExecutiveStatementPdf(params: {
  options: PoLedgerPdfOptions;
  theme: PdfThemePalette;
  eyebrowText: string;
  statementTitle: string;
  statsItems: StatCellConfig[];
  headers: string[];
  bodyData: any[][];
  footData: any[][];
  styleMetricCell: (item: OperationalPO, cell: any) => void;
}): jsPDF {
  const { options, theme, eyebrowText, statementTitle, statsItems, headers, bodyData, footData, styleMetricCell } = params;
  const entries = options.entries || [];

  const doc = new jsPdfConstructor({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
  });

  const startY = drawFirstPageHeader(doc, options, theme, eyebrowText, statementTitle, statsItems);

  // Exact 196mm total width across all 11 columns (7mm left & right margins on 210mm A4 Portrait)
  applyAutoTable(doc, {
    startY,
    head: [headers],
    body: bodyData,
    foot: footData,
    showHead: 'everyPage',
    showFoot: 'lastPage',
    rowPageBreak: 'avoid',
    theme: 'plain',
    headStyles: {
      fillColor: theme.primaryDark,
      textColor: [255, 255, 255],
      fontStyle: 'bold',
      fontSize: 6.8,
      cellPadding: { top: 2.3, bottom: 2.3, left: 0.9, right: 0.9 },
      valign: 'middle',
      lineColor: theme.primaryDark,
      lineWidth: 0,
    },
    bodyStyles: {
      fontSize: 6.8,
      cellPadding: { top: 2.0, bottom: 2.0, left: 0.9, right: 0.9 },
      textColor: SLATE_DARK,
      valign: 'middle',
      overflow: 'linebreak',
      lineColor: theme.borderLight,
      lineWidth: { top: 0, right: 0, bottom: 0.14, left: 0 },
    },
    alternateRowStyles: {
      fillColor: theme.rowAltBg,
    },
    footStyles: {
      fillColor: theme.primaryDark,
      textColor: [255, 255, 255],
      fontStyle: 'bold',
      fontSize: 7.4,
      cellPadding: { top: 2.7, bottom: 2.7, left: 0.9, right: 0.9 },
      valign: 'middle',
      lineColor: theme.primaryDark,
      lineWidth: 0,
    },
    columnStyles: {
      0: { cellWidth: 6.0, halign: 'center' },                          // #
      1: { cellWidth: 12.5, halign: 'left' },                           // DATE
      2: { cellWidth: 19.5, halign: 'left', fontStyle: 'bold' },        // PO NUMBER
      3: { cellWidth: 30.5, halign: 'left', fontStyle: 'bold' },        // BUYER
      4: { cellWidth: 34.0, halign: 'left' },                           // SUPPLIER
      5: { cellWidth: 19.0, halign: 'left' },                           // BRAND / VARIETY
      6: { cellWidth: 13.5, halign: 'right' },                          // PO QTL
      7: { cellWidth: 13.0, halign: 'right' },                          // ARRIVED
      8: { cellWidth: 13.5, halign: 'right', fontStyle: 'bold' },       // DIFF / PENDING QTL
      9: { cellWidth: 13.5, halign: 'right' },                          // RATE (Rs)
      10: { cellWidth: 21.0, halign: 'right', fontStyle: 'bold' },      // AMOUNT / EST. PENDING (Rs)
    },
    didParseCell: (data) => {
      const colIdx = data.column.index;
      if (data.section === 'head') {
        if (colIdx === 0) {
          data.cell.styles.halign = 'center';
        } else if (colIdx >= 6) {
          data.cell.styles.halign = 'right';
        } else {
          data.cell.styles.halign = 'left';
        }
        return;
      }

      if (data.section === 'body') {
        if (colIdx === 0) {
          data.cell.styles.halign = 'center';
          data.cell.styles.textColor = SLATE_MUTED;
        } else if (colIdx >= 6) {
          data.cell.styles.halign = 'right';
        } else {
          data.cell.styles.halign = 'left';
        }

        const item = entries[data.row.index];
        if (item && colIdx === 8) {
          styleMetricCell(item, data.cell);
        }
      }
    },
    didDrawCell: (data) => {
      if (data.section === 'foot') {
        const colIdx = data.column.index;
        if (colIdx === 6 || colIdx === 9) {
          doc.setDrawColor(...theme.footerBarSeparator);
          doc.setLineWidth(0.25);
          doc.line(
            data.cell.x,
            data.cell.y + 1.4,
            data.cell.x,
            data.cell.y + data.cell.height - 1.4
          );
        }
        if (colIdx === 0) {
          doc.setDrawColor(...theme.accent);
          doc.setLineWidth(0.4);
          doc.line(7, data.cell.y, 203, data.cell.y);
        }
      }
    },
    tableWidth: 196,
    margin: { top: 10, left: 7, right: 7, bottom: 16 },
  });

  drawDocumentFooters(doc, theme);

  return doc;
}

/**
 * Generates an A4 Portrait Purchase Order Ledger Statement PDF.
 */
export function buildPoLedgerPdfDocument(options: PoLedgerPdfOptions): jsPDF {
  const entries = options.entries || [];
  const totalDiff = options.summaryMetrics.totalArrivalQtl - options.summaryMetrics.totalPoQtl;
  const totalDiffDisplay =
    totalDiff !== 0
      ? totalDiff > 0
        ? `+${formatLedgerPdfNumber(totalDiff)}`
        : formatLedgerPdfNumber(totalDiff)
      : '0.00';

  const statsItems: StatCellConfig[] = [
    { label: 'RECORDS', value: `${options.summaryMetrics.count} POs`, width: 26 },
    { label: 'TOTAL PO QTL', value: `${formatLedgerPdfNumber(options.summaryMetrics.totalPoQtl)} Qtl`, width: 38 },
    { label: 'ARRIVED QTL', value: `${formatLedgerPdfNumber(options.summaryMetrics.totalArrivalQtl)} Qtl`, width: 38 },
    {
      label: 'DIFF QTL',
      value: `${totalDiff > 0 ? '+' : ''}${formatLedgerPdfNumber(totalDiff)} Qtl`,
      width: 38,
      valueColor:
        totalDiff < 0
          ? NEGATIVE_RED_BODY
          : totalDiff > 0
            ? POSITIVE_GREEN_BODY
            : PO_LEDGER_THEME.primaryDark,
    },
    {
      label: 'TOTAL VALUE',
      value: `Rs. ${formatLedgerPdfNumber(options.summaryMetrics.totalEstimatedValue)}`,
      width: 196 - 1.2 - 7 - (26 + 38 + 38 + 38),
      valueColor: PO_LEDGER_THEME.primaryDark,
    },
  ];

  const bodyData = entries.map((e, idx) => {
    const poQ = Number(e.poQtl || 0);
    const arrQ = Number(e.arrivalQtl || 0);
    const diff = arrQ - poQ;
    const numRate = Number(e.rate || 0);
    const amt = poQ * numRate;

    const diffDisplay =
      diff !== 0
        ? diff > 0
          ? `+${formatLedgerPdfNumber(diff)}`
          : formatLedgerPdfNumber(diff)
        : '0.00';

    return [
      String(idx + 1),
      String(e.dateShort || e.date || '-').trim(),
      String(e.poNumber || '-').trim(),
      String(e.buyer || '-').trim(),
      String(e.supplier || '-').trim(),
      String(e.brand || '-').trim(),
      formatLedgerPdfNumber(poQ),
      formatLedgerPdfNumber(arrQ),
      diffDisplay,
      numRate > 0 ? formatLedgerPdfNumber(numRate) : '-',
      amt > 0 ? formatLedgerPdfNumber(amt) : '-',
    ];
  });

  const footData: any[][] = [
    [
      {
        content: `GRAND TOTAL   •   ${options.summaryMetrics.count} PO RECORDS`,
        colSpan: 6,
        styles: { halign: 'left', fontStyle: 'bold', textColor: [255, 255, 255] },
      },
      {
        content: formatLedgerPdfNumber(options.summaryMetrics.totalPoQtl),
        styles: { halign: 'right', fontStyle: 'bold', textColor: [255, 255, 255] },
      },
      {
        content: formatLedgerPdfNumber(options.summaryMetrics.totalArrivalQtl),
        styles: { halign: 'right', fontStyle: 'bold', textColor: [255, 255, 255] },
      },
      {
        content: totalDiffDisplay,
        styles: {
          halign: 'right',
          fontStyle: 'bold',
          textColor:
            totalDiff < 0
              ? PO_LEDGER_THEME.footerAlertText
              : totalDiff > 0
                ? POSITIVE_GREEN_FOOTER
                : [255, 255, 255],
        },
      },
      {
        content: `Rs. ${formatLedgerPdfNumber(options.summaryMetrics.totalEstimatedValue)}`,
        colSpan: 2,
        styles: { halign: 'right', fontStyle: 'bold', textColor: [255, 255, 255] },
      },
    ],
  ];

  return renderExecutiveStatementPdf({
    options,
    theme: PO_LEDGER_THEME,
    eyebrowText: 'PURCHASE ORDER',
    statementTitle: 'LEDGER STATEMENT',
    statsItems,
    headers: [
      '#',
      'DATE',
      'PO NUMBER',
      'BUYER',
      'SUPPLIER',
      'BRAND / VARIETY',
      'PO QTL',
      'ARRIVED',
      'DIFF QTL',
      'RATE (Rs)',
      'AMOUNT (Rs)',
    ],
    bodyData,
    footData,
    styleMetricCell: (item, cell) => {
      const diff = Number(item.arrivalQtl || 0) - Number(item.poQtl || 0);
      if (diff < 0) {
        cell.styles.textColor = NEGATIVE_RED_BODY;
        cell.styles.fontStyle = 'bold';
      } else if (diff > 0) {
        cell.styles.textColor = POSITIVE_GREEN_BODY;
        cell.styles.fontStyle = 'bold';
      } else {
        cell.styles.textColor = SLATE_DARK;
        cell.styles.fontStyle = 'normal';
      }
    },
  });
}

/**
 * Generates an A4 Portrait Pending Loadings Statement PDF matching the executive layout
 * while preserving the existing Rose-900 / Rose-600 color palette and pending calculations.
 */
export function buildPendingLoadingsPdfDocument(options: PoLedgerPdfOptions): jsPDF {
  const entries = options.entries || [];
  const totalPendingQtl =
    typeof options.summaryMetrics.totalPendingQtl === 'number'
      ? options.summaryMetrics.totalPendingQtl
      : entries.reduce((sum, e) => sum + Math.max(0, Number(e.poQtl || 0) - Number(e.arrivalQtl || 0)), 0);

  const statsItems: StatCellConfig[] = [
    { label: 'RECORDS', value: `${options.summaryMetrics.count} POs`, width: 26 },
    { label: 'TOTAL PO QTL', value: `${formatLedgerPdfNumber(options.summaryMetrics.totalPoQtl)} Qtl`, width: 36 },
    { label: 'ARRIVED QTL', value: `${formatLedgerPdfNumber(options.summaryMetrics.totalArrivalQtl)} Qtl`, width: 36 },
    {
      label: 'PENDING QTL',
      value: `${formatLedgerPdfNumber(totalPendingQtl)} Qtl`,
      width: 38,
      valueColor: totalPendingQtl > 0 ? PENDING_LOADINGS_THEME.accent : POSITIVE_GREEN_BODY,
    },
    {
      label: 'EST. PENDING VALUE',
      value: `Rs. ${formatLedgerPdfNumber(options.summaryMetrics.totalEstimatedValue)}`,
      width: 196 - 1.2 - 7 - (26 + 36 + 36 + 38),
      valueColor: PENDING_LOADINGS_THEME.primaryDark,
    },
  ];

  const bodyData = entries.map((e, idx) => {
    const poQ = Number(e.poQtl || 0);
    const arrQ = Number(e.arrivalQtl || 0);
    const pendQ = Math.max(0, poQ - arrQ);
    const diff = arrQ - poQ;
    const numRate = Number(e.rate || 0);
    const estAmt = pendQ * numRate;

    let pendingDisplay = '0.00';
    if (arrQ > poQ) {
      pendingDisplay = `+${formatLedgerPdfNumber(diff)}`;
    } else if (arrQ < poQ) {
      pendingDisplay = formatLedgerPdfNumber(pendQ);
    }

    return [
      String(idx + 1),
      String(e.dateShort || e.date || '-').trim(),
      String(e.poNumber || '-').trim(),
      String(e.buyer || '-').trim(),
      String(e.supplier || '-').trim(),
      String(e.brand || '-').trim(),
      formatLedgerPdfNumber(poQ),
      formatLedgerPdfNumber(arrQ),
      pendingDisplay,
      numRate > 0 ? formatLedgerPdfNumber(numRate) : '-',
      estAmt > 0 ? formatLedgerPdfNumber(estAmt) : '-',
    ];
  });

  const footData: any[][] = [
    [
      {
        content: `GRAND TOTAL   •   ${options.summaryMetrics.count} PO RECORDS`,
        colSpan: 6,
        styles: { halign: 'left', fontStyle: 'bold', textColor: [255, 255, 255] },
      },
      {
        content: formatLedgerPdfNumber(options.summaryMetrics.totalPoQtl),
        styles: { halign: 'right', fontStyle: 'bold', textColor: [255, 255, 255] },
      },
      {
        content: formatLedgerPdfNumber(options.summaryMetrics.totalArrivalQtl),
        styles: { halign: 'right', fontStyle: 'bold', textColor: [255, 255, 255] },
      },
      {
        content: formatLedgerPdfNumber(totalPendingQtl),
        styles: {
          halign: 'right',
          fontStyle: 'bold',
          textColor:
            totalPendingQtl > 0
              ? PENDING_LOADINGS_THEME.footerAlertText
              : POSITIVE_GREEN_FOOTER,
        },
      },
      {
        content: `Rs. ${formatLedgerPdfNumber(options.summaryMetrics.totalEstimatedValue)}`,
        colSpan: 2,
        styles: { halign: 'right', fontStyle: 'bold', textColor: [255, 255, 255] },
      },
    ],
  ];

  return renderExecutiveStatementPdf({
    options,
    theme: PENDING_LOADINGS_THEME,
    eyebrowText: 'PURCHASE ORDER',
    statementTitle: 'PENDING LOADINGS STATEMENT',
    statsItems,
    headers: [
      '#',
      'DATE',
      'PO NUMBER',
      'BUYER',
      'SUPPLIER',
      'BRAND / VARIETY',
      'PO QTL',
      'ARRIVED',
      'PENDING QTL',
      'RATE (Rs)',
      'EST. PENDING (Rs)',
    ],
    bodyData,
    footData,
    styleMetricCell: (item, cell) => {
      const poQ = Number(item.poQtl || 0);
      const arrQ = Number(item.arrivalQtl || 0);
      if (arrQ > poQ) {
        cell.styles.textColor = POSITIVE_GREEN_BODY;
        cell.styles.fontStyle = 'bold';
      } else if (arrQ < poQ) {
        cell.styles.textColor = PENDING_LOADINGS_THEME.accent;
        cell.styles.fontStyle = 'bold';
      } else {
        cell.styles.textColor = POSITIVE_GREEN_BODY;
        cell.styles.fontStyle = 'bold';
      }
    },
  });
}
