import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { 
  FileSpreadsheet, 
  Download, 
  Upload,
  Plus, 
  Save, 
  ChevronDown, 
  Eraser, 
  Undo2, 
  Redo2,
  Table as TableIcon, 
  Keyboard, 
  ArrowRight, 
  ArrowUpDown,
  Search,
  Check,
  Sparkles,
  Link,
  Coins,
  FileText,
  Filter,
  Loader2, 
  Trash2, 
  Edit2, 
  Calendar, 
  Camera, 
  Scan, 
  Eye, 
  X,
  Columns3,
  SlidersHorizontal,
  RotateCcw,
  CheckSquare,
  Square,
  AlertTriangle,
  ChevronUp,
  ArrowUp,
  ArrowDown,
  Layers,
  CreditCard,
  CheckCircle2,
  Receipt
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { useNavigate } from 'react-router-dom';
import { getVerifiedUserRole } from '../lib/auth';
import { cn, formatINR, getRegisteredSuppliers, getRegisteredBuyerNames, getRegisteredBuyers, sanitizeSupplierName, addDeletedArrivalIds, addDeletedSheetIds, getDeletedSheetIds } from '../lib/utils';
import { getCollectionDocs, setCollectionDoc, deleteCollectionDoc, db, invalidateCollectionCache, autoCreateArrivalEntryForIncomingLog } from '../lib/firebase';
import { doc, writeBatch, collection, query, where, getDocs, getDoc } from 'firebase/firestore';
import ManifestCameraScanner, { ParsedManifestData } from '../components/ManifestCameraScanner';
import BillPhotoModal from '../components/BillPhotoModal';
import ArrivalPaymentModal, { PaymentEntryData } from '../components/ArrivalPaymentModal';
import { recordPaymentClearedForPatti, unmarkPaymentClearedForPatti } from '../utils/pattiBookManager';
import { isDateBeforeNov3, resolveSubOrderNumber, revertArrivalInPlacedOrders } from '../utils/orderOperations';
import { getDeletedArrivalIds } from '../lib/utils';
import ExcelImportModal from '../components/ExcelImportModal';
import ColumnVisibilityModal from '../components/ColumnVisibilityModal';
import ExcelColumnFilter, { FilterCondition as ExcelFilterCondition } from '../components/ExcelColumnFilter';
import { 
  getMonthYearFromDate, 
  getCurrentMonthYearSheetName, 
  getDefaultDateForSheetName, 
  isMeaningfulRow, 
  organizeArrivalSheetsByMonth 
} from '../utils/arrivalSheetsManager';
import { sortArrivalRowsOldestToNewest } from '../utils/excelImportEngine';
import { 
  normalizeDate,
  isValidDate,
  parseDateToObj,
  formatDateDisplay,
  formatDateDDMMYYYY,
  dateToTimestamp,
  computeDaysPending
} from '../utils/dateUtils';
import { 
  COLS_ORDER, 
  getColLetter, 
  getColIndexFromLetter, 
  isFormula, 
  evaluateFormula, 
  shiftFormula, 
  recalculateRowBusinessLogic 
} from '../utils/formulaEngine';

const SUPPLIERS: string[] = [];


const BUYERS: string[] = [];

const BRANDS: string[] = [];

export interface ColumnConfig {
  id: string;
  label: string;
  width: number;
  type: 'text' | 'number' | 'date' | 'select' | 'calc' | 'bill-photo' | 'po-select';
  options?: string[];
  group: string;
  frozen?: boolean;
}

const DEFAULT_COLS: ColumnConfig[] = [
  { id: 'date', label: 'DATE', width: 130, type: 'date', group: 'Meta', frozen: true },
  { id: 'millerName', label: 'SUPPLIER (MILLER)', width: 220, type: 'select', options: SUPPLIERS, group: 'Entity', frozen: true },
  { id: 'place', label: 'PLACE', width: 150, type: 'text', group: 'Meta' },
  { id: 'brand', label: 'BRAND', width: 140, type: 'select', options: BRANDS, group: 'Product' },
  { id: 'partyName', label: 'BUYER (PARTY)', width: 200, type: 'select', options: BUYERS, group: 'Entity' },
  { id: 'noOfDays', label: 'NO. OF DAYS', width: 130, type: 'text', group: 'Logistics' },
  { id: 'noOfDayRec', label: 'PAYMENT STATUS', width: 150, type: 'select', options: ['Not Cleared', 'Cleared'], group: 'Logistics' },
  { id: 'area', label: 'BUYER AREA (SHOP)', width: 160, type: 'text', group: 'Meta' },
  { id: 'billNo', label: 'BILL NO', width: 140, type: 'text', group: 'Meta' },
  { id: 'qty', label: 'QTLS', width: 115, type: 'number', group: 'Weight' },
  { id: 'rate', label: 'Rate', width: 110, type: 'number', group: 'Pricing' },
  { id: 'amount', label: 'Amount', width: 140, type: 'calc', group: 'Pricing' },
  { id: 'lh', label: 'L.H.', width: 100, type: 'number', group: 'Charges' },
  { id: 'cc', label: 'C.C', width: 100, type: 'number', group: 'Charges' },
  { id: 'tds', label: 'TDS', width: 100, type: 'number', group: 'Taxes' },
  { id: 'shortage', label: 'Shortage', width: 110, type: 'number', group: 'Charges' },
  { id: 'diffIn', label: 'Diff. in', width: 110, type: 'number', group: 'Pricing' },
  { id: 'netAmt', label: 'Net Amt', width: 140, type: 'calc', group: 'Pricing' },
  { id: 'chqAm', label: 'chq am', width: 120, type: 'number', group: 'Settlement' },
  { id: 'chqNo', label: 'Ch/DD No.', width: 130, type: 'text', group: 'Settlement' },
  { id: 'chqDt', label: 'CHQ DT', width: 130, type: 'date', group: 'Settlement' },
  { id: 'bank', label: 'bank', width: 150, type: 'text', group: 'Settlement' },
  { id: 'purchaseOrderNo', label: 'purchase order no', width: 240, type: 'po-select', group: 'Fulfillment' }
];

const INITIAL_ROWS = 40;
const ROW_HEIGHT = 40; // Virtual row height in px
const OVERSCAN = 10;   // Buffer rows above and below visible viewport

const MONTH_MAP_LOWER: Record<string, number> = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12
};

export const parseAnyDate = (val: any): Date | null => parseDateToObj(val);

export const formatDateToDDMMYYYY = (val: any): string => formatDateDisplay(val);

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];

const getDefaultDateForSheet = (sheetName: string): string => {
  if (!sheetName) return new Date().toISOString().split('T')[0];
  const clean = sheetName.toLowerCase().trim();
  const yearMatch = clean.match(/\b(20\d\d)\b/);
  const year = yearMatch ? yearMatch[1] : '2026';

  const monthMap: Record<string, string> = {
    jan: '01', january: '01', feb: '02', february: '02', mar: '03', march: '03',
    apr: '04', april: '04', may: '05', may2026: '05', jun: '06', june: '06',
    jul: '07', july: '07', aug: '08', august: '08', sep: '09', september: '09',
    oct: '10', october: '10', nov: '11', november: '11', dec: '12', december: '12'
  };

  for (const [mName, mNum] of Object.entries(monthMap)) {
    if (clean.includes(mName)) {
      return `${year}-${mNum}-01`;
    }
  }

  return new Date().toISOString().split('T')[0];
};

export const monthToNumber = (m: string): string => {
  const map: Record<string, string> = {
    January: '01', February: '02', March: '03', April: '04',
    May: '05', June: '06', July: '07', August: '08',
    September: '09', October: '10', November: '11', December: '12'
  };
  return map[m] || '01';
};

export const getDaysPendingNum = (row: any): number => {
  return computeDaysPending(row?.date, row?.noOfDayRec, row?.chqDt);
};

const generateEmptyArrivalRows = (count = 100, defaultDate?: string): any[] => {
  const d = defaultDate || new Date().toISOString().split('T')[0];
  return Array(count).fill(0).map((_, i) => ({
    id: `row-empty-${Date.now()}-${i}-${Math.random().toString(36).substring(2, 6)}`,
    date: d
  }));
};

export type FilterCondition = ExcelFilterCondition;

export const normalizeRowDaysAndStatus = (row: any) => {
  if (!row) return row;
  let updatedRow = { ...row };

  // Heal corrupted netAmt where previous bug subtracted chqAm and zeroed it out
  const rawAmt = parseFloat(String(updatedRow.amount || 0).replace(/,/g, '')) || 0;
  const rawNet = parseFloat(String(updatedRow.netAmt || 0).replace(/,/g, '')) || 0;
  const rawChq = parseFloat(String(updatedRow.chqAm || 0).replace(/,/g, '')) || 0;
  if (rawAmt > 0 && rawNet === 0 && rawChq > 0 && !updatedRow.isNetAmtManual && !isFormula(updatedRow.netAmt)) {
    const lhVal = parseFloat(String(updatedRow.lh || 0).replace(/,/g, '')) || 0;
    const ccVal = parseFloat(String(updatedRow.cc || 0).replace(/,/g, '')) || 0;
    const tdsVal = parseFloat(String(updatedRow.tds || 0).replace(/,/g, '')) || 0;
    const shortageVal = parseFloat(String(updatedRow.shortage || 0).replace(/,/g, '')) || 0;
    const diffInVal = parseFloat(String(updatedRow.diffIn || 0).replace(/,/g, '')) || 0;
    updatedRow.netAmt = Math.max(0, rawAmt - lhVal - ccVal - tdsVal - shortageVal - diffInVal).toFixed(2);
  }

  const dVal = String(updatedRow.noOfDays ?? '').trim();
  const sVal = String(updatedRow.noOfDayRec ?? '').trim();
  const isDStatus = /^(cleared|clear|paid|pending|not cleared|not-cleared|unpaid)$/i.test(dVal);
  const isSDays = /^\d+\s*days?$/i.test(sVal) || (!isNaN(Number(sVal)) && Number(sVal) > 0 && Number(sVal) < 1000);

  if (isDStatus && isSDays) {
    return {
      ...updatedRow,
      noOfDays: sVal,
      noOfDayRec: /clear|paid/i.test(dVal) ? 'Cleared' : 'Not Cleared'
    };
  } else if (isDStatus && !sVal) {
    return {
      ...updatedRow,
      noOfDays: '',
      noOfDayRec: /clear|paid/i.test(dVal) ? 'Cleared' : 'Not Cleared'
    };
  } else if (isSDays && !dVal) {
    return {
      ...updatedRow,
      noOfDays: sVal
    };
  }
  return updatedRow;
};

export default function ArrivalEntry() {
  const navigate = useNavigate();
  const userRole = getVerifiedUserRole();

  useEffect(() => {
    if (userRole === 'employee') {
      navigate('/employee/dashboard', { replace: true });
    }
  }, [userRole, navigate]);

  if (userRole === 'employee') {
    return null;
  }

  interface Sheet {
    id: string;
    name: string;
    data: any[];
  }

  // Sheets state - Automatically organized into Month + Year sheets; "All Arrivals" is removed
  const [sheets, setSheets] = useState<Sheet[]>(() => {
    const deletedSheetIds = getDeletedSheetIds();
    const isSheetDeleted = (sheet: any) => {
      if (!sheet) return true;
      const sId = String(sheet.id || '').trim().toLowerCase();
      const sName = String(sheet.name || '').trim().toLowerCase();
      const cleanNoPrefix = sId.replace(/^sheet-/, '');
      const sSlug = `sheet-${sName.replace(/[^a-z0-9]/g, '-')}`;
      const unslugged = cleanNoPrefix.replace(/-/g, ' ');
      return deletedSheetIds.has(sId) || 
             deletedSheetIds.has(sName) || 
             deletedSheetIds.has(sSlug) || 
             deletedSheetIds.has(cleanNoPrefix) || 
             deletedSheetIds.has(unslugged);
    };

    let initialSheets: Sheet[] = [];
    const savedSheets = localStorage.getItem('arrival_entry_sheets_v4');
    if (savedSheets) {
      try {
        const parsed = JSON.parse(savedSheets);
        if (Array.isArray(parsed) && parsed.length > 0) {
          initialSheets = parsed.filter(s => !isSheetDeleted(s));
        }
      } catch (e) {}
    }

    if (initialSheets.length === 0) {
      try {
        const fallbackData = JSON.parse(localStorage.getItem('arrival_entry_data_v4') || '[]');
        if (Array.isArray(fallbackData) && fallbackData.length > 0) {
          initialSheets = [{ id: 'sheet-fallback', name: getCurrentMonthYearSheetName(), data: fallbackData }];
        }
      } catch (e) {}
    }

    const organized = organizeArrivalSheetsByMonth(initialSheets, [], INITIAL_ROWS);
    const finalCleanSheets = organized.sheets.filter(s => !isSheetDeleted(s));
    localStorage.setItem('arrival_entry_sheets_v4', JSON.stringify(finalCleanSheets));
    return finalCleanSheets;
  });

  // Automatically determine today's local date and open the corresponding Month + Year sheet
  const [currentSheetId, setCurrentSheetId] = useState<string>(() => {
    const currentMonthYear = getCurrentMonthYearSheetName();
    const found = sheets.find(s => s.name.toLowerCase() === currentMonthYear.toLowerCase());
    return found?.id || sheets[sheets.length - 1]?.id || `sheet-${currentMonthYear.toLowerCase().replace(/[^a-z0-9]/g, '-')}`;
  });

  const currentSheet = useMemo(() => {
    const found = sheets.find(s => s.id === currentSheetId) || sheets[0];
    const defaultDate = found ? getDefaultDateForSheetName(found.name) : new Date().toISOString().split('T')[0];
    const rawData = Array.isArray(found?.data) ? [...found.data] : [];

    // Ensure every sheet always has at least INITIAL_ROWS (40) rows for manual spreadsheet editing
    if (rawData.length < INITIAL_ROWS) {
      const paddingNeeded = INITIAL_ROWS - rawData.length;
      for (let i = 0; i < paddingNeeded; i++) {
        rawData.push({
          id: `row-empty-${Date.now()}-${rawData.length}-${Math.random().toString(36).substring(2, 6)}`,
          date: defaultDate,
          sheetId: found?.id || 'sheet-current',
          sheetName: found?.name || getCurrentMonthYearSheetName()
        });
      }
    }

    return {
      id: found?.id || 'sheet-current',
      name: found?.name || getCurrentMonthYearSheetName(),
      data: rawData
    };
  }, [sheets, currentSheetId]);

  const data = useMemo(() => {
    const raw = Array.isArray(currentSheet?.data) ? currentSheet.data : [];
    return raw.map(normalizeRowDaysAndStatus);
  }, [currentSheet]);

  // Column definitions with user-resizable widths
  const [columns, setColumns] = useState<ColumnConfig[]>(() => {
    try {
      const savedWidths = localStorage.getItem('arrival_entry_col_widths');
      if (savedWidths) {
        const widthsMap = JSON.parse(savedWidths);
        return DEFAULT_COLS.map(c => ({
          ...c,
          width: widthsMap[c.id] || c.width
        }));
      }
    } catch {}
    return DEFAULT_COLS;
  });

  // Column Visibility state
  const [hiddenColIds, setHiddenColIds] = useState<Set<string>>(() => {
    try {
      const saved = localStorage.getItem('arrival_entry_col_visibility');
      if (saved) return new Set(JSON.parse(saved));
    } catch {}
    return new Set<string>();
  });

  const visibleColumns = useMemo(() => {
    return columns.filter(c => !hiddenColIds.has(c.id));
  }, [columns, hiddenColIds]);

  // Excel-style Selection Range
  const [activeCell, setActiveCell] = useState<{ r: number; c: number } | null>({ r: 0, c: 0 });
  const [selectionRange, setSelectionRange] = useState<{
    startR: number;
    startC: number;
    endR: number;
    endC: number;
  } | null>(null);

  const [isEditing, setIsEditing] = useState(false);
  const [editValue, setEditValue] = useState<string>('');
  const editValueRef = useRef<string>('');
  const skipBlurSaveRef = useRef(false);
  const [stakeholdersVersion, setStakeholdersVersion] = useState(0);
  const [formulaBarText, setFormulaBarText] = useState<string>('');
  const isFormulaFocused = useRef(false);

  // Excel Copy-Paste & Drag-to-Fill State
  const [copiedRange, setCopiedRange] = useState<{ startR: number; startC: number; endR: number; endC: number } | null>(null);
  const [dragFillState, setDragFillState] = useState<{
    isDragging: boolean;
    startR: number;
    endR: number;
    startC: number;
    endC: number;
    targetR: number;
  } | null>(null);
  const dragFillStateRef = useRef<typeof dragFillState>(null);
  dragFillStateRef.current = dragFillState;
  const [excelToast, setExcelToast] = useState<string | null>(null);

  // Undo / Redo history stacks
  const [history, setHistory] = useState<any[][]>([]);
  const [redoStack, setRedoStack] = useState<any[][]>([]);

  // Autosave and Firestore sync status
  const [saveStatus, setSaveStatus] = useState<'saved' | 'saving' | 'failed'>('saved');
  const [lastSavedTime, setLastSavedTime] = useState<string>('');
  const dirtyRowIds = useRef<Set<string>>(new Set());

  // Virtualization Scroll State
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(600);
  const [gridKey, setGridKey] = useState(0);
  const gridContainerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<any>(null);
  const formulaInputRef = useRef<HTMLInputElement>(null);

  // Filters & Sorting state
  const [columnFilters, setColumnFilters] = useState<Record<string, FilterCondition>>({});
  const [openFilterColId, setOpenFilterColId] = useState<string | null>(null);
  const [sortConfig, setSortConfig] = useState<{ colId: string; direction: 'asc' | 'desc' } | null>(null);
  const [selectedMonth, setSelectedMonth] = useState<string>('all');
  const [selectedDueArea, setSelectedDueArea] = useState<string>('All');

  // Top Quick Control Bar Filters
  const [quickSearch, setQuickSearch] = useState<string>('');
  const [quickShopLoc, setQuickShopLoc] = useState<string>('All');
  const [quickRoad, setQuickRoad] = useState<string>('All');
  const [quickStatus, setQuickStatus] = useState<string>('All');
  const [quickDaysOp, setQuickDaysOp] = useState<'all' | '>' | '<' | '=' | '>=' | '<=' | 'between'>('all');
  const [quickDaysVal, setQuickDaysVal] = useState<string>('');
  const [quickDaysVal2, setQuickDaysVal2] = useState<string>('');
  // Row flash highlight state for deep navigation
  const [highlightRowId, setHighlightRowId] = useState<string | null>(null);

  // Context Menu for Row Operations
  const [rowContextMenu, setRowContextMenu] = useState<{
    x: number;
    y: number;
    rowIndex: number;
  } | null>(null);

  // Auto-dismiss context menu on outside click, scroll, or escape
  useEffect(() => {
    const handleDismiss = () => setRowContextMenu(null);
    const handleKeyDismiss = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setRowContextMenu(null);
    };
    window.addEventListener('click', handleDismiss);
    window.addEventListener('scroll', handleDismiss, true);
    window.addEventListener('keydown', handleKeyDismiss);
    return () => {
      window.removeEventListener('click', handleDismiss);
      window.removeEventListener('scroll', handleDismiss, true);
      window.removeEventListener('keydown', handleKeyDismiss);
    };
  }, []);

  // Due List PDF Options Modal state
  const [isDueListModalOpen, setIsDueListModalOpen] = useState(false);
  const [selectedDueListRoads, setSelectedDueListRoads] = useState<string[]>([]);
  const [dueListRoadSearch, setDueListRoadSearch] = useState<string>('');
  const [dueListScope, setDueListScope] = useState<'all_sheets' | 'current_sheet'>('all_sheets');
  const [selectedDueListMonths, setSelectedDueListMonths] = useState<string[]>([]);
  const [dueListStatus, setDueListStatus] = useState<'All' | 'Pending' | 'Cleared'>('Pending');
  const [dueListDaysOp, setDueListDaysOp] = useState<'all' | '>' | '<' | '=' | '>=' | '<=' | 'between'>('all');
  const [dueListDaysVal, setDueListDaysVal] = useState<string>('');
  const [dueListDaysVal2, setDueListDaysVal2] = useState<string>('');
  const [dueListSortOrder, setDueListSortOrder] = useState<'buyer_asc' | 'buyer_desc' | 'date_desc' | 'days_desc' | 'amount_desc'>('buyer_asc');

  // Available Months for Due List PDF Filtering (Scans all sheets so user can pick any month from any page)
  const availableDueListMonths = useMemo(() => {
    const monthsMap: Record<string, { key: string; label: string; count: number; timestamp: number }> = {};
    const seenRowKeys = new Set<string>();

    sheets.forEach(sheet => {
      const rows = Array.isArray(sheet?.data) ? sheet.data : [];
      const sName = (sheet.name || '').toLowerCase();
      let sheetMonthKey = '';
      const mIdx = MONTH_NAMES.findIndex(m => sName.includes(m.slice(0, 3).toLowerCase()));
      const yearMatch = sName.match(/\b(20\d\d)\b/);
      const sheetYear = yearMatch ? parseInt(yearMatch[1], 10) : 2026;
      if (mIdx !== -1) {
        sheetMonthKey = `${sheetYear}-${String(mIdx + 1).padStart(2, '0')}`;
        if (!monthsMap[sheetMonthKey]) {
          monthsMap[sheetMonthKey] = {
            key: sheetMonthKey,
            label: `${MONTH_NAMES[mIdx]} ${sheetYear}`,
            count: 0,
            timestamp: new Date(sheetYear, mIdx, 1).getTime()
          };
        }
      }

      rows.forEach(r => {
        if (r && (r.partyName || r.millerName || r.qty || r.amount)) {
          const dedupKey = r.id || `${r.date}_${r.partyName}_${r.billNo || ''}_${r.amount || ''}`;
          if (seenRowKeys.has(dedupKey)) return;
          seenRowKeys.add(dedupKey);

          const d = parseAnyDate(r.date);
          if (d && !isNaN(d.getTime())) {
            const y = d.getFullYear();
            const m = d.getMonth();
            const key = `${y}-${String(m + 1).padStart(2, '0')}`;
            const label = `${MONTH_NAMES[m]} ${y}`;
            if (!monthsMap[key]) {
              monthsMap[key] = { key, label, count: 0, timestamp: new Date(y, m, 1).getTime() };
            }
            monthsMap[key].count++;
          } else if (sheetMonthKey) {
            monthsMap[sheetMonthKey].count++;
          }
        }
      });
    });

    return Object.values(monthsMap).sort((a, b) => b.timestamp - a.timestamp);
  }, [sheets]);

  // Modals
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [isColVisibilityOpen, setIsColVisibilityOpen] = useState(false);
  const [isManifestScannerOpen, setIsManifestScannerOpen] = useState(false);
  const [manifestSuccessToast, setManifestSuccessToast] = useState<string | null>(null);
  const [billPhotoModalState, setBillPhotoModalState] = useState<{
    isOpen: boolean;
    rowIndex: number;
    row: any;
  }>({ isOpen: false, rowIndex: -1, row: null });
  const [paymentModalState, setPaymentModalState] = useState<{
    isOpen: boolean;
    rowIndex: number;
    row: any;
  }>({ isOpen: false, rowIndex: -1, row: null });

  // Export XLS Modal states
  const [isExportModalOpen, setIsExportModalOpen] = useState(false);
  const [exportTab, setExportTab] = useState<'current' | 'merge'>('current');
  const [selectedSheetsForMerge, setSelectedSheetsForMerge] = useState<string[]>([]);

  // Synchronize default selected sheets for merge when opening
  useEffect(() => {
    if (isExportModalOpen) {
      setSelectedSheetsForMerge(sheets.map(s => s.id));
    }
  }, [isExportModalOpen, sheets]);

  // PO Relation match state
  const [placedOrders, setPlacedOrders] = useState<any[]>([]);
  const [poFilterQuery, setPoFilterQuery] = useState('');

  // Stakeholders metadata
  const [dynamicSuppliers, setDynamicSuppliers] = useState<string[]>(() => {
    try {
      const reg = getRegisteredSuppliers();
      if (reg && reg.length > 0) return reg.map(s => s.name);
    } catch {}
    return [];
  });
  const [dynamicBuyers, setDynamicBuyers] = useState<string[]>(() => {
    try {
      const regBuyers = getRegisteredBuyerNames();
      if (regBuyers && regBuyers.length > 0) return regBuyers;
    } catch {}
    return [];
  });
  const [dynamicBrands, setDynamicBrands] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem('product_inventory');
      if (raw) {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) {
          return Array.from(new Set(arr.map((p: any) => (p.name || p.brand)?.trim()).filter(Boolean))).sort();
        }
      }
    } catch {}
    return [];
  });
  const [registeredBuyerRoads, setRegisteredBuyerRoads] = useState<string[]>([]);
  const [inventoryProducts, setInventoryProducts] = useState<any[]>([]);

  // Sheet creation states
  const [isAddSheetModalOpen, setIsAddSheetModalOpen] = useState(false);
  const [createSheetMode, setCreateSheetMode] = useState<'month' | 'custom'>('month');
  const [selectedSheetMonth, setSelectedSheetMonth] = useState<string>('May');
  const [selectedSheetYear, setSelectedSheetYear] = useState<string>('2026');
  const [copyMainEntriesForMonth, setCopyMainEntriesForMonth] = useState<boolean>(true);
  const [newSheetInputName, setNewSheetInputName] = useState('');
  const [sheetToDelete, setSheetToDelete] = useState<Sheet | null>(null);
  const [isDeletingSheet, setIsDeletingSheet] = useState(false);

  // Sync Top Scrollbar
  const topScrollRef = useRef<HTMLDivElement>(null);
  const isSyncingScroll = useRef(false);

  // Column resizing state
  const resizingCol = useRef<{ colId: string; startX: number; startWidth: number } | null>(null);

  // Load Stakeholders and Orders
  useEffect(() => {
    async function loadMeta() {
      try {
        const reg = getRegisteredSuppliers();
        const regBuyers = getRegisteredBuyerNames();
        const supList = reg.map(s => s.name).filter(Boolean);
        const buyerRoadsSet = new Set<string>();

        try {
          const registeredBuyersList = getRegisteredBuyers();
          registeredBuyersList.forEach((b: any) => {
            if (b?.road && String(b.road).trim()) buyerRoadsSet.add(String(b.road).trim());
            if (b?.area && String(b.area).trim()) buyerRoadsSet.add(String(b.area).trim());
          });
        } catch {}

        setDynamicSuppliers(supList);
        setDynamicBuyers(regBuyers);
        setRegisteredBuyerRoads(Array.from(buyerRoadsSet).sort());

        // Load brands from product_inventory (local and cloud)
        const rawInv = localStorage.getItem('product_inventory');
        let invArr: any[] = [];
        if (rawInv) {
          try { invArr = JSON.parse(rawInv); } catch {}
        }
        const cloudInv = await getCollectionDocs('product_inventory').catch(() => []);
        const allProds = [...(Array.isArray(invArr) ? invArr : []), ...(Array.isArray(cloudInv) ? cloudInv : [])];
        setInventoryProducts(allProds);
        const brandsSet = new Set<string>();
        allProds.forEach((p: any) => {
          const b = (p?.name || p?.brand || '').trim();
          if (b && !b.toLowerCase().startsWith('prod-')) brandsSet.add(b);
        });
        setDynamicBrands(Array.from(brandsSet).sort());

        const orders = await getCollectionDocs('placed_orders').catch(() => []);
        setPlacedOrders(orders);
        setStakeholdersVersion(v => v + 1);
      } catch (e) {
        console.warn('Metadata load error in ArrivalEntry:', e);
      }
    }
    loadMeta();

    const handleStakeholdersUpdated = () => {
      setStakeholdersVersion(v => v + 1);
    };
    const handleArrivalDataUpdated = () => {
      try {
        const raw = localStorage.getItem('arrival_entry_sheets_v4');
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed) && parsed.length > 0) {
            setSheets(prev => {
              const organized = organizeArrivalSheetsByMonth(parsed, [], INITIAL_ROWS, currentSheetId);
              return organized.sheets;
            });
          }
        }
      } catch (e) {}
    };
    window.addEventListener('stakeholders-updated', handleStakeholdersUpdated);
    window.addEventListener('arrival-entry-updated', handleArrivalDataUpdated);
    window.addEventListener('storage', handleArrivalDataUpdated);
    return () => {
      window.removeEventListener('stakeholders-updated', handleStakeholdersUpdated);
      window.removeEventListener('arrival-entry-updated', handleArrivalDataUpdated);
      window.removeEventListener('storage', handleArrivalDataUpdated);
    };
  }, []);

  // Track sheets loaded from Firestore in this session to prevent repeated downloads
  const loadedSheetIdsRef = useRef<Set<string>>(new Set());
  // Track document IDs marked for deletion from Firestore
  const deletedDocIdsRef = useRef<Set<string>>(new Set());

  // Load active sheet entries and cloud sheet metadata from Firestore
  useEffect(() => {
    let isMounted = true;
    async function loadSheetData() {
      try {
        const [cloudArrivals, cloudSheetsMeta, deletedSheetsDoc] = await Promise.all([
          getCollectionDocs('arrival_entries').catch(() => []),
          getCollectionDocs('arrival_sheets').catch(() => []),
          getDoc(doc(db, 'app_metadata', 'deleted_arrival_sheets')).catch(() => null)
        ]);
        if (!isMounted) return;

        // Sync tombstones from Firestore app_metadata if present
        if (deletedSheetsDoc && typeof deletedSheetsDoc.data === 'function') {
          const cloudDelIds = deletedSheetsDoc.data()?.ids;
          if (Array.isArray(cloudDelIds) && cloudDelIds.length > 0) {
            addDeletedSheetIds(cloudDelIds);
          }
        }

        const delSheetsSet = getDeletedSheetIds();
        const isSheetDeleted = (sheet: any) => {
          if (!sheet) return true;
          const sId = String(sheet.id || '').trim().toLowerCase();
          const sName = String(sheet.name || '').trim().toLowerCase();
          const cleanNoPrefix = sId.replace(/^sheet-/, '');
          const sSlug = `sheet-${sName.replace(/[^a-z0-9]/g, '-')}`;
          const unslugged = cleanNoPrefix.replace(/-/g, ' ');
          return delSheetsSet.has(sId) || 
                 delSheetsSet.has(sName) || 
                 delSheetsSet.has(sSlug) || 
                 delSheetsSet.has(cleanNoPrefix) || 
                 delSheetsSet.has(unslugged);
        };

        setSheets(prevSheets => {
          let baseSheets = prevSheets;
          const freshLocal = localStorage.getItem('arrival_entry_sheets_v4');
          if (freshLocal) {
            try {
              const parsed = JSON.parse(freshLocal);
              if (Array.isArray(parsed) && parsed.length > 0) {
                const sheetMap = new Map<string, any>();
                parsed.forEach(s => { if (s && s.id) sheetMap.set(s.id, s); });
                baseSheets.forEach(s => {
                  if (s && s.id) {
                    if (!sheetMap.has(s.id)) {
                      sheetMap.set(s.id, s);
                    } else {
                      const localSheet = sheetMap.get(s.id);
                      const combinedRowsMap = new Map<string, any>();
                      (localSheet.data || []).forEach((r: any) => {
                        if (r && r.id && !String(r.id).startsWith('row-empty-')) combinedRowsMap.set(r.id, r);
                      });
                      (s.data || []).forEach((r: any) => {
                        if (r && r.id && !String(r.id).startsWith('row-empty-') && !combinedRowsMap.has(r.id)) {
                          combinedRowsMap.set(r.id, r);
                        }
                      });
                      sheetMap.set(s.id, {
                        ...localSheet,
                        data: [...Array.from(combinedRowsMap.values()), ...(localSheet.data || []).filter((r: any) => String(r.id || '').startsWith('row-empty-'))]
                      });
                    }
                  }
                });
                baseSheets = Array.from(sheetMap.values());
              }
            } catch (e) {}
          }

          const filteredBase = baseSheets.filter(s => !isSheetDeleted(s));
          const organized = organizeArrivalSheetsByMonth(
            filteredBase, 
            cloudArrivals, 
            INITIAL_ROWS, 
            currentSheetId,
            cloudSheetsMeta
          );
          const finalCleanSheets = organized.sheets.filter(s => !isSheetDeleted(s));
          localStorage.setItem('arrival_entry_sheets_v4', JSON.stringify(finalCleanSheets));
          const activeSheet = finalCleanSheets.find(s => s.id === currentSheetId) || finalCleanSheets[0];
          if (activeSheet) {
            localStorage.setItem('arrival_entry_data_v4', JSON.stringify(activeSheet.data));
          }

          // Backfill/seed any local or discovered sheets into Firestore arrival_sheets if missing (NEVER deleted sheets!)
          finalCleanSheets.forEach(s => {
            if (s && s.id && s.name && !isSheetDeleted(s) && !cloudSheetsMeta.some((cm: any) => cm.id === s.id || cm.name?.toLowerCase() === s.name.toLowerCase())) {
              setCollectionDoc('arrival_sheets', s.id, { id: s.id, name: s.name, createdAt: Date.now() }).catch(() => {});
            }
          });

          // Reconcile any arrived orders from placed_orders that might be missing from the sheets
          try {
            const deletedArrivalIds = getDeletedArrivalIds();
            const rawPlaced = localStorage.getItem('placed_orders');
            const placedList: any[] = rawPlaced ? JSON.parse(rawPlaced) : [];
            if (Array.isArray(placedList) && placedList.length > 0) {
              placedList.forEach((order: any) => {
                if (!order) return;
                const poId = String(order.id || '').trim().toLowerCase().replace(/^#/, '');
                const hasSubs = Array.isArray(order.originalOrders) && order.originalOrders.length > 0;
                if (hasSubs) {
                  order.originalOrders.forEach((sub: any, sIdx: number) => {
                    const isSubArrived = Boolean(sub.isArrived === true || sub.status === 'Arrived');
                    const subBill = (sub.actualSupplierBillNo || sub.billNo || '').trim();
                    const subId = String(sub.id || sub.supplierSubOrderNo || `sub-${sIdx}`).trim().toLowerCase();
                    const subParty = String(sub.buyer || order.buyer || '').trim().toLowerCase();

                    // CRITICAL: Skip any sub-order or bill that was deleted by the user!
                    if (deletedArrivalIds.has(subId)) return;
                    if (subBill && deletedArrivalIds.has(subBill.toLowerCase())) return;
                    if (poId && subBill && deletedArrivalIds.has(`${poId}_${subBill.toLowerCase()}`)) return;
                    if (poId && subId && deletedArrivalIds.has(`${poId}_${subId}`)) return;
                    if (poId && subParty && deletedArrivalIds.has(`${poId}_${subParty}`)) return;

                    if (isSubArrived && subBill) {
                      const exists = organized.sheets.some(s => 
                        Array.isArray(s.data) && s.data.some(r => 
                          isMeaningfulRow(r) && (
                            (r.subOrderId && (String(r.subOrderId).toLowerCase() === subId || r.subOrderId === `sub-${sIdx}`)) ||
                            (r.billNo && String(r.billNo).trim().toLowerCase() === subBill.toLowerCase())
                          )
                        )
                      );
                      if (!exists) {
                        autoCreateArrivalEntryForIncomingLog(order.id, order, undefined, undefined, { [sub.id || `sub-${sIdx}`]: subBill }, undefined, sub.id || `sub-${sIdx}`).catch(() => {});
                      }
                    }
                  });
                } else if (order.status === 'Arrived' && (order.actualSupplierBillNo || order.billNo)) {
                  const bill = (order.actualSupplierBillNo || order.billNo).trim();
                  const party = String(order.buyer || '').trim().toLowerCase();

                  // CRITICAL: Skip any order or bill that was deleted by the user!
                  if (poId && deletedArrivalIds.has(poId)) return;
                  if (bill && deletedArrivalIds.has(bill.toLowerCase())) return;
                  if (poId && bill && deletedArrivalIds.has(`${poId}_${bill.toLowerCase()}`)) return;
                  if (poId && party && deletedArrivalIds.has(`${poId}_${party}`)) return;

                  const exists = organized.sheets.some(s => 
                    Array.isArray(s.data) && s.data.some(r => 
                      isMeaningfulRow(r) && (
                        (r.purchaseOrderNo && String(r.purchaseOrderNo).trim().toUpperCase() === String(order.id).trim().toUpperCase().replace(/^#/, '')) ||
                        (r.billNo && String(r.billNo).trim().toLowerCase() === bill.toLowerCase())
                      )
                    )
                  );
                  if (!exists) {
                    autoCreateArrivalEntryForIncomingLog(order.id, order, undefined, undefined, bill).catch(() => {});
                  }
                }
              });
            }
          } catch (reconcileErr) {
            console.warn("Error reconciling arrived orders:", reconcileErr);
          }

          return organized.sheets;
        });
      } catch (e) {
        console.warn('ArrivalEntry Firestore sheet load notice:', e);
      }
    }

    loadSheetData();
    return () => { isMounted = false; };
  }, []);

  // Automatically navigate to the sheet and highlight the bill/PO when coming from Placed Orders or Pending Loadings
  useEffect(() => {
    const urlParams = new URLSearchParams(window.location.search);
    const urlPo = urlParams.get('po') || urlParams.get('bill');
    const targetBill = sessionStorage.getItem('goto_arrival_bill') || urlPo;
    if (!targetBill) return;

    const norm = targetBill.trim().toLowerCase().replace(/^#/, '');

    // Check if the bill/PO is in any sheet
    const matchingSheet = sheets.find(s => 
      Array.isArray(s.data) && s.data.some(r => {
        if (!isMeaningfulRow(r)) return false;
        const rBill = String(r.billNo || '').trim().toLowerCase().replace(/^#/, '');
        const rPo = String(r.purchaseOrderNo || '').trim().toLowerCase().replace(/^#/, '');
        const rMainPo = String(r.mainPoNo || '').trim().toLowerCase().replace(/^#/, '');
        const rSubId = String(r.subOrderId || '').trim().toLowerCase().replace(/^#/, '');
        const rId = String(r.id || '').trim().toLowerCase().replace(/^#/, '');
        return rBill === norm || rPo === norm || rMainPo === norm || rSubId === norm || rId.includes(norm);
      })
    );

    const sheetToUse = matchingSheet || sheets.find(s => s.id === currentSheetId) || sheets[0];

    if (matchingSheet && matchingSheet.id !== currentSheetId) {
      setCurrentSheetId(matchingSheet.id);
    }

    // Clear any leftover search text to guarantee the full spreadsheet grid is shown
    setQuickSearch('');

    // Locate the row inside the target sheet's data
    if (sheetToUse && Array.isArray(sheetToUse.data)) {
      const rowIdx = sheetToUse.data.findIndex(r => {
        if (!isMeaningfulRow(r)) return false;
        const rBill = String(r.billNo || '').trim().toLowerCase().replace(/^#/, '');
        const rPo = String(r.purchaseOrderNo || '').trim().toLowerCase().replace(/^#/, '');
        const rMainPo = String(r.mainPoNo || '').trim().toLowerCase().replace(/^#/, '');
        const rSubId = String(r.subOrderId || '').trim().toLowerCase().replace(/^#/, '');
        const rId = String(r.id || '').trim().toLowerCase().replace(/^#/, '');
        return rBill === norm || rPo === norm || rMainPo === norm || rSubId === norm || rId.includes(norm);
      });

      if (rowIdx !== -1) {
        const foundRow = sheetToUse.data[rowIdx];
        if (foundRow?.id) {
          setHighlightRowId(foundRow.id);
          setTimeout(() => setHighlightRowId(null), 4000);
        }

        const billColIdx = Math.max(0, visibleColumns.findIndex(c => c.id === 'billNo'));
        const colIdx = billColIdx !== -1 ? billColIdx : 5;
        setActiveCell({ r: rowIdx, c: colIdx });
        setSelectionRange({ startR: rowIdx, startC: 0, endR: rowIdx, endC: visibleColumns.length - 1 });
        sessionStorage.removeItem('goto_arrival_bill');
      }
    }
  }, [sheets, currentSheetId, visibleColumns]);

  // Set Data Helper (updates local state & marks dirty)
  const setData = useCallback((newDataOrFn: any[] | ((prev: any[]) => any[])) => {
    setSheets(prevSheets => {
      const updated = prevSheets.map(s => {
        if (s.id === currentSheetId) {
          const resolved = typeof newDataOrFn === 'function' ? newDataOrFn(s.data) : newDataOrFn;
          return { ...s, data: resolved };
        }
        return s;
      });
      localStorage.setItem('arrival_entry_sheets_v4', JSON.stringify(updated));
      const activeSheet = updated.find(s => s.id === currentSheetId);
      if (activeSheet) {
        localStorage.setItem('arrival_entry_data_v4', JSON.stringify(activeSheet.data));
      }
      return updated;
    });
  }, [currentSheetId]);

  // Undo / Redo actions
  const saveToHistory = useCallback(() => {
    setHistory(prev => [data, ...prev].slice(0, 40));
    setRedoStack([]);
  }, [data]);

  const handleUndo = useCallback(() => {
    if (history.length > 0) {
      const [last, ...rest] = history;
      setRedoStack(prev => [data, ...prev]);
      setData(last);
      setHistory(rest);
    }
  }, [history, data, setData]);

  const handleRedo = useCallback(() => {
    if (redoStack.length > 0) {
      const [next, ...rest] = redoStack;
      setHistory(prev => [data, ...prev]);
      setData(next);
      setRedoStack(rest);
    }
  }, [redoStack, data, setData]);

  // Debounced Autosave for Dirty Rows & Deletions
  useEffect(() => {
    if (dirtyRowIds.current.size === 0 && deletedDocIdsRef.current.size === 0) return;

    setSaveStatus('saving');
    const timer = setTimeout(async () => {
      try {
        const dirtyIds = new Set(dirtyRowIds.current);
        const rowsToSave = data.filter(r => r && r.id && dirtyIds.has(r.id));
        const meaningfulRows = rowsToSave.filter(r => isMeaningfulRow(r));
        const emptiedRows = rowsToSave.filter(r => !isMeaningfulRow(r) && r && r.id && !String(r.id).startsWith('row-empty-'));

        emptiedRows.forEach(r => {
          deletedDocIdsRef.current.add(String(r.id));
        });

        const batch = writeBatch(db);
        let hasOps = false;

        // 1. Delete rows that were emptied or deleted
        if (deletedDocIdsRef.current.size > 0) {
          deletedDocIdsRef.current.forEach(delId => {
            if (delId && !delId.startsWith('row-empty-')) {
              batch.delete(doc(db, 'arrival_entries', delId));
              hasOps = true;
            }
          });
          deletedDocIdsRef.current.clear();
        }

        // 2. Save meaningful rows - preserve exact unique row.id to prevent collision
        if (meaningfulRows.length > 0) {
          meaningfulRows.forEach((row, idx) => {
            const existingId = row.id && !String(row.id).startsWith('row-empty-') ? String(row.id).replace(/^#/, '') : null;
            const cleanBill = row.billNo ? String(row.billNo).trim().replace(/[^a-zA-Z0-9_-]/g, '') : '';
            const docId = existingId || (cleanBill ? `row-${currentSheetId}-${cleanBill}-${idx + 1}` : `row-${currentSheetId}-${idx + 1}-${Date.now()}`);
            const docRef = doc(db, 'arrival_entries', docId);
            batch.set(docRef, { ...row, id: docId, sheetId: currentSheetId, sheetName: currentSheet.name, lastUpdated: Date.now() }, { merge: true });
            hasOps = true;
          });
        }

        if (hasOps) {
          await batch.commit();
          invalidateCollectionCache('arrival_entries');
        }

        dirtyRowIds.current.clear();
        setSaveStatus('saved');
        const now = new Date();
        setLastSavedTime(`${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}`);
        try {
          window.dispatchEvent(new CustomEvent('arrival-entry-updated'));
        } catch (e) {}
      } catch (err) {
        console.error('Autosave batch commit error:', err);
        setSaveStatus('failed');
      }
    }, 1500);

    return () => clearTimeout(timer);
  }, [data, currentSheetId, currentSheet.name]);

  // Handle cell edit commit - supports rowId string or row index number
  const handleUpdateCell = useCallback((rowIdentifier: string | number, colId: string, val: any) => {
    saveToHistory();
    const newData = [...data];
    let idx = -1;
    if (typeof rowIdentifier === 'string') {
      idx = newData.findIndex(r => r && r.id === rowIdentifier);
    }
    if (idx === -1 && typeof rowIdentifier === 'number') {
      idx = rowIdentifier;
    }
    if (idx === -1 || !newData[idx]) return;

    let row = { ...newData[idx], [colId]: val, lastUpdated: Date.now() };

    // Auto-fill delivery area/road if buyer was selected and area is currently blank
    if (colId === 'partyName' && val) {
      try {
        const regBuyers = getRegisteredBuyers();
        const match = regBuyers.find(b => b?.name && b.name.trim().toLowerCase() === String(val).trim().toLowerCase());
        if (match && (!row.area || !String(row.area).trim())) {
          if (match.road && String(match.road).trim()) row.area = String(match.road).trim();
          else if ((match as any).area && String((match as any).area).trim()) row.area = String((match as any).area).trim();
        }
      } catch {}
    }

    // Auto-fill order details if supplier sub-order reference was selected
    if (colId === 'purchaseOrderNo' && val) {
      try {
        const searchVal = String(val).trim().toUpperCase();
        let matchedSub: any = null;
        let parentOrder: any = null;

        // 1. Search in placedOrders sub-orders
        for (const o of placedOrders) {
          if (Array.isArray(o?.originalOrders)) {
            for (let sIdx = 0; sIdx < o.originalOrders.length; sIdx++) {
              const sub = o.originalOrders[sIdx];
              const sRef = sub?.supplierSubOrderNo || resolveSubOrderNumber(sub, sIdx, o.supplier);
              if (
                String(sRef || '').trim().toUpperCase() === searchVal ||
                String(sub?.subOrderNo || '').trim().toUpperCase() === searchVal ||
                String(sub?.id || '').trim().toUpperCase() === searchVal
              ) {
                matchedSub = sub;
                parentOrder = o;
                break;
              }
            }
          }
          if (matchedSub) break;
        }

        // 2. Search in procurement_requests if not found in placedOrders
        if (!matchedSub) {
          try {
            const savedProc = JSON.parse(localStorage.getItem('procurement_requests') || '[]');
            if (Array.isArray(savedProc)) {
              matchedSub = savedProc.find((p: any) => 
                String(p.supplierSubOrderNo || '').trim().toUpperCase() === searchVal ||
                String(p.subOrderNo || '').trim().toUpperCase() === searchVal ||
                String(p.id || '').trim().toUpperCase() === searchVal
              );
            }
          } catch {}
        }

        if (matchedSub) {
          const sup = matchedSub.supplier || parentOrder?.supplier || '';
          const buyer = matchedSub.buyer || parentOrder?.buyer || '';
          const brand = matchedSub.brand || matchedSub.product || parentOrder?.brand || parentOrder?.product || '';
          const qty = Number(matchedSub.qty) || 0;
          const rate = Number(matchedSub.rate) || 0;

          if ((!row.millerName || !String(row.millerName).trim()) && sup) {
            row.millerName = sup;
          }
          if ((!row.partyName || !String(row.partyName).trim()) && buyer) {
            row.partyName = buyer;
            try {
              const regBuyers = getRegisteredBuyers();
              const match = regBuyers.find(b => b?.name && b.name.trim().toLowerCase() === String(buyer).trim().toLowerCase());
              if (match && (!row.area || !String(row.area).trim())) {
                if (match.road && String(match.road).trim()) row.area = String(match.road).trim();
                else if ((match as any).area && String((match as any).area).trim()) row.area = String((match as any).area).trim();
              }
            } catch {}
          }
          if ((!row.brand || !String(row.brand).trim()) && brand) {
            row.brand = brand;
          }
          if ((!row.rateQty || Number(row.rateQty) === 0) && qty > 0) {
            row.rateQty = qty;
          }
          if ((!row.rateRate || Number(row.rateRate) === 0) && rate > 0) {
            row.rateRate = rate;
          }
        }
      } catch (err) {
        console.warn('Error auto-filling from purchaseOrderNo:', err);
      }
    }

    // Standard business calculations if not overridden by explicit formula
    row = recalculateRowBusinessLogic(row, colId);

    newData[idx] = row;
    if (row.id) dirtyRowIds.current.add(row.id);
    setData(newData);
  }, [data, saveToHistory, setData]);

  // Handle Payment Entry Save from Modal
  const handleSavePaymentEntry = useCallback((payData: PaymentEntryData) => {
    if (!paymentModalState.row) return;

    saveToHistory();
    const targetRow = paymentModalState.row;
    const targetId = targetRow.id || paymentModalState.rowIndex;

    const nextData = [...data];
    let idx = -1;
    if (typeof targetId === 'string') {
      idx = nextData.findIndex(r => r && r.id === targetId);
    }
    if (idx === -1 && typeof targetId === 'number') {
      idx = targetId;
    }
    if (idx === -1 || !nextData[idx]) return;

    const isCleared = payData.status === 'Cleared';
    let updatedRow = {
      ...nextData[idx],
      noOfDayRec: payData.status,
      noOfDays: isCleared ? 'Cleared' : (nextData[idx].noOfDays === 'Cleared' ? '' : nextData[idx].noOfDays),
      chqAm: payData.amount > 0 ? payData.amount : '',
      chqNo: payData.chqNo || '',
      chqDt: payData.chqDt || '',
      bank: payData.bank || '',
      lastUpdated: Date.now()
    };

    // Update deductions if provided
    if (payData.shortage !== undefined) updatedRow.shortage = payData.shortage > 0 ? payData.shortage : '';
    if (payData.tds !== undefined) updatedRow.tds = payData.tds > 0 ? payData.tds : '';
    if (payData.diffIn !== undefined) updatedRow.diffIn = payData.diffIn > 0 ? payData.diffIn : '';
    if (payData.lh !== undefined) updatedRow.lh = payData.lh > 0 ? payData.lh : '';
    if (payData.cc !== undefined) updatedRow.cc = payData.cc > 0 ? payData.cc : '';

    // Business recalculation for amount, netAmt
    updatedRow = recalculateRowBusinessLogic(updatedRow, 'paymentEntry');

    nextData[idx] = updatedRow;
    if (updatedRow.id) dirtyRowIds.current.add(updatedRow.id);
    setData(nextData);

    // Sync with Patti Book
    try {
      if (isCleared) {
        recordPaymentClearedForPatti({
          sourceType: 'arrival_entry',
          sourceId: updatedRow.id || String(idx),
          sheetId: currentSheetId,
          sheetIndex: idx,
          clearedDate: payData.chqDt || new Date().toISOString().split('T')[0],
          millerName: updatedRow.millerName,
          partyName: updatedRow.partyName,
          billNo: updatedRow.billNo,
          amount: parseFloat(updatedRow.netAmt) || parseFloat(updatedRow.amount) || payData.amount,
          chqAm: payData.amount,
          chqNo: payData.chqNo,
          chqDt: payData.chqDt,
          bank: payData.bank,
          rawRow: updatedRow
        });
      } else {
        const pattiId = `patti-arr-${currentSheetId || 'def'}-${updatedRow.id || idx}`;
        unmarkPaymentClearedForPatti(pattiId);
      }
    } catch (e) {
      console.warn('Patti registry sync error:', e);
    }

    setPaymentModalState({ isOpen: false, rowIndex: -1, row: null });
  }, [paymentModalState, data, saveToHistory, setData, currentSheetId]);

  // Unique dropdown option sets for Quick Controls, Autocomplete, and Due List PDF
  // DELIVERY ROADS ARE COMMON FOR THE CANVASSING BUSINESS ACROSS ALL MONTHS:
  // We scan ALL sheets in the workbook + active sheet + registered buyers,
  // ensuring that being on the October page (or any month page) still shows all business roads!
  const uniqueShopLocations = useMemo(() => {
    const set = new Set<string>();
    sheets.forEach(sh => {
      (sh.data || []).forEach(r => {
        if (r?.area && String(r.area).trim()) {
          set.add(String(r.area).trim());
        }
      });
    });
    data.forEach(r => {
      if (r?.area && String(r.area).trim()) {
        set.add(String(r.area).trim());
      }
    });
    registeredBuyerRoads.forEach(r => {
      if (r && String(r).trim()) set.add(String(r).trim());
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [sheets, data, registeredBuyerRoads]);

  const uniqueRoads = useMemo(() => {
    const set = new Set<string>();
    // 1. Scan all sheets across the workbook
    sheets.forEach(sh => {
      (sh.data || []).forEach(r => {
        if (r?.road && String(r.road).trim()) {
          set.add(String(r.road).trim());
        }
        if (r?.area && String(r.area).trim()) {
          set.add(String(r.area).trim());
        }
      });
    });
    // 2. Scan active sheet
    data.forEach(r => {
      if (r?.road && String(r.road).trim()) {
        set.add(String(r.road).trim());
      }
      if (r?.area && String(r.area).trim()) {
        set.add(String(r.area).trim());
      }
    });
    // 3. Scan registered buyer roads
    registeredBuyerRoads.forEach(r => {
      if (r && String(r).trim()) set.add(String(r).trim());
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [sheets, data, registeredBuyerRoads]);

  // Dynamic Option Lists for Dropdowns across all columns
  // Derived strictly from registered entities in Users Registry so no random/test values appear
  const allAvailableSuppliers = useMemo(() => {
    const set = new Set<string>();
    try {
      getRegisteredSuppliers().forEach(s => {
        if (s?.name && String(s.name).trim()) set.add(String(s.name).trim());
      });
    } catch {}
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [stakeholdersVersion]);

  const allAvailableBuyers = useMemo(() => {
    const set = new Set<string>();
    try {
      getRegisteredBuyerNames().forEach(b => {
        if (b && String(b).trim()) set.add(String(b).trim());
      });
    } catch {}
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [stakeholdersVersion]);

  const allAvailableBrands = useMemo(() => {
    const set = new Set<string>();
    dynamicBrands.forEach(b => { if (b && String(b).trim()) set.add(String(b).trim()); });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [dynamicBrands]);

  const allAvailablePOs = useMemo(() => {
    const set = new Set<string>();

    const isValidSubRef = (ref?: string) => {
      if (!ref || typeof ref !== 'string') return false;
      const clean = ref.trim().toUpperCase();
      return /^[A-Z]{2,6}-\d{4}$/.test(clean) && !/^(MO|SO|OD|PO|TC)-/.test(clean);
    };

    // 1. Placed orders: extract supplier-specific sub-orders
    placedOrders.forEach(o => {
      if (isDateBeforeNov3(o?.date || o?.createdAt)) return;
      if (Array.isArray(o?.originalOrders) && o.originalOrders.length > 0) {
        o.originalOrders.forEach((sub: any, sIdx: number) => {
          const sRef = sub?.supplierSubOrderNo || resolveSubOrderNumber(sub, sIdx, o.supplier);
          if (isValidSubRef(sRef)) {
            set.add(sRef.trim().toUpperCase());
          }
        });
      } else if (isValidSubRef(o?.supplierSubOrderNo)) {
        set.add(o.supplierSubOrderNo.trim().toUpperCase());
      }
    });

    // 2. Approved procurement requests
    try {
      const savedProc = JSON.parse(localStorage.getItem('procurement_requests') || '[]');
      if (Array.isArray(savedProc)) {
        savedProc.forEach((p: any) => {
          if (isDateBeforeNov3(p?.date || p?.createdAt)) return;
          const sRef = p?.supplierSubOrderNo || (p?.status === 'Approved' ? p?.subOrderNo : null);
          if (isValidSubRef(sRef)) {
            set.add(sRef.trim().toUpperCase());
          }
        });
      }
    } catch {}

    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [placedOrders]);

  const getColumnDropdownOptions = useCallback((colId: string, row?: any) => {
    if (colId === 'millerName') return allAvailableSuppliers;
    if (colId === 'partyName') return allAvailableBuyers;
    if (colId === 'brand') {
      if (row?.millerName && inventoryProducts.length > 0) {
        const rowSup = String(row.millerName).trim().toLowerCase();
        const matchingBrands = inventoryProducts
          .filter((p: any) => {
            const pSup = String(p.supplier || p.supplierName || p.millerName || '').trim().toLowerCase();
            return pSup === rowSup || pSup.includes(rowSup) || rowSup.includes(pSup);
          })
          .map((p: any) => (p.name || p.brand || '').trim())
          .filter(Boolean);
        if (matchingBrands.length > 0) {
          return Array.from(new Set(matchingBrands)).sort((a, b) => a.localeCompare(b));
        }
      }
      return allAvailableBrands;
    }
    if (colId === 'noOfDayRec') return ['Not Cleared', 'Cleared'];
    if (colId === 'purchaseOrderNo') return allAvailablePOs;
    const col = visibleColumns.find(c => c.id === colId);
    return col?.options || [];
  }, [allAvailableSuppliers, allAvailableBuyers, allAvailableBrands, allAvailablePOs, visibleColumns, inventoryProducts]);

  // When filtering by a road in the current sheet, find how many matching entries exist in other sheets
  const otherSheetsWithQuickRoad = useMemo(() => {
    if (quickRoad === 'All') return [];
    const target = quickRoad.toLowerCase().trim();
    const matches: { sheetId: string; sheetName: string; count: number }[] = [];
    sheets.forEach(sh => {
      if (sh.id !== currentSheetId) {
        let count = 0;
        (sh.data || []).forEach(r => {
          const roadVal = r?.road ? String(r.road).trim().toLowerCase() : '';
          const areaVal = r?.area ? String(r.area).trim().toLowerCase() : '';
          if (roadVal === target || areaVal === target) count++;
        });
        if (count > 0) matches.push({ sheetId: sh.id, sheetName: sh.name, count });
      }
    });
    return matches;
  }, [sheets, currentSheetId, quickRoad]);

  const hasActiveQuickFilters = useMemo(() => {
    return (
      quickSearch.trim() !== '' ||
      quickShopLoc !== 'All' ||
      quickRoad !== 'All' ||
      quickStatus !== 'All' ||
      quickDaysOp !== 'all' ||
      Object.keys(columnFilters).length > 0 ||
      selectedDueArea !== 'All'
    );
  }, [quickSearch, quickShopLoc, quickRoad, quickStatus, quickDaysOp, columnFilters, selectedDueArea]);

  const handleClearQuickFilters = useCallback(() => {
    setQuickSearch('');
    setQuickShopLoc('All');
    setQuickRoad('All');
    setQuickStatus('All');
    setQuickDaysOp('all');
    setQuickDaysVal('');
    setQuickDaysVal2('');
    setColumnFilters({});
    setSelectedDueArea('All');
  }, []);

  // Filtered & Sorted Data Memo (UNDERLYING DATA IS NEVER MODIFIED)
  const filteredData = useMemo(() => {
    let result = [...data];

    // 1. Month tab filter
    if (selectedMonth !== 'all') {
      result = result.filter(row => {
        if (!row || !row.date) return false;
        return row.date.startsWith(selectedMonth);
      });
    }

    // 2. Buyer Area quick filter
    if (selectedDueArea !== 'All') {
      result = result.filter(row => {
        return row && row.area && String(row.area).trim() === selectedDueArea;
      });
    }

    // 3. Quick Control: Search (partyName, millerName, billNo, road, area, place)
    if (quickSearch.trim()) {
      const q = quickSearch.trim().toLowerCase();
      result = result.filter(row => {
        if (!row) return false;
        const p = String(row.partyName || '').toLowerCase();
        const m = String(row.millerName || '').toLowerCase();
        const b = String(row.billNo || '').toLowerCase();
        const r = String(row.road || '').toLowerCase();
        const a = String(row.area || '').toLowerCase();
        const pl = String(row.place || '').toLowerCase();
        return p.includes(q) || m.includes(q) || b.includes(q) || r.includes(q) || a.includes(q) || pl.includes(q);
      });
    }

    // 4. Quick Control: Shop Loc (Buyer Area)
    if (quickShopLoc !== 'All') {
      result = result.filter(row => row && row.area && String(row.area).trim() === quickShopLoc);
    }

    // 5. Quick Control: Road
    if (quickRoad !== 'All') {
      result = result.filter(row => {
        if (!row) return false;
        const roadVal = row.road ? String(row.road).trim() : '';
        const areaVal = row.area ? String(row.area).trim() : '';
        return roadVal === quickRoad || areaVal === quickRoad;
      });
    }

    // 6. Quick Control: Status
    if (quickStatus === 'Not Cleared') {
      result = result.filter(row => !/^(cleared|clear|paid)$/i.test(String(row?.noOfDayRec || '').trim()));
    } else if (quickStatus === 'Cleared') {
      result = result.filter(row => /^(cleared|clear|paid)$/i.test(String(row?.noOfDayRec || '').trim()));
    }

    // 7. Quick Control: Days Pending
    if (quickDaysOp !== 'all') {
      const v1 = parseFloat(quickDaysVal);
      const v2 = parseFloat(quickDaysVal2);
      if (!isNaN(v1)) {
        result = result.filter(row => {
          if (!row) return false;
          const days = getDaysPendingNum(row);
          switch (quickDaysOp) {
            case '>': return days > v1;
            case '<': return days < v1;
            case '=': return days === v1;
            case '>=': return days >= v1;
            case '<=': return days <= v1;
            case 'between': {
              if (isNaN(v2)) return days >= v1;
              const min = Math.min(v1, v2);
              const max = Math.max(v1, v2);
              return days >= min && days <= max;
            }
            default: return true;
          }
        });
      }
    }

    // 8. Multi-column simultaneous filters with Excel/Google Sheets behavior
    Object.entries(columnFilters).forEach(([colId, filter]) => {
      if (!filter) return;
      const colDef = columns.find(c => c.id === colId);
      const colType = colDef?.type || (colId === 'noOfDays' ? 'number' : 'text');

      result = result.filter(row => {
        if (!row) return false;
        const rawVal = colId === 'noOfDays' ? getDaysPendingNum(row) : row[colId];

        // A. Filter by Values: Unique value checkbox selection
        if (filter.selectedValues && Array.isArray(filter.selectedValues)) {
          const isBlank = rawVal === undefined || rawVal === null || String(rawVal).trim() === '';
          const key = isBlank ? '__BLANK__' : String(rawVal).trim();
          if (!filter.selectedValues.includes(key)) {
            return false;
          }
        }

        // B. Filter by Condition: Type-specific operator rule
        if (filter.operator && filter.operator !== 'none') {
          const op = filter.operator;
          const v1 = filter.value !== undefined ? String(filter.value).trim() : '';
          const v2 = filter.value2 !== undefined ? String(filter.value2).trim() : '';

          if (colType === 'date') {
            const rowD = parseAnyDate(rawVal);
            if (op === 'blank') return !rowD;
            if (op === 'notBlank') return !!rowD;
            if (!rowD) return false;

            rowD.setHours(0, 0, 0, 0);
            const tDate1 = parseAnyDate(v1);
            if (!tDate1) return true;
            tDate1.setHours(0, 0, 0, 0);

            const time = rowD.getTime();
            const t1 = tDate1.getTime();

            switch (op) {
              case 'equals': return time === t1;
              case 'before': return time < t1;
              case 'after': return time > t1;
              case 'onOrBefore': return time <= t1;
              case 'onOrAfter': return time >= t1;
              case 'between': {
                const tDate2 = parseAnyDate(v2);
                if (!tDate2) return time >= t1;
                tDate2.setHours(0, 0, 0, 0);
                const t2 = tDate2.getTime();
                const min = Math.min(t1, t2);
                const max = Math.max(t1, t2);
                return time >= min && time <= max;
              }
              default: return true;
            }
          } else if (colType === 'number' || colType === 'calc') {
            const num = parseFloat(String(rawVal ?? '').replace(/,/g, ''));
            const isNumNaN = isNaN(num);
            if (op === 'blank') return rawVal === undefined || rawVal === null || String(rawVal).trim() === '' || isNumNaN;
            if (op === 'notBlank') return !isNumNaN;
            if (isNumNaN) return false;

            const targetNum = parseFloat(v1);
            if (isNaN(targetNum)) return true;

            switch (op) {
              case 'equals': return num === targetNum;
              case 'notEquals': return num !== targetNum;
              case 'gt': return num > targetNum;
              case 'lt': return num < targetNum;
              case 'gte': return num >= targetNum;
              case 'lte': return num <= targetNum;
              case 'between': {
                const targetNum2 = parseFloat(v2);
                if (isNaN(targetNum2)) return num >= targetNum;
                const min = Math.min(targetNum, targetNum2);
                const max = Math.max(targetNum, targetNum2);
                return num >= min && num <= max;
              }
              default: return true;
            }
          } else {
            // Text comparison
            const str = String(rawVal ?? '').trim().toLowerCase();
            const target = v1.toLowerCase();
            const isBlank = rawVal === undefined || rawVal === null || String(rawVal).trim() === '';

            switch (op) {
              case 'blank': return isBlank;
              case 'notBlank': return !isBlank;
              case 'equals': return !isBlank && str === target;
              case 'notEquals': return isBlank || str !== target;
              case 'contains': return !isBlank && str.includes(target);
              case 'notContains': return isBlank || !str.includes(target);
              case 'startsWith': return !isBlank && str.startsWith(target);
              case 'endsWith': return !isBlank && str.endsWith(target);
              default: return true;
            }
          }
        }

        return true;
      });
    });

    // 9. Multi-column sorting
    if (sortConfig) {
      result.sort((a, b) => {
        const valA = a ? a[sortConfig.colId] : '';
        const valB = b ? b[sortConfig.colId] : '';

        // Date comparison
        const colConfig = visibleColumns.find(c => c.id === sortConfig.colId);
        if (colConfig?.type === 'date' || sortConfig.colId === 'date' || sortConfig.colId === 'chqDt') {
          const timeA = dateToTimestamp(valA);
          const timeB = dateToTimestamp(valB);
          if (timeA !== timeB) {
            return sortConfig.direction === 'asc' ? timeA - timeB : timeB - timeA;
          }
        }

        // Number comparison
        const numA = parseFloat(String(valA).replace(/,/g, ''));
        const numB = parseFloat(String(valB).replace(/,/g, ''));
        if (!isNaN(numA) && !isNaN(numB)) {
          return sortConfig.direction === 'asc' ? numA - numB : numB - numA;
        }

        // String comparison
        return sortConfig.direction === 'asc'
          ? String(valA ?? '').localeCompare(String(valB ?? ''))
          : String(valB ?? '').localeCompare(String(valA ?? ''));
      });
    }

    return result;
  }, [
    data,
    selectedMonth,
    selectedDueArea,
    quickSearch,
    quickShopLoc,
    quickRoad,
    quickStatus,
    quickDaysOp,
    quickDaysVal,
    quickDaysVal2,
    columnFilters,
    sortConfig,
    visibleColumns
  ]);

  // Virtualization Calculations
  const totalRowsCount = filteredData.length;
  const startIndex = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const endIndex = Math.min(totalRowsCount, Math.ceil((scrollTop + viewportHeight) / ROW_HEIGHT) + OVERSCAN);
  const visibleRows = useMemo(() => {
    return filteredData.slice(startIndex, endIndex);
  }, [filteredData, startIndex, endIndex]);

  const topSpacerHeight = startIndex * ROW_HEIGHT;
  const bottomSpacerHeight = Math.max(0, (totalRowsCount - endIndex) * ROW_HEIGHT);

  // Total Grid Width
  const totalTableWidth = useMemo(() => {
    return visibleColumns.reduce((acc, c) => acc + c.width, 48); // 48px for row header index
  }, [visibleColumns]);

  // Start / Stop Editing
  const startEditing = useCallback((r: number, c: number) => {
    const col = visibleColumns[c];
    if (!col) return;
    const targetRow = filteredData[r];
    if (col.id === 'billPhoto') {
      setBillPhotoModalState({ isOpen: true, rowIndex: r, row: targetRow });
      return;
    }
    if (col.id === 'noOfDayRec') {
      setPaymentModalState({ isOpen: true, rowIndex: r, row: targetRow });
      return;
    }

    skipBlurSaveRef.current = false;
    setActiveCell({ r, c });
    setSelectionRange({ startR: r, startC: c, endR: r, endC: c });
    setIsEditing(true);

    let rawVal = targetRow ? targetRow[col.id] : '';
    if (col.id === 'noOfDayRec') {
      const isClr = /^(cleared|clear|paid)$/i.test(String(rawVal || '').trim());
      rawVal = isClr ? 'Cleared' : 'Not Cleared';
    } else if ((col.type === 'calc' || col.type === 'number') && typeof rawVal === 'string' && !isFormula(rawVal)) {
      rawVal = rawVal.replace(/[₹\s,]/g, '');
    }
    const cleanStr = rawVal !== undefined && rawVal !== null ? String(rawVal) : '';
    editValueRef.current = cleanStr;
    setEditValue(cleanStr);

    setTimeout(() => {
      if (inputRef.current) {
        inputRef.current.focus();
        if (typeof inputRef.current.select === 'function') {
          inputRef.current.select();
        }
        if (typeof inputRef.current.showPicker === 'function') {
          try { inputRef.current.showPicker(); } catch {}
        }
      }
    }, 20);
  }, [visibleColumns, filteredData]);

  const stopEditing = useCallback((save: boolean = true) => {
    if (skipBlurSaveRef.current) {
      setIsEditing(false);
      return;
    }
    if (save && activeCell && visibleColumns[activeCell.c]) {
      const targetRow = filteredData[activeCell.r];
      if (targetRow) {
        const rowId = targetRow.id ?? activeCell.r;
        handleUpdateCell(rowId, visibleColumns[activeCell.c].id, editValueRef.current);
      }
    }
    setIsEditing(false);
  }, [activeCell, filteredData, visibleColumns, handleUpdateCell]);

  // Excel Copy (TSV) & Multi-Cell Paste
  const handleCopySelection = useCallback(() => {
    if (!activeCell) return;
    const startR = selectionRange ? Math.min(selectionRange.startR, selectionRange.endR) : activeCell.r;
    const endR = selectionRange ? Math.max(selectionRange.startR, selectionRange.endR) : activeCell.r;
    const startC = selectionRange ? Math.min(selectionRange.startC, selectionRange.endC) : activeCell.c;
    const endC = selectionRange ? Math.max(selectionRange.startC, selectionRange.endC) : activeCell.c;

    const rowsText: string[] = [];
    for (let r = startR; r <= endR; r++) {
      const row = filteredData[r];
      const cells: string[] = [];
      for (let c = startC; c <= endC; c++) {
        const col = visibleColumns[c];
        const val = row && col ? row[col.id] : '';
        cells.push(val !== undefined && val !== null ? String(val) : '');
      }
      rowsText.push(cells.join('	'));
    }

    const tsv = rowsText.join('\n');
    const cellCount = (endR - startR + 1) * (endC - startC + 1);
    setCopiedRange({ startR, startC, endR, endC });
    setExcelToast(cellCount === 1 ? 'Copied 1 cell (Ctrl+V to paste)' : `Copied ${cellCount} cells (Ctrl+V to paste)`);
    setTimeout(() => setExcelToast(null), 3000);

    navigator.clipboard?.writeText(tsv).catch((err) => {
      console.warn('Clipboard writeText failed:', err);
    });
  }, [activeCell, selectionRange, filteredData, visibleColumns]);

  const applyPasteText = useCallback((text: string) => {
    if (!activeCell || !text) return;

    let lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    if (lines.length > 1 && lines[lines.length - 1] === '') {
      lines.pop();
    }
    if (lines.length === 0) return;

    saveToHistory();

    const startR = activeCell.r;
    const startC = activeCell.c;
    const isSingleValue = lines.length === 1 && !lines[0].includes('\t');

    // Case 1: Pasting 1 single value into a multi-cell selection range
    if (isSingleValue && selectionRange && (selectionRange.startR !== selectionRange.endR || selectionRange.startC !== selectionRange.endC)) {
      const val = lines[0].trim();
      const minR = Math.min(selectionRange.startR, selectionRange.endR);
      const maxR = Math.max(selectionRange.startR, selectionRange.endR);
      const minC = Math.min(selectionRange.startC, selectionRange.endC);
      const maxC = Math.max(selectionRange.startC, selectionRange.endC);

      const nextData = [...data];
      let cellCount = 0;
      for (let r = minR; r <= maxR; r++) {
        if (!nextData[r]) continue;
        let rowObj = { ...nextData[r] };
        for (let c = minC; c <= maxC; c++) {
          const col = visibleColumns[c];
          if (col && col.id !== 'noOfDays') {
            rowObj[col.id] = val;
            cellCount++;
          }
        }
        const pasteColId = (minC === maxC && visibleColumns[minC]) ? visibleColumns[minC].id : undefined;
        rowObj = recalculateRowBusinessLogic(rowObj, pasteColId);
        nextData[r] = rowObj;
        if (rowObj.id) dirtyRowIds.current.add(rowObj.id);
      }
      setData(nextData);
      setCopiedRange(null);
      setExcelToast(`Pasted "${val}" across ${cellCount} cells`);
      setTimeout(() => setExcelToast(null), 3000);
      return;
    }

    // Case 2: Multi-cell / table paste
    const nextData = [...data];
    while (nextData.length < startR + lines.length) {
      nextData.push({
        id: `row-paste-${Date.now()}-${nextData.length}`,
        date: getDefaultDateForSheet(currentSheet.name)
      });
    }

    let pastedRows = 0;
    let maxCols = 0;

    lines.forEach((line, rOffset) => {
      const targetR = startR + rOffset;
      const cellVals = line.split('\t');
      maxCols = Math.max(maxCols, cellVals.length);
      let rowObj = { ...nextData[targetR] };

      cellVals.forEach((cellVal, cOffset) => {
        const targetC = startC + cOffset;
        const col = visibleColumns[targetC];
        if (col && col.id !== 'noOfDays') {
          rowObj[col.id] = cellVal.trim();
        }
      });

      rowObj = recalculateRowBusinessLogic(rowObj);
      nextData[targetR] = rowObj;
      if (rowObj.id) dirtyRowIds.current.add(rowObj.id);
      pastedRows++;
    });

    setData(nextData);
    setCopiedRange(null);
    setSelectionRange({
      startR,
      startC,
      endR: startR + lines.length - 1,
      endC: Math.min(visibleColumns.length - 1, startC + maxCols - 1)
    });

    setExcelToast(`Pasted ${pastedRows} row(s) × ${maxCols} col(s)`);
    setTimeout(() => setExcelToast(null), 3000);
  }, [activeCell, selectionRange, data, visibleColumns, currentSheet.name, saveToHistory, setData]);

  const handlePasteSelection = useCallback(async () => {
    try {
      const text = await navigator.clipboard?.readText();
      if (text) {
        applyPasteText(text);
      }
    } catch (err) {
      console.warn('Clipboard readText failed or permission prompt needed:', err);
    }
  }, [applyPasteText]);

  // Execute Autofill Downwards
  const executeAutofillDown = useCallback((srcStartR: number, srcEndR: number, srcStartC: number, srcEndC: number, destEndR: number) => {
    saveToHistory();
    const nextData = [...data];
    const srcSpan = srcEndR - srcStartR + 1;

    // While destEndR exceeds current data length, expand rows!
    while (nextData.length <= destEndR) {
      nextData.push({
        id: `row-autofill-${Date.now()}-${nextData.length}`,
        date: getDefaultDateForSheet(currentSheet.name)
      });
    }

    let modifiedCount = 0;
    for (let targetR = srcEndR + 1; targetR <= destEndR; targetR++) {
      let rowObj = { ...nextData[targetR] };
      const offset = (targetR - srcEndR - 1) % srcSpan;
      const srcR = srcStartR + offset;

      for (let c = srcStartC; c <= srcEndC; c++) {
        const col = visibleColumns[c];
        if (!col || col.id === 'noOfDays') continue;

        const sourceVal = nextData[srcR]?.[col.id];
        if (sourceVal === undefined || sourceVal === null) continue;

        if (isFormula(sourceVal)) {
          rowObj[col.id] = shiftFormula(sourceVal, targetR - srcR, 0);
        } else {
          rowObj[col.id] = sourceVal;
        }
      }

      rowObj = recalculateRowBusinessLogic(rowObj);
      nextData[targetR] = rowObj;
      if (rowObj.id) dirtyRowIds.current.add(rowObj.id);
      modifiedCount++;
    }

    setData(nextData);
    setSelectionRange({
      startR: srcStartR,
      startC: srcStartC,
      endR: destEndR,
      endC: srcEndC
    });
    setActiveCell({ r: destEndR, c: srcEndC });

    setExcelToast(`✓ Drag-filled ${modifiedCount} row(s) down`);
    setTimeout(() => setExcelToast(null), 3000);
  }, [data, visibleColumns, currentSheet.name, saveToHistory, setData]);

  // Execute Autofill Upwards
  const executeAutofillUp = useCallback((srcStartR: number, srcEndR: number, srcStartC: number, srcEndC: number, destTopR: number) => {
    saveToHistory();
    const nextData = [...data];
    const srcSpan = srcEndR - srcStartR + 1;

    let modifiedCount = 0;
    for (let targetR = srcStartR - 1; targetR >= destTopR; targetR--) {
      let rowObj = { ...nextData[targetR] };
      const offset = (srcStartR - 1 - targetR) % srcSpan;
      const srcR = srcEndR - offset;

      for (let c = srcStartC; c <= srcEndC; c++) {
        const col = visibleColumns[c];
        if (!col || col.id === 'noOfDays') continue;

        const sourceVal = nextData[srcR]?.[col.id];
        if (sourceVal === undefined || sourceVal === null) continue;

        if (isFormula(sourceVal)) {
          rowObj[col.id] = shiftFormula(sourceVal, targetR - srcR, 0);
        } else {
          rowObj[col.id] = sourceVal;
        }
      }

      rowObj = recalculateRowBusinessLogic(rowObj);
      nextData[targetR] = rowObj;
      if (rowObj.id) dirtyRowIds.current.add(rowObj.id);
      modifiedCount++;
    }

    setData(nextData);
    setSelectionRange({
      startR: destTopR,
      startC: srcStartC,
      endR: srcEndR,
      endC: srcEndC
    });
    setActiveCell({ r: destTopR, c: srcStartC });

    setExcelToast(`✓ Drag-filled ${modifiedCount} row(s) up`);
    setTimeout(() => setExcelToast(null), 3000);
  }, [data, visibleColumns, saveToHistory, setData]);

  // Mouse drag handler on cell fill handle
  const handleFillHandleMouseDown = useCallback((e: React.MouseEvent, r: number, c: number) => {
    e.preventDefault();
    e.stopPropagation();

    const minR = selectionRange ? Math.min(selectionRange.startR, selectionRange.endR) : r;
    const maxR = selectionRange ? Math.max(selectionRange.startR, selectionRange.endR) : r;
    const minC = selectionRange ? Math.min(selectionRange.startC, selectionRange.endC) : c;
    const maxC = selectionRange ? Math.max(selectionRange.startC, selectionRange.endC) : c;

    setDragFillState({
      isDragging: true,
      startR: minR,
      endR: maxR,
      startC: minC,
      endC: maxC,
      targetR: maxR
    });

    const handleWindowMouseMove = (moveEv: MouseEvent) => {
      const container = gridContainerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      const relativeY = moveEv.clientY - rect.top + container.scrollTop - 44; // 44px sticky table header
      const targetRowIdx = Math.max(0, Math.floor(relativeY / ROW_HEIGHT));

      setDragFillState(prev => {
        if (!prev) return null;
        if (prev.targetR === targetRowIdx) return prev;
        return { ...prev, targetR: targetRowIdx };
      });
    };

    const handleWindowMouseUp = () => {
      window.removeEventListener('mousemove', handleWindowMouseMove);
      window.removeEventListener('mouseup', handleWindowMouseUp);

      const state = dragFillStateRef.current;
      if (!state) return;

      const { startR, endR, startC, endC, targetR } = state;
      setDragFillState(null);

      if (targetR > endR) {
        executeAutofillDown(startR, endR, startC, endC, targetR);
      } else if (targetR < startR) {
        executeAutofillUp(startR, endR, startC, endC, targetR);
      }
    };

    window.addEventListener('mousemove', handleWindowMouseMove);
    window.addEventListener('mouseup', handleWindowMouseUp);
  }, [selectionRange, executeAutofillDown, executeAutofillUp]);

  // Double click on fill handle to auto-fill to bottom
  const handleFillHandleDoubleClick = useCallback((e: React.MouseEvent, r: number, c: number) => {
    e.preventDefault();
    e.stopPropagation();

    const minR = selectionRange ? Math.min(selectionRange.startR, selectionRange.endR) : r;
    const maxR = selectionRange ? Math.max(selectionRange.startR, selectionRange.endR) : r;
    const minC = selectionRange ? Math.min(selectionRange.startC, selectionRange.endC) : c;
    const maxC = selectionRange ? Math.max(selectionRange.startC, selectionRange.endC) : c;

    let targetBottomR = -1;
    for (let i = data.length - 1; i >= 0; i--) {
      if (isMeaningfulRow(data[i])) {
        targetBottomR = i;
        break;
      }
    }
    if (targetBottomR <= maxR) {
      targetBottomR = Math.min(data.length - 1, maxR + 10);
    }
    if (targetBottomR > maxR) {
      executeAutofillDown(minR, maxR, minC, maxC, targetBottomR);
    }
  }, [selectionRange, data, executeAutofillDown]);

  // Fill Down (Ctrl+D) / Fill Right (Ctrl+R)
  const handleFillDown = useCallback(() => {
    if (!selectionRange) return;
    const minR = Math.min(selectionRange.startR, selectionRange.endR);
    const maxR = Math.max(selectionRange.startR, selectionRange.endR);
    const minC = Math.min(selectionRange.startC, selectionRange.endC);
    const maxC = Math.max(selectionRange.startC, selectionRange.endC);
    if (minR === maxR) return;

    executeAutofillDown(minR, minR, minC, maxC, maxR);
  }, [selectionRange, executeAutofillDown]);

  // Auto-scroll grid horizontally and vertically to keep activeCell comfortably in view
  const ensureActiveCellVisible = useCallback((r: number, c: number) => {
    const container = gridContainerRef.current;
    if (!container) return;

    const ROW_HEADER_WIDTH = 48; // sticky row numbers on left
    const HEADER_HEIGHT = 44;     // sticky table headers on top
    const PADDING = 28;           // comfortable padding margin around cell

    // Horizontal calculation
    let colLeft = ROW_HEADER_WIDTH;
    for (let i = 0; i < c; i++) {
      colLeft += visibleColumns[i]?.width || 100;
    }
    const colWidth = visibleColumns[c]?.width || 100;
    const colRight = colLeft + colWidth;

    const viewportScrollLeft = container.scrollLeft;
    const viewportWidth = container.clientWidth;
    const visibleLeftBound = viewportScrollLeft + ROW_HEADER_WIDTH;
    const visibleRightBound = viewportScrollLeft + viewportWidth;

    if (colLeft - PADDING < visibleLeftBound) {
      const newScrollLeft = Math.max(0, colLeft - ROW_HEADER_WIDTH - PADDING);
      container.scrollLeft = newScrollLeft;
      if (topScrollRef.current) topScrollRef.current.scrollLeft = newScrollLeft;
    } else if (colRight + PADDING > visibleRightBound) {
      const newScrollLeft = colRight - viewportWidth + PADDING;
      container.scrollLeft = newScrollLeft;
      if (topScrollRef.current) topScrollRef.current.scrollLeft = newScrollLeft;
    }

    // Vertical calculation
    const cellTop = r * ROW_HEIGHT;
    const cellBottom = (r + 1) * ROW_HEIGHT;
    const viewportScrollTop = container.scrollTop;
    const viewportHeight = container.clientHeight;
    const visibleTopBound = viewportScrollTop;
    const visibleBottomBound = viewportScrollTop + viewportHeight - HEADER_HEIGHT;

    if (cellTop - PADDING < visibleTopBound) {
      container.scrollTop = Math.max(0, cellTop - PADDING);
    } else if (cellBottom + PADDING > visibleBottomBound) {
      container.scrollTop = cellBottom - viewportHeight + HEADER_HEIGHT + PADDING;
    }
  }, [visibleColumns]);

  // Synchronize scroll position when active cell moves
  useEffect(() => {
    if (activeCell) {
      ensureActiveCellVisible(activeCell.r, activeCell.c);
    }
  }, [activeCell, ensureActiveCellVisible]);

  // Keyboard navigation & Shortcuts
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!activeCell) return;

    // Shortcuts
    if (e.ctrlKey || e.metaKey) {
      if (e.key === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if (e.key === 'y') {
        e.preventDefault();
        handleRedo();
        return;
      }
      if (e.key === 'c') {
        e.preventDefault();
        handleCopySelection();
        return;
      }
      if (e.key === 'v') {
        e.preventDefault();
        handlePasteSelection();
        return;
      }
      if (e.key === 'd') {
        e.preventDefault();
        handleFillDown();
        return;
      }
    }

    if (isEditing) {
      if (e.key === 'Enter') {
        e.preventDefault();
        stopEditing(true);
        if (e.shiftKey) {
          if (activeCell.r > 0) setActiveCell({ r: activeCell.r - 1, c: activeCell.c });
        } else {
          if (activeCell.r < filteredData.length - 1) setActiveCell({ r: activeCell.r + 1, c: activeCell.c });
          else if (filteredData.length === data.length) addRow();
        }
      } else if (e.key === 'Tab') {
        e.preventDefault();
        stopEditing(true);
        if (e.shiftKey) {
          if (activeCell.c > 0) setActiveCell({ r: activeCell.r, c: activeCell.c - 1 });
        } else {
          if (activeCell.c < visibleColumns.length - 1) setActiveCell({ r: activeCell.r, c: activeCell.c + 1 });
          else if (activeCell.r < filteredData.length - 1) setActiveCell({ r: activeCell.r + 1, c: 0 });
        }
      } else if (e.key === 'Escape') {
        e.preventDefault();
        stopEditing(false);
      }
      return;
    }

    const { r, c } = activeCell;

    switch (e.key) {
      case 'ArrowUp':
        e.preventDefault();
        if (r > 0) {
          const nextR = r - 1;
          setActiveCell({ r: nextR, c });
          if (e.shiftKey) {
            setSelectionRange(prev => ({
              startR: prev ? prev.startR : r,
              startC: prev ? prev.startC : c,
              endR: nextR,
              endC: c
            }));
          } else {
            setSelectionRange({ startR: nextR, startC: c, endR: nextR, endC: c });
          }
        }
        break;

      case 'ArrowDown':
        e.preventDefault();
        if (e.altKey && visibleColumns[c] && (visibleColumns[c].type === 'select' || visibleColumns[c].type === 'po-select')) {
          startEditing(r, c);
          break;
        }
        if (r < filteredData.length - 1) {
          const nextR = r + 1;
          setActiveCell({ r: nextR, c });
          if (e.shiftKey) {
            setSelectionRange(prev => ({
              startR: prev ? prev.startR : r,
              startC: prev ? prev.startC : c,
              endR: nextR,
              endC: c
            }));
          } else {
            setSelectionRange({ startR: nextR, startC: c, endR: nextR, endC: c });
          }
        } else if (filteredData.length === data.length) {
          addRow();
        }
        break;

      case 'ArrowLeft':
        e.preventDefault();
        if (c > 0) {
          const nextC = c - 1;
          setActiveCell({ r, c: nextC });
          if (e.shiftKey) {
            setSelectionRange(prev => ({
              startR: prev ? prev.startR : r,
              startC: prev ? prev.startC : c,
              endR: r,
              endC: nextC
            }));
          } else {
            setSelectionRange({ startR: r, startC: nextC, endR: r, endC: nextC });
          }
        }
        break;

      case 'ArrowRight':
        e.preventDefault();
        if (c < visibleColumns.length - 1) {
          const nextC = c + 1;
          setActiveCell({ r, c: nextC });
          if (e.shiftKey) {
            setSelectionRange(prev => ({
              startR: prev ? prev.startR : r,
              startC: prev ? prev.startC : c,
              endR: r,
              endC: nextC
            }));
          } else {
            setSelectionRange({ startR: r, startC: nextC, endR: r, endC: nextC });
          }
        }
        break;

      case 'Home': {
        e.preventDefault();
        const targetR = (e.ctrlKey || e.metaKey) ? 0 : r;
        const targetC = 0;
        setActiveCell({ r: targetR, c: targetC });
        if (e.shiftKey) {
          setSelectionRange(prev => ({
            startR: prev ? prev.startR : r,
            startC: prev ? prev.startC : c,
            endR: targetR,
            endC: targetC
          }));
        } else {
          setSelectionRange({ startR: targetR, startC: targetC, endR: targetR, endC: targetC });
        }
        break;
      }

      case 'End': {
        e.preventDefault();
        const targetR = (e.ctrlKey || e.metaKey) ? Math.max(0, filteredData.length - 1) : r;
        const targetC = visibleColumns.length - 1;
        setActiveCell({ r: targetR, c: targetC });
        if (e.shiftKey) {
          setSelectionRange(prev => ({
            startR: prev ? prev.startR : r,
            startC: prev ? prev.startC : c,
            endR: targetR,
            endC: targetC
          }));
        } else {
          setSelectionRange({ startR: targetR, startC: targetC, endR: targetR, endC: targetC });
        }
        break;
      }

      case 'PageUp': {
        e.preventDefault();
        const pageSize = Math.max(1, Math.floor(viewportHeight / ROW_HEIGHT) - 2);
        const nextR = Math.max(0, r - pageSize);
        setActiveCell({ r: nextR, c });
        if (e.shiftKey) {
          setSelectionRange(prev => ({
            startR: prev ? prev.startR : r,
            startC: prev ? prev.startC : c,
            endR: nextR,
            endC: c
          }));
        } else {
          setSelectionRange({ startR: nextR, startC: c, endR: nextR, endC: c });
        }
        break;
      }

      case 'PageDown': {
        e.preventDefault();
        const pageSize = Math.max(1, Math.floor(viewportHeight / ROW_HEIGHT) - 2);
        const nextR = Math.min(Math.max(0, filteredData.length - 1), r + pageSize);
        setActiveCell({ r: nextR, c });
        if (e.shiftKey) {
          setSelectionRange(prev => ({
            startR: prev ? prev.startR : r,
            startC: prev ? prev.startC : c,
            endR: nextR,
            endC: c
          }));
        } else {
          setSelectionRange({ startR: nextR, startC: c, endR: nextR, endC: c });
        }
        break;
      }

      case 'Tab': {
        e.preventDefault();
        if (e.shiftKey) {
          if (c > 0) {
            const nextC = c - 1;
            setActiveCell({ r, c: nextC });
            setSelectionRange({ startR: r, startC: nextC, endR: r, endC: nextC });
          } else if (r > 0) {
            const nextR = r - 1;
            const nextC = visibleColumns.length - 1;
            setActiveCell({ r: nextR, c: nextC });
            setSelectionRange({ startR: nextR, startC: nextC, endR: nextR, endC: nextC });
          }
        } else {
          if (c < visibleColumns.length - 1) {
            const nextC = c + 1;
            setActiveCell({ r, c: nextC });
            setSelectionRange({ startR: r, startC: nextC, endR: r, endC: nextC });
          } else if (r < filteredData.length - 1) {
            const nextR = r + 1;
            setActiveCell({ r: nextR, c: 0 });
            setSelectionRange({ startR: nextR, startC: 0, endR: nextR, endC: 0 });
          } else if (filteredData.length === data.length) {
            addRow();
            const nextR = r + 1;
            setActiveCell({ r: nextR, c: 0 });
            setSelectionRange({ startR: nextR, startC: 0, endR: nextR, endC: 0 });
          }
        }
        break;
      }

      case 'Enter':
      case 'F2':
        e.preventDefault();
        startEditing(r, c);
        break;

      case ' ': {
        const col = visibleColumns[c];
        if (col && (col.type === 'select' || col.type === 'po-select')) {
          e.preventDefault();
          startEditing(r, c);
        }
        break;
      }

      case 'Delete':
      case 'Backspace': {
        e.preventDefault();
        saveToHistory();
        const nextData = [...data];
        const startR = selectionRange ? Math.min(selectionRange.startR, selectionRange.endR) : r;
        const endR = selectionRange ? Math.min(Math.max(selectionRange.startR, selectionRange.endR), filteredData.length - 1) : r;
        const startC = selectionRange ? Math.min(selectionRange.startC, selectionRange.endC) : c;
        const endC = selectionRange ? Math.min(Math.max(selectionRange.startC, selectionRange.endC), visibleColumns.length - 1) : c;

        for (let rowIdx = startR; rowIdx <= endR; rowIdx++) {
          const targetRow = filteredData[rowIdx];
          if (!targetRow) continue;
          const realIdx = nextData.findIndex(item => item && item.id === targetRow.id);
          if (realIdx === -1) continue;

          const updatedRow = { ...nextData[realIdx] };
          for (let colIdx = startC; colIdx <= endC; colIdx++) {
            const col = visibleColumns[colIdx];
            if (col && col.id) {
              updatedRow[col.id] = '';
              if (col.id === 'billNo') {
                updatedRow.billPhoto = '';
              }
              if (col.id === 'netAmt') {
                updatedRow.isNetAmtManual = false;
              }
              if (col.id === 'amount') {
                updatedRow.isAmountManual = false;
              }
            }
          }
          const deleteColId = (startC === endC && visibleColumns[startC]) ? visibleColumns[startC].id : undefined;
          const recalculated = recalculateRowBusinessLogic(updatedRow, deleteColId);
          nextData[realIdx] = recalculated;
          if (recalculated.id) {
            dirtyRowIds.current.add(recalculated.id);
            if (!isMeaningfulRow(recalculated) && !String(recalculated.id).startsWith('row-empty-')) {
              deletedDocIdsRef.current.add(String(recalculated.id));
            }
          }
        }
        setData(nextData);
        break;
      }

      default:
        if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
          startEditing(r, c);
          setEditValue(e.key);
        }
        break;
    }
  };

  const handleInsertRow = useCallback((filteredRowIdx?: number, position: 'above' | 'below' = 'below') => {
    saveToHistory();
    const defaultDate = getDefaultDateForSheet(currentSheet.name);
    const newId = `row-${currentSheetId}-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
    const newRow = {
      id: newId,
      date: defaultDate,
      sheetId: currentSheetId,
      sheetName: currentSheet.name
    };

    const newData = [...data];
    let insertDataIdx = newData.length;

    const refIdx = filteredRowIdx !== undefined ? filteredRowIdx : (activeCell ? activeCell.r : -1);

    if (refIdx >= 0 && filteredData[refIdx]) {
      const targetRow = filteredData[refIdx];
      const realIdx = newData.findIndex(r => r && r.id === targetRow.id);
      if (realIdx !== -1) {
        insertDataIdx = position === 'above' ? realIdx : realIdx + 1;
      }
    }

    newData.splice(insertDataIdx, 0, newRow);
    setData(newData);
    dirtyRowIds.current.add(newId);

    const targetViewIdx = Math.min(newData.length - 1, Math.max(0, insertDataIdx));
    const targetCol = activeCell ? activeCell.c : 0;
    setActiveCell({ r: targetViewIdx, c: targetCol });
    setSelectionRange({ startR: targetViewIdx, startC: 0, endR: targetViewIdx, endC: visibleColumns.length - 1 });
    setGridKey(k => k + 1);

    setHighlightRowId(newId);
    setTimeout(() => setHighlightRowId(null), 2500);

    setExcelToast(`Row inserted at #${targetViewIdx + 1}`);
    setTimeout(() => setExcelToast(null), 2500);

    setTimeout(() => {
      if (gridContainerRef.current) {
        gridContainerRef.current.scrollTo({
          top: Math.max(0, targetViewIdx * ROW_HEIGHT - 120),
          behavior: 'smooth'
        });
      }
    }, 50);
  }, [currentSheet.name, currentSheetId, data, activeCell, filteredData, saveToHistory, setData, visibleColumns]);

  // Global Keyboard shortcuts & Clipboard listeners for Excel operations
  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      const activeEl = document.activeElement;
      const isInput = activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA' || activeEl.tagName === 'SELECT');

      // If actively typing inside a cell edit input or formula bar, allow native input copy/paste
      if (isInput && isEditing) return;

      // If user is focused on a search bar or modal input outside the spreadsheet grid, do nothing
      if (isInput && !gridContainerRef.current?.contains(activeEl)) return;

      if (!activeCell) return;

      if (e.ctrlKey || e.metaKey) {
        const k = e.key.toLowerCase();
        if (k === 'c') {
          e.preventDefault();
          handleCopySelection();
          return;
        }
        if (k === 'v') {
          e.preventDefault();
          handlePasteSelection();
          return;
        }
        if (k === 'd') {
          e.preventDefault();
          handleFillDown();
          return;
        }
        if (k === 'z') {
          e.preventDefault();
          if (e.shiftKey) handleRedo();
          else handleUndo();
          return;
        }
        if (k === 'y') {
          e.preventDefault();
          handleRedo();
          return;
        }
        if (k === 'insert' || ((e.key === '+' || e.key === '=') && e.shiftKey)) {
          e.preventDefault();
          handleInsertRow(activeCell?.r, e.shiftKey && k === 'insert' ? 'above' : 'below');
          return;
        }
      }
    };

    const handleGlobalPaste = (e: ClipboardEvent) => {
      const activeEl = document.activeElement;
      const isInput = activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA' || activeEl.tagName === 'SELECT');
      if (isInput && isEditing) return;
      if (isInput && !gridContainerRef.current?.contains(activeEl)) return;

      if (!activeCell) return;

      const text = e.clipboardData?.getData('text/plain');
      if (text) {
        e.preventDefault();
        applyPasteText(text);
      }
    };

    window.addEventListener('keydown', handleGlobalKeyDown);
    window.addEventListener('paste', handleGlobalPaste);
    return () => {
      window.removeEventListener('keydown', handleGlobalKeyDown);
      window.removeEventListener('paste', handleGlobalPaste);
    };
  }, [activeCell, isEditing, handleCopySelection, handlePasteSelection, applyPasteText, handleFillDown, handleUndo, handleRedo, handleInsertRow]);

  const handleDeleteSingleRow = useCallback((filteredRowIdx: number) => {
    saveToHistory();
    const targetRow = filteredData[filteredRowIdx];
    if (!targetRow) return;

    const rowId = targetRow.id ? String(targetRow.id).trim() : '';
    const cleanBill = targetRow.billNo ? String(targetRow.billNo).trim() : '';
    const targetPo = String(targetRow.purchaseOrderNo || targetRow.mainPoNo || '').trim();
    const targetParty = String(targetRow.partyName || targetRow.buyer || '').trim();
    const targetSub = String(targetRow.subOrderId || '').trim();

    if (rowId && !rowId.startsWith('row-empty-')) {
      deletedDocIdsRef.current.add(rowId);
    }

    // 1. Revert order arrival status in placed_orders so reconciliation never resurrects this row!
    revertArrivalInPlacedOrders({
      poNo: targetPo,
      billNo: cleanBill,
      subOrderId: targetSub,
      partyName: targetParty
    }).catch(err => console.error("Error reverting order arrival:", err));

    // 2. Persist comprehensive tombstones so this row is never resurrected in Sheets, Payment Tracking, or Cloud sync
    const idsToDelete: string[] = [];
    if (rowId) idsToDelete.push(rowId);
    if (cleanBill) idsToDelete.push(cleanBill);
    if (targetPo && !targetSub) idsToDelete.push(targetPo);
    if (targetSub) idsToDelete.push(targetSub);
    if (targetPo && cleanBill) idsToDelete.push(`${targetPo}_${cleanBill}`);
    if (targetPo && targetParty) idsToDelete.push(`${targetPo}_${targetParty}`);
    if (targetPo && targetSub) idsToDelete.push(`${targetPo}_${targetSub}`);
    if (cleanBill && targetSub) idsToDelete.push(`${cleanBill}_${targetSub}`);
    addDeletedArrivalIds(idsToDelete);

    // 3. Purge matching row from all sheets in local state and localStorage
    setSheets(prevSheets => {
      const updated = prevSheets.map(s => {
        if (!Array.isArray(s.data)) return s;
        const filtered = s.data.filter(r => {
          if (!r) return false;
          if (rowId && r.id === rowId) return false;
          const rBill = String(r.billNo || '').trim();
          const rPo = String(r.purchaseOrderNo || r.mainPoNo || '').trim();
          const rParty = String(r.partyName || r.buyer || '').trim();
          const rSub = String(r.subOrderId || '').trim();
          if (cleanBill && rBill.toLowerCase() === cleanBill.toLowerCase()) return false;
          if (targetSub && rSub.toLowerCase() === targetSub.toLowerCase()) return false;
          if (targetPo && cleanBill && rPo.toLowerCase() === targetPo.toLowerCase() && rBill.toLowerCase() === cleanBill.toLowerCase()) return false;
          if (targetPo && targetParty && rPo.toLowerCase() === targetPo.toLowerCase() && rParty.toLowerCase() === targetParty.toLowerCase()) return false;
          if (targetPo && targetSub && rPo.toLowerCase() === targetPo.toLowerCase() && rSub.toLowerCase() === targetSub.toLowerCase()) return false;
          return true;
        });

        const defaultDate = getDefaultDateForSheetName(s.name);
        while (filtered.length < INITIAL_ROWS) {
          filtered.push({
            id: `row-empty-${Date.now()}-${filtered.length}-${Math.random().toString(36).substring(2, 6)}`,
            date: defaultDate,
            sheetId: s.id,
            sheetName: s.name
          });
        }
        return { ...s, data: filtered };
      });

      localStorage.setItem('arrival_entry_sheets_v4', JSON.stringify(updated));
      localStorage.setItem('arrival_sheets', JSON.stringify(updated));
      const activeSheet = updated.find(s => s.id === currentSheetId) || updated[0];
      if (activeSheet) {
        localStorage.setItem('arrival_entry_data_v4', JSON.stringify(activeSheet.data));
      }
      return updated;
    });

    setGridKey(k => k + 1);

    // 4. Asynchronously delete all matching docs from Firestore arrival_entries
    (async () => {
      try {
        if (rowId && !rowId.startsWith('row-empty-')) {
          await deleteCollectionDoc('arrival_entries', rowId).catch(() => {});
        }
        const cloudArrivals = await getCollectionDocs('arrival_entries', true).catch(() => []);
        const matchingDocs = cloudArrivals.filter((d: any) => {
          if (!d) return false;
          if (rowId && d.id === rowId) return true;
          const dBill = String(d.billNo || '').trim().toLowerCase();
          const dPo = String(d.purchaseOrderNo || d.mainPoNo || '').trim().toLowerCase();
          const dParty = String(d.partyName || d.buyer || '').trim().toLowerCase();
          const dSub = String(d.subOrderId || '').trim().toLowerCase();

          if (cleanBill && dBill === cleanBill.toLowerCase()) return true;
          if (targetSub && dSub === targetSub.toLowerCase()) return true;
          if (targetPo && cleanBill && dPo === targetPo.toLowerCase() && dBill === cleanBill.toLowerCase()) return true;
          if (targetPo && targetParty && dPo === targetPo.toLowerCase() && dParty === targetParty.toLowerCase()) return true;
          if (targetPo && targetSub && dPo === targetPo.toLowerCase() && dSub === targetSub.toLowerCase()) return true;
          return false;
        });

        for (const d of matchingDocs) {
          if (d.id) {
            await deleteCollectionDoc('arrival_entries', d.id).catch(() => {});
          }
        }
        invalidateCollectionCache('arrival_entries');
        window.dispatchEvent(new Event('arrival-entry-updated'));
        window.dispatchEvent(new Event('operational-orders-updated'));
        window.dispatchEvent(new Event('ledgers-updated'));
        window.dispatchEvent(new Event('storage'));
      } catch (err) {
        console.error("Cloud purge failed for deleted arrival row:", err);
      }
    })();
  }, [filteredData, currentSheetId, saveToHistory]);

  const addRow = useCallback(() => {
    handleInsertRow(undefined, 'below');
  }, [handleInsertRow]);

  // Scroll Sync between top header scrollbar and grid
  const handleTopScroll = (e: React.UIEvent<HTMLDivElement>) => {
    if (isSyncingScroll.current) return;
    isSyncingScroll.current = true;
    if (gridContainerRef.current) {
      gridContainerRef.current.scrollLeft = e.currentTarget.scrollLeft;
    }
    isSyncingScroll.current = false;
  };

  const handleGridScroll = (e: React.UIEvent<HTMLDivElement>) => {
    setScrollTop(e.currentTarget.scrollTop);
    setViewportHeight(e.currentTarget.clientHeight);
    if (isSyncingScroll.current) return;
    isSyncingScroll.current = true;
    if (topScrollRef.current) {
      topScrollRef.current.scrollLeft = e.currentTarget.scrollLeft;
    }
    isSyncingScroll.current = false;
  };

  // Column Resize Handlers
  const handleStartResize = (colId: string, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const targetCol = columns.find(c => c.id === colId);
    if (!targetCol) return;

    resizingCol.current = {
      colId,
      startX: e.clientX,
      startWidth: targetCol.width
    };

    const handleMouseMove = (moveEvent: MouseEvent) => {
      if (!resizingCol.current) return;
      const delta = moveEvent.clientX - resizingCol.current.startX;
      const newWidth = Math.max(70, resizingCol.current.startWidth + delta);

      setColumns(prev => {
        const next = prev.map(c => c.id === resizingCol.current?.colId ? { ...c, width: newWidth } : c);
        const map = next.reduce((acc, c) => ({ ...acc, [c.id]: c.width }), {});
        localStorage.setItem('arrival_entry_col_widths', JSON.stringify(map));
        return next;
      });
    };

    const handleMouseUp = () => {
      resizingCol.current = null;
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
  };

  // Stats Calculation
  const stats = useMemo(() => {
    let totalQty = 0;
    let totalAmount = 0;
    let totalNetAmt = 0;
    let totalChqIssued = 0;

    data.forEach(row => {
      if (!row) return;
      totalQty += parseFloat(String(row.qty || 0).replace(/,/g, '')) || 0;
      totalAmount += parseFloat(String(row.amount || 0).replace(/,/g, '')) || 0;
      totalNetAmt += parseFloat(String(row.netAmt || 0).replace(/,/g, '')) || 0;
      totalChqIssued += parseFloat(String(row.chqAm || 0).replace(/,/g, '')) || 0;
    });

    return { totalQty, totalAmount, totalNetAmt, totalChqIssued };
  }, [data]);

  // Merge Sheets helper handlers
  const toggleSheetForMerge = (sheetId: string) => {
    setSelectedSheetsForMerge(prev => {
      if (prev.includes(sheetId)) {
        return prev.filter(id => id !== sheetId);
      } else {
        return [...prev, sheetId];
      }
    });
  };

  const moveMergeSheet = (index: number, direction: 'up' | 'down') => {
    setSelectedSheetsForMerge(prev => {
      const next = [...prev];
      const targetIndex = direction === 'up' ? index - 1 : index + 1;
      if (targetIndex < 0 || targetIndex >= next.length) return prev;
      const temp = next[index];
      next[index] = next[targetIndex];
      next[targetIndex] = temp;
      return next;
    });
  };

  const selectAllSheetsForMerge = () => {
    setSelectedSheetsForMerge(sheets.map(s => s.id));
  };

  const clearAllSheetsForMerge = () => {
    setSelectedSheetsForMerge([]);
  };

  // Export current sheet only (.xlsx)
  const exportCurrentSheet = async () => {
    const XLSX = await import('xlsx');
    const preparedData = (currentSheet.data || [])
      .filter(row => isMeaningfulRow(row))
      .map(row => {
        const obj: Record<string, any> = {};
        visibleColumns.forEach(col => {
          let val = row[col.id];
          if (isFormula(val)) {
            const evaluated = evaluateFormula(val, currentSheet.data, currentSheet.data.indexOf(row));
            val = evaluated.error ? evaluated.error : evaluated.result;
          }
          if (col.type === 'date' && val) {
            val = formatDateDisplay(val);
          } else if (col.id === 'noOfDayRec') {
            const isCleared = /^(cleared|clear|paid)$/i.test(String(row?.noOfDayRec || '').trim());
            if (isCleared) {
              val = 'Cleared';
            } else if (row && row.date && isValidDate(row.date)) {
              val = `${getDaysPendingNum(row)} Days Pending`;
            } else {
              val = 'Not Cleared';
            }
          } else if (col.id === 'noOfDays') {
            const isCleared = /^(cleared|clear|paid)$/i.test(String(row?.noOfDayRec || '').trim());
            if (!isCleared && row && row.date && isValidDate(row.date)) {
              val = `${getDaysPendingNum(row)} Days`;
            }
          }
          obj[col.label] = val !== undefined && val !== null ? val : '';
        });
        return obj;
      });

    if (preparedData.length === 0) {
      alert(`No records to export in ${currentSheet.name}.`);
      return;
    }

    const worksheet = XLSX.utils.json_to_sheet(preparedData);
    const workbook = XLSX.utils.book_new();
    const cleanSheetName = (currentSheet.name || 'Arrival_Audit').substring(0, 31).replace(/[:\\/?*\[\]]/g, '_');
    XLSX.utils.book_append_sheet(workbook, worksheet, cleanSheetName);

    const now = new Date();
    const dd = String(now.getDate()).padStart(2, '0');
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const yyyy = now.getFullYear();
    const fileCleanName = (currentSheet.name || 'Arrivals').replace(/[^a-zA-Z0-9_-]/g, '_');
    XLSX.writeFile(workbook, `Arrival_${fileCleanName}_${dd}-${mm}-${yyyy}.xlsx`);
    setIsExportModalOpen(false);
  };

  // Export merged sheets (ONE WORKSHEET ONLY, Header once at row 0, rows appended in sequence)
  const exportMergedSheets = async () => {
    if (selectedSheetsForMerge.length === 0) {
      alert('Please select at least one sheet to merge and export.');
      return;
    }
    const XLSX = await import('xlsx');

    const headers = visibleColumns.map(col => col.label);
    const allRows: any[][] = [];

    selectedSheetsForMerge.forEach(sheetId => {
      const sheet = sheets.find(s => s.id === sheetId);
      if (!sheet || !Array.isArray(sheet.data)) return;

      const meaningfulRows = sheet.data.filter(row => isMeaningfulRow(row));
      meaningfulRows.forEach(row => {
        const rowValues = visibleColumns.map(col => {
          let val = row[col.id];
          if (isFormula(val)) {
            const evaluated = evaluateFormula(val, sheet.data, sheet.data.indexOf(row));
            val = evaluated.error ? evaluated.error : evaluated.result;
          }
          if (col.type === 'date' && val) {
            val = formatDateDisplay(val);
          } else if (col.id === 'noOfDayRec') {
            const isCleared = /^(cleared|clear|paid)$/i.test(String(row?.noOfDayRec || '').trim());
            if (isCleared) {
              val = 'Cleared';
            } else if (row && row.date && isValidDate(row.date)) {
              val = `${getDaysPendingNum(row)} Days Pending`;
            } else {
              val = 'Not Cleared';
            }
          } else if (col.id === 'noOfDays') {
            const isCleared = /^(cleared|clear|paid)$/i.test(String(row?.noOfDayRec || '').trim());
            if (!isCleared && row && row.date && isValidDate(row.date)) {
              val = `${getDaysPendingNum(row)} Days`;
            }
          }
          return val !== undefined && val !== null ? val : '';
        });
        allRows.push(rowValues);
      });
    });

    if (allRows.length === 0) {
      alert('None of the selected sheets contain meaningful records to export.');
      return;
    }

    const worksheet = XLSX.utils.aoa_to_sheet([headers, ...allRows]);
    const workbook = XLSX.utils.book_new();
    // Exactly ONE worksheet only
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Merged_Arrivals');

    const now = new Date();
    const dd = String(now.getDate()).padStart(2, '0');
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const yyyy = now.getFullYear();
    XLSX.writeFile(workbook, `Arrivals_Merged_${dd}-${mm}-${yyyy}.xlsx`);
    setIsExportModalOpen(false);
  };


  // Compact Miller / Supplier Name for clean tabular rendering
  const compactMillerName = (rawName: any, maxLen: number = 20): string => {
    if (!rawName) return '-';
    let name = String(rawName).trim();
    if (!name || name === '-') return '-';

    // 1. Strip redundant corporate entity suffixes
    name = name.replace(/\b(private\s+limited|pvt\.?\s*ltd\.?|limited|ltd\.?|llp|inc\.?)\b/gi, '').trim();

    // 2. Siphon common grain milling qualifiers into clean short tokens
    name = name.replace(/\b(modern\s+rice\s+mills?|parboiled\s+rice\s+mills?|boiled\s+rice\s+mills?|raw\s+rice\s+mills?|rice\s+mills?|paddy\s+&\s+rice\s+mills?|rice\s+mill)\b/gi, 'Mill').trim();
    name = name.replace(/\b(agro\s+industries|agro\s+foods?|agro\s+products?|agro\s+tech)\b/gi, 'Agro').trim();
    name = name.replace(/\b(food\s+products?|foods?|food\s+processing)\b/gi, 'Foods').trim();
    name = name.replace(/\b(trading\s+co(mpany)?|traders?)\b/gi, 'Traders').trim();
    name = name.replace(/\b(corporation|corp\.?)\b/gi, 'Corp').trim();
    name = name.replace(/\b(industries|industry)\b/gi, 'Ind.').trim();
    name = name.replace(/\b(enterprises|enterprise)\b/gi, 'Ent.').trim();

    // 3. Remove excess whitespace and trailing punctuation
    name = name.replace(/\s+/g, ' ').replace(/[-.,\s]+$/, '').trim();

    // 4. Siphon / truncate neatly if still exceeding maximum length
    if (name.length > maxLen) {
      name = name.slice(0, maxLen).trim() + '…';
    }

    return name || String(rawName).trim();
  };

  // Due List PDF generation with independent options
  const handleGenerateDueListPDF = async () => {
    const [{ jsPDF }, { default: autoTable }] = await Promise.all([
      import('jspdf'),
      import('jspdf-autotable'),
    ]);
    // 1. Gather candidate records from all sheets or current sheet
    let rawCandidates: any[] = [];
    if (dueListScope === 'all_sheets' || selectedDueListMonths.length > 0) {
      const seenRowKeys = new Set<string>();
      sheets.forEach(sh => {
        (sh.data || []).forEach(row => {
          if (row && (row.partyName || row.millerName || row.billNo || row.qty || row.amount)) {
            const dedupKey = row.id || `${row.date}_${row.partyName}_${row.billNo || ''}_${row.amount || ''}`;
            if (!seenRowKeys.has(dedupKey)) {
              seenRowKeys.add(dedupKey);
              rawCandidates.push({ ...row, sheetName: row.sheetName || sh.name, sheetId: row.sheetId || sh.id });
            }
          }
        });
      });
    } else {
      rawCandidates = (currentSheet.data || []).filter(row => {
        return !!(row && (row.partyName || row.millerName || row.billNo || row.qty || row.amount));
      }).map(row => ({ ...row, sheetName: row.sheetName || currentSheet.name, sheetId: row.sheetId || currentSheet.id }));
    }

    let candidateRows = rawCandidates;

    // 2. Filter by Road(s) (Multiple tick box selection: empty array means All Roads)
    if (selectedDueListRoads.length > 0) {
      const roadSet = new Set(selectedDueListRoads.map(r => r.trim().toLowerCase()));
      candidateRows = candidateRows.filter(row => {
        const roadVal = row.road ? String(row.road).trim().toLowerCase() : '';
        const areaVal = row.area ? String(row.area).trim().toLowerCase() : '';
        return (roadVal && roadSet.has(roadVal)) || (areaVal && roadSet.has(areaVal));
      });
    }

    // 3. Filter by Selected Month(s) (empty array means All Months)
    if (selectedDueListMonths.length > 0) {
      candidateRows = candidateRows.filter(row => {
        if (!row) return false;
        if (row.date) {
          const d = parseAnyDate(row.date);
          if (d && !isNaN(d.getTime())) {
            const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
            if (selectedDueListMonths.includes(key)) return true;
          }
        }
        if (row.sheetName) {
          const sName = String(row.sheetName).toLowerCase();
          for (const mKey of selectedDueListMonths) {
            const [, mStr] = mKey.split('-');
            const mIdx = parseInt(mStr, 10) - 1;
            if (mIdx >= 0 && mIdx < 12) {
              const mName = MONTH_NAMES[mIdx].toLowerCase();
              if (sName.includes(mName.slice(0, 3))) return true;
            }
          }
        }
        return false;
      });
    }

    // 4. Filter by Status (Pending, Cleared, All)
    if (dueListStatus === 'Pending') {
      candidateRows = candidateRows.filter(row => !/^(cleared|clear|paid)$/i.test(String(row.noOfDayRec || '').trim()));
    } else if (dueListStatus === 'Cleared') {
      candidateRows = candidateRows.filter(row => /^(cleared|clear|paid)$/i.test(String(row.noOfDayRec || '').trim()));
    }

    // 5. Filter by Days Pending
    if (dueListDaysOp !== 'all') {
      const v1 = parseFloat(dueListDaysVal);
      const v2 = parseFloat(dueListDaysVal2);
      if (!isNaN(v1)) {
        candidateRows = candidateRows.filter(row => {
          const days = getDaysPendingNum(row);
          switch (dueListDaysOp) {
            case '>': return days > v1;
            case '<': return days < v1;
            case '=': return days === v1;
            case '>=': return days >= v1;
            case '<=': return days <= v1;
            case 'between': {
              if (isNaN(v2)) return days >= v1;
              const min = Math.min(v1, v2);
              const max = Math.max(v1, v2);
              return days >= min && days <= max;
            }
            default: return true;
          }
        });
      }
    }

    if (candidateRows.length === 0) {
      alert(`No records found matching the selected Due List PDF criteria.`);
      return;
    }

    // Sort according to user preference (Default: Ascending Party / Buyer name, then Date)
    const sortedRows = [...candidateRows].sort((a, b) => {
      if (dueListSortOrder === 'buyer_asc') {
        const nameA = String(a.partyName || '').trim().toUpperCase();
        const nameB = String(b.partyName || '').trim().toUpperCase();
        const cmp = nameA.localeCompare(nameB);
        if (cmp !== 0) return cmp;
        const tA = Number.isFinite(new Date(a.date || 0).getTime()) ? new Date(a.date || 0).getTime() : 0;
        const tB = Number.isFinite(new Date(b.date || 0).getTime()) ? new Date(b.date || 0).getTime() : 0;
        return tA - tB;
      }
      if (dueListSortOrder === 'buyer_desc') {
        const nameA = String(a.partyName || '').trim().toUpperCase();
        const nameB = String(b.partyName || '').trim().toUpperCase();
        const cmp = nameB.localeCompare(nameA);
        if (cmp !== 0) return cmp;
        const tA = Number.isFinite(new Date(a.date || 0).getTime()) ? new Date(a.date || 0).getTime() : 0;
        const tB = Number.isFinite(new Date(b.date || 0).getTime()) ? new Date(b.date || 0).getTime() : 0;
        return tA - tB;
      }
      if (dueListSortOrder === 'date_desc') {
        const tA = Number.isFinite(new Date(a.date || 0).getTime()) ? new Date(a.date || 0).getTime() : 0;
        const tB = Number.isFinite(new Date(b.date || 0).getTime()) ? new Date(b.date || 0).getTime() : 0;
        return tB - tA;
      }
      if (dueListSortOrder === 'days_desc') {
        return getDaysPendingNum(b) - getDaysPendingNum(a);
      }
      if (dueListSortOrder === 'amount_desc') {
        const aAmt = parseFloat(String(a.amount || 0).replace(/[₹,\s]/g, '')) || 0;
        const bAmt = parseFloat(String(b.amount || 0).replace(/[₹,\s]/g, '')) || 0;
        return bAmt - aAmt;
      }
      return 0;
    });

    // Generate jsPDF (A4 Portrait: 210mm x 297mm)
    const doc = new jsPDF({
      orientation: 'portrait',
      unit: 'mm',
      format: 'a4'
    });

    const now = new Date();
    const dd = String(now.getDate()).padStart(2, '0');
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const yyyy = now.getFullYear();

    // Exact 10 Columns matching due list template blindly
    const tableHeaders = [
      'DATE',
      'BUYER NAMER',
      'MILLER NAME',
      'NO OF D',
      'ROAD',
      'B.NO',
      'qtls',
      'Rate',
      'Amount',
      'L.H.'
    ];

    // Helper: Format date to exact DD-Mon-YY format (e.g. 04-Mar-25)
    const formatDueListDate = (val: any): string => {
      if (val === null || val === undefined || val === '') return '';
      const d = parseAnyDate(val);
      if (d && !isNaN(d.getTime())) {
        const day = String(d.getDate()).padStart(2, '0');
        const mIdx = d.getMonth();
        const monthShort = MONTH_NAMES[mIdx] ? MONTH_NAMES[mIdx].slice(0, 3) : 'Jan';
        const monthCap = monthShort.charAt(0).toUpperCase() + monthShort.slice(1).toLowerCase();
        const yearTwoDigit = String(d.getFullYear()).slice(-2);
        return `${day}-${monthCap}-${yearTwoDigit}`;
      }
      return String(val).trim();
    };

    // Helper: Exact clean number representation without currency symbols or thousands commas
    const formatTemplateNum = (val: any): string => {
      if (val === null || val === undefined || val === '') return '';
      const clean = String(val).replace(/[₹,\s]/g, '');
      const n = parseFloat(clean);
      if (isNaN(n) || n === 0) return '';
      const rounded = Math.round(n * 100) / 100;
      return rounded.toString();
    };

    const tableBody = sortedRows.map(row => {
      const formattedDate = formatDueListDate(row.date);
      const buyerName = String(row.partyName || '').trim().toUpperCase();
      const millerName = String(row.millerName || '').trim().toUpperCase();

      const isCleared = /^(cleared|clear|paid)$/i.test(String(row.noOfDayRec || '').trim());
      const daysPending = getDaysPendingNum(row);
      const daysText = isCleared ? 'CLEARED' : `${daysPending} DAYS PENDING`;

      const roadVal = String(row.road || row.area || '').trim().toUpperCase();

      const billNoVal = row.billNo
        ? String(row.billNo).trim().replace(/^(bill[-.\s]*|bil[-.\s]*|tc[-.\s]*|invoice[-.\s]*)/i, '')
        : '';

      const qVal = formatTemplateNum(row.qty);
      const qtlsText = qVal !== '' ? qVal : (row.qty ? String(row.qty).trim() : '');

      const rVal = formatTemplateNum(row.rate);
      const rateText = rVal !== '' ? rVal : (row.rate ? String(row.rate).trim() : '');

      const amtClean = String(row.amount || 0).replace(/[₹,\s]/g, '');
      const parsedAmt = parseFloat(amtClean) || (parseFloat(String(row.qty || 0)) * parseFloat(String(row.rate || 0))) || 0;
      const amtText = formatTemplateNum(parsedAmt);

      const lhText = formatTemplateNum(row.lh);

      return [
        formattedDate,
        buyerName,
        millerName,
        daysText,
        roadVal,
        billNoVal,
        qtlsText,
        rateText,
        amtText,
        lhText
      ];
    });

    autoTable(doc, {
      startY: 8,
      head: [tableHeaders],
      body: tableBody,
      theme: 'grid',
      headStyles: {
        fillColor: [255, 255, 255],
        textColor: [0, 0, 0],
        fontStyle: 'bold',
        fontSize: 7.2,
        lineColor: [0, 0, 0],
        lineWidth: 0.15,
        cellPadding: { top: 1.2, bottom: 1.2, left: 0.8, right: 0.8 },
        valign: 'middle',
        overflow: 'hidden'
      },
      styles: {
        font: 'helvetica',
        fontSize: 6.8,
        textColor: [0, 0, 0],
        lineColor: [0, 0, 0],
        lineWidth: 0.1,
        cellPadding: { top: 0.8, bottom: 0.8, left: 0.8, right: 0.8 },
        valign: 'middle',
        overflow: 'hidden'
      },
      alternateRowStyles: {
        fillColor: [255, 255, 255]
      },
      columnStyles: {
        0: { cellWidth: 17, halign: 'left' },   // DATE
        1: { cellWidth: 33, halign: 'left' },   // BUYER NAMER
        2: { cellWidth: 39, halign: 'left' },   // MILLER NAME
        3: { cellWidth: 14, halign: 'left' },   // NO OF D
        4: { cellWidth: 11, halign: 'left' },   // ROAD
        5: { cellWidth: 12, halign: 'right' },  // B.NO
        6: { cellWidth: 14, halign: 'right' },  // qtls
        7: { cellWidth: 14, halign: 'right' },  // Rate
        8: { cellWidth: 22, halign: 'right' },  // Amount
        9: { cellWidth: 18, halign: 'right' }   // L.H.
      },
      didParseCell: (data) => {
        const colIdx = data.column.index;
        if ([0, 1, 2, 3, 4].includes(colIdx)) {
          data.cell.styles.halign = 'left';
        } else {
          data.cell.styles.halign = 'right';
        }
      },
      tableWidth: 194,
      margin: { left: 8, right: 8, top: 8, bottom: 8 }
    });

    const cleanSheetName = currentSheet.name.replace(/[^a-zA-Z0-9_-]/g, '_');
    doc.save(`Due_List_${cleanSheetName}_${dd}-${mm}-${yyyy}.pdf`);
    setIsDueListModalOpen(false);
  };

  // Add Sheet creation handler
  const handleCreateSheet = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    let sheetName = '';
    if (createSheetMode === 'month') {
      sheetName = `${selectedSheetMonth} ${selectedSheetYear}`;
    } else {
      sheetName = newSheetInputName.trim();
    }

    if (!sheetName) {
      alert('Please enter a sheet name or select a month.');
      return;
    }

    const exists = sheets.some(s => s.name.trim().toLowerCase() === sheetName.toLowerCase());
    if (exists) {
      alert(`A sheet named "${sheetName}" already exists.`);
      return;
    }

    const newSheetId = `sheet-${sheetName.toLowerCase().replace(/[^a-z0-9]/g, '-')}`;
    const defaultDate = getDefaultDateForSheet(sheetName);

    let initialRows: any[] = [];
    if (createSheetMode === 'month' && copyMainEntriesForMonth) {
      const monthPrefix = `${selectedSheetYear}-${monthToNumber(selectedSheetMonth)}`;
      const matchingRows = (sheets[0]?.data || []).filter(r => r && r.date && r.date.startsWith(monthPrefix));
      if (matchingRows.length > 0) {
        initialRows = matchingRows.map(r => ({
          ...r,
          id: `row-${newSheetId}-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`
        }));
      }
    }

    if (initialRows.length === 0) {
      initialRows = generateEmptyArrivalRows(INITIAL_ROWS, defaultDate);
    }

    const newSheet: Sheet = {
      id: newSheetId,
      name: sheetName,
      data: initialRows
    };

    // Mark as loaded in loadedSheetIdsRef so loadSheetData won't try to overwrite or wipe it
    loadedSheetIdsRef.current.add(newSheetId);

    setSheets(prev => {
      const next = [...prev, newSheet];
      const sorted = [...next].sort((a, b) => {
        const parseKey = (name: string) => {
          const parts = name.trim().split(' ');
          if (parts.length === 2) {
            const m = [
              'january', 'february', 'march', 'april', 'may', 'june',
              'july', 'august', 'september', 'october', 'november', 'december'
            ].indexOf(parts[0].toLowerCase());
            const y = parseInt(parts[1], 10);
            if (m !== -1 && !isNaN(y)) return y * 100 + m;
          }
          return 999999;
        };
        return parseKey(a.name) - parseKey(b.name);
      });
      localStorage.setItem('arrival_entry_sheets_v4', JSON.stringify(sorted));
      return sorted;
    });

    localStorage.setItem('arrival_entry_data_v4', JSON.stringify(initialRows));
    setCurrentSheetId(newSheetId);
    setGridKey(k => k + 1);
    setIsAddSheetModalOpen(false);
    setNewSheetInputName('');

    // Persist sheet metadata to Firestore arrival_sheets collection immediately
    setCollectionDoc('arrival_sheets', newSheetId, {
      id: newSheetId,
      name: sheetName,
      createdAt: Date.now()
    }).catch(err => {
      console.warn('Failed to save sheet metadata to Firestore:', err);
    });
    invalidateCollectionCache('arrival_sheets');
  };

  // Delete sheet and purge all imported / created rows belonging to it from Firestore and local state
  const handleConfirmDeleteSheet = async (targetSheet: Sheet) => {
    if (sheets.length <= 1) {
      alert('Cannot delete the only remaining sheet.');
      setSheetToDelete(null);
      return;
    }

    setIsDeletingSheet(true);
    const toDelId = targetSheet.id;
    const toDelName = targetSheet.name;
    const cleanName = (toDelName || '').trim().toLowerCase();
    const slugId = `sheet-${cleanName.replace(/[^a-z0-9]/g, '-')}`;

    try {
      // 1. Persist sheet tombstones immediately so it is never re-loaded or resurrected
      addDeletedSheetIds([toDelId, toDelName, cleanName, slugId]);

      // 2. Revert any placed order arrivals and tombstone all rows belonging to this sheet
      const arrivalIdsToTombstone: string[] = [];
      (targetSheet.data || []).forEach(row => {
        if (!row) return;
        const rId = row.id ? String(row.id).trim() : '';
        const rBill = row.billNo ? String(row.billNo).trim() : '';
        const rPo = String(row.purchaseOrderNo || row.mainPoNo || '').trim();
        const rParty = String(row.partyName || row.buyer || '').trim();
        const rSub = String(row.subOrderId || '').trim();

        if (rId && !rId.startsWith('row-empty-')) arrivalIdsToTombstone.push(rId);
        if (rBill) arrivalIdsToTombstone.push(rBill);
        if (rPo) arrivalIdsToTombstone.push(rPo);
        if (rSub) arrivalIdsToTombstone.push(rSub);
        if (rPo && rBill) arrivalIdsToTombstone.push(`${rPo}_${rBill}`);
        if (rPo && rParty) arrivalIdsToTombstone.push(`${rPo}_${rParty}`);
        if (rPo && rSub) arrivalIdsToTombstone.push(`${rPo}_${rSub}`);
        if (rBill && rSub) arrivalIdsToTombstone.push(`${rBill}_${rSub}`);

        if (rPo || rBill || rSub) {
          revertArrivalInPlacedOrders({
            poNo: rPo,
            billNo: rBill,
            subOrderId: rSub,
            partyName: rParty
          }).catch(() => {});
        }
      });

      if (arrivalIdsToTombstone.length > 0) {
        addDeletedArrivalIds(arrivalIdsToTombstone);
      }

      // 3. Collect all document IDs from local sheet data
      const docIdsToDelete = new Set<string>();
      (targetSheet.data || []).forEach(row => {
        if (row && row.id && !String(row.id).startsWith('row-empty-')) {
          docIdsToDelete.add(String(row.id));
        }
        if (row && row.billNo) {
          const cleanBill = String(row.billNo).trim().replace(/[^a-zA-Z0-9_-]/g, '');
          if (cleanBill) {
            docIdsToDelete.add(`row-${toDelId}-${cleanBill}`);
          }
        }
      });

      // 4. Query Firestore arrival_entries for all docs matching this sheetId, sheetName, or Month date
      try {
        const qBySheetId = query(collection(db, 'arrival_entries'), where('sheetId', '==', toDelId));
        const snap1 = await getDocs(qBySheetId);
        snap1.forEach(d => docIdsToDelete.add(d.id));

        if (toDelName) {
          const qBySheetName = query(collection(db, 'arrival_entries'), where('sheetName', '==', toDelName));
          const snap2 = await getDocs(qBySheetName);
          snap2.forEach(d => docIdsToDelete.add(d.id));
        }

        // Also check all documents in arrival_entries whose date matches toDelName (Month + Year)
        const allArrivalsSnap = await getDocs(collection(db, 'arrival_entries'));
        allArrivalsSnap.forEach(d => {
          const dData = d.data();
          if (dData) {
            const matchesSheetId = dData.sheetId === toDelId || dData.sheetId === slugId;
            const matchesSheetName = dData.sheetName && dData.sheetName.trim().toLowerCase() === cleanName;
            const matchesDateMonth = dData.date && getMonthYearFromDate(dData.date)?.toLowerCase() === cleanName;
            if (matchesSheetId || matchesSheetName || matchesDateMonth) {
              docIdsToDelete.add(d.id);
            }
          }
        });
      } catch (e) {
        console.warn('Notice querying Firestore for sheet deletion:', e);
      }

      // 5. Batch delete all identified documents in Firestore (max 400 per batch)
      if (docIdsToDelete.size > 0) {
        const docIdArray = Array.from(docIdsToDelete);
        const BATCH_SIZE = 400;
        for (let i = 0; i < docIdArray.length; i += BATCH_SIZE) {
          const chunk = docIdArray.slice(i, i + BATCH_SIZE);
          const batch = writeBatch(db);
          chunk.forEach(id => {
            batch.delete(doc(db, 'arrival_entries', id));
          });
          await batch.commit();
        }
      }

      // 6. Delete all matching documents in arrival_sheets collection in Cloud Firestore
      try {
        await deleteCollectionDoc('arrival_sheets', toDelId).catch(() => {});
        if (slugId !== toDelId) {
          await deleteCollectionDoc('arrival_sheets', slugId).catch(() => {});
        }
        const cloudSheets = await getCollectionDocs('arrival_sheets', true).catch(() => []);
        const matchingSheets = cloudSheets.filter((cs: any) => {
          if (!cs) return false;
          const csId = String(cs.id || '').trim().toLowerCase();
          const csName = String(cs.name || '').trim().toLowerCase();
          return csId === toDelId.toLowerCase() || csId === slugId || csName === cleanName;
        });
        for (const cs of matchingSheets) {
          if (cs.id) {
            await deleteCollectionDoc('arrival_sheets', cs.id).catch(() => {});
          }
        }
      } catch (sheetErr) {
        console.warn('Error purging sheet doc from Firestore:', sheetErr);
      }

      invalidateCollectionCache('arrival_entries');
      invalidateCollectionCache('arrival_sheets');

      // 7. Invalidate cache ref so this sheet is not loaded again
      loadedSheetIdsRef.current.delete(toDelId);
      loadedSheetIdsRef.current.delete(slugId);

      // 8. Update local sheets state and localStorage across all storage keys
      const remainingSheets = sheets.filter(s => {
        if (!s) return false;
        const sId = String(s.id || '').trim().toLowerCase();
        const sName = String(s.name || '').trim().toLowerCase();
        return sId !== toDelId.toLowerCase() && sId !== slugId && sName !== cleanName;
      });

      setSheets(remainingSheets);
      localStorage.setItem('arrival_entry_sheets_v4', JSON.stringify(remainingSheets));
      localStorage.setItem('arrival_sheets', JSON.stringify(remainingSheets));

      try {
        const cachedRaw = localStorage.getItem('firestore_cache_arrival_sheets');
        if (cachedRaw) {
          const cachedParsed = JSON.parse(cachedRaw);
          if (Array.isArray(cachedParsed)) {
            const filteredCached = cachedParsed.filter((cs: any) => {
              if (!cs) return false;
              const csId = String(cs.id || '').trim().toLowerCase();
              const csName = String(cs.name || '').trim().toLowerCase();
              return csId !== toDelId.toLowerCase() && csId !== slugId && csName !== cleanName;
            });
            localStorage.setItem('firestore_cache_arrival_sheets', JSON.stringify(filteredCached));
          }
        }
      } catch (e) {}

      // 9. Switch active sheet if current sheet was deleted
      if (currentSheetId === toDelId || currentSheetId === slugId) {
        const nextActive = remainingSheets[0];
        const nextId = nextActive ? nextActive.id : 'sheet-1';
        setCurrentSheetId(nextId);
        if (nextActive) {
          localStorage.setItem('arrival_entry_data_v4', JSON.stringify(nextActive.data));
        }
      }

      setGridKey(k => k + 1);

      try {
        window.dispatchEvent(new CustomEvent('arrival-entry-updated'));
        window.dispatchEvent(new Event('storage'));
      } catch (e) {}

    } catch (err) {
      console.error('Error deleting sheet and its data:', err);
      alert('Encountered an error while deleting sheet data from database.');
    } finally {
      setIsDeletingSheet(false);
      setSheetToDelete(null);
    }
  };

  // Paper Manifest camera capture apply
  const handleApplyManifest = useCallback((manifest: ParsedManifestData) => {
    const defaultDate = manifest.date || getDefaultDateForSheet(currentSheet.name);
    const newRow = {
      id: `row-${currentSheetId}-${manifest.billNo || Date.now()}`,
      date: defaultDate,
      billNo: manifest.billNo || '',
      millerName: manifest.millerName || '',
      partyName: manifest.partyName || '',
      brand: manifest.brand || '',
      qty: manifest.qty || '',
      rate: manifest.rate || '',
      amount: manifest.amount || '',
      netAmt: manifest.amount || '',
      noOfDayRec: 'Not Cleared',
      lastUpdated: Date.now()
    };

    saveToHistory();
    dirtyRowIds.current.add(newRow.id);
    setData(prev => [newRow, ...prev]);

    setManifestSuccessToast(`Shipment manifest #${newRow.billNo} successfully added to ledger!`);
    setTimeout(() => setManifestSuccessToast(null), 4000);
  }, [currentSheet.name, currentSheetId, saveToHistory, setData]);

  // Active cell display value and formula bar value
  const activeCellRawValue = useMemo(() => {
    if (!activeCell || !filteredData[activeCell.r] || !visibleColumns[activeCell.c]) return '';
    const colId = visibleColumns[activeCell.c].id;
    return filteredData[activeCell.r][colId] ?? '';
  }, [activeCell, filteredData, visibleColumns]);

  // Keep Formula Bar text in sync with active cell when not actively typing in formula bar
  useEffect(() => {
    if (!isFormulaFocused.current && !isEditing) {
      if (activeCell && filteredData[activeCell.r] && visibleColumns[activeCell.c]) {
        const raw = filteredData[activeCell.r][visibleColumns[activeCell.c].id];
        setFormulaBarText(raw !== undefined && raw !== null ? String(raw) : '');
      } else {
        setFormulaBarText('');
      }
    }
  }, [activeCell, filteredData, visibleColumns, isEditing]);

  useEffect(() => {
    if (isEditing) {
      setFormulaBarText(editValue);
    }
  }, [isEditing, editValue]);

  return (
    <div className="w-full flex-1 flex flex-col h-full max-h-full min-h-0 bg-surface-container-lowest overflow-hidden select-none relative">
      
      {/* Top Header Workspace Bar */}
      <div className="bg-surface border-b border-outline-variant px-4 py-3 flex flex-wrap items-center justify-between gap-3 shrink-0">
        
        {/* Left: Title & Cloud/Autosave Indicators */}
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-primary to-primary-hover flex items-center justify-center text-white shadow-md shadow-primary/20">
            <FileSpreadsheet className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-base font-black text-on-surface tracking-tight">Arrival Entry Workspace</h1>
              
              {/* Autosave Status Badge */}
              <div className="flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-bold border transition-all">
                {saveStatus === 'saved' && (
                  <span className="flex items-center gap-1 text-emerald-600 border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 rounded-full">
                    <Check className="w-3 h-3" /> Saved {lastSavedTime ? `(${lastSavedTime})` : ''}
                  </span>
                )}
                {saveStatus === 'saving' && (
                  <span className="flex items-center gap-1 text-amber-600 border-amber-500/30 bg-amber-500/10 px-2 py-0.5 rounded-full animate-pulse">
                    <Loader2 className="w-3 h-3 animate-spin" /> Autosaving...
                  </span>
                )}
                {saveStatus === 'failed' && (
                  <span className="flex items-center gap-1 text-rose-600 border-rose-500/30 bg-rose-500/10 px-2 py-0.5 rounded-full">
                    <AlertTriangle className="w-3 h-3" /> Save Failed
                  </span>
                )}
              </div>
            </div>
            <p className="text-[11px] text-secondary font-medium">
              Excel-Style High-Performance Ledger • {filteredData.length.toLocaleString()} Rows
            </p>
          </div>
        </div>

        {/* Action Controls & Buttons */}
        <div className="flex items-center gap-2 flex-wrap">
          {/* Undo / Redo */}
          <div className="flex items-center bg-surface-container border border-outline-variant rounded-xl p-0.5">
            <button
              onClick={handleUndo}
              disabled={history.length === 0}
              className="p-1.5 rounded-lg hover:bg-surface text-secondary hover:text-on-surface disabled:opacity-30 cursor-pointer"
              title="Undo (Ctrl+Z)"
            >
              <Undo2 className="w-4 h-4" />
            </button>
            <button
              onClick={handleRedo}
              disabled={redoStack.length === 0}
              className="p-1.5 rounded-lg hover:bg-surface text-secondary hover:text-on-surface disabled:opacity-30 cursor-pointer"
              title="Redo (Ctrl+Y)"
            >
              <Redo2 className="w-4 h-4" />
            </button>
          </div>

          {/* Column Visibility */}
          <button
            onClick={() => setIsColVisibilityOpen(true)}
            className="flex items-center gap-1.5 px-3 py-2 bg-surface border border-outline-variant hover:border-primary/50 text-secondary hover:text-on-surface rounded-xl text-xs font-bold transition-all cursor-pointer btn-tactile"
            title="Show / Hide Columns"
          >
            <Columns3 className="w-4 h-4" />
            <span>Columns</span>
          </button>

          {/* Due List PDF */}
          <button
            onClick={() => setIsDueListModalOpen(true)}
            className="flex items-center gap-1.5 px-3.5 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-xs font-bold uppercase tracking-wider shadow-md shadow-rose-600/20 transition-all cursor-pointer btn-tactile"
          >
            <FileText className="w-4 h-4" />
            <span>Due List</span>
          </button>

          {/* Camera Scanner */}
          <button
            onClick={() => setIsManifestScannerOpen(true)}
            className="flex items-center gap-1.5 px-3.5 py-2 bg-gradient-to-r from-emerald-600 to-teal-600 hover:brightness-110 text-white rounded-xl text-xs font-bold uppercase tracking-wider shadow-md shadow-emerald-600/20 transition-all cursor-pointer btn-tactile"
          >
            <Camera className="w-4 h-4" />
            <span>Scan Manifest</span>
          </button>

          {/* Import XLS Wizard */}
          <button
            onClick={() => setIsImportModalOpen(true)}
            className="flex items-center gap-1.5 px-3.5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold uppercase tracking-wider shadow-md shadow-indigo-600/20 transition-all cursor-pointer btn-tactile"
          >
            <Upload className="w-4 h-4" />
            <span>Import XLS</span>
          </button>

          {/* Export XLS */}
          <button
            onClick={() => setIsExportModalOpen(true)}
            className="flex items-center gap-1.5 px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold uppercase tracking-wider shadow-md shadow-emerald-600/20 transition-all cursor-pointer btn-tactile"
          >
            <Download className="w-4 h-4" />
            <span>Export XLS</span>
          </button>
        </div>
      </div>

      {/* Top Quick Control Bar */}
      <div className="bg-surface-container-low/80 backdrop-blur-xs border-b border-outline-variant px-4 py-2 flex flex-wrap items-center justify-between gap-2.5 shrink-0 select-none">
        
        {/* Left: Quick Search & Filter Controls */}
        <div className="flex items-center gap-2 flex-wrap">
          {/* Quick Search */}
          <div className="relative flex items-center">
            <Search className="w-3.5 h-3.5 text-secondary absolute left-2.5 pointer-events-none" />
            <input
              type="text"
              placeholder="Search party, miller, bill, road, area..."
              value={quickSearch}
              onChange={(e) => setQuickSearch(e.target.value)}
              className="pl-8 pr-7 py-1.5 bg-surface border border-outline-variant rounded-xl text-xs font-medium text-on-surface placeholder:text-secondary/60 focus:outline-none focus:ring-1 focus:ring-primary w-52 md:w-64 transition-all"
            />
            {quickSearch && (
              <button
                onClick={() => setQuickSearch('')}
                className="absolute right-2 text-secondary hover:text-on-surface p-0.5"
                title="Clear Search"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>

          {/* Shop Loc Dropdown */}
          <div className="flex items-center">
            <select
              value={quickShopLoc}
              onChange={(e) => setQuickShopLoc(e.target.value)}
              className={cn(
                "px-2.5 py-1.5 bg-surface border rounded-xl text-xs font-semibold focus:outline-none focus:ring-1 focus:ring-primary cursor-pointer max-w-[150px] truncate transition-colors",
                quickShopLoc !== 'All' ? "border-primary text-primary bg-primary/5" : "border-outline-variant text-on-surface"
              )}
              title="Filter by Shop / Buyer Location (Area)"
            >
              <option value="All">Shop Loc: All</option>
              {uniqueShopLocations.map(loc => (
                <option key={loc} value={loc}>{loc}</option>
              ))}
            </select>
          </div>

          {/* Road Dropdown */}
          <div className="flex items-center">
            <select
              value={quickRoad}
              onChange={(e) => setQuickRoad(e.target.value)}
              className={cn(
                "px-2.5 py-1.5 bg-surface border rounded-xl text-xs font-semibold focus:outline-none focus:ring-1 focus:ring-primary cursor-pointer max-w-[150px] truncate transition-colors",
                quickRoad !== 'All' ? "border-primary text-primary bg-primary/5" : "border-outline-variant text-on-surface"
              )}
              title="Filter by Road"
            >
              <option value="All">Road: All</option>
              {uniqueRoads.map(r => (
                <option key={r} value={r}>{r}</option>
              ))}
            </select>
          </div>

          {/* Status Dropdown */}
          <div className="flex items-center">
            <select
              value={quickStatus}
              onChange={(e) => setQuickStatus(e.target.value)}
              className={cn(
                "px-2.5 py-1.5 bg-surface border rounded-xl text-xs font-semibold focus:outline-none focus:ring-1 focus:ring-primary cursor-pointer transition-colors",
                quickStatus !== 'All' ? "border-primary text-primary bg-primary/5" : "border-outline-variant text-on-surface"
              )}
              title="Filter by Payment Status"
            >
              <option value="All">Status: All</option>
              <option value="Not Cleared">Status: Pending</option>
              <option value="Cleared">Status: Cleared</option>
            </select>
          </div>

          {/* Days Pending Dropdown + Inputs */}
          <div className={cn(
            "flex items-center gap-1 bg-surface border rounded-xl p-0.5 transition-colors",
            quickDaysOp !== 'all' ? "border-primary bg-primary/5" : "border-outline-variant"
          )}>
            <select
              value={quickDaysOp}
              onChange={(e) => setQuickDaysOp(e.target.value as any)}
              className="px-2 py-1 bg-transparent text-xs font-semibold text-on-surface focus:outline-none cursor-pointer"
              title="Filter by Days Pending"
            >
              <option value="all">Days: All</option>
              <option value=">">&gt; (More than)</option>
              <option value="<">&lt; (Less than)</option>
              <option value="=">= (Equal to)</option>
              <option value=">=">&ge; (At least)</option>
              <option value="<=">&le; (At most)</option>
              <option value="between">Between</option>
            </select>

            {quickDaysOp !== 'all' && (
              <input
                type="number"
                min="0"
                placeholder="Days"
                value={quickDaysVal}
                onChange={(e) => setQuickDaysVal(e.target.value)}
                className="w-14 px-1.5 py-1 bg-surface border border-outline-variant rounded text-xs font-bold text-primary focus:outline-none"
              />
            )}

            {quickDaysOp === 'between' && (
              <>
                <span className="text-[10px] text-secondary font-bold px-0.5">to</span>
                <input
                  type="number"
                  min="0"
                  placeholder="Max"
                  value={quickDaysVal2}
                  onChange={(e) => setQuickDaysVal2(e.target.value)}
                  className="w-14 px-1.5 py-1 bg-surface border border-outline-variant rounded text-xs font-bold text-primary focus:outline-none"
                />
              </>
            )}
          </div>

          {/* Clear Filters Button */}
          {hasActiveQuickFilters && (
            <button
              onClick={handleClearQuickFilters}
              className="flex items-center gap-1 px-2.5 py-1.5 bg-rose-500/10 hover:bg-rose-500/20 text-rose-600 rounded-xl text-xs font-bold transition-all cursor-pointer"
              title="Clear all active quick filters"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Clear</span>
            </button>
          )}
        </div>

        {/* Right: Due List PDF & + Add Sheet Buttons */}
        <div className="flex items-center gap-2">
          {/* Due List PDF Trigger */}
          <button
            onClick={() => setIsDueListModalOpen(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-rose-600 hover:bg-rose-700 text-white rounded-xl text-xs font-bold shadow-sm shadow-rose-600/20 transition-all cursor-pointer btn-tactile"
            title="Open Due List PDF Generator"
          >
            <FileText className="w-3.5 h-3.5" />
            <span>Due List PDF</span>
          </button>

          {/* + Insert Row Button */}
          <button
            type="button"
            onClick={() => handleInsertRow(activeCell?.r, 'below')}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-surface border border-outline-variant hover:border-primary/50 text-secondary hover:text-primary rounded-xl text-xs font-bold shadow-2xs transition-all cursor-pointer btn-tactile"
            title="Insert a new row below current selection (or at bottom)"
          >
            <Plus className="w-3.5 h-3.5 text-primary" />
            <span>Insert Row</span>
          </button>

          {/* + Add Sheet Trigger */}
          <button
            onClick={() => setIsAddSheetModalOpen(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-primary hover:bg-primary-hover text-on-primary rounded-xl text-xs font-bold shadow-sm shadow-primary/20 transition-all cursor-pointer btn-tactile"
            title="Create New Sheet"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Sheet</span>
          </button>
        </div>
      </div>

      {/* Spreadsheet Formula Bar */}
      <div className="bg-surface-container-low border-b border-outline-variant px-4 py-2 flex items-center gap-3 shrink-0">
        <div className="w-16 h-8 bg-surface border border-primary/30 rounded-lg flex items-center justify-center font-mono font-black text-primary text-xs shadow-xs">
          {activeCell ? `${getColLetter(activeCell.c)}${activeCell.r + 1}` : '--'}
        </div>
        <div className="text-secondary/50 font-mono text-xs font-bold select-none">
          fx
        </div>
        <div 
          className="flex-1 h-8 bg-surface rounded-xl flex items-center px-3 border border-outline-variant shadow-inner overflow-hidden select-text cursor-text focus-within:ring-2 focus-within:ring-primary focus-within:border-primary"
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <input
            ref={formulaInputRef}
            disabled={!activeCell}
            placeholder={activeCell ? "Enter value or formula starting with = (e.g. =J2*K2)" : "Select a cell to view or enter formula"}
            className="w-full bg-transparent outline-none text-xs font-mono font-bold text-on-surface disabled:opacity-40 disabled:cursor-not-allowed select-text cursor-text"
            value={formulaBarText}
            onFocus={() => {
              isFormulaFocused.current = true;
              if (isEditing) {
                stopEditing(true);
              }
            }}
            onChange={(e) => {
              setFormulaBarText(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                if (activeCell && visibleColumns[activeCell.c]) {
                  const targetRow = filteredData[activeCell.r];
                  if (targetRow) {
                    const rowId = targetRow.id ?? activeCell.r;
                    handleUpdateCell(rowId, visibleColumns[activeCell.c].id, formulaBarText);
                  }
                  if (activeCell.r < filteredData.length - 1) {
                    const nextR = activeCell.r + 1;
                    setActiveCell({ r: nextR, c: activeCell.c });
                    setSelectionRange({ startR: nextR, startC: activeCell.c, endR: nextR, endC: activeCell.c });
                  }
                }
                gridContainerRef.current?.focus({ preventScroll: true });
              } else if (e.key === 'Escape') {
                e.preventDefault();
                setFormulaBarText(activeCellRawValue !== undefined && activeCellRawValue !== null ? String(activeCellRawValue) : '');
                gridContainerRef.current?.focus({ preventScroll: true });
              }
            }}
            onBlur={() => {
              isFormulaFocused.current = false;
              if (activeCell && visibleColumns[activeCell.c]) {
                const targetRow = filteredData[activeCell.r];
                if (targetRow) {
                  const rowId = targetRow.id ?? activeCell.r;
                  handleUpdateCell(rowId, visibleColumns[activeCell.c].id, formulaBarText);
                }
              }
            }}
          />
        </div>

        {/* Quick Row Insert Actions */}
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => handleInsertRow(activeCell?.r, 'above')}
            className="flex items-center gap-1 px-2.5 py-1.5 bg-surface border border-outline-variant hover:border-primary/50 text-secondary hover:text-on-surface rounded-xl text-xs font-bold transition-all cursor-pointer btn-tactile shadow-2xs"
            title={activeCell ? `Insert new row above row ${activeCell.r + 1}` : "Insert row above"}
          >
            <ArrowUp className="w-3 h-3 text-primary" />
            <span className="hidden sm:inline">Insert Above</span>
          </button>
          <button
            type="button"
            onClick={() => handleInsertRow(activeCell?.r, 'below')}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-primary/10 hover:bg-primary/20 text-primary border border-primary/30 rounded-xl text-xs font-bold transition-all cursor-pointer btn-tactile shadow-2xs"
            title={activeCell ? `Insert new row below row ${activeCell.r + 1}` : "Insert row below"}
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Insert Row</span>
          </button>
        </div>
        {excelToast && (
          <div className="px-2.5 py-1 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20 rounded-lg text-xs font-bold animate-pulse flex items-center gap-1.5 shrink-0">
            <Sparkles className="w-3.5 h-3.5 text-emerald-500" />
            <span>{excelToast}</span>
          </div>
        )}
        {Object.keys(columnFilters).length > 0 && (
          <button
            onClick={() => setColumnFilters({})}
            className="text-[10px] font-bold text-rose-500 hover:underline uppercase flex items-center gap-1"
          >
            <X className="w-3 h-3" /> Clear {Object.keys(columnFilters).length} Filters
          </button>
        )}
      </div>

      {/* Synchronized Horizontal Top Scrollbar */}
      <div 
        ref={topScrollRef}
        className="overflow-x-auto overflow-y-hidden bg-surface-container-high border-b border-outline-variant/60 scrollbar-thin select-none shrink-0"
        style={{ height: '10px' }}
        onScroll={handleTopScroll}
      >
        <div style={{ width: `${totalTableWidth}px`, height: '1px' }} />
      </div>

      {/* Main Virtualized Grid Container */}
      <div
        key={`grid-viewport-${gridKey}`}
        ref={gridContainerRef}
        tabIndex={0}
        onKeyDown={handleKeyDown}
        onScroll={handleGridScroll}
        className="flex-1 min-h-0 overflow-auto bg-surface-container-lowest focus:outline-none scrollbar-thin select-none relative"
      >
        <div style={{ width: `${totalTableWidth}px`, height: `${totalRowsCount * ROW_HEIGHT + 44}px`, position: 'relative' }}>
          
          {/* Sticky Table Header */}
          <div className="sticky top-0 z-30 flex bg-surface-container-high border-b border-outline-variant text-[10px] font-black text-secondary uppercase tracking-widest h-11">
            
            {/* Corner Cell */}
            <div className="w-12 h-11 border-r border-outline-variant flex items-center justify-center sticky left-0 z-40 bg-surface-container-highest">
              <TableIcon className="w-3.5 h-3.5" />
            </div>

            {/* Column Headers */}
            {visibleColumns.map((col, cIdx) => {
              const isFiltered = !!columnFilters[col.id];
              const isSorted = sortConfig?.colId === col.id;

              return (
                <div
                  key={col.id}
                  style={{ width: `${col.width}px` }}
                  className={cn(
                    "h-11 border-r border-outline-variant px-2 flex items-center justify-between relative group select-none transition-colors",
                    activeCell?.c === cIdx ? "bg-primary/5 text-primary" : "bg-surface-container-high"
                  )}
                  onClick={() => {
                    // Column selection
                    setActiveCell({ r: 0, c: cIdx });
                    setSelectionRange({ startR: 0, startC: cIdx, endR: data.length - 1, endC: cIdx });
                  }}
                >
                  <div className="flex flex-col truncate pr-1">
                    <span className="text-[8px] font-mono opacity-50">{getColLetter(cIdx)}</span>
                    <span className="truncate font-black">{col.label}</span>
                  </div>

                  <div className="flex items-center gap-0.5">
                    {/* Sort Button */}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSortConfig(prev => {
                          if (prev?.colId === col.id) {
                            return prev.direction === 'asc' ? { colId: col.id, direction: 'desc' } : null;
                          }
                          return { colId: col.id, direction: 'asc' };
                        });
                      }}
                      className={cn(
                        "p-1 rounded hover:bg-surface-container transition-colors",
                        isSorted ? "text-primary font-bold" : "text-secondary/50 opacity-0 group-hover:opacity-100"
                      )}
                      title="Sort Column"
                    >
                      {isSorted && sortConfig?.direction === 'desc' ? (
                        <ChevronDown className="w-3 h-3 text-primary" />
                      ) : isSorted && sortConfig?.direction === 'asc' ? (
                        <ChevronUp className="w-3 h-3 text-primary" />
                      ) : (
                        <ArrowUpDown className="w-3 h-3" />
                      )}
                    </button>

                    {/* Filter Button */}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setOpenFilterColId(openFilterColId === col.id ? null : col.id);
                      }}
                      className={cn(
                        "p-1 rounded hover:bg-surface-container transition-colors relative",
                        isFiltered ? "text-emerald-600 font-bold bg-emerald-500/10" : "text-secondary/50 opacity-0 group-hover:opacity-100"
                      )}
                      title="Filter Column"
                    >
                      <Filter className="w-3 h-3" />
                      {isFiltered && (
                        <span className="absolute top-0 right-0 w-1.5 h-1.5 bg-emerald-500 rounded-full" />
                      )}
                    </button>
                  </div>

                  {/* Column Resize Handle */}
                  <div
                    onMouseDown={(e) => handleStartResize(col.id, e)}
                    className="absolute right-0 top-0 bottom-0 w-1.5 cursor-col-resize hover:bg-primary/50 transition-colors z-20"
                  />

                  {/* Excel-Style Column Filter Component */}
                  <ExcelColumnFilter
                    column={col}
                    activeFilter={columnFilters[col.id]}
                    dataset={data}
                    isOpen={openFilterColId === col.id}
                    onClose={() => setOpenFilterColId(null)}
                    onApply={(newFilter) => {
                      setColumnFilters(prev => {
                        const next = { ...prev };
                        if (newFilter) {
                          next[col.id] = newFilter;
                        } else {
                          delete next[col.id];
                        }
                        return next;
                      });
                    }}
                    onSort={(dir) => {
                      setSortConfig({ colId: col.id, direction: dir });
                    }}
                    currentSort={sortConfig?.colId === col.id ? sortConfig.direction : null}
                    parseAnyDate={parseAnyDate}
                    formatDateToDDMMYYYY={formatDateToDDMMYYYY}
                    getDaysPendingNum={getDaysPendingNum}
                  />
                </div>
              );
            })}
          </div>

          {/* Virtual Top Spacer */}
          <div style={{ height: `${topSpacerHeight}px` }} />

          {/* Visible Rows Window */}
          {visibleRows.map((row, indexOffset) => {
            const rIdx = startIndex + indexOffset;
            const isRowSelected = selectionRange && selectionRange.startR <= rIdx && rIdx <= selectionRange.endR;

            return (
              <div
                key={row.id || rIdx}
                style={{ height: `${ROW_HEIGHT}px` }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setRowContextMenu({ x: e.clientX, y: e.clientY, rowIndex: rIdx });
                }}
                className={cn(
                  "flex border-b border-outline-variant/20 hover:bg-surface-container-low/40 transition-colors",
                  highlightRowId && row?.id === highlightRowId && "bg-amber-500/20 ring-2 ring-inset ring-amber-500/70"
                )}
              >
                {/* Row Number Header */}
                <div
                  onClick={() => {
                    setActiveCell({ r: rIdx, c: 0 });
                    setSelectionRange({ startR: rIdx, startC: 0, endR: rIdx, endC: visibleColumns.length - 1 });
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setRowContextMenu({ x: e.clientX, y: e.clientY, rowIndex: rIdx });
                  }}
                  className={cn(
                    "w-12 h-full border-r border-outline-variant/60 text-[10px] font-mono font-black flex items-center justify-center sticky left-0 z-20 cursor-pointer select-none group/row",
                    activeCell?.r === rIdx ? "bg-primary text-on-primary" : "bg-surface-container-high text-secondary"
                  )}
                >
                  <span className="group-hover/row:hidden">{rIdx + 1}</span>
                  <div className="hidden group-hover/row:flex items-center justify-center gap-0.5 px-0.5">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleInsertRow(rIdx, 'below');
                      }}
                      className="p-1 text-primary hover:text-primary-hover hover:bg-primary/20 rounded cursor-pointer transition-colors"
                      title={`Insert row below ${rIdx + 1}`}
                    >
                      <Plus className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDeleteSingleRow(rIdx);
                      }}
                      className="p-1 text-rose-500 hover:text-rose-700 hover:bg-rose-500/20 rounded cursor-pointer transition-colors"
                      title={`Delete row ${rIdx + 1}`}
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                </div>

                {/* Cells */}
                {visibleColumns.map((col, cIdx) => {
                  const isActive = activeCell?.r === rIdx && activeCell?.c === cIdx;
                  const isCellInSelection = selectionRange &&
                    rIdx >= Math.min(selectionRange.startR, selectionRange.endR) &&
                    rIdx <= Math.max(selectionRange.startR, selectionRange.endR) &&
                    cIdx >= Math.min(selectionRange.startC, selectionRange.endC) &&
                    cIdx <= Math.max(selectionRange.startC, selectionRange.endC);

                  const selMaxR = selectionRange ? Math.max(selectionRange.startR, selectionRange.endR) : (activeCell ? activeCell.r : -1);
                  const selMaxC = selectionRange ? Math.max(selectionRange.startC, selectionRange.endC) : (activeCell ? activeCell.c : -1);
                  const isBottomRightOfSelection = !isEditing && selMaxR === rIdx && selMaxC === cIdx;

                  const isCellInCopiedRange = copiedRange &&
                    rIdx >= copiedRange.startR && rIdx <= copiedRange.endR &&
                    cIdx >= copiedRange.startC && cIdx <= copiedRange.endC;

                  const isCellInDragFill = dragFillState?.isDragging &&
                    rIdx > dragFillState.endR && rIdx <= dragFillState.targetR &&
                    cIdx >= dragFillState.startC && cIdx <= dragFillState.endC;

                  const rawVal = row ? row[col.id] : '';
                  let displayVal = (isActive && isFormulaFocused.current) ? formulaBarText : rawVal;

                  // Formula Evaluation
                  if (isFormula(rawVal)) {
                    const evaluated = evaluateFormula(rawVal, data, rIdx);
                    displayVal = evaluated.error ? evaluated.error : evaluated.result;
                  } else if (col.type === 'calc' && (col.id === 'amount' || col.id === 'netAmt') && rawVal) {
                    displayVal = `₹ ${formatINR(rawVal)}`;
                  } else if (col.type === 'date' && rawVal) {
                    displayVal = formatDateDisplay(rawVal);
                  }

                  // Days Pending formatting and cell badge styling
                  let daysBadgeClass: string | null = null;
                  if (col.id === 'noOfDays') {
                    // Check if row has an explicit preserved or imported value for noOfDays
                    const explicitVal = row?.noOfDays !== undefined && row?.noOfDays !== null && String(row?.noOfDays).trim() !== ''
                      ? String(row.noOfDays).trim()
                      : (row?.payment !== undefined && row?.payment !== null && String(row?.payment).trim() !== '' && !row?.noOfDays
                          ? String(row.payment).trim()
                          : '');

                    const hasDate = !!(row && row.date && isValidDate(row.date));
                    const daysNum = getDaysPendingNum(row);
                    const isRowCleared = /^(cleared|clear|paid)$/i.test(String(row?.noOfDayRec || '').trim());

                    if (isRowCleared && explicitVal) {
                      displayVal = explicitVal;
                      const matchNum = explicitVal.match(/\d+/);
                      const numForBadge = matchNum ? parseInt(matchNum[0], 10) : NaN;
                      if (!isNaN(numForBadge)) {
                        if (numForBadge >= 0 && numForBadge <= 14) {
                          daysBadgeClass = "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300 border border-emerald-300/50 dark:border-emerald-800/50 font-bold px-2 py-0.5 rounded text-[11px] leading-tight select-none";
                        } else if (numForBadge >= 15 && numForBadge <= 28) {
                          daysBadgeClass = "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 border border-amber-300/50 dark:border-amber-800/50 font-bold px-2 py-0.5 rounded text-[11px] leading-tight select-none";
                        } else if (numForBadge >= 29) {
                          daysBadgeClass = "bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300 border border-rose-300/50 dark:border-rose-800/50 font-bold px-2 py-0.5 rounded text-[11px] leading-tight select-none";
                        }
                      }
                    } else if (hasDate && isMeaningfulRow(row)) {
                      displayVal = `${daysNum} Days`;
                      if (daysNum >= 0 && daysNum <= 14) {
                        daysBadgeClass = "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300 border border-emerald-300/50 dark:border-emerald-800/50 font-bold px-2 py-0.5 rounded text-[11px] leading-tight select-none";
                      } else if (daysNum >= 15 && daysNum <= 28) {
                        daysBadgeClass = "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 border border-amber-300/50 dark:border-amber-800/50 font-bold px-2 py-0.5 rounded text-[11px] leading-tight select-none";
                      } else if (daysNum >= 29) {
                        daysBadgeClass = "bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300 border border-rose-300/50 dark:border-rose-800/50 font-bold px-2 py-0.5 rounded text-[11px] leading-tight select-none";
                      }
                    } else if (explicitVal) {
                      displayVal = explicitVal;
                    } else {
                      displayVal = '';
                    }
                  }

                  return (
                    <div
                      key={col.id}
                      style={{ width: `${col.width}px` }}
                      onClick={() => {
                        if (isEditing && isActive) return;
                        const isDropdown = col.type === 'select' || col.type === 'po-select';
                        if (isActive && isDropdown && !isEditing) {
                          startEditing(rIdx, cIdx);
                          return;
                        }
                        setActiveCell({ r: rIdx, c: cIdx });
                        setSelectionRange({ startR: rIdx, startC: cIdx, endR: rIdx, endC: cIdx });
                        gridContainerRef.current?.focus({ preventScroll: true });
                      }}
                      onDoubleClick={() => startEditing(rIdx, cIdx)}
                      onMouseEnter={() => {
                        if (dragFillState?.isDragging) {
                          setDragFillState(prev => prev ? { ...prev, targetR: rIdx } : null);
                        }
                      }}
                      className={cn(
                        "h-full border-r border-outline-variant/20 px-2 flex items-center text-xs truncate relative cursor-cell select-none transition-colors",
                        isActive && "ring-2 ring-primary ring-inset z-10 bg-primary/[0.04]",
                        isCellInSelection && !isActive && "bg-primary/[0.08]",
                        isCellInCopiedRange && "ring-2 ring-emerald-500 ring-dashed z-20 bg-emerald-500/[0.06] animate-pulse",
                        isCellInDragFill && "bg-primary/[0.12] ring-2 ring-primary ring-dashed z-20",
                        (col.id === 'noOfDays' || col.id === 'noOfDayRec') ? "justify-center" : (col.type === 'number' || col.type === 'calc' ? "justify-end text-right font-mono" : "justify-start text-on-surface")
                      )}
                    >
                      {isActive && isEditing ? (
                        <div 
                          className="absolute inset-0 z-30 bg-surface flex items-center shadow-lg"
                          onClick={(e) => e.stopPropagation()}
                          onMouseDown={(e) => e.stopPropagation()}
                        >
                          {col.type === 'select' || col.type === 'po-select' ? (
                            <select
                              ref={inputRef}
                              value={editValue}
                              onChange={(e) => {
                                const newVal = e.target.value;
                                if (newVal === '__CUSTOM__') {
                                  const custom = window.prompt(`Enter new ${col.label}:`);
                                  if (custom && custom.trim()) {
                                    const clean = custom.trim();
                                    skipBlurSaveRef.current = true;
                                    editValueRef.current = clean;
                                    setEditValue(clean);
                                    const targetRow = filteredData[activeCell?.r ?? rIdx] || row;
                                    const targetId = targetRow?.id ?? (row.id || rIdx);
                                    handleUpdateCell(targetId, col.id, clean);
                                  }
                                  setIsEditing(false);
                                  gridContainerRef.current?.focus({ preventScroll: true });
                                  setTimeout(() => {
                                    skipBlurSaveRef.current = false;
                                  }, 200);
                                  return;
                                }
                                skipBlurSaveRef.current = true;
                                editValueRef.current = newVal;
                                setEditValue(newVal);
                                const targetRow = filteredData[activeCell?.r ?? rIdx] || row;
                                const targetId = targetRow?.id ?? (row.id || rIdx);
                                handleUpdateCell(targetId, col.id, newVal);
                                setIsEditing(false);
                                gridContainerRef.current?.focus({ preventScroll: true });
                                setTimeout(() => {
                                  skipBlurSaveRef.current = false;
                                }, 200);
                              }}
                              onBlur={(e) => {
                                if (e.relatedTarget === formulaInputRef.current) return;
                                if (skipBlurSaveRef.current) return;
                                stopEditing(true);
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Escape') {
                                  e.stopPropagation();
                                  stopEditing(false);
                                  gridContainerRef.current?.focus({ preventScroll: true });
                                } else if (e.key === 'Enter' || e.key === 'Tab') {
                                  e.stopPropagation();
                                  stopEditing(true);
                                  gridContainerRef.current?.focus({ preventScroll: true });
                                }
                              }}
                              className="w-full h-full bg-surface text-on-surface px-2 text-xs font-bold outline-none ring-2 ring-primary border border-primary/50 rounded cursor-pointer"
                            >
                              <option value="">-- Select {col.label} --</option>
                              {(() => {
                                const baseOpts = getColumnDropdownOptions(col.id, row);
                                const fullOpts = (editValue && !baseOpts.includes(editValue))
                                  ? [editValue, ...baseOpts]
                                  : baseOpts;
                                return fullOpts.map(opt => (
                                  <option key={opt} value={opt} className="bg-surface text-on-surface py-1">
                                    {opt}
                                  </option>
                                ));
                              })()}
                              <option value="__CUSTOM__" className="text-primary font-bold">
                                + Type Custom {col.label}...
                              </option>
                            </select>
                          ) : (
                            <input
                              ref={inputRef}
                              value={editValue}
                              list={col.id === 'area' || col.id === 'place' ? 'arrival-roads-autocomplete' : undefined}
                              onChange={(e) => {
                                editValueRef.current = e.target.value;
                                setEditValue(e.target.value);
                              }}
                              onBlur={(e) => {
                                if (e.relatedTarget === formulaInputRef.current) return;
                                if (skipBlurSaveRef.current) return;
                                stopEditing(true);
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.stopPropagation();
                                  stopEditing(true);
                                  gridContainerRef.current?.focus({ preventScroll: true });
                                } else if (e.key === 'Escape') {
                                  e.stopPropagation();
                                  stopEditing(false);
                                  gridContainerRef.current?.focus({ preventScroll: true });
                                }
                              }}
                              className="w-full h-full bg-surface px-2 text-xs font-mono font-bold text-primary outline-none ring-2 ring-primary rounded border border-primary/50"
                            />
                          )}
                        </div>
                      ) : col.id === 'noOfDays' ? (
                        daysBadgeClass ? (
                          <span className={daysBadgeClass}>
                            {displayVal}
                          </span>
                        ) : (
                          <span className="text-secondary/60 text-[10px] font-bold">
                            {displayVal}
                          </span>
                        )
                      ) : col.id === 'noOfDayRec' ? (
                        <div className="w-full h-full flex items-center justify-between gap-1 overflow-hidden px-1">
                          <div className="truncate flex-1 flex items-center justify-center">
                            {(() => {
                              const statusStr = String(row?.noOfDayRec || displayVal || '').trim();
                              const isCleared = /^(cleared|clear|paid)$/i.test(statusStr);
                              if (isCleared) {
                                return (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setPaymentModalState({ isOpen: true, rowIndex: rIdx, row });
                                    }}
                                    className="inline-flex items-center gap-1 bg-emerald-100 hover:bg-emerald-200 text-emerald-800 dark:bg-emerald-950/60 dark:hover:bg-emerald-900/60 dark:text-emerald-300 border border-emerald-300/50 dark:border-emerald-800/50 font-bold px-2 py-0.5 rounded text-[11px] leading-tight select-none cursor-pointer transition-colors"
                                    title="Payment Cleared - Click to view or edit settlement details"
                                  >
                                    <CheckCircle2 className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                                    <span>Cleared</span>
                                  </button>
                                );
                              }

                              const hasMeaningful = isMeaningfulRow(row);
                              const hasDate = !!(row && row.date && isValidDate(row.date));
                              if (!hasMeaningful && !hasDate) {
                                return null;
                              }

                              const daysNum = getDaysPendingNum(row);
                              let statusBadgeClass = "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300 border border-emerald-300/50 dark:border-emerald-800/50 font-bold px-1.5 py-0.5 rounded text-[11px] leading-tight select-none";
                              if (daysNum >= 15 && daysNum <= 28) {
                                statusBadgeClass = "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 border border-amber-300/50 dark:border-amber-800/50 font-bold px-1.5 py-0.5 rounded text-[11px] leading-tight select-none";
                              } else if (daysNum >= 29) {
                                statusBadgeClass = "bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300 border border-rose-300/50 dark:border-rose-800/50 font-bold px-1.5 py-0.5 rounded text-[11px] leading-tight select-none";
                              }

                              return (
                                <div className="flex items-center gap-1.5">
                                  <span 
                                    className={cn(statusBadgeClass, "cursor-pointer hover:opacity-80 transition-opacity")} 
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setPaymentModalState({ isOpen: true, rowIndex: rIdx, row });
                                    }}
                                    title={`Arrival: ${row?.date || 'N/A'} - ${daysNum} days elapsed. Click to record payment.`}
                                  >
                                    {daysNum} {daysNum === 1 ? 'Day' : 'Days'} Pending
                                  </span>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setPaymentModalState({ isOpen: true, rowIndex: rIdx, row });
                                    }}
                                    className="inline-flex items-center gap-1 px-1.5 py-0.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded text-[10px] font-black uppercase tracking-wider shadow-xs hover:shadow transition-all shrink-0 cursor-pointer active:scale-95"
                                    title="Take Payment Entry for this pending bill"
                                  >
                                    <CreditCard className="w-3 h-3" />
                                    <span>Pay</span>
                                  </button>
                                </div>
                              );
                            })()}
                          </div>
                          <button
                            type="button"
                            title="Open Payment Entry Modal"
                            onClick={(e) => {
                              e.stopPropagation();
                              setPaymentModalState({ isOpen: true, rowIndex: rIdx, row });
                            }}
                            className="p-1 rounded hover:bg-primary/10 text-secondary/60 hover:text-primary shrink-0 transition-colors cursor-pointer"
                          >
                            <ChevronDown className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ) : col.id === 'billNo' ? (
                        <div className="flex items-center justify-between w-full h-full gap-1 overflow-hidden group/bill">
                          <span className="truncate font-mono font-bold">
                            {String(displayVal ?? '')}
                          </span>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setBillPhotoModalState({ isOpen: true, rowIndex: rIdx, row });
                            }}
                            className={cn(
                              "shrink-0 p-1 rounded-md transition-all cursor-pointer flex items-center gap-0.5",
                              row?.billPhoto
                                ? "text-emerald-600 dark:text-emerald-400 bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 shadow-xs"
                                : "text-secondary/40 hover:text-primary hover:bg-primary/10 opacity-70 group-hover/bill:opacity-100"
                            )}
                            title={row?.billPhoto ? "View attached bill photo/document" : "Attach bill photo/document"}
                          >
                            {row?.billPhoto ? (
                              <FileText className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                            ) : (
                              <Camera className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </div>
                      ) : (
                        <div className="w-full h-full flex items-center justify-between gap-1 overflow-hidden">
                          <span className="truncate">
                            {String(displayVal ?? '')}
                          </span>
                          {(col.type === 'select' || col.type === 'po-select') && (
                            <button
                              type="button"
                              title={`Select ${col.label}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                startEditing(rIdx, cIdx);
                              }}
                              className="p-1 rounded hover:bg-primary/10 text-secondary/60 hover:text-primary shrink-0 transition-colors cursor-pointer"
                            >
                              <ChevronDown className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      )}

                      {/* Excel Small Corner Drag-Handle for Bottom-Right of selection */}
                      {isBottomRightOfSelection && (
                        <div 
                          onMouseDown={(e) => handleFillHandleMouseDown(e, selMaxR, selMaxC)}
                          onDoubleClick={(e) => handleFillHandleDoubleClick(e, selMaxR, selMaxC)}
                          className="absolute -bottom-1 -right-1 w-2.5 h-2.5 bg-primary border-2 border-white dark:border-neutral-900 shadow-md cursor-crosshair z-30 hover:scale-125 transition-transform select-none"
                          title="Drag down to fill cells, or double-click to auto-fill column"
                        />
                      )}
                      {dragFillState?.isDragging && dragFillState.targetR > dragFillState.endR && rIdx === dragFillState.targetR && cIdx === dragFillState.endC && (
                        <div className="absolute top-full right-0 mt-1.5 z-40 bg-neutral-900/95 text-white text-[10px] font-mono font-bold px-2 py-0.5 rounded shadow-xl whitespace-nowrap pointer-events-none flex items-center gap-1 border border-neutral-700">
                          <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                          Fill down +{dragFillState.targetR - dragFillState.endR} rows
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            );
          })}

          {/* Virtual Bottom Spacer */}
          <div style={{ height: `${bottomSpacerHeight}px` }} />

          {/* Empty / No Matching Records State */}
          {filteredData.length === 0 && (
            <div className="absolute inset-x-0 top-24 flex flex-col items-center justify-center p-12 text-center z-10 pointer-events-auto">
              <div className="w-12 h-12 rounded-full bg-surface-container-high border border-outline-variant flex items-center justify-center text-secondary mb-3 shadow-sm">
                <Filter className="w-6 h-6 opacity-40" />
              </div>
              <h3 className="text-sm font-black text-on-surface mb-1">No matching records found</h3>
              <p className="text-xs text-secondary mb-4 max-w-sm">
                No rows match your current column filters or search criteria in {currentSheet.name}.
              </p>

              {/* Cross-sheet road discovery banner when filtered by a common road */}
              {quickRoad !== 'All' && otherSheetsWithQuickRoad.length > 0 && (
                <div className="mb-4 p-3.5 rounded-2xl bg-primary/10 border border-primary/20 max-w-md w-full text-left shadow-xs">
                  <p className="text-xs font-bold text-primary mb-1.5 flex items-center gap-1.5">
                    <span>📍 Road &quot;{quickRoad}&quot; found in other months:</span>
                  </p>
                  <div className="flex flex-wrap gap-1.5 mb-2.5">
                    {otherSheetsWithQuickRoad.map(m => (
                      <button
                        key={m.sheetId}
                        type="button"
                        onClick={() => setCurrentSheetId(m.sheetId)}
                        className="px-2.5 py-1 rounded-xl bg-surface border border-outline-variant text-[11px] font-bold text-on-surface hover:border-primary hover:text-primary transition-all cursor-pointer flex items-center gap-1.5 shadow-2xs active:scale-95"
                        title={`Switch to ${m.sheetName}`}
                      >
                        <span>{m.sheetName}</span>
                        <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-primary/15 text-primary font-black">{m.count} rows</span>
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedDueListRoads(quickRoad && quickRoad !== 'All' ? [quickRoad] : []);
                      setDueListScope('all_sheets');
                      setIsDueListModalOpen(true);
                    }}
                    className="text-[11px] font-bold text-primary hover:underline flex items-center gap-1 cursor-pointer"
                  >
                    <FileText className="w-3.5 h-3.5" />
                    <span>Generate Due List PDF for &quot;{quickRoad}&quot; across all months →</span>
                  </button>
                </div>
              )}

              <button
                onClick={handleClearQuickFilters}
                className="px-4 py-2 bg-primary hover:bg-primary-hover text-on-primary rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 shadow-sm cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Clear All Filters</span>
              </button>
            </div>
          )}

          {/* Datalist for cross-sheet road and area autocompletion */}
          <datalist id="arrival-roads-autocomplete">
            {uniqueRoads.map(r => (
              <option key={r} value={r} />
            ))}
          </datalist>
        </div>
      </div>

      {/* Bottom Summary Bar & Sheet Tabs */}
      <div className="bg-surface border-t border-outline-variant px-4 py-2 flex items-center justify-between gap-4 shrink-0 text-xs select-none sticky bottom-0 z-30 shadow-xs">
        
        {/* Sheet Tabs */}
        <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-none py-1">
          {sheets.map(sheet => (
            <div key={sheet.id} className="relative group flex items-center">
              <button
                onClick={() => {
                  setCurrentSheetId(sheet.id);
                  if (quickSearch) setQuickSearch('');
                }}
                className={cn(
                  "px-3 py-1.5 rounded-xl font-black text-xs transition-all whitespace-nowrap cursor-pointer",
                  sheet.id === currentSheetId
                    ? "bg-primary text-on-primary shadow-sm shadow-primary/20"
                    : "bg-surface-container hover:bg-surface-container-high text-secondary hover:text-on-surface"
                )}
              >
                {sheet.name}
              </button>
              {sheets.length > 1 && (
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    setSheetToDelete(sheet);
                  }}
                  className="opacity-0 group-hover:opacity-100 p-1 text-secondary hover:text-rose-500 rounded transition-opacity cursor-pointer -ml-2 mr-1"
                  title={`Delete sheet "${sheet.name}"`}
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
          ))}
          <button
            onClick={() => setIsAddSheetModalOpen(true)}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-surface-container hover:bg-surface-container-high text-secondary hover:text-on-surface transition-colors cursor-pointer text-xs font-bold"
            title="Add New Sheet"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Sheet</span>
          </button>
        </div>

        {/* Aggregated Totals Bar */}
        <div className="flex items-center gap-4 text-xs font-mono">
          <div>
            <span className="text-secondary text-[10px] uppercase font-bold block">Total QTLS</span>
            <span className="font-black text-on-surface">{stats.totalQty.toLocaleString()}</span>
          </div>
          <div className="h-6 w-px bg-outline-variant" />
          <div>
            <span className="text-secondary text-[10px] uppercase font-bold block">Total Amount</span>
            <span className="font-black text-on-surface">₹ {formatINR(stats.totalAmount)}</span>
          </div>
          <div className="h-6 w-px bg-outline-variant" />
          <div>
            <span className="text-secondary text-[10px] uppercase font-bold block">Total Net Due</span>
            <span className="font-black text-emerald-600">₹ {formatINR(stats.totalNetAmt)}</span>
          </div>
        </div>
      </div>

      {/* Due List PDF Options Modal */}
      <AnimatePresence>
        {isDueListModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-surface border border-outline-variant rounded-2xl shadow-2xl p-6 w-full max-w-lg max-h-[90vh] overflow-y-auto text-on-surface custom-scrollbar"
            >
              <div className="flex items-center justify-between pb-3 mb-4 border-b border-outline-variant/30 sticky -top-6 bg-surface z-10 pt-1">
                <div className="flex items-center gap-2.5">
                  <div className="p-2.5 rounded-xl bg-rose-500/10 text-rose-600">
                    <FileText className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="font-black text-base tracking-tight">Due List PDF Generation</h3>
                    <p className="text-[11px] text-secondary font-medium">
                      Active Sheet: <span className="font-bold text-on-surface">{currentSheet.name}</span>
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => setIsDueListModalOpen(false)}
                  className="p-1.5 rounded-lg hover:bg-surface-container text-secondary hover:text-on-surface cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="space-y-4">
                {/* Option 1: Road (Tick Boxes for Multiple Selection) */}
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="text-[11px] font-bold text-secondary uppercase flex items-center gap-1.5">
                      <span>Select Road(s)</span>
                      {selectedDueListRoads.length > 0 && (
                        <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-rose-500/10 text-rose-600 font-black">
                          {selectedDueListRoads.length} Selected
                        </span>
                      )}
                    </label>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setSelectedDueListRoads([])}
                        className={cn(
                          "text-[10px] font-bold transition-colors cursor-pointer",
                          selectedDueListRoads.length === 0
                            ? "text-rose-600 font-black"
                            : "text-secondary hover:text-on-surface"
                        )}
                        title="Include all roads without filtering"
                      >
                        All Roads ({uniqueRoads.length})
                      </button>
                      <span className="text-outline-variant/60 text-[10px]">|</span>
                      <button
                        type="button"
                        onClick={() => setSelectedDueListRoads([...uniqueRoads])}
                        className="text-[10px] font-bold text-secondary hover:text-on-surface cursor-pointer"
                        title="Check all individual road tick boxes"
                      >
                        Select All
                      </button>
                      {selectedDueListRoads.length > 0 && (
                        <>
                          <span className="text-outline-variant/60 text-[10px]">|</span>
                          <button
                            type="button"
                            onClick={() => setSelectedDueListRoads([])}
                            className="text-[10px] font-bold text-rose-600 hover:text-rose-700 cursor-pointer"
                            title="Reset to All Roads"
                          >
                            Clear
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Road Quick Search Filter */}
                  {uniqueRoads.length > 6 && (
                    <div className="relative mb-2">
                      <Search className="w-3.5 h-3.5 text-secondary absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        placeholder="Search roads..."
                        value={dueListRoadSearch}
                        onChange={(e) => setDueListRoadSearch(e.target.value)}
                        className="w-full pl-8 pr-7 py-1.5 bg-surface-container-low border border-outline-variant rounded-xl text-xs text-on-surface placeholder:text-secondary/60 focus:outline-none focus:ring-1 focus:ring-rose-500"
                      />
                      {dueListRoadSearch && (
                        <button
                          type="button"
                          onClick={() => setDueListRoadSearch('')}
                          className="absolute right-2 top-1/2 -translate-y-1/2 text-secondary hover:text-on-surface p-0.5"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  )}

                  {/* Tick Box Options List */}
                  <div className="p-2 bg-surface-container-low border border-outline-variant rounded-xl max-h-40 overflow-y-auto space-y-1 custom-scrollbar">
                    {/* "All Roads (Consolidated)" Tick Box */}
                    <div
                      onClick={() => setSelectedDueListRoads([])}
                      className={cn(
                        "flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-xs transition-all cursor-pointer select-none border",
                        selectedDueListRoads.length === 0
                          ? "bg-rose-500/10 border-rose-500 text-rose-700 dark:text-rose-400 font-bold shadow-2xs"
                          : "bg-surface border-transparent text-secondary hover:text-on-surface hover:bg-surface-container"
                      )}
                    >
                      <input
                        type="checkbox"
                        checked={selectedDueListRoads.length === 0}
                        onChange={() => setSelectedDueListRoads([])}
                        className="rounded border-outline-variant text-rose-600 focus:ring-rose-500 cursor-pointer accent-rose-600 w-4 h-4"
                      />
                      <span className="font-bold flex-1">All Roads (Consolidated)</span>
                      <span className="text-[10px] opacity-70 font-semibold">{uniqueRoads.length} total</span>
                    </div>

                    {/* Individual Road Tick Boxes */}
                    {uniqueRoads
                      .filter(r => !dueListRoadSearch || r.toLowerCase().includes(dueListRoadSearch.toLowerCase()))
                      .map(r => {
                        const isChecked = selectedDueListRoads.includes(r);
                        return (
                          <div
                            key={r}
                            onClick={() => {
                              setSelectedDueListRoads(prev => {
                                if (prev.includes(r)) {
                                  return prev.filter(item => item !== r);
                                } else {
                                  return [...prev, r];
                                }
                              });
                            }}
                            className={cn(
                              "flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-xs transition-all cursor-pointer select-none border",
                              isChecked
                                ? "bg-rose-500/10 border-rose-500 text-rose-700 dark:text-rose-400 font-bold shadow-2xs"
                                : "bg-surface border-transparent text-secondary hover:text-on-surface hover:bg-surface-container"
                            )}
                          >
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={() => {}} // Handled by parent container onClick
                              className="rounded border-outline-variant text-rose-600 focus:ring-rose-500 cursor-pointer accent-rose-600 w-4 h-4"
                            />
                            <span className="truncate flex-1 font-medium">{r}</span>
                          </div>
                        );
                      })}

                    {uniqueRoads.filter(r => !dueListRoadSearch || r.toLowerCase().includes(dueListRoadSearch.toLowerCase())).length === 0 && (
                      <p className="text-xs text-secondary italic py-2 text-center">No roads matching &quot;{dueListRoadSearch}&quot;</p>
                    )}
                  </div>
                </div>

                {/* Option 2: Scope (All Months across all sheets vs Current Sheet) */}
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-[11px] font-bold text-secondary uppercase">
                      Data Scope
                    </label>
                    <span className="text-[10px] text-secondary font-medium">
                      {dueListScope === 'all_sheets' ? 'All Months & Sheets' : `Current: ${currentSheet.name}`}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setDueListScope('all_sheets')}
                      className={cn(
                        "py-1.5 px-3 rounded-xl text-xs font-bold border transition-all cursor-pointer text-center",
                        dueListScope === 'all_sheets'
                          ? "bg-rose-500/10 border-rose-500 text-rose-700 dark:text-rose-400 font-black shadow-xs"
                          : "bg-surface-container-low border-outline-variant text-secondary hover:text-on-surface"
                      )}
                    >
                      🌐 All Months (Cross-Sheet)
                    </button>
                    <button
                      type="button"
                      onClick={() => setDueListScope('current_sheet')}
                      className={cn(
                        "py-1.5 px-3 rounded-xl text-xs font-bold border transition-all cursor-pointer text-center truncate",
                        dueListScope === 'current_sheet'
                          ? "bg-rose-500/10 border-rose-500 text-rose-700 dark:text-rose-400 font-black shadow-xs"
                          : "bg-surface-container-low border-outline-variant text-secondary hover:text-on-surface"
                      )}
                      title={currentSheet.name}
                    >
                      📄 {currentSheet.name} Only
                    </button>
                  </div>
                </div>

                {/* Option 3: Months (Single or Multiple) */}
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-[11px] font-bold text-secondary uppercase">
                      Select Month(s)
                    </label>
                    <span className="text-[10px] text-secondary">
                      {selectedDueListMonths.length === 0 ? 'All Months' : `${selectedDueListMonths.length} Selected`}
                    </span>
                  </div>
                  {availableDueListMonths.length === 0 ? (
                    <p className="text-xs text-secondary italic">No dated entries found in this sheet.</p>
                  ) : (
                    <div className="flex flex-wrap gap-1.5 p-2 bg-surface-container-low border border-outline-variant rounded-xl max-h-28 overflow-y-auto">
                      <button
                        type="button"
                        onClick={() => setSelectedDueListMonths([])}
                        className={cn(
                          "px-2.5 py-1 rounded-lg text-xs font-bold border transition-all cursor-pointer",
                          selectedDueListMonths.length === 0
                            ? "bg-rose-500 text-white border-rose-500 shadow-xs"
                            : "bg-surface border-outline-variant/60 text-secondary hover:text-on-surface hover:bg-surface-container"
                        )}
                      >
                        All Months
                      </button>
                      {availableDueListMonths.map(m => {
                        const isSelected = selectedDueListMonths.includes(m.key);
                        return (
                          <button
                            key={m.key}
                            type="button"
                            onClick={() => {
                              setSelectedDueListMonths(prev => {
                                if (prev.includes(m.key)) {
                                  return prev.filter(k => k !== m.key);
                                } else {
                                  return [...prev, m.key];
                                }
                              });
                            }}
                            className={cn(
                              "px-2.5 py-1 rounded-lg text-xs font-semibold border transition-all cursor-pointer flex items-center gap-1.5",
                              isSelected
                                ? "bg-rose-500/10 border-rose-500 text-rose-700 dark:text-rose-400 font-bold"
                                : "bg-surface border-outline-variant/60 text-secondary hover:text-on-surface hover:bg-surface-container"
                            )}
                          >
                            <span>{m.label}</span>
                            <span className={cn(
                              "text-[10px] px-1 py-0.2 rounded-full",
                              isSelected ? "bg-rose-500 text-white font-bold" : "bg-surface-container text-secondary"
                            )}>
                              {m.count}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Option 3: Status */}
                <div>
                  <label className="text-[11px] font-bold text-secondary uppercase block mb-1">
                    Status
                  </label>
                  <div className="grid grid-cols-3 gap-2">
                    {[
                      { id: 'Pending', label: 'Pending Only' },
                      { id: 'Cleared', label: 'Cleared Only' },
                      { id: 'All', label: 'All Statuses' }
                    ].map(st => (
                      <button
                        key={st.id}
                        type="button"
                        onClick={() => setDueListStatus(st.id as any)}
                        className={cn(
                          "py-2 px-3 rounded-xl text-xs font-bold border transition-all cursor-pointer text-center",
                          dueListStatus === st.id
                            ? "bg-rose-500/10 border-rose-500 text-rose-700 dark:text-rose-400 font-black shadow-xs"
                            : "bg-surface-container-low border-outline-variant text-secondary hover:text-on-surface"
                        )}
                      >
                        {st.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Option 3: Days Pending */}
                <div>
                  <label className="text-[11px] font-bold text-secondary uppercase block mb-1">
                    Days Pending
                  </label>
                  <div className="flex items-center gap-2 flex-wrap">
                    <select
                      value={dueListDaysOp}
                      onChange={(e) => setDueListDaysOp(e.target.value as any)}
                      className="px-3 py-2 bg-surface-container-low border border-outline-variant rounded-xl text-xs font-bold text-on-surface focus:outline-none focus:ring-2 focus:ring-rose-500 cursor-pointer"
                    >
                      <option value="all">All Days</option>
                      <option value=">">&gt; (Greater than)</option>
                      <option value="<">&lt; (Less than)</option>
                      <option value="=">= (Equal to)</option>
                      <option value=">=">&ge; (Greater or equal)</option>
                      <option value="<=">&le; (Less or equal)</option>
                      <option value="between">Between</option>
                    </select>

                    {dueListDaysOp !== 'all' && (
                      <input
                        type="number"
                        min="0"
                        placeholder="Days"
                        value={dueListDaysVal}
                        onChange={(e) => setDueListDaysVal(e.target.value)}
                        className="w-24 px-3 py-2 bg-surface-container-low border border-outline-variant rounded-xl text-xs font-bold text-on-surface focus:outline-none focus:ring-2 focus:ring-rose-500"
                      />
                    )}

                    {dueListDaysOp === 'between' && (
                      <>
                        <span className="text-xs text-secondary font-bold">to</span>
                        <input
                          type="number"
                          min="0"
                          placeholder="Max"
                          value={dueListDaysVal2}
                          onChange={(e) => setDueListDaysVal2(e.target.value)}
                          className="w-24 px-3 py-2 bg-surface-container-low border border-outline-variant rounded-xl text-xs font-bold text-on-surface focus:outline-none focus:ring-2 focus:ring-rose-500"
                        />
                      </>
                    )}
                  </div>
                </div>

                {/* Option 4: Sort Order */}
                <div>
                  <label className="text-[11px] font-bold text-secondary uppercase block mb-1">
                    Sort Order
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setDueListSortOrder('buyer_asc')}
                      className={cn(
                        "py-2 px-3 rounded-xl text-xs font-bold border transition-all cursor-pointer text-left flex items-center justify-between",
                        dueListSortOrder === 'buyer_asc'
                          ? "bg-rose-500/10 border-rose-500 text-rose-700 dark:text-rose-400 font-black shadow-xs"
                          : "bg-surface-container-low border-outline-variant text-secondary hover:text-on-surface"
                      )}
                    >
                      <span>🔤 Buyer Name (A to Z)</span>
                      {dueListSortOrder === 'buyer_asc' && <span className="text-[10px] text-rose-500 font-black">✓ Active</span>}
                    </button>
                    <button
                      type="button"
                      onClick={() => setDueListSortOrder('date_desc')}
                      className={cn(
                        "py-2 px-3 rounded-xl text-xs font-bold border transition-all cursor-pointer text-left flex items-center justify-between",
                        dueListSortOrder === 'date_desc'
                          ? "bg-rose-500/10 border-rose-500 text-rose-700 dark:text-rose-400 font-black shadow-xs"
                          : "bg-surface-container-low border-outline-variant text-secondary hover:text-on-surface"
                      )}
                    >
                      <span>📅 Date (Newest First)</span>
                      {dueListSortOrder === 'date_desc' && <span className="text-[10px] text-rose-500 font-black">✓ Active</span>}
                    </button>
                    <button
                      type="button"
                      onClick={() => setDueListSortOrder('days_desc')}
                      className={cn(
                        "py-2 px-3 rounded-xl text-xs font-bold border transition-all cursor-pointer text-left flex items-center justify-between",
                        dueListSortOrder === 'days_desc'
                          ? "bg-rose-500/10 border-rose-500 text-rose-700 dark:text-rose-400 font-black shadow-xs"
                          : "bg-surface-container-low border-outline-variant text-secondary hover:text-on-surface"
                      )}
                    >
                      <span>⏳ Due Days (Highest)</span>
                      {dueListSortOrder === 'days_desc' && <span className="text-[10px] text-rose-500 font-black">✓ Active</span>}
                    </button>
                    <button
                      type="button"
                      onClick={() => setDueListSortOrder('amount_desc')}
                      className={cn(
                        "py-2 px-3 rounded-xl text-xs font-bold border transition-all cursor-pointer text-left flex items-center justify-between",
                        dueListSortOrder === 'amount_desc'
                          ? "bg-rose-500/10 border-rose-500 text-rose-700 dark:text-rose-400 font-black shadow-xs"
                          : "bg-surface-container-low border-outline-variant text-secondary hover:text-on-surface"
                      )}
                    >
                      <span>💰 Amount (Highest)</span>
                      {dueListSortOrder === 'amount_desc' && <span className="text-[10px] text-rose-500 font-black">✓ Active</span>}
                    </button>
                  </div>
                </div>

                {/* PDF Specifications Summary */}
                <div className="p-3 bg-surface-container-low rounded-xl border border-outline-variant/30 text-[11px] text-secondary space-y-1">
                  <p className="font-bold text-on-surface">Exact 10 PDF Columns:</p>
                  <p className="font-mono text-[10px] text-secondary">
                    Date • Party Name • Party Loc • Miller Name • No. of Days Pending • Bill No • QTLs • Rate • Amount • LH
                  </p>
                  <p className="text-[10px] text-emerald-600 dark:text-emerald-400 font-semibold pt-1">
                    ✓ PDF filters operate independently and will not alter the live grid view or sheet data.
                  </p>
                </div>

                <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-outline-variant/20">
                  <button
                    type="button"
                    onClick={() => setIsDueListModalOpen(false)}
                    className="px-4 py-2 text-xs font-bold text-secondary hover:bg-surface-container rounded-xl transition-all cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleGenerateDueListPDF}
                    className="px-5 py-2 text-xs font-black text-white bg-rose-600 hover:bg-rose-700 rounded-xl shadow-md shadow-rose-600/20 transition-all cursor-pointer flex items-center gap-1.5"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Generate PDF</span>
                  </button>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Add Sheet Modal */}
      <AnimatePresence>
        {isAddSheetModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-surface border border-outline-variant rounded-2xl shadow-2xl p-6 w-full max-w-md text-on-surface"
            >
              <div className="flex items-center justify-between pb-3 mb-4 border-b border-outline-variant/30">
                <div className="flex items-center gap-2.5">
                  <div className="p-2 rounded-xl bg-primary/10 text-primary">
                    <Plus className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="font-black text-base tracking-tight">Create New Sheet</h3>
                    <p className="text-[11px] text-secondary font-medium">Add by Month or Custom Sheet Name</p>
                  </div>
                </div>
                <button
                  onClick={() => setIsAddSheetModalOpen(false)}
                  className="p-1.5 rounded-lg hover:bg-surface-container text-secondary hover:text-on-surface cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Mode Switcher */}
              <div className="grid grid-cols-2 p-1 bg-surface-container-low rounded-xl mb-4 text-xs font-bold">
                <button
                  type="button"
                  onClick={() => setCreateSheetMode('month')}
                  className={cn(
                    "py-1.5 rounded-lg transition-all cursor-pointer",
                    createSheetMode === 'month' ? "bg-surface text-primary shadow-xs" : "text-secondary hover:text-on-surface"
                  )}
                >
                  By Month
                </button>
                <button
                  type="button"
                  onClick={() => setCreateSheetMode('custom')}
                  className={cn(
                    "py-1.5 rounded-lg transition-all cursor-pointer",
                    createSheetMode === 'custom' ? "bg-surface text-primary shadow-xs" : "text-secondary hover:text-on-surface"
                  )}
                >
                  Custom Name
                </button>
              </div>

              <form onSubmit={handleCreateSheet} className="space-y-4">
                {createSheetMode === 'month' ? (
                  <>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="text-[11px] font-bold text-secondary uppercase block mb-1">Month</label>
                        <select
                          value={selectedSheetMonth}
                          onChange={(e) => setSelectedSheetMonth(e.target.value)}
                          className="w-full px-3 py-2 bg-surface-container-low border border-outline-variant rounded-xl text-xs font-bold text-on-surface focus:outline-none focus:ring-2 focus:ring-primary cursor-pointer"
                        >
                          {MONTH_NAMES.map(m => (
                            <option key={m} value={m}>{m}</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="text-[11px] font-bold text-secondary uppercase block mb-1">Year</label>
                        <select
                          value={selectedSheetYear}
                          onChange={(e) => setSelectedSheetYear(e.target.value)}
                          className="w-full px-3 py-2 bg-surface-container-low border border-outline-variant rounded-xl text-xs font-bold text-on-surface focus:outline-none focus:ring-2 focus:ring-primary cursor-pointer"
                        >
                          {['2024', '2025', '2026', '2027', '2028'].map(y => (
                            <option key={y} value={y}>{y}</option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <label className="flex items-center gap-2 p-2.5 bg-surface-container-low rounded-xl border border-outline-variant/30 text-xs text-secondary cursor-pointer">
                      <input
                        type="checkbox"
                        checked={copyMainEntriesForMonth}
                        onChange={(e) => setCopyMainEntriesForMonth(e.target.checked)}
                        className="w-4 h-4 rounded text-primary focus:ring-primary"
                      />
                      <span>Copy matching records from Main Sheet ({selectedSheetMonth} {selectedSheetYear})</span>
                    </label>
                  </>
                ) : (
                  <div>
                    <label className="text-[11px] font-bold text-secondary uppercase block mb-1">Sheet Name</label>
                    <input
                      type="text"
                      placeholder="e.g. Special Consignment, Buffer..."
                      value={newSheetInputName}
                      onChange={(e) => setNewSheetInputName(e.target.value)}
                      className="w-full px-3 py-2 bg-surface-container-low border border-outline-variant rounded-xl text-xs font-bold text-on-surface focus:outline-none focus:ring-2 focus:ring-primary"
                      autoFocus
                    />
                  </div>
                )}

                <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-outline-variant/20">
                  <button
                    type="button"
                    onClick={() => setIsAddSheetModalOpen(false)}
                    className="px-4 py-2 text-xs font-bold text-secondary hover:bg-surface-container rounded-xl transition-all cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="px-5 py-2 text-xs font-black text-white bg-primary hover:bg-primary-hover rounded-xl shadow-md shadow-primary/20 transition-all cursor-pointer flex items-center gap-1.5"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Create Sheet</span>
                  </button>
                </div>
              </form>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Delete Sheet Confirmation Modal */}
      <AnimatePresence>
        {sheetToDelete && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-surface border border-outline-variant rounded-2xl shadow-2xl p-6 w-full max-w-md text-on-surface"
            >
              <div className="flex items-center gap-2.5 text-rose-600 mb-3">
                <div className="p-2 rounded-xl bg-rose-500/10">
                  <Trash2 className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-black text-base tracking-tight">Delete Sheet</h3>
                  <p className="text-[10px] text-secondary font-medium">Permanent action</p>
                </div>
              </div>
              <p className="text-xs text-secondary mb-6 leading-relaxed">
                Are you sure you want to delete <span className="font-black text-on-surface">"{sheetToDelete.name}"</span>? All imported and recorded arrivals on this sheet will be permanently deleted from the database.
              </p>
              <div className="flex items-center justify-end gap-3">
                <button
                  type="button"
                  disabled={isDeletingSheet}
                  onClick={() => setSheetToDelete(null)}
                  className="px-4 py-2 text-xs font-bold text-secondary hover:bg-surface-container rounded-xl transition-all cursor-pointer disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={isDeletingSheet}
                  onClick={() => handleConfirmDeleteSheet(sheetToDelete)}
                  className="px-5 py-2 text-xs font-black text-white bg-rose-600 hover:bg-rose-700 rounded-xl shadow-md transition-all cursor-pointer flex items-center gap-1.5 disabled:opacity-50"
                >
                  {isDeletingSheet ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Deleting Data...</span>
                    </>
                  ) : (
                    <>
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Delete Sheet & Data</span>
                    </>
                  )}
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Excel / CSV Import Modal */}
      <ExcelImportModal
        isOpen={isImportModalOpen}
        onClose={() => setIsImportModalOpen(false)}
        currentSheetId={currentSheetId}
        currentSheetName={currentSheet.name}
        onImportComplete={(importedRows, mode, targetSheetNameParam) => {
          // Stable sort imported rows oldest to newest by Arrival Date
          const sortedImported = sortArrivalRowsOldestToNewest(importedRows).map(normalizeRowDaysAndStatus);

          // Determine target sheet:
          // 1. If targetSheetNameParam was explicitly provided from the Excel tab/sheet, prefer it.
          // 2. Otherwise use the active currentSheet.
          let resolvedTargetName = targetSheetNameParam || currentSheet.name;
          let targetSheetIdToActivate = currentSheetId;

          // Check if a sheet with this name already exists
          const existingSheet = sheets.find(s => s.name.toLowerCase() === resolvedTargetName.toLowerCase());
          if (existingSheet) {
            resolvedTargetName = existingSheet.name;
            targetSheetIdToActivate = existingSheet.id;
          } else {
            targetSheetIdToActivate = `sheet-${resolvedTargetName.toLowerCase().replace(/[^a-z0-9]/g, '-')}`;
          }

          // Ensure every imported row is assigned to the target sheet
          const preparedImported = sortedImported.map((row, rIdx) => ({
            ...row,
            sheetId: targetSheetIdToActivate,
            sheetName: resolvedTargetName,
            id: row.id || `row-${targetSheetIdToActivate}-${rIdx + 1}`
          }));

          // Update sheets directly and preserve all rows without scattering or dropping!
          setSheets(prevSheets => {
            const targetSheet = prevSheets.find(s => s.id === targetSheetIdToActivate || s.name.toLowerCase() === resolvedTargetName.toLowerCase());
            const currentNonEmpty = (targetSheet?.data || []).filter(r => isMeaningfulRow(r));
            const baseCurrent = mode === 'overwrite' ? [] : currentNonEmpty;

            const finalMeaningful = [...baseCurrent, ...preparedImported];
            const emptyPaddingCount = Math.max(0, INITIAL_ROWS - finalMeaningful.length);
            const finalData = [...finalMeaningful];
            const defaultDate = getDefaultDateForSheetName(resolvedTargetName);
            for (let i = 0; i < emptyPaddingCount; i++) {
              finalData.push({
                id: `row-empty-${Date.now()}-${finalData.length}-${Math.random().toString(36).substring(2, 6)}`,
                date: defaultDate,
                sheetId: targetSheetIdToActivate,
                sheetName: resolvedTargetName
              });
            }

            let found = false;
            const nextSheets = prevSheets.map(s => {
              if (s.id === targetSheetIdToActivate || s.name.toLowerCase() === resolvedTargetName.toLowerCase()) {
                found = true;
                return {
                  ...s,
                  id: targetSheetIdToActivate,
                  name: resolvedTargetName,
                  data: finalData
                };
              }
              return s;
            });

            if (!found) {
              nextSheets.push({
                id: targetSheetIdToActivate,
                name: resolvedTargetName,
                data: finalData
              });
            }

            localStorage.setItem('arrival_entry_sheets_v4', JSON.stringify(nextSheets));
            localStorage.setItem('arrival_entry_data_v4', JSON.stringify(finalData));
            return nextSheets;
          });

          // Persist target sheet definition to Firestore arrival_sheets
          setCollectionDoc('arrival_sheets', targetSheetIdToActivate, {
            id: targetSheetIdToActivate,
            name: resolvedTargetName,
            createdAt: Date.now()
          }).catch(() => {});
          invalidateCollectionCache('arrival_sheets');

          // Switch active sheet to the one containing the imported rows
          setCurrentSheetId(targetSheetIdToActivate);

          // Reset all filters & search immediately so imported rows are not filtered out
          setColumnFilters({});
          setQuickSearch('');
          setQuickShopLoc('All');
          setQuickRoad('All');
          setQuickStatus('All');
          setQuickDaysOp('all');
          setQuickDaysVal('');
          setQuickDaysVal2('');
          setSelectedDueArea('All');
          setSortConfig(null);

          // Reset scroll to top
          setScrollTop(0);
          if (gridContainerRef.current) {
            gridContainerRef.current.scrollTop = 0;
          }

          // Invalidate Firestore cache ref so future sheet changes load fresh data
          loadedSheetIdsRef.current.clear();

          // Force virtual grid to remount and re-render without manual scroll or filter clicks
          setGridKey(k => k + 1);

          setIsImportModalOpen(false);
        }}
      />

      {/* Column Visibility Modal */}
      <ColumnVisibilityModal
        isOpen={isColVisibilityOpen}
        onClose={() => setIsColVisibilityOpen(false)}
        columns={columns}
        hiddenColIds={hiddenColIds}
        onToggleColumn={(colId) => {
          setHiddenColIds(prev => {
            const next = new Set(prev);
            if (next.has(colId)) next.delete(colId);
            else next.add(colId);
            localStorage.setItem('arrival_entry_col_visibility', JSON.stringify(Array.from(next)));
            return next;
          });
        }}
        onShowAll={() => {
          setHiddenColIds(new Set());
          localStorage.removeItem('arrival_entry_col_visibility');
        }}
        onResetDefaults={() => {
          setHiddenColIds(new Set());
          localStorage.removeItem('arrival_entry_col_visibility');
        }}
      />

      {/* Manifest Camera Scanner Modal */}
      <ManifestCameraScanner
        isOpen={isManifestScannerOpen}
        onClose={() => setIsManifestScannerOpen(false)}
        onApply={handleApplyManifest}
        hasSelectedRow={!!activeCell && activeCell.r >= 0}
        selectedRowIndex={activeCell?.r}
        knownSuppliers={allAvailableSuppliers}
        knownBuyers={allAvailableBuyers}
        knownBrands={dynamicBrands.length > 0 ? dynamicBrands : BRANDS}
      />

      {/* Bill Photo Modal */}
      <BillPhotoModal
        isOpen={billPhotoModalState.isOpen}
        onClose={() => setBillPhotoModalState(prev => ({ ...prev, isOpen: false }))}
        row={billPhotoModalState.row}
        rowIndex={billPhotoModalState.rowIndex}
        onSavePhoto={(photoUrl) => {
          const targetId = billPhotoModalState.row?.id || billPhotoModalState.rowIndex;
          handleUpdateCell(targetId, 'billPhoto', photoUrl);
        }}
        onRemovePhoto={() => {
          const targetId = billPhotoModalState.row?.id || billPhotoModalState.rowIndex;
          handleUpdateCell(targetId, 'billPhoto', '');
        }}
      />

      {/* Payment Entry Modal for Pending/Settled Row */}
      <ArrivalPaymentModal
        isOpen={paymentModalState.isOpen}
        onClose={() => setPaymentModalState(prev => ({ ...prev, isOpen: false }))}
        row={paymentModalState.row}
        rowIndex={paymentModalState.rowIndex}
        onSavePayment={handleSavePaymentEntry}
        onNavigateToPayments={() => navigate('/payments')}
      />

      {/* Export XLS Modal (Current Sheet or Merge Sheets) */}
      <AnimatePresence>
        {isExportModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 10 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 10 }}
              className="bg-surface border border-outline-variant rounded-2xl shadow-2xl w-full max-w-xl text-on-surface overflow-hidden flex flex-col max-h-[85vh]"
            >
              {/* Modal Header */}
              <div className="px-6 py-4 border-b border-outline-variant flex items-center justify-between bg-surface-container-lowest/50 shrink-0">
                <div className="flex items-center gap-3">
                  <div className="p-2 rounded-xl bg-emerald-500/10 text-emerald-600">
                    <Download className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="font-black text-base tracking-tight">Export Arrival Records</h3>
                    <p className="text-[11px] text-secondary font-medium">Download as Excel workbook (.xlsx)</p>
                  </div>
                </div>
                <button
                  onClick={() => setIsExportModalOpen(false)}
                  className="p-1.5 text-secondary hover:text-on-surface hover:bg-surface-container rounded-lg transition-all cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Mode Switcher Tabs */}
              <div className="px-6 pt-4 pb-2 shrink-0">
                <div className="grid grid-cols-2 p-1 bg-surface-container-low rounded-xl border border-outline-variant/60 gap-1 text-xs font-bold">
                  <button
                    type="button"
                    onClick={() => setExportTab('current')}
                    className={cn(
                      'flex items-center justify-center gap-2 py-2 rounded-lg transition-all cursor-pointer',
                      exportTab === 'current'
                        ? 'bg-surface text-primary shadow-xs font-black'
                        : 'text-secondary hover:text-on-surface'
                    )}
                  >
                    <FileSpreadsheet className="w-4 h-4" />
                    <span>Current Sheet Only</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setExportTab('merge')}
                    className={cn(
                      'flex items-center justify-center gap-2 py-2 rounded-lg transition-all cursor-pointer',
                      exportTab === 'merge'
                        ? 'bg-surface text-emerald-600 shadow-xs font-black'
                        : 'text-secondary hover:text-on-surface'
                    )}
                  >
                    <Layers className="w-4 h-4" />
                    <span>Merge Sheets & Export</span>
                  </button>
                </div>
              </div>

              {/* Modal Body */}
              <div className="px-6 py-3 overflow-y-auto flex-1 space-y-4">
                {exportTab === 'current' ? (
                  <div className="py-2 space-y-4">
                    <div className="p-4 rounded-xl bg-surface-container-low border border-outline-variant/60 flex items-center justify-between">
                      <div className="space-y-1">
                        <span className="text-[10px] uppercase tracking-wider font-bold text-secondary">Active Sheet</span>
                        <h4 className="text-base font-black text-on-surface flex items-center gap-2">
                          <FileSpreadsheet className="w-4 h-4 text-primary" />
                          {currentSheet.name}
                        </h4>
                        <p className="text-xs text-secondary">
                          Contains {(currentSheet.data || []).filter(r => isMeaningfulRow(r)).length} recorded arrivals
                        </p>
                      </div>
                      <div className="text-right">
                        <span className="px-2.5 py-1 bg-emerald-500/10 text-emerald-700 text-xs font-bold rounded-lg border border-emerald-500/20">
                          Ready to export
                        </span>
                      </div>
                    </div>

                    <div className="text-xs text-secondary leading-relaxed bg-surface-container-lowest p-3.5 rounded-xl border border-outline-variant/40">
                      Exports all valid records from <span className="font-bold text-on-surface">{currentSheet.name}</span> with all visible columns, values, and calculated totals.
                    </div>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <div>
                        <h4 className="text-xs font-black text-on-surface">Select & Reorder Sheets to Merge</h4>
                        <p className="text-[11px] text-secondary">Output will be ONE single flat worksheet with a single header row</p>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={selectAllSheetsForMerge}
                          className="text-[11px] font-bold text-primary hover:underline cursor-pointer"
                        >
                          Select All
                        </button>
                        <span className="text-outline text-xs">•</span>
                        <button
                          type="button"
                          onClick={clearAllSheetsForMerge}
                          className="text-[11px] font-bold text-secondary hover:text-on-surface cursor-pointer"
                        >
                          Clear All
                        </button>
                      </div>
                    </div>

                    {/* Ordered Sheet List: selected sheets displayed in order of selectedSheetsForMerge, then unselected sheets */}
                    <div className="border border-outline-variant rounded-xl overflow-hidden divide-y divide-outline-variant/60 bg-surface-container-lowest max-h-64 overflow-y-auto">
                      {[
                        ...selectedSheetsForMerge.map(id => sheets.find(s => s.id === id)).filter(Boolean) as typeof sheets,
                        ...sheets.filter(s => !selectedSheetsForMerge.includes(s.id))
                      ].map(sheet => {
                        const isSelected = selectedSheetsForMerge.includes(sheet.id);
                        const seqIndex = selectedSheetsForMerge.indexOf(sheet.id);
                        const rowCount = (sheet.data || []).filter(r => isMeaningfulRow(r)).length;

                        return (
                          <div
                            key={sheet.id}
                            className={cn(
                              'px-3.5 py-2.5 flex items-center justify-between gap-3 transition-colors',
                              isSelected ? 'bg-surface hover:bg-surface-container-low/50' : 'opacity-60 bg-surface-container-low/30'
                            )}
                          >
                            <div className="flex items-center gap-3 min-w-0">
                              <button
                                type="button"
                                onClick={() => toggleSheetForMerge(sheet.id)}
                                className="cursor-pointer text-primary focus:outline-none"
                              >
                                {isSelected ? (
                                  <CheckSquare className="w-4 h-4 text-emerald-600" />
                                ) : (
                                  <Square className="w-4 h-4 text-secondary" />
                                )}
                              </button>

                              {isSelected ? (
                                <span className="w-6 h-6 rounded-md bg-emerald-500/10 text-emerald-700 text-[11px] font-black flex items-center justify-center shrink-0">
                                  #{seqIndex + 1}
                                </span>
                              ) : (
                                <span className="w-6 h-6 rounded-md bg-surface-container text-secondary text-[11px] font-bold flex items-center justify-center shrink-0">
                                  -
                                </span>
                              )}

                              <div className="min-w-0">
                                <span className="text-xs font-black text-on-surface truncate block">
                                  {sheet.name}
                                </span>
                                <span className="text-[10px] text-secondary font-medium">
                                  {rowCount} records
                                </span>
                              </div>
                            </div>

                            {/* Reordering Controls (Only active for selected sheets) */}
                            {isSelected && (
                              <div className="flex items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  disabled={seqIndex === 0}
                                  onClick={() => moveMergeSheet(seqIndex, 'up')}
                                  title="Move Up in export sequence"
                                  className="p-1 rounded-lg hover:bg-surface-container text-secondary hover:text-on-surface disabled:opacity-30 disabled:pointer-events-none transition-all cursor-pointer"
                                >
                                  <ArrowUp className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  disabled={seqIndex === selectedSheetsForMerge.length - 1}
                                  onClick={() => moveMergeSheet(seqIndex, 'down')}
                                  title="Move Down in export sequence"
                                  className="p-1 rounded-lg hover:bg-surface-container text-secondary hover:text-on-surface disabled:opacity-30 disabled:pointer-events-none transition-all cursor-pointer"
                                >
                                  <ArrowDown className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>

                    <div className="p-3 bg-amber-500/10 border border-amber-500/20 rounded-xl text-[11px] text-amber-800 dark:text-amber-300 leading-relaxed">
                      💡 Merged XLS generates <span className="font-bold">ONE worksheet only</span>. Headers appear once at row 0, and records will be appended in sequence #1, #2, etc. Empty padding rows are automatically excluded.
                    </div>
                  </div>
                )}
              </div>

              {/* Modal Footer */}
              <div className="px-6 py-4 border-t border-outline-variant bg-surface-container-lowest/50 flex items-center justify-between shrink-0">
                <button
                  type="button"
                  onClick={() => setIsExportModalOpen(false)}
                  className="px-4 py-2 text-xs font-bold text-secondary hover:bg-surface-container rounded-xl transition-all cursor-pointer btn-tactile"
                >
                  Cancel
                </button>

                {exportTab === 'current' ? (
                  <button
                    type="button"
                    onClick={exportCurrentSheet}
                    className="px-5 py-2.5 text-xs font-black text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl shadow-md shadow-emerald-600/20 transition-all cursor-pointer flex items-center gap-2 btn-tactile"
                  >
                    <Download className="w-4 h-4" />
                    <span>Download {currentSheet.name} (.xlsx)</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={exportMergedSheets}
                    disabled={selectedSheetsForMerge.length === 0}
                    className="px-5 py-2.5 text-xs font-black text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 disabled:pointer-events-none rounded-xl shadow-md shadow-emerald-600/20 transition-all cursor-pointer flex items-center gap-2 btn-tactile"
                  >
                    <Download className="w-4 h-4" />
                    <span>Download Merged XLS ({selectedSheetsForMerge.length} Sheets)</span>
                  </button>
                )}
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Right-Click Context Menu for Row Operations */}
      {rowContextMenu && (
        <div
          style={{
            position: 'fixed',
            left: `${Math.min(window.innerWidth - 220, rowContextMenu.x)}px`,
            top: `${Math.min(window.innerHeight - 200, rowContextMenu.y)}px`,
            zIndex: 9999
          }}
          onClick={(e) => e.stopPropagation()}
          className="w-52 bg-surface/95 backdrop-blur-md border border-outline-variant rounded-2xl shadow-2xl p-1.5 flex flex-col text-xs font-semibold text-on-surface animate-in fade-in zoom-in-95 duration-100"
        >
          <div className="px-3 py-1.5 text-[10px] uppercase font-black tracking-wider text-secondary border-b border-outline-variant/40 mb-1">
            Row {rowContextMenu.rowIndex + 1} Actions
          </div>
          
          <button
            type="button"
            onClick={() => {
              const idx = rowContextMenu.rowIndex;
              setRowContextMenu(null);
              handleInsertRow(idx, 'above');
            }}
            className="w-full px-3 py-2 text-left rounded-xl hover:bg-surface-container flex items-center gap-2.5 transition-colors cursor-pointer text-on-surface group"
          >
            <div className="w-5 h-5 rounded-lg bg-primary/10 text-primary flex items-center justify-center group-hover:scale-110 transition-transform">
              <ArrowUp className="w-3.5 h-3.5" />
            </div>
            <span>Insert 1 row above</span>
          </button>

          <button
            type="button"
            onClick={() => {
              const idx = rowContextMenu.rowIndex;
              setRowContextMenu(null);
              handleInsertRow(idx, 'below');
            }}
            className="w-full px-3 py-2 text-left rounded-xl hover:bg-surface-container flex items-center gap-2.5 transition-colors cursor-pointer text-on-surface group"
          >
            <div className="w-5 h-5 rounded-lg bg-primary/10 text-primary flex items-center justify-center group-hover:scale-110 transition-transform">
              <ArrowDown className="w-3.5 h-3.5" />
            </div>
            <span>Insert 1 row below</span>
          </button>

          <div className="h-px bg-outline-variant/40 my-1" />

          <button
            type="button"
            onClick={() => {
              const idx = rowContextMenu.rowIndex;
              setRowContextMenu(null);
              handleDeleteSingleRow(idx);
            }}
            className="w-full px-3 py-2 text-left rounded-xl hover:bg-rose-500/10 text-rose-600 flex items-center gap-2.5 transition-colors cursor-pointer group"
          >
            <div className="w-5 h-5 rounded-lg bg-rose-500/15 text-rose-600 flex items-center justify-center group-hover:scale-110 transition-transform">
              <Trash2 className="w-3.5 h-3.5" />
            </div>
            <span>Delete row {rowContextMenu.rowIndex + 1}</span>
          </button>
        </div>
      )}

      {/* Excel floating action toast */}
      <AnimatePresence>
        {excelToast && (
          <motion.div
            initial={{ opacity: 0, y: 12, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 12, scale: 0.95 }}
            className="fixed bottom-6 right-6 z-50 px-4 py-2.5 bg-neutral-900/95 dark:bg-neutral-100 text-white dark:text-neutral-900 font-bold text-xs rounded-2xl shadow-2xl border border-neutral-700/60 dark:border-neutral-300 flex items-center gap-2.5 pointer-events-none"
          >
            <Sparkles className="w-4 h-4 text-emerald-400 dark:text-emerald-600" />
            <span>{excelToast}</span>
          </motion.div>
        )}
      </AnimatePresence>

    </div>
  );
}
