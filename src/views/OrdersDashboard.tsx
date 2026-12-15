import React, { useState, useEffect, useMemo } from 'react';
import { ShoppingCart, TrendingUp, Activity, ChevronRight, MoreVertical, Package, Truck, AlertCircle, Search, Filter, CheckCircle2, ChevronDown, ChevronUp, Plus, PlusCircle, X, Lock, CreditCard, RefreshCw, Trash2, Loader2, Clock, History, Eye, ArrowUpRight, Archive, Copy, MessageSquare, User, Inbox, Check, Edit3, Calendar } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { AreaChart, Area, XAxis, ResponsiveContainer, Tooltip, CartesianGrid } from 'recharts';
import { cn, formatINR, getRegisteredSuppliers, getPrimaryRegisteredSupplier, sanitizeSupplierName, removeDeletedPlacedOrderId } from '../lib/utils';
import { useNavigate } from 'react-router-dom';
import { useCart } from '../context/CartContext';
import { getCollectionDocs, syncCollection, setCollectionDoc, deleteCollectionDoc, createLedgerEntriesForOrder, db, runPlacedOrderTransaction } from '../lib/firebase';
import { getSubOrderStableKey, mergeSubOrderNotificationOutcomes, applyEmailFailureGuard } from '../utils/orderNotificationMerge';
import { ensureOrderHasPermanentSubOrderIds } from '../utils/poLedgerLinkage';
import { doc, deleteDoc, collection, getDocs, getDocsFromServer, onSnapshot } from 'firebase/firestore';
import SearchableSelect from '../components/SearchableSelect';
import { generateSupplierPOEmailHtml, resolveSupplierProfile, isAuthenticSupplierEmail } from '../utils/poEmailTemplate';
import { dispatchOrderPlacedWhatsApp, sanitizeBrandName } from '../lib/whatsapp';
import {
  invalidateOperationalOrdersCache,
  generateRandomPoNumber,
  getNextManualOrderNumber,
  getNextSupplierSubOrderNumber,
  getSupplierCode,
  resolveSubOrderNumber,
  parseOperationalDate,
  getPlacedOrderVolume,
  getValidDeduplicatedPlacedOrders,
  reconcilePlacedOrdersWithCloud
} from '../utils/orderOperations';
import { getAuthToken, getAuthUser, getValidAuthToken } from '../lib/auth';
import merchantsDirectory from '../data/merchants_directory.json';
import { dispatchPurchaseOrderEmail } from '../services/poEmailClient';


// Default base suppliers and buyers fallback
const DEFAULT_SUPPLIERS: { id: string; name: string }[] = [];

const DEFAULT_BUYERS: { id: string; name: string }[] = (merchantsDirectory as any[]).map((b: any) => ({
  id: b.id || `BUY-${b.name}`,
  name: b.name
}));

const BASE_REGISTERED_PRODUCTS: Record<string, string[]> = {};

const orders: any[] = [];

const ARCHIVED_ACCEPTED_ORDERS: any[] = [];

const BUYER_PROFILES_LOOKUP: Record<string, { email: string; phone: string }> = {
  'TEJAS': { email: 'nani@tejasc.in', phone: '9945351166' },
  'TEJAS CANVASSING': { email: 'nani@tejasc.in', phone: '9945351166' },
  'TEJAS ADINARAYAN': { email: 'nani@tejasc.in', phone: '9945351166' },
  'VISION STORES': { email: 'visionstores@gmail.com', phone: '9945351166' },
};


const resolveBuyerProfile = (buyerName: string) => {
  const norm = (buyerName || '').trim().toUpperCase()
    .replace(/\s*\(LLC\)/gi, '')
    .replace(/\.$/, '');

  try {
    const saved = localStorage.getItem('stakeholders_v2');
    if (saved) {
      const parsed = JSON.parse(saved);
      const buyers = Array.isArray(parsed.buyers) ? parsed.buyers : [];
      const matched = buyers.find((b: any) => {
        const bNorm = (b.name || '').trim().toUpperCase()
          .replace(/\s*\(LLC\)/gi, '')
          .replace(/\.$/, '');
        return bNorm === norm || bNorm.includes(norm) || norm.includes(bNorm);
      });
      if (matched && matched.phone) {
        const cleanPhone = String(matched.phone).replace(/[^0-9]/g, '');
        return {
          email: matched.email || `${(norm || '').toLowerCase().replace(/[^a-z0-9]/g, '')}@gmail.com`,
          phone: cleanPhone.length >= 10 ? cleanPhone.slice(-10) : cleanPhone
        };
      }
    }
  } catch (e) {
    console.warn("Error resolving dynamic buyer profile from localStorage:", e);
  }

  try {
    const regReqs = JSON.parse(localStorage.getItem('buyer_registration_requests') || '[]');
    const matchedReq = regReqs.find((b: any) => {
      const bNorm = (b.name || '').trim().toUpperCase();
      return bNorm === norm || bNorm.includes(norm) || norm.includes(bNorm);
    });
    if (matchedReq && matchedReq.phone) {
      const cleanPhone = String(matchedReq.phone).replace(/[^0-9]/g, '');
      return {
        email: matchedReq.email || `${(norm || '').toLowerCase().replace(/[^a-z0-9]/g, '')}@gmail.com`,
        phone: cleanPhone.length >= 10 ? cleanPhone.slice(-10) : cleanPhone
      };
    }
  } catch (e) { }

  // Fallback to verified merchants directory
  const dirMatch = (merchantsDirectory as any[]).find((b: any) => {
    const bNorm = (b.name || '').trim().toUpperCase()
      .replace(/\s*\(LLC\)/gi, '')
      .replace(/\.$/, '');
    return bNorm === norm || bNorm.includes(norm) || norm.includes(bNorm);
  });
  if (dirMatch && dirMatch.phone) {
    const cleanPhone = String(dirMatch.phone).replace(/[^0-9]/g, '');
    return {
      email: dirMatch.email || `${(norm || '').toLowerCase().replace(/[^a-z0-9]/g, '')}@gmail.com`,
      phone: cleanPhone.length >= 10 ? cleanPhone.slice(-10) : cleanPhone
    };
  }

  if (BUYER_PROFILES_LOOKUP[norm]) return BUYER_PROFILES_LOOKUP[norm];
  for (const k of Object.keys(BUYER_PROFILES_LOOKUP)) {
    if (norm.includes(k) || k.includes(norm)) return BUYER_PROFILES_LOOKUP[k];
  }

  const defaultUserPhone = (localStorage.getItem('userPhone') || localStorage.getItem('testWhatsappPhone') || '9945351166').replace(/[^0-9]/g, '').slice(-10);
  return {
    email: `${(norm || '').toLowerCase().replace(/[^a-z0-9]/g, '')}@gmail.com`,
    phone: defaultUserPhone
  };
};

export const isPendingApproval = (status?: string): boolean => {
  const s = String(status || '').trim().toLowerCase();
  return !s ||
    s === 'pending approval' ||
    s === 'pending' ||
    s === 'awaiting approval' ||
    s === 'pending confirmation' ||
    s === 'pending batch' ||
    s === 'unassigned' ||
    s === 'draft order' ||
    s === 'draft' ||
    s === 'new' ||
    s === 'submitted';
};

export const normalizeOrder = (raw: any): any => {
  if (!raw || typeof raw !== 'object') return raw;

  const buyer = String(
    raw.buyer ||
    raw.requestedBy ||
    raw.buyerName ||
    raw.partyName ||
    raw.customerName ||
    raw.merchantName ||
    raw.user ||
    'Unassigned'
  ).trim();

  const product = String(
    raw.product ||
    raw.productVariety ||
    raw.variety ||
    raw.brand ||
    raw.items ||
    raw.itemName ||
    'Rice Product'
  ).trim();

  const qty = Number(raw.qty ?? raw.quantity ?? raw.volume ?? raw.totalQty ?? 0);
  const rate = Number(raw.rate ?? raw.pricePerUnit ?? raw.agreedRate ?? raw.price ?? raw.unitPrice ?? 0);

  const urgency = String(raw.urgency || raw.priority || raw.priorityTier || 'Standard').trim();
  const color = raw.color || (urgency === 'Critical' ? 'red' : urgency === 'High' ? 'orange' : 'zinc');

  let initials = raw.initials;
  if (!initials && buyer && buyer !== 'Unassigned') {
    const parts = buyer.split(' ').filter(Boolean);
    initials = parts.map((p: string) => p[0]).join('').toUpperCase().slice(0, 2);
  }
  if (!initials) initials = 'UB';

  let date = raw.date || raw.orderDate;
  if (!date && raw.createdAt) {
    try {
      date = new Date(raw.createdAt).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
    } catch {
      date = 'Today';
    }
  }
  if (!date) date = 'Today';

  const rawStatus = String(raw.status || '').trim();
  const isApproved = rawStatus.toLowerCase() === 'approved' || rawStatus.toLowerCase() === 'accepted' || rawStatus.toLowerCase() === 'awaiting grouping';
  const status = isPendingApproval(rawStatus) ? 'Pending Approval' : (rawStatus || 'Pending Approval');
  let rawSupplier = raw.supplier || raw.millerName || raw.assignedSupplier || '';
  const supplier = sanitizeSupplierName(rawSupplier, 'Pending');

  let orderType = raw.orderType;
  if (!orderType) {
    if (
      String(raw.id || '').toUpperCase().startsWith('MO-') ||
      String(raw.id || '').toUpperCase().startsWith('MA-') ||
      raw.isManual === true ||
      raw.source === 'manual'
    ) {
      orderType = 'manual';
    } else {
      orderType = 'store';
    }
  }

  const brand = String(raw.brand || product).trim();
  const buyerRequestNo = raw.buyerRequestNo || (
    String(raw.id || '').toUpperCase().startsWith('MO-') ||
      String(raw.id || '').toUpperCase().startsWith('SO-')
      ? raw.id
      : undefined
  );

  return {
    ...raw,
    id: raw.id,
    orderType,
    buyerRequestNo,
    supplierCode: raw.supplierCode || undefined,
    supplierSubOrderNo: raw.supplierSubOrderNo || undefined,
    subOrderNo: raw.supplierSubOrderNo || raw.subOrderNo || raw.orderNo || raw.id,
    orderNo: raw.supplierSubOrderNo || raw.orderNo || raw.id,
    buyer,
    product,
    brand,
    qty,
    rate,
    urgency,
    color,
    initials,
    date,
    status,
    isArchived: isApproved ? false : !!raw.isArchived,
    supplier,
    loadingDays: raw.loadingDays !== undefined ? raw.loadingDays : 0,
    unloadingPoint: raw.unloadingPoint || 'shop',
    remarks: raw.remarks !== undefined ? raw.remarks : ''
  };
};


export default function OrdersDashboard() {
  const navigate = useNavigate();
  const { setIsOpen } = useCart();
  const [selectedOrders, setSelectedOrders] = useState<string[]>([]);
  const [selectionWarning, setSelectionWarning] = useState<string | null>(null);
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [filterSupplier, setFilterSupplier] = useState('');
  const [filterProduct, setFilterProduct] = useState('');
  const [filterOrderType, setFilterOrderType] = useState<'all' | 'manual' | 'store'>('all');
  const [assignedBatchSupplier, setAssignedBatchSupplier] = useState(() => getPrimaryRegisteredSupplier(''));
  const [autoDispatchStatus, setAutoDispatchStatus] = useState<{
    isSending: boolean;
    progress: number;
    logs: string[];
    currentAction: string;
  } | null>(null);

  const [selectedMerchant, setSelectedMerchant] = useState<string | null>(null);
  const [merchantHistoryLoading, setMerchantHistoryLoading] = useState(false);
  const [activeHistoryTab, setActiveHistoryTab] = useState<'orders' | 'payments'>('orders');
  const [showPendingPaymentsOnly, setShowPendingPaymentsOnly] = useState(true);
  const [showArrivedOrdersOnly, setShowArrivedOrdersOnly] = useState(false);
  const [merchantHistory, setMerchantHistory] = useState<{
    orders: any[];
    payments: any[];
    profile: any;
  } | null>(null);

  const [arrivalEntries, setArrivalEntries] = useState<any[]>(() => {
    try {
      const raw = localStorage.getItem('arrival_entry_data_v4');
      if (raw) return JSON.parse(raw);
    } catch { }
    return [];
  });
  const [expandedOrderId, setExpandedOrderId] = useState<string | null>(null);
  const [actionLoadingId, setActionLoadingId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Authoritative cloud placed_orders snapshot ref so localStorage events never overwrite Firestore data
  const cloudPlacedRef = React.useRef<any[]>([]);

  // Placed orders list for dynamic volume and today's dispatch tracking
  const [placedOrdersList, setPlacedOrdersList] = useState<any[]>(() => {
    try {
      const raw = localStorage.getItem('placed_orders');
      const parsed = raw ? JSON.parse(raw) : [];
      return getValidDeduplicatedPlacedOrders(parsed);
    } catch {
      return [];
    }
  });

  // Today's Approved & Placed Orders History modal state
  const [isTodayHistoryModalOpen, setIsTodayHistoryModalOpen] = useState(false);
  const [todayHistoryTab, setTodayHistoryTab] = useState<'all' | 'placed' | 'approved'>('all');
  const [todayHistorySearch, setTodayHistorySearch] = useState('');

  // Everyday Placed Orders History (Daily Ledger) states
  const [isTodayStatsCardExpanded, setIsTodayStatsCardExpanded] = useState(false);
  const [expandedDailyDates, setExpandedDailyDates] = useState<Record<string, boolean>>({});
  const [dailyHistorySearch, setDailyHistorySearch] = useState('');

  // Archived orders state (declared early so metrics and tables have access)
  const [isArchivedExpanded, setIsArchivedExpanded] = useState(false);
  const [archivedOrders, setArchivedOrders] = useState<any[]>(() => {
    return ARCHIVED_ACCEPTED_ORDERS.map(o => normalizeOrder({ ...o, status: o.status || 'Accepted', isArchived: true }));
  });
  const [isLoadingArchived, setIsLoadingArchived] = useState(false);
  const [archivedSearchQuery, setArchivedSearchQuery] = useState('');
  const [archivedSupplierFilter, setArchivedSupplierFilter] = useState('');
  const [archivedProductFilter, setArchivedProductFilter] = useState('');
  const [archivedStatusFilter, setArchivedStatusFilter] = useState<'all' | 'approved' | 'rejected'>('all');
  const [archivedFeedback, setArchivedFeedback] = useState<string | null>(null);
  const [selectedArchivedOrder, setSelectedArchivedOrder] = useState<any | null>(null);

  // Auto-sync placed_orders updates across local tabs/windows without overwriting authoritative cloud state
  useEffect(() => {
    const handleStorageChange = () => {
      try {
        const raw = localStorage.getItem('placed_orders');
        const localParsed = raw ? JSON.parse(raw) : [];
        if (Array.isArray(localParsed)) {
          setPlacedOrdersList(reconcilePlacedOrdersWithCloud(cloudPlacedRef.current, localParsed));
        }
      } catch { }
    };
    window.addEventListener('storage', handleStorageChange);
    window.addEventListener('placed-orders-updated', handleStorageChange);
    return () => {
      window.removeEventListener('storage', handleStorageChange);
      window.removeEventListener('placed-orders-updated', handleStorageChange);
    };
  }, []);

  // Keyboard shortcut to close today's history modal
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsTodayHistoryModalOpen(false);
    };
    if (isTodayHistoryModalOpen) {
      window.addEventListener('keydown', handleKeyDown);
    }
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isTodayHistoryModalOpen]);

  useEffect(() => {
    async function loadArrivalEntries() {
      try {
        const localArrivals = JSON.parse(localStorage.getItem('arrival_entry_data_v4') || '[]');
        const cloudArrivals = await getCollectionDocs('arrival_entries').catch(() => []);

        let finalArr = [...localArrivals];
        if (cloudArrivals && cloudArrivals.length > 0) {
          const grid = Array(Math.max(30, cloudArrivals.length, localArrivals.length)).fill(0).map((_, i) => {
            return localArrivals[i] || {};
          });
          cloudArrivals.forEach(row => {
            const idx = parseInt(row.id?.replace('row-', '') || '');
            if (!isNaN(idx) && idx >= 0) {
              const { id, ...cloudRow } = row;
              const localRow = grid[idx];

              const isCloudReal = !!(cloudRow.partyName || cloudRow.millerName || cloudRow.billNo);
              const isLocalReal = !!(localRow && (localRow.partyName || localRow.millerName || localRow.billNo));

              let shouldOverwrite = false;
              if (!isLocalReal && isCloudReal) {
                shouldOverwrite = true;
              } else if (isLocalReal && isCloudReal) {
                const localTime = localRow.lastUpdated ? new Date(localRow.lastUpdated).getTime() : 0;
                const cloudTime = cloudRow.lastUpdated ? new Date(cloudRow.lastUpdated).getTime() : 0;
                if (cloudTime > localTime || !localRow.lastUpdated) {
                  shouldOverwrite = true;
                }
              } else if (!isLocalReal && !isCloudReal) {
                shouldOverwrite = true;
              }

              if (shouldOverwrite) {
                grid[idx] = row;
              }
            }
          });
          finalArr = grid.filter(g => g && Object.keys(g).length > 0);
        }
        setArrivalEntries(finalArr);
      } catch (e) {
        console.warn("Failed to load arrival entries:", e);
      }
    }
    loadArrivalEntries();
  }, []);

  const getOrderBillNo = (orderId: string) => {
    const matchingArrival = arrivalEntries.find(row =>
      row && row.purchaseOrderNo && String(row.purchaseOrderNo).trim() === String(orderId).trim()
    );
    return matchingArrival?.billNo || orderId;
  };

  const handleOpenMerchantModal = async (buyerName: string) => {
    setSelectedMerchant(buyerName);
    setMerchantHistoryLoading(true);
    setActiveHistoryTab('orders');
    setShowPendingPaymentsOnly(true); // Reset to pending only by default
    setShowArrivedOrdersOnly(false); // Reset to all orders initially

    let profile: any = {
      name: buyerName,
      email: `${(buyerName || '').toLowerCase().replace(/[^a-z0-9]/g, '')}@gmail.com`,
      phone: resolveBuyerProfile(buyerName).phone ? `+91 ${resolveBuyerProfile(buyerName).phone.replace(/^91/, '')}` : '+91 99453 51166',
      address: 'No. 15, APMC Yard, Yeshwanthpur, Bangalore, Karnataka - 560022',
      gstin: '29AAGCV7712M1ZP'
    };

    try {
      const savedStakeholders = JSON.parse(localStorage.getItem('stakeholders_v2') || '{}');
      const buyers = savedStakeholders.buyers || [];
      const matched = buyers.find((b: any) => b.name?.trim().toUpperCase() === buyerName.trim().toUpperCase());
      if (matched) {
        profile = matched;
      } else {
        const cloudStakeholders = await getCollectionDocs('stakeholders').catch(() => []);
        const matchedCloud = cloudStakeholders.find((b: any) => b.name?.trim().toUpperCase() === buyerName.trim().toUpperCase());
        if (matchedCloud) {
          profile = matchedCloud;
        }
      }
    } catch (e) {
      console.warn("Failed to load profile for merchant:", e);
    }

    let allOrdersList: any[] = [];
    try {
      const localRequests = JSON.parse(localStorage.getItem('procurement_requests') || '[]');
      const cloudRequests = await getCollectionDocs('procurement_requests').catch(() => []);
      const localPlaced = JSON.parse(localStorage.getItem('placed_orders') || '[]');
      const cloudPlaced = await getCollectionDocs('placed_orders').catch(() => []);

      const combined = [...localRequests, ...cloudRequests, ...localPlaced, ...cloudPlaced];
      const unique = Array.from(new Map(combined.map(item => [item.id, item])).values()).map(normalizeOrder);
      allOrdersList = unique;
    } catch (e) {
      console.warn("Failed to load orders for merchant history:", e);
    }

    const merchantOrders = allOrdersList.filter(o =>
      o.buyer && o.buyer.trim().toUpperCase() === buyerName.trim().toUpperCase()
    );

    let merchantPaymentsList: any[] = [];
    try {
      // 1. Fetch physical cargo entries
      const localArrivals = JSON.parse(localStorage.getItem('arrival_entry_data_v4') || '[]');
      const cloudArrivals = await getCollectionDocs('arrival_entries').catch(() => []);

      let finalArr = [...localArrivals];
      if (cloudArrivals && cloudArrivals.length > 0) {
        const grid = Array(Math.max(30, cloudArrivals.length, localArrivals.length)).fill(0).map((_, i) => {
          return localArrivals[i] || {};
        });
        cloudArrivals.forEach(row => {
          const idx = parseInt(row.id?.replace('row-', '') || '');
          if (!isNaN(idx) && idx >= 0) {
            const { id, ...cloudRow } = row;
            const localRow = grid[idx];

            const isCloudReal = !!(cloudRow.partyName || cloudRow.millerName || cloudRow.billNo);
            const isLocalReal = !!(localRow && (localRow.partyName || localRow.millerName || localRow.billNo));

            let shouldOverwrite = false;
            if (!isLocalReal && isCloudReal) {
              shouldOverwrite = true;
            } else if (isLocalReal && isCloudReal) {
              const localTime = localRow.lastUpdated ? new Date(localRow.lastUpdated).getTime() : 0;
              const cloudTime = cloudRow.lastUpdated ? new Date(cloudRow.lastUpdated).getTime() : 0;
              if (cloudTime > localTime || !localRow.lastUpdated) {
                shouldOverwrite = true;
              }
            } else if (!isLocalReal && !isCloudReal) {
              shouldOverwrite = true;
            }

            if (shouldOverwrite) {
              grid[idx] = row;
            }
          }
        });
        finalArr = grid.filter(g => g && Object.keys(g).length > 0);
      }

      // 2. Fetch trade orders (placed_orders)
      const localPlaced = JSON.parse(localStorage.getItem('placed_orders') || '[]');
      const cloudPlaced = await getCollectionDocs('placed_orders').catch(() => []);
      const combinedPlaced = [...localPlaced, ...cloudPlaced];
      const uniquePlaced = Array.from(new Map(combinedPlaced.map(item => [item.id, item])).values());

      // Filter and map consolidated arrived orders/cargo
      const activeArrivals = finalArr.filter(row => row && (row.partyName || row.millerName || row.billNo || row.qty));

      const consolidatedPayments = activeArrivals.map((row, index) => {
        // Find matching placed order
        const matchingOrder = uniquePlaced.find((p: any) => {
          if (!p) return false;
          if (row.purchaseOrderNo && String(row.purchaseOrderNo).trim() === String(p.id).trim()) {
            return true;
          }
          if (row.billNo && p.billNo && String(row.billNo).trim().toLowerCase() === String(p.billNo).trim().toLowerCase()) {
            return true;
          }
          const rowParty = String(row.partyName || '').toLowerCase().trim();
          const rowMiller = String(row.millerName || '').toLowerCase().trim();
          const orderBuyer = String(p.buyer || '').toLowerCase().trim();
          const orderSupplier = String(p.supplier || '').toLowerCase().trim();

          if (rowParty && orderBuyer && rowMiller && orderSupplier) {
            const partyMatch = rowParty.includes(orderBuyer) || orderBuyer.includes(rowParty);
            const millerMatch = rowMiller.includes(orderSupplier) || orderSupplier.includes(rowMiller);
            if (partyMatch && millerMatch) {
              return true;
            }
          }
          return false;
        });

        const buyer = row.partyName || matchingOrder?.buyer || 'Not Assigned';

        // Check if this row is for the requested buyer
        if (buyer.trim().toUpperCase() !== buyerName.trim().toUpperCase()) {
          return null;
        }

        const calculatedNet = parseFloat(row.netAmt) || parseFloat(row.amount) || ((parseFloat(row.qty) || 0) * (parseFloat(row.rate) || 0)) || 0;
        const isCleared = row.noOfDayRec === 'Cleared' || (matchingOrder && (matchingOrder.paymentStatus === 'Received' || matchingOrder.paymentStatus === 'Settled'));

        let daysOld = 0;
        if (row.date) {
          const arrDate = new Date(row.date);
          if (!isNaN(arrDate.getTime())) {
            arrDate.setHours(0, 0, 0, 0);
            if (isCleared && row.chqDt) {
              const chqDate = new Date(row.chqDt);
              if (!isNaN(chqDate.getTime())) {
                chqDate.setHours(0, 0, 0, 0);
                const diffTime = chqDate.getTime() - arrDate.getTime();
                daysOld = Math.max(0, Math.floor(diffTime / (1000 * 60 * 60 * 24)));
              }
            } else {
              const today = new Date();
              today.setHours(0, 0, 0, 0);
              const diffTime = today.getTime() - arrDate.getTime();
              daysOld = Math.max(0, Math.floor(diffTime / (1000 * 60 * 60 * 24)));
            }
          }
        }

        const cleanId = row.billNo
          ? String(row.billNo).trim().replace(/^(bill[-.\s]*|bil[-.\s]*|tc[-.\s]*|invoice[-.\s]*)/i, '')
          : (matchingOrder?.billNo
            ? String(matchingOrder.billNo).trim().replace(/^(bill[-.\s]*|bil[-.\s]*|tc[-.\s]*|invoice[-.\s]*)/i, '')
            : (matchingOrder?.id || `PT-${index + 1001}`));

        return {
          id: cleanId,
          date: row.date || matchingOrder?.date || 'N/A',
          product: row.variety || row.brand || matchingOrder?.product || 'Premium Rice',
          qty: parseFloat(row.qty) || 0,
          rate: parseFloat(row.rate) || 0,
          amount: calculatedNet,
          status: isCleared ? 'Cleared' : 'Pending Settlement',
          type: matchingOrder ? 'Trade Order' : 'Physical Cargo',
          daysOld: daysOld
        };
      }).filter((txn): txn is any => txn !== null);

      merchantPaymentsList = consolidatedPayments;
    } catch (e) {
      console.warn("Failed to load payment history:", e);
    }

    setMerchantHistory({
      orders: merchantOrders,
      payments: merchantPaymentsList,
      profile
    });
    setMerchantHistoryLoading(false);
  };

  const [newOrder, setNewOrder] = useState({
    buyer: '',
    phone: '',
    supplier: '',
    product: '',
    qty: '',
    rate: '',
    urgency: 'Standard' as 'Critical' | 'Standard' | 'High',
    loadingDays: 0,
    unloadingPoint: 'shop',
    remarks: ''
  });

  const [editingLogisticsId, setEditingLogisticsId] = useState<string | null>(null);
  const [editLogisticsDays, setEditLogisticsDays] = useState<number>(0);
  const [editLogisticsPoint, setEditLogisticsPoint] = useState<string>('shop');
  const [editLogisticsRemarks, setEditLogisticsRemarks] = useState<string>('');

  const handleSaveOrderLogistics = (orderId: string) => {
    const updated = currentOrders.map(o => {
      if (String(o.id) === String(orderId)) {
        return {
          ...o,
          loadingDays: editLogisticsDays,
          unloadingPoint: editLogisticsPoint,
          remarks: editLogisticsRemarks.trim()
        };
      }
      return o;
    });
    setCurrentOrders(updated);
    try {
      const raw = localStorage.getItem('procurement_requests');
      if (raw) {
        const saved = JSON.parse(raw);
        const nextSaved = saved.map((o: any) =>
          String(o.id) === String(orderId) ? { ...o, loadingDays: editLogisticsDays, unloadingPoint: editLogisticsPoint, remarks: editLogisticsRemarks.trim() } : o
        );
        localStorage.setItem('procurement_requests', JSON.stringify(nextSaved));
      }
      const targetOrder = updated.find(o => String(o.id) === String(orderId));
      if (targetOrder) {
        setCollectionDoc('procurement_requests', orderId, targetOrder).catch(() => { });
      }
    } catch (e) {
      console.warn("Error saving order logistics:", e);
    }
    setEditingLogisticsId(null);
  };

  const [inventoryProducts, setInventoryProducts] = useState<any[]>(() => {
    try {
      const raw = localStorage.getItem('product_inventory');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          return parsed.filter((p: any) => p && p.id && !String(p.id).toLowerCase().startsWith('prod-'));
        }
      }
    } catch { }
    return [];
  });
  const [availableSuppliers, setAvailableSuppliers] = useState<{ id: string; name: string }[]>(DEFAULT_SUPPLIERS);
  const [availableBuyers, setAvailableBuyers] = useState<{ id: string; name: string }[]>(DEFAULT_BUYERS);

  // Load registered stakeholders (Suppliers and Buyers)
  useEffect(() => {
    async function loadStakeholders() {
      try {
        const rawDeleted = localStorage.getItem('deleted_stakeholder_ids');
        const deletedIds: string[] = rawDeleted ? JSON.parse(rawDeleted) : [];
        const deletedSet = new Set(
          deletedIds
            .map(id => String(id).trim().toLowerCase().replace(/^#/, ''))
            .filter(id => id !== 'sup-01' && id !== 'buy-01')
        );

        const cached = JSON.parse(localStorage.getItem('stakeholders_v2') || 'null');
        const regSuppliers = JSON.parse(localStorage.getItem('registered_suppliers') || '[]');
        const cloudDocs = await getCollectionDocs('stakeholders', true).catch(() => []);

        const supMap = new Map<string, { id: string; name: string }>();
        const buyMap = new Map<string, { id: string; name: string }>();

        // Cached local stakeholders
        if (cached) {
          (cached.suppliers || []).forEach((s: any) => {
            if (s && s.name && !deletedSet.has(String(s.id || '').toLowerCase())) {
              supMap.set(s.name.trim().toUpperCase(), { ...s, id: s.id || `SUP-${Date.now()}`, name: s.name.trim(), email: s.email || '', phone: s.phone || '', gstin: s.gstin || '', address: s.address || '' });
            }
          });
          (cached.buyers || []).forEach((b: any) => {
            if (b && b.name && !deletedSet.has(String(b.id || '').toLowerCase())) {
              buyMap.set(b.name.trim().toUpperCase(), { id: b.id || `BUY-${Date.now()}`, name: b.name.trim() });
            }
          });
        }

        if (Array.isArray(regSuppliers)) {
          regSuppliers.forEach((s: any) => {
            if (s && s.name && !deletedSet.has(String(s.id || '').toLowerCase())) {
              supMap.set(s.name.trim().toUpperCase(), { ...s, id: s.id || `SUP-${Date.now()}`, name: s.name.trim(), email: s.email || '', phone: s.phone || '', gstin: s.gstin || '', address: s.address || '' });
            }
          });
        }

        if (supMap.size > 0) setAvailableSuppliers(Array.from(supMap.values()));
        if (buyMap.size > 0) setAvailableBuyers(Array.from(buyMap.values()));

        // Cloud Firestore stakeholders
        if (cloudDocs && cloudDocs.length > 0) {
          cloudDocs.forEach((d: any) => {
            if (!d || !d.name || deletedSet.has(String(d.id || '').toLowerCase())) return;
            const type = d.type || (d.id?.startsWith('SUP') ? 'suppliers' : 'buyers');
            if (type === 'suppliers') {
              supMap.set(d.name.trim().toUpperCase(), { id: d.id || `SUP-${Date.now()}`, name: d.name.trim() });
            } else if (type === 'buyers') {
              buyMap.set(d.name.trim().toUpperCase(), { id: d.id || `BUY-${Date.now()}`, name: d.name.trim() });
            }
          });
        }

        // Automatically incorporate full 547 APMC merchants directory so all buyers are always available
        try {
          if (Array.isArray(merchantsDirectory) && merchantsDirectory.length > 0) {
            merchantsDirectory.forEach((b: any) => {
              if (b && b.name && !deletedSet.has(String(b.id || '').toLowerCase())) {
                const normName = b.name.trim().toUpperCase();
                if (!buyMap.has(normName)) {
                  buyMap.set(normName, { id: b.id || `BUY-${Date.now()}`, name: b.name.trim() });
                }
              }
            });
            const currentStakeholders = JSON.parse(localStorage.getItem('stakeholders_v2') || '{}');
            if (!currentStakeholders.buyers || currentStakeholders.buyers.length < merchantsDirectory.length) {
              const nextStakeholders = {
                ...currentStakeholders,
                buyers: merchantsDirectory,
                suppliers: (currentStakeholders.suppliers && currentStakeholders.suppliers.length > 0) ? currentStakeholders.suppliers : Array.from(supMap.values()),
                employees: currentStakeholders.employees || []
              };
              localStorage.setItem('stakeholders_v2', JSON.stringify(nextStakeholders));
            }
          }
        } catch (e) {
          console.warn("Auto-loading merchants directory in OrdersDashboard:", e);
        }

        // Only incorporate inventory suppliers if no suppliers registered yet
        if (supMap.size === 0) {
          const localInv = JSON.parse(localStorage.getItem('product_inventory') || '[]');
          localInv.forEach((p: any) => {
            if (p && p.supplier && p.supplier.trim()) {
              const norm = p.supplier.trim().toUpperCase();
              if (!supMap.has(norm)) {
                supMap.set(norm, { id: `SUP-INV-${Math.random().toString(36).substr(2, 4)}`, name: p.supplier.trim() });
              }
            }
          });
        }

        const loadedSuppliers = Array.from(supMap.values());
        setAvailableSuppliers(loadedSuppliers);
        setAvailableBuyers(Array.from(buyMap.values()));
        if (loadedSuppliers.length > 0) {
          setAssignedBatchSupplier(loadedSuppliers[0].name);
        }
      } catch (e) {
        console.warn("Failed to load stakeholders in OrdersDashboard:", e);
      }
    }
    loadStakeholders();

    let unsubStakeholders: (() => void) | null = null;
    try {
      unsubStakeholders = onSnapshot(collection(db, 'stakeholders'), () => {
        loadStakeholders();
      }, (err) => console.warn('Stakeholders snapshot notice in OrdersDashboard:', err?.message || err));
    } catch (e) { }

    const handleStakeholdersEvent = () => loadStakeholders();
    window.addEventListener('stakeholders-updated', handleStakeholdersEvent);
    window.addEventListener('collection-synced', (e: any) => {
      if (e?.detail?.collectionName === 'stakeholders') {
        loadStakeholders();
      }
    });

    return () => {
      if (unsubStakeholders) unsubStakeholders();
      window.removeEventListener('stakeholders-updated', handleStakeholdersEvent);
    };
  }, []);

  useEffect(() => {
    async function loadInventory() {
      try {
        let deletedSet = new Set<string>();
        try {
          const rawDel = localStorage.getItem('deleted_product_inventory_ids');
          if (rawDel) {
            const arr = JSON.parse(rawDel);
            if (Array.isArray(arr)) {
              arr.forEach(id => {
                const s = String(id).trim().toLowerCase();
                deletedSet.add(s);
                deletedSet.add(s.replace(/^#/, ''));
              });
            }
          }
        } catch (e) { }

        const isDeleted = (p: any) => {
          if (!p || !p.id) return true;
          const pid = String(p.id || '').trim().toLowerCase().replace(/^#/, '');
          const pName = String(p.name || '').trim().toLowerCase();
          if (pid.startsWith('prod-')) return true;
          return deletedSet.has(pid) || deletedSet.has(pName);
        };

        const cloudInv = (await getCollectionDocs('product_inventory').catch(() => []))
          .filter((p: any) => !isDeleted(p));
        const localInv = JSON.parse(localStorage.getItem('product_inventory') || '[]')
          .filter((p: any) => !isDeleted(p));

        const uniqueMap = new Map();
        localInv.forEach((p: any) => {
          if (p && p.id) {
            uniqueMap.set(p.id, p);
          }
        });
        cloudInv.forEach((p: any) => {
          if (p && p.id) {
            const existing = uniqueMap.get(p.id) || {};
            uniqueMap.set(p.id, { ...existing, ...p });
          }
        });
        setInventoryProducts(Array.from(uniqueMap.values()));
      } catch (e) {
        console.warn("Failed to load product inventory in OrdersDashboard:", e);
      }
    }

    loadInventory();

    const handleInventoryChange = () => {
      loadInventory();
    };

    window.addEventListener('storage', handleInventoryChange);
    window.addEventListener('inventory-updated', handleInventoryChange);
    return () => {
      window.removeEventListener('storage', handleInventoryChange);
      window.removeEventListener('inventory-updated', handleInventoryChange);
    };
  }, []);

  // Helper to extract brands strictly registered for a specific supplier
  const getBrandsForSupplier = (supplierName: string): string[] => {
    const rawSupplier = (supplierName || '').trim().toUpperCase();
    if (!rawSupplier) return [];

    const normSupplier = rawSupplier
      .replace(/\s*\(LLC\)/gi, '')
      .replace(/\s*PVT\.?\s*LTD\.?/gi, '')
      .replace(/\s*\(P\)\s*LTD\.?/gi, '')
      .replace(/[^A-Z0-9]/g, '');

    const brandSet = new Set<string>();

    // Get deleted inventory IDs/names
    let deletedSet = new Set<string>();
    try {
      const rawDel = localStorage.getItem('deleted_product_inventory_ids');
      if (rawDel) {
        const arr = JSON.parse(rawDel);
        if (Array.isArray(arr)) {
          arr.forEach(id => {
            const s = String(id).trim().toLowerCase();
            deletedSet.add(s);
            deletedSet.add(s.replace(/^#/, ''));
          });
        }
      }
    } catch (e) { }

    // 1. From dynamic inventoryProducts (products explicitly registered for this supplier)
    const matchingProducts = inventoryProducts.filter(p => {
      if (!p) return false;
      const pid = String(p.id || '').trim().toLowerCase().replace(/^#/, '');
      const pName = String(p.name || '').trim().toLowerCase();
      if (deletedSet.has(pid) || deletedSet.has(pName)) return false;

      const itemSupplier = (p.supplier || '').trim().toUpperCase()
        .replace(/\s*\(LLC\)/gi, '')
        .replace(/\s*PVT\.?\s*LTD\.?/gi, '')
        .replace(/\s*\(P\)\s*LTD\.?/gi, '')
        .replace(/[^A-Z0-9]/g, '');

      if (!itemSupplier) return false;
      return itemSupplier === normSupplier;
    });

    matchingProducts.forEach(p => {
      if (p.name && String(p.name).trim()) brandSet.add(String(p.name).trim());
      if (p.brand && String(p.brand).trim()) brandSet.add(String(p.brand).trim());
    });

    return Array.from(brandSet).sort();
  };

  // Brands available for currently selected supplier in newOrder
  const availableBrands = useMemo(() => {
    if (!newOrder.supplier) return [];
    return getBrandsForSupplier(newOrder.supplier);
  }, [newOrder.supplier, inventoryProducts]);

  // Handler when supplier changes in create order modal
  const handleSupplierChange = (supplierVal: string) => {
    const validBrands = getBrandsForSupplier(supplierVal);
    const isCurrentProductValid = validBrands.some(b => (b || '').toLowerCase() === (newOrder.product || '').toLowerCase());

    setNewOrder(prev => ({
      ...prev,
      supplier: supplierVal,
      product: isCurrentProductValid ? prev.product : '' // Reset product if invalid for new supplier
    }));
  };

  // Helpers to track persistently deleted order IDs
  const getDeletedProcurementIds = (): Set<string> => {
    try {
      const raw = localStorage.getItem('deleted_procurement_ids');
      if (!raw) return new Set();
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        return new Set(arr.map((id: string) => String(id).trim().toLowerCase().replace(/^#/, '')));
      }
    } catch (e) { }
    return new Set();
  };

  const addDeletedProcurementIds = (ids: string[]) => {
    try {
      const current = getDeletedProcurementIds();
      ids.forEach(id => {
        const norm = String(id).trim().toLowerCase().replace(/^#/, '');
        if (norm) current.add(norm);
      });
      localStorage.setItem('deleted_procurement_ids', JSON.stringify(Array.from(current)));
    } catch (e) { }
  };

  const removeDeletedProcurementId = (id: string) => {
    try {
      const current = getDeletedProcurementIds();
      const norm = String(id).trim().toLowerCase().replace(/^#/, '');
      if (current.has(norm)) {
        current.delete(norm);
        localStorage.setItem('deleted_procurement_ids', JSON.stringify(Array.from(current)));
      }
    } catch (e) { }
  };

  // Load from localStorage (strictly active procurement requests)
  const [currentOrders, setCurrentOrders] = useState(() => {
    const deletedSet = getDeletedProcurementIds();
    const placedSet = new Set<string>();
    try {
      const rawPlaced = localStorage.getItem('placed_orders');
      if (rawPlaced) {
        const list = JSON.parse(rawPlaced);
        if (Array.isArray(list)) {
          list.forEach((p: any) => {
            if (p?.id) placedSet.add(String(p.id).trim().toLowerCase().replace(/^#/, ''));
            if (Array.isArray(p?.originalOrders)) {
              p.originalOrders.forEach((sub: any) => {
                if (sub?.id) placedSet.add(String(sub.id).trim().toLowerCase().replace(/^#/, ''));
              });
            }
          });
        }
      }
    } catch (e) { }

    let saved: any[] = [];
    try {
      const raw = localStorage.getItem('procurement_requests');
      saved = raw ? JSON.parse(raw) : [];
    } catch { }

    if (saved.length > 0) {
      localStorage.removeItem('cleared_procurement_requests');
    }

    return saved
      .filter((o: any) => {
        if (!o || !o.id) return false;
        if (
          o.status === 'Rejected' ||
          o.status === 'Completed' ||
          o.status === 'Archived' ||
          (o.isArchived && o.status !== 'Approved' && o.status !== 'Accepted' && o.status !== 'Awaiting Grouping') ||
          String(o.id).startsWith('#ORD-99') ||
          String(o.id).startsWith('TC-0000')
        ) return false;
        const oNorm = String(o.id || '').trim().toLowerCase().replace(/^#/, '');
        if (deletedSet.has(oNorm) || placedSet.has(oNorm)) return false;
        return true;
      })
      .map(normalizeOrder);
  });

  // Helper to determine if a date/timestamp belongs to today
  const isDateToday = (d?: string | null): boolean => {
    if (!d) return false;
    const str = String(d).trim();
    if (!str) return false;
    if (str.toLowerCase() === 'today') return true;

    const today = new Date();
    const todayY = today.getFullYear();
    const todayM = today.getMonth();
    const todayD = today.getDate();

    // 1. ISO format check e.g. "2026-11-06"
    const isoPrefix = `${todayY}-${String(todayM + 1).padStart(2, '0')}-${String(todayD).padStart(2, '0')}`;
    if (str.startsWith(isoPrefix)) return true;

    // 2. Day-Month-Year check e.g. "6-Nov-2026", "06-Nov-2026"
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const monthName = months[todayM];
    const reDay = new RegExp(`(^|\\D)0?${todayD}-${monthName}-${todayY}(\\D|$)`, 'i');
    if (reDay.test(str)) return true;

    // 3. Slash check e.g. "06/11/2026" or "2026/11/06"
    const dSlash = `${String(todayD).padStart(2, '0')}/${String(todayM + 1).padStart(2, '0')}/${todayY}`;
    if (str.includes(dSlash)) return true;

    // 4. Standard Date parsing fallback
    const parsed = new Date(str);
    if (!isNaN(parsed.getTime())) {
      return parsed.getFullYear() === todayY && parsed.getMonth() === todayM && parsed.getDate() === todayD;
    }
    return false;
  };

  // 1. Total Approved Orders QTLS Till Date (strictly matches total volume & count of placed orders)
  const { totalApprovedQtls, totalApprovedCount } = useMemo(() => {
    const validPlaced = getValidDeduplicatedPlacedOrders(placedOrdersList);
    let qtls = 0;
    validPlaced.forEach((p: any) => {
      qtls += getPlacedOrderVolume(p);
    });
    return { totalApprovedQtls: qtls, totalApprovedCount: validPlaced.length };
  }, [placedOrdersList]);

  // 2. Today's Approved and Placed Orders & QTLS Calculations
  const {
    todayApprovedOrders,
    todayPlacedOrders,
    todayApprovedQtls,
    todayPlacedQtls,
    todayApprovedAndPlacedQtls
  } = useMemo(() => {
    const validPlaced = getValidDeduplicatedPlacedOrders(placedOrdersList);
    const placedTodayList: any[] = [];
    let placedQtls = 0;
    const placedSubIds = new Set<string>();

    validPlaced.forEach((p: any) => {
      if (!p) return;
      const isTodayPlaced = isDateToday(p.date) || isDateToday(p.placedAt) || isDateToday(p.purchaseOrderSentAt);
      if (isTodayPlaced) {
        placedTodayList.push(p);
        placedQtls += getPlacedOrderVolume(p);
        if (Array.isArray(p.originalOrders) && p.originalOrders.length > 0) {
          p.originalOrders.forEach((sub: any, sIdx: number) => {
            const sId = String(sub.id || `sub-${p.id}-${sIdx}`).trim().toLowerCase().replace(/^#/, '');
            placedSubIds.add(sId);
          });
        } else {
          const pId = String(p.id || '').trim().toLowerCase().replace(/^#/, '');
          placedSubIds.add(pId);
        }
      }
    });

    const approvedTodayList: any[] = [];
    let approvedQtls = 0;

    (currentOrders || []).forEach((o: any) => {
      if (!o) return;
      const status = String(o.status || '').trim().toLowerCase();
      const isApproved = status === 'approved' || status === 'accepted' || status === 'awaiting grouping';
      const isTodayAppr = isDateToday(o.approvedAt) || isDateToday(o.date) || isDateToday(o.createdAt);
      if (isApproved && isTodayAppr) {
        const oId = String(o.id || '').trim().toLowerCase().replace(/^#/, '');
        if (!placedSubIds.has(oId)) {
          approvedTodayList.push(o);
          approvedQtls += Number(o.qty || o.quantity || o.totalQty || 0);
        }
      }
    });

    return {
      todayApprovedOrders: approvedTodayList,
      todayPlacedOrders: placedTodayList,
      todayApprovedQtls: approvedQtls,
      todayPlacedQtls: placedQtls,
      todayApprovedAndPlacedQtls: approvedQtls + placedQtls
    };
  }, [placedOrdersList, currentOrders]);

  // Everyday Placed Orders History (Daily Ledger) grouped by date
  const dailyPlacedHistory = useMemo(() => {
    const validPlaced = getValidDeduplicatedPlacedOrders(placedOrdersList);
    const groupsMap = new Map<string, {
      dateKey: string;
      timestamp: number;
      displayDate: string;
      isToday: boolean;
      totalQtls: number;
      totalAmount: number;
      ordersCount: number;
      posCount: number;
      individualOrders: Array<{
        id: string;
        subOrderNo?: string;
        poId: string;
        buyer: string;
        buyerInitials?: string;
        phone?: string;
        product: string;
        qty: number;
        rate: number;
        totalAmount: number;
        supplier: string;
        loadingDays: number;
        unloadingPoint: string;
        remarks: string;
        date: any;
        status: string;
      }>;
    }>();

    const todayObj = new Date();
    todayObj.setHours(0, 0, 0, 0);
    const todayKey = `${todayObj.getFullYear()}-${String(todayObj.getMonth() + 1).padStart(2, '0')}-${String(todayObj.getDate()).padStart(2, '0')}`;
    const monthNamesShort = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const todayFormatted = `${todayObj.getDate()} ${monthNamesShort[todayObj.getMonth()]} ${todayObj.getFullYear()}`;

    // Always ensure today's bucket exists at top
    groupsMap.set(todayKey, {
      dateKey: todayKey,
      timestamp: todayObj.getTime(),
      displayDate: `Today (${todayFormatted})`,
      isToday: true,
      totalQtls: 0,
      totalAmount: 0,
      ordersCount: 0,
      posCount: 0,
      individualOrders: []
    });

    validPlaced.forEach((p: any) => {
      if (!p) return;
      const rawDate = p.date || p.placedAt || p.purchaseOrderSentAt || p.createdAt;
      let orderDate: Date | null = null;

      if (typeof rawDate === 'string' && rawDate.trim().toLowerCase() === 'today') {
        orderDate = new Date(todayObj);
      } else if (rawDate) {
        const parsed = parseOperationalDate(rawDate);
        if (parsed && parsed.timestamp) {
          orderDate = new Date(parsed.timestamp);
        } else {
          const direct = new Date(rawDate);
          if (!isNaN(direct.getTime())) orderDate = direct;
        }
      }

      if (!orderDate || isNaN(orderDate.getTime())) {
        orderDate = new Date(todayObj);
      }

      orderDate.setHours(0, 0, 0, 0);
      const y = orderDate.getFullYear();
      const m = String(orderDate.getMonth() + 1).padStart(2, '0');
      const d = String(orderDate.getDate()).padStart(2, '0');
      const dKey = `${y}-${m}-${d}`;
      const isToday = dKey === todayKey;
      const dFormatted = `${orderDate.getDate()} ${monthNamesShort[orderDate.getMonth()]} ${orderDate.getFullYear()}`;
      const dispDate = isToday ? `Today (${dFormatted})` : dFormatted;

      if (!groupsMap.has(dKey)) {
        groupsMap.set(dKey, {
          dateKey: dKey,
          timestamp: orderDate.getTime(),
          displayDate: dispDate,
          isToday,
          totalQtls: 0,
          totalAmount: 0,
          ordersCount: 0,
          posCount: 0,
          individualOrders: []
        });
      }

      const group = groupsMap.get(dKey)!;
      group.posCount += 1;

      if (Array.isArray(p.originalOrders) && p.originalOrders.length > 0) {
        p.originalOrders.forEach((sub: any, sIdx: number) => {
          const sQty = parseFloat(sub?.qty || sub?.quantity || sub?.totalQty || "0") || 0;
          const sRate = parseFloat(sub?.rate || p?.rate || "0") || 0;
          const buyerName = sub?.buyer || p?.buyer || "Authorized Merchant";
          const productName = sub?.product || sub?.brand || p?.product || p?.brand || "Rice";
          const sId = sub?.id || sub?.orderNo || sub?.subOrderNo || `${p.id}-${sIdx + 1}`;
          const subOrderNo = sub?.orderNo || sub?.subOrderNo || (p.supplierSubOrderNo ? `${p.supplierSubOrderNo}-${sIdx + 1}` : undefined);
          const loadingDays = sub?.loadingDays !== undefined ? sub.loadingDays : (p.loadingDays !== undefined ? p.loadingDays : 0);
          const unloadingPoint = sub?.unloadingPoint || p?.unloadingPoint || 'shop';
          const remarks = sub?.remarks || p?.remarks || '';
          const phone = sub?.phone || p?.phone || '';
          const initials = sub?.initials || buyerName.slice(0, 2).toUpperCase();

          group.totalQtls += sQty;
          group.totalAmount += (sQty * sRate);
          group.ordersCount += 1;
          group.individualOrders.push({
            id: String(sId),
            subOrderNo,
            poId: String(p.id),
            buyer: buyerName,
            buyerInitials: initials,
            phone,
            product: productName,
            qty: sQty,
            rate: sRate,
            totalAmount: sQty * sRate,
            supplier: p.supplier || 'Direct Mill',
            loadingDays,
            unloadingPoint,
            remarks,
            date: orderDate,
            status: p.status || 'Placed'
          });
        });
      } else {
        const pQty = getPlacedOrderVolume(p);
        const pRate = parseFloat(p.rate || "0") || 0;
        const buyerName = p.buyer || "Authorized Merchant";
        const productName = p.product || p.brand || p.items?.replace(/\(\d+.*$/, '').trim() || "Rice";
        const initials = p.initials || buyerName.slice(0, 2).toUpperCase();

        group.totalQtls += pQty;
        group.totalAmount += (pQty * pRate);
        group.ordersCount += 1;
        group.individualOrders.push({
          id: String(p.id),
          subOrderNo: p.supplierSubOrderNo,
          poId: String(p.id),
          buyer: buyerName,
          buyerInitials: initials,
          phone: p.phone || '',
          product: productName,
          qty: pQty,
          rate: pRate,
          totalAmount: pQty * pRate,
          supplier: p.supplier || 'Direct Mill',
          loadingDays: p.loadingDays !== undefined ? p.loadingDays : 0,
          unloadingPoint: p.unloadingPoint || 'shop',
          remarks: p.remarks || '',
          date: orderDate,
          status: p.status || 'Placed'
        });
      }
    });

    return Array.from(groupsMap.values()).sort((a, b) => b.timestamp - a.timestamp);
  }, [placedOrdersList]);

  // 3. Dynamic Daily Placed Orders Volume Trend (Quantity placed per day)
  const [chartRange, setChartRange] = useState<'7d' | '14d' | '30d'>('7d');

  const { chartData, chartTotalQty, chartAvgDailyQty } = useMemo(() => {
    const validPlaced = getValidDeduplicatedPlacedOrders(placedOrdersList);
    const numDays = chartRange === '30d' ? 30 : chartRange === '14d' ? 14 : 7;

    // Generate buckets for the last N days ending today
    const dayBuckets: {
      year: number;
      month: number;
      day: number;
      name: string;
      fullDate: string;
      value: number; // Quantity in QTL
      ordersCount: number;
    }[] = [];

    const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    for (let i = numDays - 1; i >= 0; i--) {
      const d = new Date(today);
      d.setDate(d.getDate() - i);
      const y = d.getFullYear();
      const m = d.getMonth();
      const dt = d.getDate();
      const dayName = dayNames[d.getDay()];
      const monthName = monthNames[m];

      const displayName = numDays <= 7 ? dayName : `${dt} ${monthName}`;
      const fullDate = `${dt} ${monthName} ${y}`;

      dayBuckets.push({
        year: y,
        month: m,
        day: dt,
        name: displayName,
        fullDate,
        value: 0,
        ordersCount: 0
      });
    }

    // Map each valid placed order into the appropriate day bucket
    validPlaced.forEach((ord: any) => {
      if (!ord) return;
      const vol = getPlacedOrderVolume(ord);
      if (vol <= 0) return;

      const rawDate = ord.date || ord.placedAt || ord.purchaseOrderSentAt || ord.createdAt;
      let orderDate: Date | null = null;

      if (typeof rawDate === 'string' && rawDate.trim().toLowerCase() === 'today') {
        orderDate = new Date(today);
      } else if (rawDate) {
        const parsed = parseOperationalDate(rawDate);
        if (parsed && parsed.timestamp) {
          orderDate = new Date(parsed.timestamp);
        } else {
          const direct = new Date(rawDate);
          if (!isNaN(direct.getTime())) orderDate = direct;
        }
      }

      if (!orderDate || isNaN(orderDate.getTime())) {
        orderDate = new Date(today);
      }

      const ordY = orderDate.getFullYear();
      const ordM = orderDate.getMonth();
      const ordD = orderDate.getDate();

      const bucket = dayBuckets.find(b => b.year === ordY && b.month === ordM && b.day === ordD);
      if (bucket) {
        bucket.value += vol;
        bucket.ordersCount += 1;
      }
    });

    const formattedData = dayBuckets.map(b => ({
      name: b.name,
      fullDate: b.fullDate,
      value: Math.round(b.value * 100) / 100,
      ordersCount: b.ordersCount
    }));

    const totalQty = formattedData.reduce((sum, d) => sum + d.value, 0);
    const avgDailyQty = numDays > 0 ? totalQty / numDays : 0;

    return {
      chartData: formattedData,
      chartTotalQty: totalQty,
      chartAvgDailyQty: avgDailyQty
    };
  }, [placedOrdersList, chartRange]);

  // Dynamic statistics calculations
  const approvalPendingCount = currentOrders.filter((o: any) => isPendingApproval(o.status)).length;
  const totalPendingPayments = currentOrders
    .filter((o: any) => isPendingApproval(o.status))
    .reduce((sum: number, o: any) => sum + ((Number(o.qty) || 0) * (Number(o.rate) || 0)), 0);

  const stats = [
    {
      label: 'Total Approved Orders',
      value: `${totalApprovedQtls.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} QTLS`,
      sub: `${totalApprovedCount} placed orders till date`,
      icon: CheckCircle2,
      color: 'text-primary'
    },
    {
      label: 'Approval Pending',
      value: `${approvalPendingCount}`,
      sub: 'Awaiting clearance',
      icon: AlertCircle,
      color: 'text-amber-500'
    },
    {
      label: 'Today Approved & Placed',
      value: `${todayPlacedQtls.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} QTLS`,
      sub: `${todayPlacedOrders.length} placed today • Click for Everyday History`,
      icon: History,
      color: 'text-emerald-500'
    },
    {
      label: 'Pending Payments',
      value: `₹ ${formatINR(totalPendingPayments)}`,
      sub: 'Outstanding cycle value',
      icon: CreditCard,
      color: 'text-blue-500'
    },
  ];

  // Helper to extract all constituent placed order IDs from placed_orders docs
  const extractPlacedOrderIds = (placedList: any[]): Set<string> => {
    const set = new Set<string>();
    (placedList || []).forEach((p: any) => {
      if (!p) return;
      if (p.id) set.add(String(p.id).trim().toLowerCase().replace(/^#/, ''));
      if (Array.isArray(p.originalOrders)) {
        p.originalOrders.forEach((sub: any) => {
          if (sub && sub.id) {
            set.add(String(sub.id).trim().toLowerCase().replace(/^#/, ''));
          }
        });
      }
    });
    return set;
  };

  // Sync with Firestore in Real-Time for Active Orders, seamlessly purging placed orders across all devices
  useEffect(() => {
    let isMounted = true;
    let unsubProc: (() => void) | null = null;
    let unsubPlaced: (() => void) | null = null;

    let latestPlacedIds = new Set<string>();

    // Initial check of local placed orders
    try {
      const rawPlaced = localStorage.getItem('placed_orders');
      if (rawPlaced) {
        latestPlacedIds = extractPlacedOrderIds(JSON.parse(rawPlaced));
      }
    } catch (e) { }

    const purgePlacedOrdersFromLocal = (placedIds: Set<string>) => {
      if (placedIds.size === 0) return;
      latestPlacedIds = placedIds;
      if (!isMounted) return;

      // Filter state - do NOT purge active unplaced orders in Pending Approval or Awaiting Grouping
      setCurrentOrders(prev => prev.filter(o => {
        const norm = String(o?.id || '').trim().toLowerCase().replace(/^#/, '');
        if (o?.status === 'Pending Approval' || o?.status === 'Awaiting Grouping') return true;
        return !placedIds.has(norm);
      }));

      // Filter localStorage procurement_requests
      try {
        const raw = localStorage.getItem('procurement_requests');
        if (raw) {
          const list = JSON.parse(raw);
          if (Array.isArray(list)) {
            const purged = list.filter((o: any) => {
              const norm = String(o?.id || '').trim().toLowerCase().replace(/^#/, '');
              if (o?.status === 'Pending Approval' || o?.status === 'Awaiting Grouping') return true;
              return !placedIds.has(norm);
            });
            localStorage.setItem('procurement_requests', JSON.stringify(purged));
          }
        }
      } catch (e) { }
    };

    let hasServerSnapshot = false;

    const applyPlacedSnapshot = (cloudPlaced: any[], persistLocal: boolean) => {
      if (!isMounted) return;
      cloudPlacedRef.current = cloudPlaced;

      let localPlaced: any[] = [];
      try {
        localPlaced = JSON.parse(localStorage.getItem('placed_orders') || '[]');
      } catch (e) { }

      const validDeduplicated = reconcilePlacedOrdersWithCloud(cloudPlaced, localPlaced);
      if (typeof window !== 'undefined') {
        (window as any).__placedOrders = validDeduplicated;
      }
      setPlacedOrdersList(validDeduplicated);
      if (persistLocal && validDeduplicated.length > 0) {
        try {
          localStorage.setItem('placed_orders', JSON.stringify(validDeduplicated));
        } catch { }
      }
      const allPlacedIds = extractPlacedOrderIds(validDeduplicated);
      purgePlacedOrdersFromLocal(allPlacedIds);
    };

    try {
      // 1. Real-time listener for placed_orders collection across all devices
      unsubPlaced = onSnapshot(collection(db, 'placed_orders'), (placedSnap) => {
        if (!isMounted) return;
        const fromCache = Boolean(placedSnap.metadata?.fromCache);
        if (fromCache && hasServerSnapshot) return;
        if (!fromCache) hasServerSnapshot = true;

        const cloudPlaced: any[] = [];
        placedSnap.forEach(d => cloudPlaced.push({ id: d.id, ...d.data() }));
        applyPlacedSnapshot(cloudPlaced, !fromCache);
      }, (err) => {
        console.warn('Placed orders snapshot notice in OrdersDashboard:', err?.message || err);
      });

      // Authoritative server fetch to bypass stale IndexedDB / localStorage caches on mount
      getDocsFromServer(collection(db, 'placed_orders'))
        .then((serverSnap) => {
          if (!isMounted) return;
          hasServerSnapshot = true;
          const serverPlaced: any[] = [];
          serverSnap.forEach(d => serverPlaced.push({ id: d.id, ...d.data() }));
          applyPlacedSnapshot(serverPlaced, true);
        })
        .catch(() => { });

      // 2. Real-time listener for procurement_requests collection across all devices
      unsubProc = onSnapshot(collection(db, 'procurement_requests'), (snapshot) => {
        if (!isMounted) return;
        const deletedSet = getDeletedProcurementIds();
        const cloudOrdersMap = new Map<string, any>();

        snapshot.forEach((doc) => {
          const data = doc.data();
          if (
            data &&
            data.status !== 'Rejected' &&
            data.status !== 'Completed' &&
            data.status !== 'Archived' &&
            (!data.isArchived || data.status === 'Approved' || data.status === 'Accepted' || data.status === 'Awaiting Grouping') &&
            !String(doc.id).startsWith('#ORD-99') &&
            !String(doc.id).startsWith('TC-0000')
          ) {
            const rawObj = normalizeOrder({ id: doc.id, ...data });
            const normKey = String(rawObj.id || doc.id).trim().toLowerCase().replace(/^#/, '');
            const isUnplacedPending = data.status === 'Pending Approval' || data.status === 'Awaiting Grouping';
            if (!deletedSet.has(normKey) && (!latestPlacedIds.has(normKey) || isUnplacedPending) && !cloudOrdersMap.has(normKey)) {
              cloudOrdersMap.set(normKey, rawObj);
            }
          }
        });

        // Read local storage orders as well to merge
        let localSaved: any[] = [];
        try {
          localSaved = JSON.parse(localStorage.getItem('procurement_requests') || '[]');
        } catch { }

        if (localSaved.length > 0) {
          localStorage.removeItem('cleared_procurement_requests');
        }

        // Merge cloud and local
        const mergedMap = new Map<string, any>();
        // Add cloud orders
        cloudOrdersMap.forEach((ord, key) => mergedMap.set(key, ord));

        // Add local orders ONLY if they are not placed and not deleted and were created locally as draft
        localSaved.forEach((raw: any) => {
          if (!raw || !raw.id) return;
          const normKey = String(raw.id).trim().toLowerCase().replace(/^#/, '');
          if (deletedSet.has(normKey) || latestPlacedIds.has(normKey)) return;
          if (
            raw.status === 'Rejected' ||
            raw.status === 'Completed' ||
            raw.status === 'Archived' ||
            (raw.isArchived && raw.status !== 'Approved' && raw.status !== 'Accepted' && raw.status !== 'Awaiting Grouping')
          ) return;
          if (String(raw.id).startsWith('#ORD-99') || String(raw.id).startsWith('TC-0000')) return;

          // Only keep local orders if they are unsynced offline drafts or pending orders, do not resurrect orders deleted/placed from other devices
          if (!mergedMap.has(normKey)) {
            if (raw.isManual || raw.orderType === 'manual' || raw._isLocalDraft || raw.status === 'Pending Approval') {
              mergedMap.set(normKey, normalizeOrder(raw));
            }
          }
        });

        const mergedList = Array.from(mergedMap.values());
        setCurrentOrders(mergedList);
        localStorage.setItem('procurement_requests', JSON.stringify(mergedList));
      }, (err) => {
        console.warn('Procurement requests snapshot notice in OrdersDashboard:', err?.message || err);
      });
    } catch (err) {
      console.warn('Real-time subscription setup notice:', err);
    }

    return () => {
      isMounted = false;
      if (unsubProc) unsubProc();
      if (unsubPlaced) unsubPlaced();
    };
  }, []);

  // Listen for storage & procurement sync events across tabs / components
  useEffect(() => {
    const handleProcurementSync = () => {
      const deletedSet = getDeletedProcurementIds();
      let localSaved: any[] = [];
      try {
        localSaved = JSON.parse(localStorage.getItem('procurement_requests') || '[]');
      } catch { }

      if (localSaved.length > 0) {
        localStorage.removeItem('cleared_procurement_requests');
      }

      setCurrentOrders(prev => {
        const mergedMap = new Map<string, any>();
        prev.forEach(o => {
          if (!o || !o.id) return;
          if (
            o.status === 'Rejected' ||
            o.status === 'Completed' ||
            o.status === 'Archived' ||
            (o.isArchived && o.status !== 'Approved' && o.status !== 'Accepted' && o.status !== 'Awaiting Grouping')
          ) return;
          const normKey = String(o.id).trim().toLowerCase().replace(/^#/, '');
          if (!deletedSet.has(normKey)) mergedMap.set(normKey, o);
        });

        localSaved.forEach((raw: any) => {
          if (!raw || !raw.id) return;
          const normKey = String(raw.id).trim().toLowerCase().replace(/^#/, '');
          if (deletedSet.has(normKey)) return;
          if (
            raw.status === 'Rejected' ||
            raw.status === 'Completed' ||
            raw.status === 'Archived' ||
            (raw.isArchived && raw.status !== 'Approved' && raw.status !== 'Accepted' && raw.status !== 'Awaiting Grouping')
          ) return;
          if (String(raw.id).startsWith('#ORD-99') || String(raw.id).startsWith('TC-0000')) return;

          if (!mergedMap.has(normKey)) {
            mergedMap.set(normKey, normalizeOrder(raw));
          }
        });

        return Array.from(mergedMap.values());
      });
    };

    window.addEventListener('storage', handleProcurementSync);
    window.addEventListener('procurement-updated', handleProcurementSync);
    return () => {
      window.removeEventListener('storage', handleProcurementSync);
      window.removeEventListener('procurement-updated', handleProcurementSync);
    };
  }, []);

  useEffect(() => {
    const handleGotoSearch = () => {
      const pendingQuery = sessionStorage.getItem('goto_search_query');
      if (pendingQuery) {
        setSearchQuery(pendingQuery);
        sessionStorage.removeItem('goto_search_query');
      }
    };
    handleGotoSearch(); // check on mount
    window.addEventListener('goto-search-event', handleGotoSearch);
    return () => window.removeEventListener('goto-search-event', handleGotoSearch);
  }, []);

  // Synchronize assigned batch supplier with selected orders
  useEffect(() => {
    if (selectedOrders.length > 0) {
      const firstSelectedId = selectedOrders[0];
      const selectedOrderObj = currentOrders.find(o => o.id === firstSelectedId);
      if (selectedOrderObj) {
        const supplierVal = sanitizeSupplierName(selectedOrderObj.supplier, availableSuppliers[0]?.name || 'DIRECT MILL');
        setAssignedBatchSupplier(supplierVal);
      }
    }
  }, [selectedOrders, currentOrders]);

  const parseCustomDate = (obj: any): number => {
    if (!obj) return 0;
    const dateStr = obj.purchaseOrderSentAt || obj.createdAt || obj.date;
    if (!dateStr) return 0;
    if (typeof dateStr === 'number') return dateStr;
    const parsed = Date.parse(dateStr);
    if (!isNaN(parsed)) return parsed;
    return 0;
  };

  const filteredOrders = useMemo(() => {
    const query = (searchQuery || '').toLowerCase();
    return currentOrders.filter(order => {
      if (!order) return false;
      const buyerStr = typeof order.buyer === 'string' ? order.buyer : '';
      const idStr = typeof order.id === 'string' ? order.id : '';
      const matchesSearch = buyerStr.toLowerCase().includes(query) ||
        idStr.toLowerCase().includes(query);
      const matchesSupplier = filterSupplier === '' || (order as any).supplier === filterSupplier;
      const matchesProduct = filterProduct === '' || (order as any).product === filterProduct;
      const matchesOrderType = filterOrderType === 'all' || (order as any).orderType === filterOrderType;

      return matchesSearch && matchesSupplier && matchesProduct && matchesOrderType;
    }).sort((a, b) => {
      const timeA = parseCustomDate(a);
      const timeB = parseCustomDate(b);
      if (timeA !== timeB) return timeB - timeA;
      return String(b.id || '').localeCompare(String(a.id || ''));
    });
  }, [currentOrders, searchQuery, filterSupplier, filterProduct, filterOrderType]);

  const handleAction = async (id: string, action: 'accept' | 'reject') => {
    setActionLoadingId(id);
    try {
      const orderToUpdate = currentOrders.find(o => o.id === id);
      const nowIso = new Date().toISOString();

      if (action === 'accept') {
        const nextStatus = 'Approved';
        const supName = sanitizeSupplierName(orderToUpdate?.supplier || orderToUpdate?.assignedSupplier || getPrimaryRegisteredSupplier('DIRECT MILL'), 'DIRECT MILL');
        const supCode = getSupplierCode(supName);
        const subRef = orderToUpdate?.supplierSubOrderNo || getNextSupplierSubOrderNumber(supCode);
        const buyerReqNo = orderToUpdate?.buyerRequestNo || orderToUpdate?.orderNo || orderToUpdate?.id || id;
        const confidentialPo = orderToUpdate?.poNumber || generateRandomPoNumber();

        const updatedOrder = orderToUpdate
          ? {
            ...orderToUpdate,
            status: nextStatus,
            isArchived: false,
            approvedAt: nowIso,
            supplier: supName,
            supplierCode: supCode,
            supplierSubOrderNo: subRef,
            subOrderNo: subRef,
            orderNo: subRef,
            poNumber: confidentialPo,
            buyerRequestNo: buyerReqNo
          }
          : null;

        // 1. Keep order in active currentOrders with status 'Approved'
        // so it remains visible in the dashboard table for selection and batch grouping
        const nextOrders = currentOrders.map(o => {
          if (o.id === id) {
            return normalizeOrder({
              ...o,
              status: nextStatus,
              isArchived: false,
              approvedAt: nowIso,
              supplier: supName,
              supplierCode: supCode,
              supplierSubOrderNo: subRef,
              subOrderNo: subRef,
              orderNo: subRef,
              poNumber: confidentialPo,
              buyerRequestNo: buyerReqNo
            });
          }
          return o;
        });
        setCurrentOrders(nextOrders);
        localStorage.setItem('procurement_requests', JSON.stringify(nextOrders));

        // 2. Persist update to Firestore procurement_requests
        if (updatedOrder) {
          await setCollectionDoc('procurement_requests', id, updatedOrder);
        }

        // NOTE: Order is NOT removed and NOT saved to placed_orders yet.
        // It stays in the dashboard table with "Approved" status so the user
        // can select it via checkbox, group it with other orders for the same supplier,
        // and click "Group & Place Orders".
      } else {
        // REJECT ACTION:
        const nextStatus = 'Rejected';
        const updatedOrder = orderToUpdate
          ? {
            ...orderToUpdate,
            status: nextStatus,
            isArchived: true,
            rejectedAt: nowIso
          }
          : null;

        // 1. Remove from active currentOrders
        const nextOrders = currentOrders.filter(o => o.id !== id);
        setCurrentOrders(nextOrders);
        localStorage.setItem('procurement_requests', JSON.stringify(nextOrders));

        // 2. Add to local archivedOrders list
        if (updatedOrder) {
          const normKey = String(updatedOrder.id).trim().toLowerCase().replace(/^#/, '');
          setArchivedOrders(prev => [
            normalizeOrder(updatedOrder),
            ...prev.filter(o => String(o.id).trim().toLowerCase().replace(/^#/, '') !== normKey)
          ]);
          await setCollectionDoc('procurement_requests', id, updatedOrder);
        }
      }
    } catch (err) {
      console.error('Failed to update action in database:', err);
    } finally {
      setActionLoadingId(null);
    }
  };

  const handleDeleteOrder = async (id: string) => {
    setActionLoadingId(id);
    const normKey = String(id).trim().toLowerCase().replace(/^#/, '');

    addDeletedProcurementIds([id]);

    setCurrentOrders(prev => prev.filter(o => {
      const oNorm = String(o.id || '').trim().toLowerCase().replace(/^#/, '');
      return oNorm !== normKey;
    }));

    setSelectedOrders(prev => prev.filter(sId => String(sId).trim().toLowerCase().replace(/^#/, '') !== normKey));

    const savedProc = JSON.parse(localStorage.getItem('procurement_requests') || '[]');
    const updatedProc = savedProc.filter((o: any) => {
      const oNorm = String(o.id || '').trim().toLowerCase().replace(/^#/, '');
      return oNorm !== normKey;
    });
    localStorage.setItem('procurement_requests', JSON.stringify(updatedProc));
    if (updatedProc.length === 0) {
      localStorage.setItem('cleared_procurement_requests', 'true');
    }

    try {
      await deleteCollectionDoc('procurement_requests', id);
    } catch (err) {
      console.error("Failed to delete order from Firestore:", err);
    } finally {
      setActionLoadingId(null);
    }
  };

  const handleDeleteSelectedOrders = async () => {
    if (selectedOrders.length === 0) return;
    if (!window.confirm(`Are you sure you want to remove the ${selectedOrders.length} selected order(s) from the dashboard?`)) return;

    const selectedNormSet = new Set(selectedOrders.map(s => String(s).trim().toLowerCase().replace(/^#/, '')));

    addDeletedProcurementIds(selectedOrders);

    setCurrentOrders(prev => prev.filter(o => {
      const oNorm = String(o.id || '').trim().toLowerCase().replace(/^#/, '');
      return !selectedNormSet.has(oNorm);
    }));

    const savedProc = JSON.parse(localStorage.getItem('procurement_requests') || '[]');
    const updatedProc = savedProc.filter((o: any) => {
      const oNorm = String(o.id || '').trim().toLowerCase().replace(/^#/, '');
      return !selectedNormSet.has(oNorm);
    });
    localStorage.setItem('procurement_requests', JSON.stringify(updatedProc));
    if (updatedProc.length === 0) {
      localStorage.setItem('cleared_procurement_requests', 'true');
    }

    try {
      await Promise.allSettled(
        selectedOrders.map(id => deleteCollectionDoc('procurement_requests', id))
      );
    } catch (err) {
      console.error("Failed to delete selected orders from Firestore:", err);
    }

    setSelectedOrders([]);
  };

  const handleClearAllOrders = async () => {
    if (currentOrders.length === 0) return;
    if (!window.confirm(`Are you sure you want to remove all ${currentOrders.length} order(s) from the dashboard?`)) return;

    const allIds = currentOrders.map(o => o.id);
    addDeletedProcurementIds(allIds);

    setCurrentOrders([]);
    setSelectedOrders([]);
    localStorage.setItem('procurement_requests', JSON.stringify([]));
    localStorage.setItem('cleared_procurement_requests', 'true');

    try {
      await Promise.allSettled(
        allIds.map(id => deleteCollectionDoc('procurement_requests', id))
      );
    } catch (err) {
      console.error("Failed to clear all orders from Firestore:", err);
    }
  };

  const fetchArchivedRecords = async (expandAfter = true) => {
    setIsLoadingArchived(true);
    try {
      const cloudRequests = await getCollectionDocs('procurement_requests').catch(() => []);
      const placedOrders = await getCollectionDocs('placed_orders').catch(() => []);
      const rawLocalPlaced = localStorage.getItem('placed_orders');
      let localPlaced: any[] = [];
      if (rawLocalPlaced) {
        try {
          localPlaced = JSON.parse(rawLocalPlaced);
        } catch (e) { }
      }

      const map = new Map<string, any>();

      // 1. Static historical baseline (ARCHIVED_ACCEPTED_ORDERS)
      ARCHIVED_ACCEPTED_ORDERS.forEach(o => {
        if (o && o.id) {
          const normKey = String(o.id).trim().toLowerCase().replace(/^#/, '');
          map.set(normKey, normalizeOrder({
            ...o,
            status: o.status || 'Accepted',
            isArchived: true
          }));
        }
      });

      // 2. Add individual items from placed orders
      [...localPlaced, ...placedOrders].forEach((p: any) => {
        if (p && p.originalOrders && Array.isArray(p.originalOrders)) {
          p.originalOrders.forEach((sub: any) => {
            if (sub && sub.id) {
              const normKey = String(sub.id).trim().toLowerCase().replace(/^#/, '');
              if (!map.has(normKey)) {
                map.set(normKey, normalizeOrder({
                  ...sub,
                  id: sub.id.startsWith('#') ? sub.id : `#${sub.id}`,
                  status: 'Completed',
                  supplier: sanitizeSupplierName(sub.supplier || p.supplier, availableSuppliers[0]?.name || 'DIRECT MILL'),
                  buyer: sub.buyer || p.buyer || availableBuyers[0]?.name || 'General Merchant',
                  date: sub.date || p.date || p.purchaseOrderSentAt || '10-Jun-2026',
                  isArchived: true
                }));
              }
            }
          });
        } else if (p && p.id) {
          const normKey = String(p.id).trim().toLowerCase().replace(/^#/, '');
          if (!map.has(normKey)) {
            map.set(normKey, normalizeOrder({
              id: p.id.startsWith('#') ? p.id : `#${p.id}`,
              buyer: p.buyer || p.buyerName || availableBuyers[0]?.name || 'General Merchant',
              product: p.product || p.variety || 'Mixed Sella',
              qty: p.qty || p.totalQty || 0,
              rate: p.rate || p.pricePerUnit || 0,
              status: 'Completed',
              supplier: sanitizeSupplierName(p.supplier, availableSuppliers[0]?.name || 'DIRECT MILL'),
              date: p.date || p.purchaseOrderSentAt || '10-Jun-2026',
              isArchived: true
            }));
          }
        }
      });

      // 3. Completed, Approved, Accepted, or Rejected requests from cloud & local storage
      cloudRequests.forEach((req: any) => {
        if (req && (
          req.status === 'Approved' ||
          req.status === 'Accepted' ||
          req.status === 'Rejected' ||
          req.status === 'Completed' ||
          req.status === 'Archived' ||
          req.status === 'Settled' ||
          req.isArchived
        )) {
          const normKey = String(req.id).trim().toLowerCase().replace(/^#/, '');
          if (!map.has(normKey)) {
            map.set(normKey, normalizeOrder({
              ...req,
              isArchived: true
            }));
          }
        }
      });

      const list = Array.from(map.values()).sort((a, b) => {
        const timeA = parseCustomDate(a);
        const timeB = parseCustomDate(b);
        if (timeA !== timeB) return timeB - timeA;
        return String(b.id || '').localeCompare(String(a.id || ''));
      });

      setArchivedOrders(list);
      if (expandAfter) {
        setIsArchivedExpanded(true);
      }
      setArchivedFeedback(`Loaded ${list.length} previous & archived records`);
      setTimeout(() => setArchivedFeedback(null), 4000);
    } catch (e) {
      console.error('Error fetching archived records:', e);
      setArchivedFeedback('Loaded historical archives');
      setTimeout(() => setArchivedFeedback(null), 4000);
    } finally {
      setIsLoadingArchived(false);
    }
  };

  const handleToggleArchived = () => {
    if (!isArchivedExpanded) {
      fetchArchivedRecords(true);
    } else {
      setIsArchivedExpanded(false);
    }
  };

  const handleReorderArchivedItem = async (archivedItem: any) => {
    const newOrderId = `ORD-${Math.floor(1000 + Math.random() * 9000)}`;
    const now = new Date();
    const dateStr = `${now.getDate().toString().padStart(2, '0')}-${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][now.getMonth()]}-${now.getFullYear()}`;

    // Purge new ID from deleted set and remove clear flag
    removeDeletedProcurementId(newOrderId);
    localStorage.removeItem('cleared_procurement_requests');

    const clonedOrder = normalizeOrder({
      ...archivedItem,
      id: newOrderId,
      status: 'Pending Approval',
      date: dateStr,
      createdAt: now.toISOString(),
      isArchived: false
    });

    const updated = [clonedOrder, ...currentOrders.filter(o => o && String(o.id).toLowerCase() !== newOrderId.toLowerCase())];
    setCurrentOrders(updated);
    localStorage.setItem('procurement_requests', JSON.stringify(updated));
    await setCollectionDoc('procurement_requests', newOrderId, clonedOrder).catch(() => { });

    window.dispatchEvent(new Event('storage'));
    window.dispatchEvent(new Event('procurement-updated'));

    setArchivedFeedback(`Cloned order ${archivedItem.id} into active intent ${newOrderId}!`);
    setTimeout(() => setArchivedFeedback(null), 4000);
  };

  const filteredArchivedOrders = useMemo(() => {
    const query = (archivedSearchQuery || '').toLowerCase().trim();
    return archivedOrders.filter(order => {
      if (!order) return false;
      const buyerStr = String(order.buyer || '').toLowerCase();
      const idStr = String(order.id || '').toLowerCase();
      const productStr = String(order.product || '').toLowerCase();
      const supplierStr = String(order.supplier || '').toLowerCase();

      const matchesQuery = !query ||
        buyerStr.includes(query) ||
        idStr.includes(query) ||
        productStr.includes(query) ||
        supplierStr.includes(query);

      const matchesSupplier = !archivedSupplierFilter || order.supplier === archivedSupplierFilter;
      const matchesProduct = !archivedProductFilter || order.product === archivedProductFilter;

      const s = String(order.status || '').toLowerCase().trim();
      const isApproved = s === 'approved' || s === 'accepted' || s === 'completed' || s === 'settled';
      const isRejected = s === 'rejected';

      const matchesStatus =
        archivedStatusFilter === 'all' ? true :
          archivedStatusFilter === 'approved' ? isApproved :
            archivedStatusFilter === 'rejected' ? isRejected : true;

      return matchesQuery && matchesSupplier && matchesProduct && matchesStatus;
    });
  }, [archivedOrders, archivedSearchQuery, archivedSupplierFilter, archivedProductFilter, archivedStatusFilter]);

  const toggleOrder = (id: string) => {
    const order = currentOrders.find(o => o.id === id);
    if (!order) return;

    setSelectedOrders(prev => {
      if (prev.includes(id)) {
        const remaining = prev.filter(item => item !== id);
        if (remaining.length === 0) setSelectionWarning(null);
        return remaining;
      } else {
        const currentSupplier = sanitizeSupplierName(order.supplier, 'DIRECT MILL');
        if (prev.length > 0) {
          const firstSelected = currentOrders.find(o => prev.includes(o.id));
          const firstSupplier = firstSelected ? (sanitizeSupplierName(firstSelected.supplier, 'DIRECT MILL')) : null;
          if (firstSupplier && firstSupplier !== currentSupplier) {
            setSelectionWarning(`Grouping is restricted to a single supplier. Cannot group "${currentSupplier}" with "${firstSupplier}".`);
            return prev;
          }
        }
        if (currentSupplier) {
          setAssignedBatchSupplier(currentSupplier);
        }
        setSelectionWarning(null);
        return [...prev, id];
      }
    });
  };

  const handleSelectAll = () => {
    setSelectionWarning(null);
    if (selectedOrders.length > 0) {
      setSelectedOrders([]);
    } else {
      const approvableOrders = filteredOrders.filter(o => o.status === 'Approved' || o.status === 'Accepted' || o.status === 'Awaiting Grouping');
      if (approvableOrders.length > 0) {
        const firstSupplier = sanitizeSupplierName(approvableOrders[0].supplier, 'DIRECT MILL');
        const matchingIds = approvableOrders.filter(o => sanitizeSupplierName(o.supplier, 'DIRECT MILL') === firstSupplier).map(o => o.id);
        setSelectedOrders(matchingIds);

        const nonMatchingCount = approvableOrders.length - matchingIds.length;
        if (nonMatchingCount > 0) {
          setSelectionWarning(`Auto-selected all ${matchingIds.length} approved orders for supplier "${firstSupplier}". Disabled ${nonMatchingCount} other entities to enforce same-supplier grouping.`);
        }
      }
    }
  };

  const { totalSelectedQty, totalSelectedAmt } = useMemo(() => {
    let qty = 0;
    let amt = 0;
    const selectedSet = new Set(selectedOrders);
    filteredOrders.forEach(o => {
      if (selectedSet.has(o.id)) {
        const q = Number(o.qty) || 0;
        const r = Number(o.rate) || 0;
        qty += q;
        amt += q * r;
      }
    });
    return { totalSelectedQty: qty, totalSelectedAmt: amt };
  }, [filteredOrders, selectedOrders]);

  const handleGroupAndPlace = async () => {
    const selectedNormSet = new Set(selectedOrders.map(s => String(s).trim().toLowerCase().replace(/^#/, '')));
    const selected = currentOrders.filter(o => {
      const normId = String(o.id || '').trim().toLowerCase().replace(/^#/, '');
      return selectedNormSet.has(normId);
    });
    if (selected.length === 0) return;

    // Create the grouped order summary with confidential random Grouped PO reference e.g. TC-K8M492
    const batchId = generateRandomPoNumber();
    const uniqueBuyers = Array.from(new Set(selected.map((s: any) => s.buyer).filter(Boolean))) as string[];
    const buyerName = uniqueBuyers.length === 1
      ? uniqueBuyers[0]
      : `${uniqueBuyers[0]} & ${uniqueBuyers.length - 1} other${uniqueBuyers.length > 2 ? 's' : ''}`;

    const totalSelectedAmt = selected.reduce((sum, o) => sum + (Number(o.qty || 0) * Number(o.rate || 0)), 0);
    const totalSelectedQty = selected.reduce((sum, o) => sum + Number(o.qty || 0), 0);
    const avgRate = Number((totalSelectedAmt / (totalSelectedQty || 1)).toFixed(2));
    const firstProduct = selected[0]?.product || selected[0]?.brand || 'Premium Rice';
    const firstInitials = selected[0]?.initials || 'CB';
    const firstColor = selected[0]?.color || 'zinc';
    const firstUrgency = selected[0]?.urgency || 'Standard';

    const effectiveSupplier = sanitizeSupplierName(selected[0]?.supplier || assignedBatchSupplier, 'DIRECT MILL');
    const usedBatchSubRefs = new Set<string>();
    const rawEnrichedSelected = selected.map((s: any, idx: number) => {
      const subSupplier = sanitizeSupplierName(s.supplier || effectiveSupplier, 'DIRECT MILL');
      const subCode = s.supplierCode || getSupplierCode(subSupplier);
      let subRef = s.supplierSubOrderNo;
      if (!subRef || usedBatchSubRefs.has(subRef) || !new RegExp(`^${subCode}-\\d{4}$`, 'i').test(subRef)) {
        subRef = getNextSupplierSubOrderNumber(subCode);
      }
      usedBatchSubRefs.add(subRef);
      const origBuyerReqNo = s.buyerRequestNo || s.orderNo || s.id;
      return {
        ...s,
        id: s.id,
        buyerRequestNo: origBuyerReqNo,
        supplier: subSupplier,
        supplierCode: subCode,
        supplierSubOrderNo: subRef,
        orderNo: subRef,
        subOrderNo: subRef,
        poNumber: batchId,
        product: s.product || s.brand || firstProduct,
        brand: s.brand || s.product || firstProduct
      };
    });
    const { order: canonicalBatch } = ensureOrderHasPermanentSubOrderIds({
      id: batchId,
      poNumber: batchId,
      purchaseOrderNo: batchId,
      originalOrders: rawEnrichedSelected,
    });
    const enrichedSelected = canonicalBatch.originalOrders;

    const buyerProfiles = uniqueBuyers.map(b => {
      const prof = resolveBuyerProfile(b);
      const matchedOrder = selected.find(s => (s.buyer || '').trim().toLowerCase() === b.trim().toLowerCase());
      const orderPhone = (matchedOrder?.phone || '').replace(/[^0-9]/g, '');
      const rawFinalPhone = (orderPhone && orderPhone.length >= 10 && !orderPhone.startsWith('000') && orderPhone !== '9845012345' && orderPhone !== '9845000000')
        ? orderPhone
        : (prof.phone || '').replace(/[^0-9]/g, '');
      const cleanPhone = rawFinalPhone.length >= 10 ? `91${rawFinalPhone.slice(-10)}` : '';
      return { name: b, email: prof.email || '', phone: cleanPhone };
    });

    const supplierProfile = resolveSupplierProfile(effectiveSupplier);
    const targetSupplierEmail = (supplierProfile?.email || '').trim();
    const isSupplierEmailValid = isAuthenticSupplierEmail(targetSupplierEmail);
    const sentTimestamp = new Date().toISOString();
    const orderBuyerIds = Array.from(new Set(enrichedSelected.map((s: any) => s?.buyerId || s?.userId).filter(Boolean)));
    const orderBuyerEmails = Array.from(new Set(enrichedSelected.map((s: any) => s?.buyerEmail || s?.email).filter(Boolean)));

    const groupedOrder: any = {
      id: batchId,
      poNumber: batchId,
      purchaseOrderNo: batchId,
      batchId: batchId,
      ...(orderBuyerIds.length === 1 ? { buyerId: orderBuyerIds[0], userId: orderBuyerIds[0] } : {}),
      ...(orderBuyerIds.length > 0 ? { buyerIds: orderBuyerIds } : {}),
      ...(orderBuyerEmails.length === 1 ? { buyerEmail: orderBuyerEmails[0] } : {}),
      createdAt: new Date().toISOString(),
      placedAt: new Date().toISOString(),
      date: (() => {
        const d = new Date();
        const day = d.getDate();
        const monthNames = [
          'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
          'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'
        ];
        const m = monthNames[d.getMonth()];
        const yyyy = d.getFullYear();
        return `${day}-${m}-${yyyy}`;
      })(),
      items: `${(Number(totalSelectedQty) || 0).toFixed(2)} QTLS`,
      total: `₹ ${formatINR(totalSelectedAmt)}`,
      status: 'Awaiting Settlement',
      progress: 0,
      origin: 'Consolidated Hub',
      destination: 'Multiple Destinations',
      buyer: buyerName,
      supplier: effectiveSupplier,
      originalOrders: enrichedSelected,
      purchaseOrderSent: false,
      purchaseOrderSentAt: undefined,
      poEmailStatus: isSupplierEmailValid ? 'Pending' : 'Failed',
      poEmailError: isSupplierEmailValid ? undefined : `Supplier email is missing or not configured for "${effectiveSupplier}".`,
      whatsappSent: false,
      whatsappSentAt: undefined,
      whatsappMessageId: undefined,
      whatsappStatus: 'Pending',
      whatsappError: undefined,
      companyEmail: (localStorage.getItem('companyEmail') && !localStorage.getItem('companyEmail')?.includes('riceaggregator.com')) ? localStorage.getItem('companyEmail')! : 'nani@tejasc.in',
      sellerEmail: targetSupplierEmail,
      qty: totalSelectedQty,
      rate: avgRate,
      product: firstProduct,
      brand: firstProduct,
      initials: firstInitials,
      urgency: firstUrgency,
      color: firstColor,
      dispatchedBuyers: buyerProfiles,
    };

    // 1. INSTANT LOCAL & CLOUD STORAGE UPDATE (Save placed order immediately!)
    localStorage.removeItem('cleared_placed_orders');
    localStorage.removeItem('placed_orders_cleared_all');
    localStorage.removeItem('cached_operational_orders');
    invalidateOperationalOrdersCache();
    removeDeletedPlacedOrderId(batchId);
    selectedOrders.forEach(id => {
      removeDeletedPlacedOrderId(id);
      removeDeletedProcurementId(id);
    });

    const existingPlaced = JSON.parse(localStorage.getItem('placed_orders') || '[]');
    // Clean up any premature individual entries for these selected orders
    const filteredExisting = existingPlaced.filter((p: any) => {
      const pNorm = String(p.id || '').trim().toLowerCase().replace(/^#/, '');
      return !selectedNormSet.has(pNorm);
    });
    const newPlaced = [groupedOrder, ...filteredExisting];
    localStorage.setItem('placed_orders', JSON.stringify(newPlaced));
    setPlacedOrdersList(reconcilePlacedOrdersWithCloud(cloudPlacedRef.current, newPlaced));
    window.dispatchEvent(new CustomEvent('placed-orders-updated'));
    window.dispatchEvent(new CustomEvent('operational-orders-updated'));
    window.dispatchEvent(new CustomEvent('ledgers-updated'));
    window.dispatchEvent(new Event('storage'));
    localStorage.setItem('just_placed_order', 'true');

    // Remove approved orders from procurement_requests in local state & localStorage
    const remaining = currentOrders.filter(o => {
      const normId = String(o.id || '').trim().toLowerCase().replace(/^#/, '');
      return !selectedNormSet.has(normId);
    });
    setCurrentOrders(remaining);

    const savedProc = JSON.parse(localStorage.getItem('procurement_requests') || '[]');
    const filteredProc = savedProc.filter((o: any) => {
      const normId = String(o.id || '').trim().toLowerCase().replace(/^#/, '');
      return !selectedNormSet.has(normId);
    });
    localStorage.setItem('procurement_requests', JSON.stringify(filteredProc));

    // Clear selection immediately
    setSelectedOrders([]);

    // 2. Persist to Firestore placed_orders & mark as approved and clean procurement_requests across all devices
    addDeletedProcurementIds(selectedOrders);
    setCollectionDoc('placed_orders', batchId, groupedOrder).then(() => {
      // Step 10: Trigger outbound API integration to Application B (Keshar Kali Supplier Portal)
      try {
        const authToken = getAuthToken();
        const adminUser = getAuthUser();
        fetch('/api/integration/sync-po', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(authToken ? { 'Authorization': `Bearer ${authToken}` } : {}),
            'x-admin-email': adminUser?.email || 'nani@tejasc.in',
          },
          body: JSON.stringify({ poNumber: batchId }),
        }).catch(err => {
          console.warn('[Supplier Portal Sync] Outbound dispatch notice:', err?.message || err);
        });
      } catch (syncErr) {
        console.warn('[Supplier Portal Sync] Dispatch error:', syncErr);
      }
    }).catch(() => { });
    Promise.allSettled([
      ...selectedOrders.map(async id => {
        await setCollectionDoc('procurement_requests', id, { status: 'Approved', placedAt: new Date().toISOString() }).catch(() => { });
        await deleteCollectionDoc('procurement_requests', id).catch(() => { });
      }),
      ...selectedOrders.map(id => deleteCollectionDoc('placed_orders', id))
    ]).catch(() => { });

    // 3. Generate commercial ledger entries in background
    createLedgerEntriesForOrder(groupedOrder).catch(err => {
      console.error("Failed to automatically generate commercial ledger entries:", err);
    });

    // 4. INDEPENDENT NOTIFICATION EXECUTION (Promise.allSettled: Email cannot block WhatsApp)
    const validAuthToken = await getValidAuthToken();
    const subOrders = enrichedSelected;
    const emailHtml = generateSupplierPOEmailHtml(effectiveSupplier, groupedOrder, subOrders);
    const poSubject = `Tejas Canvassing: Purchase Order ${groupedOrder.id} - ${effectiveSupplier}`;

    const subOrdersSummaryText = subOrders.map((so: any) =>
      `Order Ref: ${so.orderNo || so.subOrderNo || so.id}\nBuyer: ${so.buyer}\nBrand/Product: ${so.product}\nQuantity: ${so.qty} QTLS @ ₹${so.rate}/QTL\nLoading Days: ${so.loadingDays} | Unloading Point: ${so.unloadingPoint}\nRemarks: ${so.remarks || 'None'}`
    ).join('\n\n');

    const poPlainText = `Official Purchase Order: ${groupedOrder.id}\nSupplier: ${effectiveSupplier}\nTotal Quantity: ${groupedOrder.qty} QTLS\nTotal Value: ${groupedOrder.total}\n\nSub-Order Particulars:\n${subOrdersSummaryText}\n\n--\nTejas Canvassing Grain Brokerage`;

    // 4A. Task: Supplier PO Email Dispatch
    const emailDispatchPromise = (async () => {
      if (!isSupplierEmailValid || !targetSupplierEmail) {
        const errorMsg = `Supplier email is missing or not configured for "${effectiveSupplier}".`;
        console.warn(`[PO Email Dispatch] ${errorMsg}`);
        return {
          type: 'email' as const,
          success: false,
          status: 'Failed' as const,
          error: errorMsg,
          recipient: targetSupplierEmail || 'None'
        };
      }

      try {
        const dispatchRes = await dispatchPurchaseOrderEmail({
          to: targetSupplierEmail,
          from: localStorage.getItem('companyEmail') || 'nani@tejasc.in',
          subject: poSubject,
          html: emailHtml,
          text: poPlainText,
          batchId: groupedOrder.id,
          poNumber: groupedOrder.id,
          orderId: groupedOrder.id,
          supplierName: effectiveSupplier,
          orderDetails: groupedOrder,
          authToken: validAuthToken || undefined
        });

        if (dispatchRes.success && (dispatchRes.isLiveSent || dispatchRes.status === 'Sent' || dispatchRes.messageId)) {
          return {
            type: 'email' as const,
            success: true,
            status: 'Sent' as const,
            messageId: dispatchRes.messageId,
            method: dispatchRes.method,
            recipient: targetSupplierEmail
          };
        } else {
          return {
            type: 'email' as const,
            success: false,
            status: 'Failed' as const,
            error: dispatchRes.error || 'Server email dispatch failed.',
            recipient: targetSupplierEmail
          };
        }
      } catch (err: any) {
        return {
          type: 'email' as const,
          success: false,
          status: 'Failed' as const,
          error: err?.message || 'Email dispatch exception occurred.',
          recipient: targetSupplierEmail
        };
      }
    })();

    // 4B. Tasks: Buyer WhatsApp Dispatches (one per unique subOrder)
    const adminRawPhone = (typeof window !== 'undefined' ? localStorage.getItem('userPhone') : '')?.replace(/[^0-9]/g, '');
    const adminTargetPhone = adminRawPhone && adminRawPhone.length >= 10 ? `91${adminRawPhone.slice(-10)}` : '';

    const whatsappDispatchPromises = enrichedSelected.map(async (subOrder: any) => {
      const subBuyer = (subOrder.buyer || '').trim();
      const prof = resolveBuyerProfile(subBuyer);
      const orderPhoneDigits = (subOrder.phone || '').replace(/[^0-9]/g, '');
      const profPhoneDigits = (prof.phone || '').replace(/[^0-9]/g, '');
      
      let targetPhone = '';
      if (orderPhoneDigits.length >= 10 && !orderPhoneDigits.startsWith('000') && orderPhoneDigits !== '9845012345' && orderPhoneDigits !== '9845000000') {
        targetPhone = `91${orderPhoneDigits.slice(-10)}`;
      } else if (profPhoneDigits.length >= 10 && !profPhoneDigits.startsWith('000')) {
        targetPhone = `91${profPhoneDigits.slice(-10)}`;
      }

      const itemBrand = sanitizeBrandName(subOrder.product || subOrder.brand);
      const itemQty = parseFloat(String(subOrder.qty || ''));
      const itemRate = parseFloat(String(subOrder.rate || ''));
      const itemRef = subOrder.supplierSubOrderNo || subOrder.orderNo || subOrder.buyerRequestNo || subOrder.id || groupedOrder.id;

      if (!targetPhone) {
        const errorMsg = `Buyer phone number is missing or invalid for "${subBuyer || 'Buyer'}".`;
        console.warn(`[WhatsApp Dispatch] ${errorMsg}`);
        return {
          subOrderId: subOrder.id,
          subOrderNo: itemRef,
          buyerName: subBuyer,
          recipient: '',
          success: false,
          status: 'Failed' as const,
          error: errorMsg,
          adminCopySent: false
        };
      }

      if (!subBuyer || !itemBrand || isNaN(itemQty) || itemQty <= 0 || isNaN(itemRate) || itemRate <= 0) {
        const errorMsg = `Order particulars incomplete (brand, quantity, or rate) for buyer "${subBuyer}".`;
        console.warn(`[WhatsApp Dispatch] ${errorMsg}`);
        return {
          subOrderId: subOrder.id,
          subOrderNo: itemRef,
          buyerName: subBuyer,
          recipient: targetPhone,
          success: false,
          status: 'Failed' as const,
          error: errorMsg,
          adminCopySent: false
        };
      }

      const buyerWhatsappMsg = `Hello ${subBuyer},\n\nOrder placed successfully.\n\nBrand: ${itemBrand}\nQuantity: ${itemQty} QTL\nRate: ₹${itemRate}/QTL\n\nThank you,\nTejas Canvassing`;

      let waRes: any = null;
      try {
        waRes = await dispatchOrderPlacedWhatsApp({
          to: targetPhone,
          buyerName: subBuyer,
          brand: itemBrand,
          qty: itemQty,
          rate: itemRate,
          orderId: itemRef,
          poNumber: groupedOrder.id,
          customMessage: buyerWhatsappMsg,
          authToken: validAuthToken || undefined
        });
      } catch (err: any) {
        waRes = { success: false, status: 0, error: err?.message || 'WhatsApp network dispatch failed' };
      }

      // Admin copy dispatch (completely independent, does NOT determine customer delivery status!)
      let adminCopySent = false;
      if (adminTargetPhone && adminTargetPhone !== targetPhone) {
        try {
          const adminRes = await dispatchOrderPlacedWhatsApp({
            to: adminTargetPhone,
            buyerName: 'Tejas (Admin Copy)',
            brand: itemBrand,
            qty: itemQty,
            rate: itemRate,
            orderId: itemRef,
            poNumber: groupedOrder.id,
            customMessage: `Hello Tejas,\n\nOrder placed successfully.\n\nBuyer: ${subBuyer}\nBrand: ${itemBrand}\nQuantity: ${itemQty} QTL\nRate: ₹${itemRate}/QTL\nPO Ref: ${groupedOrder.id}\n\nThank you,\nTejas Canvassing`,
            authToken: validAuthToken || undefined
          });
          adminCopySent = Boolean(adminRes?.success);
        } catch {}
      }

      const customerSuccess = Boolean(waRes && waRes.success);
      return {
        subOrderId: subOrder.id,
        subOrderNo: itemRef,
        buyerName: subBuyer,
        recipient: targetPhone,
        success: customerSuccess,
        status: customerSuccess ? ('Accepted' as const) : ('Failed' as const),
        messageId: waRes?.messageId,
        errorCode: waRes?.errorCode,
        error: customerSuccess ? undefined : (waRes?.error || 'WhatsApp message rejected by provider'),
        adminCopySent
      };
    });

    // Execute independent notifications with Promise.allSettled
    Promise.allSettled([
      emailDispatchPromise,
      ...whatsappDispatchPromises
    ]).then(async (outcomes) => {
      const emailOutcome = outcomes[0];
      const waOutcomes = outcomes.slice(1);

      // 1. Process Email Outcome
      let finalEmailStatus: 'Sent' | 'Failed' | 'Pending' = 'Pending';
      let finalEmailError: string | undefined = undefined;
      let emailMessageId: string | undefined = undefined;
      let emailMethod: string | undefined = undefined;

      if (emailOutcome.status === 'fulfilled') {
        const val = emailOutcome.value;
        if (val.success) {
          finalEmailStatus = 'Sent';
          emailMessageId = val.messageId;
          emailMethod = val.method;
        } else {
          finalEmailStatus = 'Failed';
          finalEmailError = val.error;
        }
      } else {
        finalEmailStatus = 'Failed';
        finalEmailError = emailOutcome.reason?.message || 'Email dispatch failed';
      }

      // 2. Process WhatsApp Outcomes per recipient
      const updatedSubOrders = enrichedSelected.map((sub: any, idx: number) => {
        const outcome = waOutcomes[idx];
        if (outcome && outcome.status === 'fulfilled') {
          const val = outcome.value as any;
          return {
            ...sub,
            whatsappStatus: val.status,
            whatsappSent: val.success,
            whatsappSentAt: val.success ? new Date().toISOString() : undefined,
            whatsappMessageId: val.messageId,
            whatsappError: val.error,
            adminCopySent: val.adminCopySent
          };
        } else {
          const errReason = outcome && outcome.status === 'rejected' ? outcome.reason?.message : 'WhatsApp dispatch failed';
          return {
            ...sub,
            whatsappStatus: 'Failed',
            whatsappSent: false,
            whatsappError: errReason
          };
        }
      });

      const failedWaRecipients = updatedSubOrders.filter((s: any) => s.whatsappStatus === 'Failed');
      const acceptedWaRecipients = updatedSubOrders.filter((s: any) => s.whatsappStatus === 'Accepted');

      let finalWaStatus: 'Accepted' | 'Delivered' | 'Failed' | 'Pending' = 'Pending';
      let finalWaError: string | undefined = undefined;

      if (failedWaRecipients.length === 0 && acceptedWaRecipients.length > 0) {
        finalWaStatus = 'Accepted';
      } else if (failedWaRecipients.length > 0) {
        finalWaStatus = 'Failed';
        finalWaError = failedWaRecipients.map((s: any) => `${s.buyer || 'Buyer'}: ${s.whatsappError}`).join('; ');
      }

      // 3. Persist notification diagnostics back to Firestore placed_orders atomically
      let notificationUpdate: any = null;
      await runPlacedOrderTransaction(batchId, (currentDoc) => {
        const currentOriginal = (currentDoc && Array.isArray(currentDoc.originalOrders) && currentDoc.originalOrders.length > 0)
          ? currentDoc.originalOrders
          : updatedSubOrders;

        const { mergedSubOrders, overallWaStatus, overallWaError } = mergeSubOrderNotificationOutcomes(
          currentOriginal,
          updatedSubOrders.map((s: any) => ({
            stableKey: getSubOrderStableKey(s),
            subId: s.id,
            supplierSubOrderNo: s.supplierSubOrderNo,
            subOrderNo: s.subOrderNo,
            buyerRequestNo: s.buyerRequestNo,
            orderNo: s.orderNo,
            phone: s.phone,
            whatsappSent: s.whatsappSent,
            whatsappStatus: s.whatsappStatus,
            whatsappError: s.whatsappError,
            whatsappMessageId: s.whatsappMessageId,
            whatsappSentAt: s.whatsappSentAt,
            adminCopySent: s.adminCopySent
          })),
          currentDoc
        );

        const emailGuard = applyEmailFailureGuard(currentDoc, finalEmailError || 'Email dispatch failed');
        const poSent = finalEmailStatus === 'Sent' ? true : (emailGuard.shouldAbort ? true : false);
        const poStatus = finalEmailStatus === 'Sent' ? 'Sent' : (emailGuard.shouldAbort ? 'Sent' : 'Failed');
        const poErr = finalEmailStatus === 'Sent' ? null : (emailGuard.shouldAbort ? null : (finalEmailError || null));

        notificationUpdate = {
          purchaseOrderSent: poSent,
          purchaseOrderSentAt: poSent ? (currentDoc?.purchaseOrderSentAt || new Date().toISOString()) : undefined,
          poEmailStatus: poStatus,
          poEmailError: poErr,
          smtpMessageId: emailMessageId || currentDoc?.smtpMessageId,
          emailDispatchMethod: emailMethod || currentDoc?.emailDispatchMethod,
          whatsappSent: overallWaStatus === 'Accepted' || overallWaStatus === 'Delivered',
          whatsappSentAt: (overallWaStatus === 'Accepted' || overallWaStatus === 'Delivered') ? (currentDoc?.whatsappSentAt || new Date().toISOString()) : undefined,
          whatsappStatus: overallWaStatus,
          whatsappError: overallWaError,
          originalOrders: mergedSubOrders
        };

        return { updateFields: notificationUpdate };
      }).catch(err => {
        console.warn('[OrdersDashboard] Could not update notification status in Firestore atomically:', err);
      });

      if (!notificationUpdate) {
        notificationUpdate = {
          purchaseOrderSent: finalEmailStatus === 'Sent',
          purchaseOrderSentAt: finalEmailStatus === 'Sent' ? new Date().toISOString() : undefined,
          poEmailStatus: finalEmailStatus,
          poEmailError: finalEmailError || null,
          smtpMessageId: emailMessageId,
          emailDispatchMethod: emailMethod,
          whatsappSent: acceptedWaRecipients.length > 0,
          whatsappSentAt: acceptedWaRecipients.length > 0 ? new Date().toISOString() : undefined,
          whatsappStatus: finalWaStatus,
          whatsappError: finalWaError || null,
          originalOrders: updatedSubOrders
        };
      }

      // 4. Update localStorage and active state
      try {
        const savedPlaced = JSON.parse(localStorage.getItem('placed_orders') || '[]');
        const updated = savedPlaced.map((p: any) => {
          if (p.id === batchId) {
            return {
              ...p,
              ...notificationUpdate
            };
          }
          return p;
        });
        localStorage.setItem('placed_orders', JSON.stringify(updated));
        setPlacedOrdersList(reconcilePlacedOrdersWithCloud(cloudPlacedRef.current, updated));
        window.dispatchEvent(new CustomEvent('placed-orders-updated'));
        window.dispatchEvent(new Event('storage'));
      } catch {}
    }).catch(err => {
      console.error('[OrdersDashboard] Unexpected error in notification settlement:', err);
    });

    // 5. Directly navigate to Placed Orders without blocking
    navigate('/placed-orders');
  };

  const handleCreateOrder = () => {
    if (!newOrder.buyer?.trim() || !newOrder.qty || !newOrder.rate || !newOrder.product?.trim()) {
      alert("Please enter Buyer, Product Variety, Volume (Qty), and Rate to create an order.");
      return;
    }

    const saved = JSON.parse(localStorage.getItem('procurement_requests') || '[]');

    // Generate sequential buyer request reference checking existing placed orders and active orders
    const orderId = getNextManualOrderNumber(placedOrdersList);

    // Purge new ID from deleted set and clear cleared flag
    removeDeletedProcurementId(orderId);
    localStorage.removeItem('cleared_procurement_requests');

    const initials = newOrder.buyer.split(' ').filter(Boolean).map(n => n[0]).join('').toUpperCase().slice(0, 2) || 'TC';

    const now = new Date();
    const day = now.getDate();
    const monthNames = [
      'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
      'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'
    ];
    const m = monthNames[now.getMonth()];
    const yyyy = now.getFullYear();
    const dateStr = `${day}-${m}-${yyyy}`;

    const supplierVal = newOrder.supplier ? sanitizeSupplierName(newOrder.supplier, 'DIRECT MILL') : 'DIRECT MILL';

    const buyerProfile = resolveBuyerProfile(newOrder.buyer.trim());
    const rawBuyerPhone = ((newOrder as any).phone || buyerProfile?.phone || localStorage.getItem('userPhone') || '9945351166').replace(/[^0-9]/g, '');
    const cleanBuyerPhone = rawBuyerPhone.length >= 10 ? rawBuyerPhone.slice(-10) : '9945351166';

    const loadingDaysNum = parseInt(String(newOrder.loadingDays), 10);
    const orderToAdd = normalizeOrder({
      id: orderId,
      orderNo: orderId,
      buyerRequestNo: orderId,
      subOrderNo: orderId,
      orderType: 'manual',
      isManual: true,
      _isLocalDraft: true,
      date: dateStr,
      createdAt: now.toISOString(),
      buyer: newOrder.buyer.trim(),
      supplier: supplierVal,
      product: newOrder.product.trim(),
      initials,
      qty: parseFloat(newOrder.qty) || 0,
      rate: parseFloat(newOrder.rate) || 0,
      urgency: newOrder.urgency || 'Standard',
      status: 'Pending Approval',
      color: newOrder.urgency === 'Critical' ? 'red' : newOrder.urgency === 'High' ? 'orange' : 'zinc',
      phone: cleanBuyerPhone || undefined,
      loadingDays: isNaN(loadingDaysNum) ? 0 : loadingDaysNum,
      unloadingPoint: (newOrder.unloadingPoint || 'shop').trim(),
      remarks: (newOrder.remarks || '').trim()
    });

    const updatedOrders = [orderToAdd, ...currentOrders.filter(o => o && String(o.id).toLowerCase() !== orderId.toLowerCase())];
    setCurrentOrders(updatedOrders);

    const updatedSaved = [orderToAdd, ...saved.filter((o: any) => o && String(o.id).toLowerCase() !== orderId.toLowerCase())];
    localStorage.setItem('procurement_requests', JSON.stringify(updatedSaved));

    // Reset filters so the new order is immediately visible on the table!
    setFilterSupplier('');
    setFilterProduct('');
    setFilterOrderType('all');
    setSearchQuery('');

    setCollectionDoc('procurement_requests', orderId, orderToAdd).catch(err => {
      console.warn('Firestore sync notice for manual order (saved locally):', err?.message || err);
    });

    window.dispatchEvent(new Event('storage'));
    window.dispatchEvent(new Event('procurement-updated'));

    setIsCreateModalOpen(false);
    setNewOrder({ buyer: '', phone: '', supplier: '', product: '', qty: '', rate: '', urgency: 'Standard', loadingDays: 0, unloadingPoint: 'shop', remarks: '' });
  };

  // Render function for Everyday Placed Orders History (Daily Ledger)
  const renderEverydayHistoryList = (isInsideModal: boolean = false) => {
    const q = (isInsideModal ? todayHistorySearch : dailyHistorySearch).trim().toLowerCase();

    const filtered = dailyPlacedHistory.map(group => {
      if (!q) return group;
      if (group.displayDate.toLowerCase().includes(q)) return group;

      const matchedOrders = group.individualOrders.filter(ord => {
        return ord.buyer.toLowerCase().includes(q) ||
          ord.product.toLowerCase().includes(q) ||
          ord.supplier.toLowerCase().includes(q) ||
          ord.poId.toLowerCase().includes(q) ||
          (ord.subOrderNo && ord.subOrderNo.toLowerCase().includes(q)) ||
          (ord.phone && ord.phone.includes(q)) ||
          (ord.remarks && ord.remarks.toLowerCase().includes(q));
      });

      if (matchedOrders.length === 0) return null;

      const matchedQtls = matchedOrders.reduce((sum, o) => sum + o.qty, 0);
      const matchedAmount = matchedOrders.reduce((sum, o) => sum + o.totalAmount, 0);

      return {
        ...group,
        totalQtls: matchedQtls,
        totalAmount: matchedAmount,
        ordersCount: matchedOrders.length,
        individualOrders: matchedOrders
      };
    }).filter(Boolean) as typeof dailyPlacedHistory;

    const allKeys = filtered.map(g => g.dateKey);

    return (
      <div className="space-y-4">
        {/* Controls row */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                const next: Record<string, boolean> = {};
                allKeys.forEach(k => { next[k] = true; });
                setExpandedDailyDates(next);
              }}
              className="px-2.5 py-1 text-[11px] font-bold rounded-lg bg-surface-container hover:bg-surface-container-high border border-outline-variant/30 text-secondary hover:text-on-surface transition-all cursor-pointer"
            >
              Expand All
            </button>
            <button
              type="button"
              onClick={() => {
                const next: Record<string, boolean> = {};
                allKeys.forEach(k => { next[k] = false; });
                setExpandedDailyDates(next);
              }}
              className="px-2.5 py-1 text-[11px] font-bold rounded-lg bg-surface-container hover:bg-surface-container-high border border-outline-variant/30 text-secondary hover:text-on-surface transition-all cursor-pointer"
            >
              Collapse All
            </button>
          </div>

          <div className="relative w-full sm:w-72">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-secondary" />
            <input
              type="text"
              placeholder="Search buyer, brand, PO, supplier..."
              value={isInsideModal ? todayHistorySearch : dailyHistorySearch}
              onChange={(e) => {
                if (isInsideModal) {
                  setTodayHistorySearch(e.target.value);
                } else {
                  setDailyHistorySearch(e.target.value);
                }
              }}
              className="w-full bg-surface-container-low border border-outline-variant/30 rounded-xl py-1.5 pl-9 pr-3 text-xs font-semibold outline-none focus:ring-2 focus:ring-primary/20 text-on-surface placeholder:text-secondary/60"
            />
          </div>
        </div>

        {/* Date groups accordion */}
        {filtered.length === 0 ? (
          <div className="py-10 text-center space-y-2 bg-surface-container-lowest rounded-2xl border border-outline-variant/20">
            <Inbox className="w-9 h-9 text-secondary/40 mx-auto" />
            <p className="text-sm font-bold text-on-surface">No orders matched your search</p>
            <p className="text-xs text-secondary">Try searching with a different buyer, product, or supplier name.</p>
          </div>
        ) : (
          <div className="space-y-3">
            {filtered.map((group) => {
              const isExpanded = q ? true : (expandedDailyDates[group.dateKey] !== undefined ? expandedDailyDates[group.dateKey] : group.isToday);

              return (
                <div
                  key={group.dateKey}
                  className="rounded-2xl border border-outline-variant/25 overflow-hidden bg-surface-container-lowest shadow-2xs transition-all"
                >
                  {/* Date Header Row - Click to Expand / Collapse */}
                  <div
                    onClick={() => {
                      setExpandedDailyDates(prev => ({
                        ...prev,
                        [group.dateKey]: !isExpanded
                      }));
                    }}
                    className={cn(
                      "p-4 flex flex-wrap items-center justify-between gap-3 cursor-pointer select-none transition-all",
                      isExpanded
                        ? "bg-surface-container-low border-b border-outline-variant/20"
                        : "hover:bg-surface-container-low/60"
                    )}
                  >
                    <div className="flex items-center gap-3">
                      <div className={cn(
                        "w-8 h-8 rounded-xl flex items-center justify-center transition-all",
                        group.isToday
                          ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border border-emerald-500/30"
                          : "bg-surface-container-highest text-secondary border border-outline-variant/20"
                      )}>
                        {isExpanded ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                      </div>
                      <div>
                        <div className="flex items-center gap-2">
                          <h4 className="font-bold text-sm sm:text-base text-on-surface">
                            {group.displayDate}
                          </h4>
                          {group.isToday && (
                            <span className="px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border border-emerald-500/30">
                              Today
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-secondary font-medium">
                          {group.ordersCount} individual order{group.ordersCount !== 1 ? 's' : ''} • {group.posCount} PO{group.posCount !== 1 ? 's' : ''}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-4">
                      <div className="text-right">
                        <div className="text-sm sm:text-base font-black font-mono text-emerald-600 dark:text-emerald-400">
                          {group.totalQtls.toFixed(2)} QTLS
                        </div>
                        {group.totalAmount > 0 && (
                          <div className="text-[10px] sm:text-xs font-mono font-bold text-secondary">
                            ₹ {formatINR(group.totalAmount)}
                          </div>
                        )}
                      </div>
                      <div className="text-secondary/70">
                        {isExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                      </div>
                    </div>
                  </div>

                  {/* Expanded Individual Orders List */}
                  {isExpanded && (
                    <div className="p-3 sm:p-4 bg-surface-container-lowest/80 space-y-3">
                      {group.individualOrders.length === 0 ? (
                        <div className="py-6 text-center text-secondary text-xs font-medium">
                          No individual orders placed on this date.
                        </div>
                      ) : (
                        <div className="grid grid-cols-1 gap-2.5">
                          {group.individualOrders.map((ord, oIdx) => (
                            <div
                              key={`${ord.id}-${oIdx}`}
                              className="p-3.5 sm:p-4 rounded-xl bg-surface border border-outline-variant/20 hover:border-emerald-500/40 transition-all space-y-2.5 shadow-2xs"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-2.5">
                                  <div className="w-8 h-8 rounded-xl bg-primary/10 text-primary font-black text-xs flex items-center justify-center border border-primary/20 shrink-0">
                                    {ord.buyerInitials}
                                  </div>
                                  <div>
                                    <div className="flex items-center gap-2">
                                      <span className="font-bold text-sm text-on-surface">
                                        {ord.buyer}
                                      </span>
                                      {ord.phone && (
                                        <span className="text-[10px] text-secondary font-mono">
                                          ({ord.phone})
                                        </span>
                                      )}
                                    </div>
                                    <div className="flex items-center gap-1.5 text-[10px] text-secondary font-mono mt-0.5">
                                      <span className="px-1.5 py-0.5 rounded bg-surface-container border border-outline-variant/20 text-on-surface font-bold">
                                        PO: {ord.poId}
                                      </span>
                                      {ord.subOrderNo && (
                                        <span className="px-1.5 py-0.5 rounded bg-primary/10 text-primary font-bold">
                                          Ref: {ord.subOrderNo}
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                </div>

                                <div className="flex items-center gap-3">
                                  <div className="text-right">
                                    <span className="text-sm font-black font-mono text-emerald-600 dark:text-emerald-400">
                                      {ord.qty.toFixed(2)} QTLS
                                    </span>
                                    {ord.rate > 0 && (
                                      <div className="text-xs font-mono font-bold text-secondary">
                                        @ ₹{formatINR(ord.rate)}/QTL
                                      </div>
                                    )}
                                    {ord.totalAmount > 0 && (
                                      <div className="text-[10px] font-mono text-secondary/70">
                                        ₹ {formatINR(ord.totalAmount)}
                                      </div>
                                    )}
                                  </div>

                                  {/* Direct WhatsApp Action Button */}
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      const phone = ord.phone || '';
                                      const clean = phone.replace(/\D/g, '');
                                      const target = clean.length === 10 ? `91${clean}` : clean;
                                      const msg = `Hello ${ord.buyer},\n\nOrder placed successfully.\n\nBrand: ${ord.product}\nQuantity: ${ord.qty} QTL\nRate: ₹${ord.rate}/QTL\nPO Ref: ${ord.poId}${ord.subOrderNo ? ` (${ord.subOrderNo})` : ''}\n\nThank you,\nTejas Canvassing`;
                                      if (target) {
                                        window.open(`https://wa.me/${target}?text=${encodeURIComponent(msg)}`, '_blank');
                                      } else {
                                        navigator.clipboard?.writeText(msg);
                                        alert('WhatsApp message copied to clipboard:\n\n' + msg);
                                      }
                                    }}
                                    className="p-2 rounded-xl bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30 transition-all cursor-pointer"
                                    title="Send WhatsApp confirmation to buyer"
                                  >
                                    <MessageSquare className="w-4 h-4" />
                                  </button>
                                </div>
                              </div>

                              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-outline-variant/10 text-xs">
                                <div>
                                  <span className="text-[9px] uppercase tracking-wider text-secondary font-bold block">Brand:</span>
                                  <span className="font-bold text-on-surface">{ord.product}</span>
                                </div>
                                <div>
                                  <span className="text-[9px] uppercase tracking-wider text-secondary font-bold block">Supplier / Mill:</span>
                                  <span className="font-bold text-on-surface truncate block">{ord.supplier}</span>
                                </div>
                                <div>
                                  <span className="text-[9px] uppercase tracking-wider text-secondary font-bold block">Loading Terms:</span>
                                  <span className="font-mono font-bold text-on-surface">{ord.loadingDays} Day{ord.loadingDays !== 1 ? 's' : ''}</span>
                                </div>
                                <div>
                                  <span className="text-[9px] uppercase tracking-wider text-secondary font-bold block">Unload Point:</span>
                                  <span className="font-bold text-on-surface capitalize">{ord.unloadingPoint || 'shop'}</span>
                                </div>
                              </div>

                              {ord.remarks && (
                                <div className="text-[11px] bg-surface-container px-3 py-1.5 rounded-lg border border-outline-variant/10 text-secondary">
                                  <strong className="text-on-surface">Remarks:</strong> {ord.remarks}
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="p-4 sm:p-8 space-y-8 max-w-7xl mx-auto pb-32 admin-font font-sf">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-6 pb-2 border-b border-slate-200/80 dark:border-outline-variant/10">
        <div>
          <h1 className="text-3xl font-sf font-bold tracking-tight text-slate-900 dark:text-on-surface flex items-center gap-2.5">
            Procurement & Orders <span className="w-2 h-2 rounded-full bg-primary animate-pulse inline-block" />
          </h1>
          <p className="text-slate-500 dark:text-secondary text-xs font-semibold uppercase tracking-wider mt-1">B2B Commodity Dispatch Control & Buyer Intent Management Hub</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {currentOrders.length > 0 && (
            <button
              onClick={handleClearAllOrders}
              className="bg-rose-500/10 hover:bg-rose-600 text-rose-600 dark:text-rose-400 hover:text-white border border-rose-500/20 px-4 py-2.5 rounded-xl text-[10px] font-bold uppercase tracking-widest flex items-center gap-2 transition-all shadow-sm cursor-pointer hover:scale-[1.02] active:scale-[0.98]"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Clear All Orders ({currentOrders.length})
            </button>
          )}
          <button
            onClick={() => setIsCreateModalOpen(true)}
            className="bg-primary hover:bg-primary/90 text-on-primary px-6 py-3.5 sm:px-7 sm:py-3.5 rounded-2xl text-xs sm:text-sm font-black uppercase tracking-wider flex items-center gap-2.5 shadow-xl shadow-primary/25 hover:shadow-primary/40 hover:scale-[1.03] active:scale-[0.97] transition-all cursor-pointer ring-2 ring-primary/30 ring-offset-2 ring-offset-background"
            title="Create and book a new manual order instantly"
          >
            <PlusCircle className="w-5 h-5 text-on-primary animate-pulse" />
            <span>Create Manual Order</span>
          </button>
          <div className="bg-red-500/10 dark:bg-primary/10 px-4 py-2.5 rounded-xl border border-red-500/20 dark:border-primary/20 flex items-center gap-2.5 shadow-sm">
            <div className="w-2 h-2 bg-primary rounded-full animate-pulse" />
            <span className="text-[10px] font-black text-red-700 dark:text-primary uppercase tracking-widest font-mono">Live Node Sync</span>
          </div>
        </div>
      </div>

      {/* Hero Stats */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6 items-start">
        {stats.map((stat, i) => {
          const iconBgClass = i === 0 ? "bg-red-500/15 text-red-700 dark:text-red-400 border-red-500/30" :
            i === 1 ? "bg-slate-700/10 text-slate-800 dark:text-slate-200 border-slate-700/20 dark:border-white/10" :
              i === 2 ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-500 border-emerald-500/30" :
                "bg-blue-500/15 text-blue-700 dark:text-blue-500 border-blue-500/30";
          const glowColor = i === 0 ? "hover:shadow-red-500/10 hover:border-red-500/40" :
            i === 1 ? "hover:shadow-slate-500/10 hover:border-slate-500/40" :
              i === 2 ? "hover:shadow-emerald-500/10 hover:border-emerald-500/40" :
                "hover:shadow-blue-500/10 hover:border-blue-500/40 cursor-pointer";

          const isPaymentCard = i === 3;
          const isTodayHistoryCard = i === 2;

          if (isTodayHistoryCard) {
            return (
              <motion.div
                key={i}
                initial={{ opacity: 0, y: 20, scale: 0.985 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                whileHover={{ y: -4, transition: { duration: 0.2, ease: "easeOut" } }}
                transition={{ duration: 0.45, delay: i * 0.07, ease: [0.16, 1, 0.3, 1] }}
                className={cn(
                  "floating-card liquid-glass p-6 rounded-3xl premium-border space-y-3 group interactive-card relative overflow-hidden transition-all duration-300",
                  glowColor,
                  isTodayStatsCardExpanded && "ring-2 ring-emerald-500/30 border-emerald-500/60 shadow-lg bg-emerald-500/[0.03]"
                )}
              >
                {/* Ambient radial accent glow */}
                <div className="absolute -right-6 -bottom-6 w-24 h-24 rounded-full blur-2xl pointer-events-none opacity-20 transition-opacity group-hover:opacity-40 bg-emerald-500" />

                <div className="flex justify-between items-start relative z-10">
                  <div className={cn("p-2.5 rounded-2xl w-fit border transition-all duration-300 group-hover:scale-110", iconBgClass)}>
                    <stat.icon className="w-5 h-5" />
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border border-emerald-500/30 font-mono">
                      Today
                    </span>
                    <span className="text-[9px] font-bold text-slate-400 dark:text-secondary/30 uppercase tracking-widest font-mono">0{i + 1}</span>
                  </div>
                </div>

                <div className="space-y-1 relative z-10">
                  <p className="text-[10px] font-bold text-slate-500 dark:text-secondary/70 uppercase tracking-wider leading-none">
                    {stat.label}
                  </p>

                  {/* Today's Date next to Today's Placed Orders Total QTLS */}
                  <div className="flex items-baseline justify-between gap-2 pt-1">
                    <span className="text-xs font-bold text-slate-600 dark:text-secondary font-mono">
                      {new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short' })}:
                    </span>
                    <h3 className="text-2xl font-black font-mono tracking-tight text-emerald-600 dark:text-emerald-400">
                      {todayPlacedQtls.toFixed(2)} <span className="text-xs font-normal text-slate-500 dark:text-secondary">QTLS</span>
                    </h3>
                  </div>

                  <p className="text-[11px] font-medium text-slate-500 dark:text-secondary/50 pt-0.5">
                    {todayPlacedOrders.length} placed order{todayPlacedOrders.length !== 1 ? 's' : ''} today
                  </p>
                </div>

                {/* Interactive Expand Button right on stats card */}
                <button
                  type="button"
                  onClick={() => setIsTodayStatsCardExpanded(prev => !prev)}
                  className={cn(
                    "w-full mt-2 py-2 px-3 rounded-xl border text-xs font-bold flex items-center justify-between transition-all cursor-pointer shadow-2xs group/btn relative z-10",
                    isTodayStatsCardExpanded
                      ? "bg-emerald-600 text-white border-emerald-600 shadow-md"
                      : "bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-400 border border-emerald-500/30"
                  )}
                >
                  <span className="flex items-center gap-1.5">
                    <Calendar className="w-3.5 h-3.5" />
                    <span>{isTodayStatsCardExpanded ? "Collapse Orders" : "Expand Individual Orders"}</span>
                  </span>
                  {isTodayStatsCardExpanded ? (
                    <ChevronUp className="w-4 h-4 transition-transform" />
                  ) : (
                    <ChevronDown className="w-4 h-4 group-hover/btn:translate-y-0.5 transition-transform" />
                  )}
                </button>
              </motion.div>
            );
          }

          // Other standard stats cards (0, 1, 3)
          return (
            <motion.div
              key={i}
              initial={{ opacity: 0, y: 20, scale: 0.985 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              whileHover={{ y: -4, transition: { duration: 0.2, ease: "easeOut" } }}
              transition={{
                duration: 0.45,
                delay: i * 0.07,
                ease: [0.16, 1, 0.3, 1]
              }}
              onClick={() => {
                if (isPaymentCard) {
                  navigate('/payments');
                }
              }}
              className={cn(
                "floating-card liquid-glass p-6 rounded-3xl premium-border space-y-4 group interactive-card relative overflow-hidden transition-all duration-300",
                glowColor,
                isPaymentCard && "cursor-pointer hover:shadow-lg active:scale-95"
              )}
              title={isPaymentCard ? "Click to navigate to Payment Tracking" : undefined}
            >
              {/* Ambient radial accent glow */}
              <div className={cn(
                "absolute -right-6 -bottom-6 w-24 h-24 rounded-full blur-2xl pointer-events-none opacity-20 transition-opacity group-hover:opacity-40",
                i === 0 ? "bg-red-500" :
                  i === 1 ? "bg-slate-600" :
                    "bg-blue-500"
              )} />
              <div className="flex justify-between items-start relative z-10">
                <div className={cn("p-2.5 rounded-2xl w-fit border transition-all duration-300 group-hover:scale-110", iconBgClass)}>
                  <stat.icon className="w-5 h-5" />
                </div>
                <div className="flex items-center gap-1">
                  {isPaymentCard && (
                    <ArrowUpRight className="w-4 h-4 text-blue-600 dark:text-blue-500 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-transform" />
                  )}
                  <span className="text-[9px] font-bold text-slate-400 dark:text-secondary/30 uppercase tracking-widest font-mono">0{i + 1}</span>
                </div>
              </div>
              <div className="space-y-1">
                <p className="text-[10px] font-bold text-slate-500 dark:text-secondary/70 uppercase tracking-wider leading-none">{stat.label}</p>
                <h3 className="text-2xl font-black font-mono tracking-tight text-slate-900 dark:text-on-surface mt-1 group-hover:text-primary transition-colors">{stat.value}</h3>
                <p className="text-[11px] font-medium text-slate-500 dark:text-secondary/50 flex items-center justify-between">
                  <span>{stat.sub}</span>
                  {isPaymentCard && <span className="text-blue-600 dark:text-blue-500 font-bold group-hover:underline text-[9.5px]">Track Payments →</span>}
                </p>
              </div>
            </motion.div>
          );
        })}
      </div>

      {/* Expanded Everyday History Drawer Attached to Today's Approved & Placed Stats Card */}
      <AnimatePresence>
        {isTodayStatsCardExpanded && (
          <motion.div
            initial={{ opacity: 0, height: 0, y: -8 }}
            animate={{ opacity: 1, height: 'auto', y: 0 }}
            exit={{ opacity: 0, height: 0, y: -8 }}
            transition={{ duration: 0.32, ease: [0.16, 1, 0.3, 1] }}
            className="overflow-hidden"
          >
            <div className="floating-card liquid-glass p-6 sm:p-7 rounded-3xl premium-border space-y-5 border-emerald-500/40 shadow-xl bg-gradient-to-br from-surface to-emerald-500/[0.03]">
              {/* Header */}
              <div className="flex flex-wrap items-center justify-between gap-4 border-b border-outline-variant/20 pb-4">
                <div className="flex items-center gap-3">
                  <div className="p-2.5 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-600 dark:text-emerald-400">
                    <History className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="text-base sm:text-lg font-black tracking-tight text-slate-900 dark:text-on-surface">
                        Today Approved & Placed — Everyday Orders Ledger
                      </h3>
                      <span className="px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border border-emerald-500/30 font-mono">
                        {dailyPlacedHistory.length} Days Recorded
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-secondary font-medium mt-0.5">
                      Today's date & placed QTLS on top • Expand any date to view all individual customer orders
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setIsTodayStatsCardExpanded(false)}
                    className="px-3.5 py-1.5 bg-surface-container hover:bg-surface-container-high text-on-surface border border-outline-variant/30 rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 shadow-xs"
                  >
                    <ChevronUp className="w-4 h-4" />
                    <span>Collapse</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsTodayHistoryModalOpen(true)}
                    className="px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 shadow-xs"
                    title="Open full screen history modal"
                  >
                    <ArrowUpRight className="w-3.5 h-3.5" />
                    <span>Full Screen</span>
                  </button>
                </div>
              </div>

              {/* Today's Placed Summary Banner */}
              <div className="p-3.5 sm:p-4 rounded-2xl bg-emerald-500/10 border border-emerald-500/25 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <Calendar className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
                  <div>
                    <span className="text-[10px] font-black uppercase tracking-widest text-emerald-700 dark:text-emerald-400 block">
                      Today's Date: {new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}
                    </span>
                    <h4 className="text-base sm:text-lg font-black font-mono text-slate-900 dark:text-on-surface">
                      Today's Placed Orders: <span className="text-emerald-600 dark:text-emerald-400">{todayPlacedQtls.toFixed(2)} QTLS</span>
                    </h4>
                  </div>
                </div>
                <div className="text-right">
                  <span className="text-xs font-bold text-slate-600 dark:text-secondary font-mono">
                    {todayPlacedOrders.length} Purchase Order(s) dispatched today
                  </span>
                </div>
              </div>

              {/* Everyday History Accordion with Individual Orders */}
              <div className="pt-1">
                {renderEverydayHistoryList(false)}
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Expanded Everyday History Drawer Attached to Today's Approved & Placed Stats Card */}
      <AnimatePresence>
        {isTodayStatsCardExpanded && (
          <motion.div
            initial={{ opacity: 0, height: 0, y: -8 }}
            animate={{ opacity: 1, height: 'auto', y: 0 }}
            exit={{ opacity: 0, height: 0, y: -8 }}
            transition={{ duration: 0.32, ease: [0.16, 1, 0.3, 1] }}
            className="overflow-hidden"
          >
            <div className="floating-card liquid-glass p-6 sm:p-7 rounded-3xl premium-border space-y-5 border-emerald-500/40 shadow-xl bg-gradient-to-br from-surface to-emerald-500/[0.03]">
              {/* Header */}
              <div className="flex flex-wrap items-center justify-between gap-4 border-b border-outline-variant/20 pb-4">
                <div className="flex items-center gap-3">
                  <div className="p-2.5 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-600 dark:text-emerald-400">
                    <History className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="text-base sm:text-lg font-black tracking-tight text-slate-900 dark:text-on-surface">
                        Today Approved & Placed — Everyday Orders Ledger
                      </h3>
                      <span className="px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border border-emerald-500/30 font-mono">
                        {dailyPlacedHistory.length} Days Recorded
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-secondary font-medium mt-0.5">
                      Today's date & placed QTLS on top • Expand any date to view all individual customer orders
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setIsTodayStatsCardExpanded(false)}
                    className="px-3.5 py-1.5 bg-surface-container hover:bg-surface-container-high text-on-surface border border-outline-variant/30 rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 shadow-xs"
                  >
                    <ChevronUp className="w-4 h-4" />
                    <span>Collapse</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsTodayHistoryModalOpen(true)}
                    className="px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 shadow-xs"
                    title="Open full screen history modal"
                  >
                    <ArrowUpRight className="w-3.5 h-3.5" />
                    <span>Full Screen</span>
                  </button>
                </div>
              </div>

              {/* Today's Placed Summary Banner */}
              <div className="p-3.5 sm:p-4 rounded-2xl bg-emerald-500/10 border border-emerald-500/25 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <Calendar className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
                  <div>
                    <span className="text-[10px] font-black uppercase tracking-widest text-emerald-700 dark:text-emerald-400 block">
                      Today's Date: {new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}
                    </span>
                    <h4 className="text-base sm:text-lg font-black font-mono text-slate-900 dark:text-on-surface">
                      Today's Placed Orders: <span className="text-emerald-600 dark:text-emerald-400">{todayPlacedQtls.toFixed(2)} QTLS</span>
                    </h4>
                  </div>
                </div>
                <div className="text-right">
                  <span className="text-xs font-bold text-slate-600 dark:text-secondary font-mono">
                    {todayPlacedOrders.length} Purchase Order(s) dispatched today
                  </span>
                </div>
              </div>

              {/* Everyday History Accordion with Individual Orders */}
              <div className="pt-1">
                {renderEverydayHistoryList(false)}
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="space-y-8">
        {/* Main Table Content - Now full width */}
        <motion.div
          initial={{ opacity: 0, y: 22, scale: 0.99 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ duration: 0.52, delay: 0.18, ease: [0.16, 1, 0.3, 1] }}
          className="liquid-glass rounded-3xl overflow-hidden premium-border shadow-md"
        >
          <div className="p-6 border-b border-slate-200/80 dark:border-outline-variant/20 space-y-4 bg-slate-50/80 dark:bg-surface-container-low/30 backdrop-blur-md">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h3 className="text-xs font-black uppercase tracking-widest text-slate-900 dark:text-on-surface flex items-center gap-2">
                  <Activity className="w-4 h-4 text-primary animate-pulse" />
                  Active Procurement Requests
                </h3>
                <p className="text-[10px] text-slate-500 dark:text-secondary font-semibold uppercase tracking-wider mt-1">Approve, Reject, or Group Active Indents</p>
              </div>
              <div className="flex items-center gap-3 self-end sm:self-auto flex-wrap sm:flex-nowrap">
                <button
                  type="button"
                  onClick={() => setIsCreateModalOpen(true)}
                  className="bg-primary hover:bg-primary/90 text-on-primary px-4 py-2.5 sm:px-5 sm:py-2.5 rounded-xl text-xs font-black uppercase tracking-wider flex items-center gap-2 shadow-md shadow-primary/25 hover:scale-105 active:scale-95 transition-all cursor-pointer shrink-0 ring-1 ring-primary/30"
                  title="Quickly create a manual order right here"
                >
                  <Plus className="w-4 h-4" />
                  <span>+ Manual Order</span>
                </button>
                <div className="relative">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-400 dark:text-secondary/65" />
                  <input
                    type="text"
                    placeholder="Search buy requests..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="bg-white dark:bg-white/[0.05] border border-slate-200 dark:border-white/10 rounded-xl py-2 pl-9 pr-4 text-xs font-semibold outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all text-slate-900 dark:text-on-surface placeholder:text-slate-400 w-48 sm:w-64 shadow-2xs"
                  />
                </div>
              </div>
            </div>

            {/* Filter Bar */}
            <div className="flex flex-wrap gap-2.5 items-center pt-3 border-t border-slate-200/80 dark:border-outline-variant/10">
              <div className="flex items-center gap-1.5">
                <Filter className="w-3.5 h-3.5 text-slate-500 dark:text-secondary/60" />
                <span className="text-[9px] font-black uppercase tracking-widest text-slate-500 dark:text-secondary/60">Filter Board:</span>
              </div>

              <div className="relative">
                <select
                  value={filterSupplier}
                  onChange={(e) => {
                    setFilterSupplier(e.target.value);
                    setFilterProduct('');
                  }}
                  className="bg-white dark:bg-on-surface/[0.04] hover:bg-slate-50 dark:hover:bg-on-surface/[0.07] border border-slate-200 dark:border-outline-variant/20 rounded-xl py-2 pl-3.5 pr-8 text-[10px] font-bold uppercase tracking-wider outline-none focus:ring-2 focus:ring-primary/15 transition-all appearance-none text-slate-800 dark:text-on-surface cursor-pointer shadow-2xs"
                >
                  <option value="">All Mills / Suppliers</option>
                  {availableSuppliers.map(s => <option key={s.id} value={s.name}>{s.name}</option>)}
                </select>
                <ChevronDown className="absolute right-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-400 dark:text-secondary pointer-events-none" />
              </div>

              <div className="relative">
                <select
                  value={filterProduct}
                  onChange={(e) => setFilterProduct(e.target.value)}
                  className="bg-white dark:bg-on-surface/[0.04] hover:bg-slate-50 dark:hover:bg-on-surface/[0.07] border border-slate-200 dark:border-outline-variant/20 rounded-xl py-2 pl-3.5 pr-8 text-[10px] font-bold uppercase tracking-wider outline-none focus:ring-2 focus:ring-primary/15 transition-all appearance-none text-slate-800 dark:text-on-surface cursor-pointer shadow-2xs"
                >
                  <option value="">All Rice Products</option>
                  {(filterSupplier
                    ? getBrandsForSupplier(filterSupplier)
                    : Array.from(new Set(inventoryProducts.map(p => (p.name || p.brand)?.trim()).filter(Boolean))).sort()
                  ).map(brandName => (
                    <option key={brandName} value={brandName}>{brandName}</option>
                  ))}
                </select>
                <ChevronDown className="absolute right-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-400 dark:text-secondary pointer-events-none" />
              </div>

              {/* Order Type Filter: All / Manual / Store */}
              <div className="relative">
                <select
                  value={filterOrderType}
                  onChange={(e) => setFilterOrderType(e.target.value as 'all' | 'manual' | 'store')}
                  className="bg-white dark:bg-on-surface/[0.04] hover:bg-slate-50 dark:hover:bg-on-surface/[0.07] border border-slate-200 dark:border-outline-variant/20 rounded-xl py-2 pl-3.5 pr-8 text-[10px] font-bold uppercase tracking-wider outline-none focus:ring-2 focus:ring-primary/15 transition-all appearance-none text-slate-800 dark:text-on-surface cursor-pointer shadow-2xs"
                >
                  <option value="all">All Order Types</option>
                  <option value="manual">Manual Orders</option>
                  <option value="store">Store Orders</option>
                </select>
                <ChevronDown className="absolute right-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-400 dark:text-secondary pointer-events-none" />
              </div>

              {(filterSupplier || filterProduct || searchQuery || filterOrderType !== 'all') && (
                <button
                  onClick={() => { setFilterSupplier(''); setFilterProduct(''); setSearchQuery(''); setFilterOrderType('all'); }}
                  className="text-[9px] font-black uppercase tracking-widest text-primary hover:text-primary/85 bg-primary/10 border border-primary/15 px-3 py-2 rounded-xl transition-all cursor-pointer"
                >
                  Reset Filters
                </button>
              )}
            </div>
          </div>
          {selectionWarning && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              className="my-4 mx-6 p-4 bg-orange-500/10 border border-orange-500/20 text-orange-600 dark:text-orange-400 rounded-2xl text-[11px] font-extrabold uppercase tracking-wider flex items-center justify-between gap-4 shadow-sm"
            >
              <div className="flex items-center gap-3">
                <AlertCircle className="w-4 h-4 shrink-0 text-orange-500 animate-pulse" />
                <span>{selectionWarning}</span>
              </div>
              <button onClick={() => setSelectionWarning(null)} className="text-[10px] font-black hover:opacity-80 scale-105 transition-transform bg-orange-500/15 text-orange-600 dark:text-orange-400 px-2 py-1.5 rounded-lg border border-orange-500/20">CONFIRM</button>
            </motion.div>
          )}

          {currentOrders.length > 0 && filteredOrders.length === 0 && (
            <motion.div
              initial={{ opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              className="my-3 mx-6 p-4 bg-red-500/10 border border-red-500/25 text-red-800 dark:text-red-300 rounded-2xl text-xs font-semibold flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-xs"
            >
              <div className="flex items-center gap-2.5">
                <Filter className="w-4 h-4 text-amber-600 shrink-0" />
                <span>
                  <strong>{currentOrders.length} order{currentOrders.length !== 1 ? 's' : ''}</strong> currently active, but hidden by your filter ({[filterSupplier, filterProduct, searchQuery].filter(Boolean).join(', ')}).
                </span>
              </div>
              <button
                type="button"
                onClick={() => { setFilterSupplier(''); setFilterProduct(''); setSearchQuery(''); }}
                className="px-3.5 py-1.5 bg-primary hover:bg-primary/90 text-white font-bold text-[10px] uppercase tracking-wider rounded-xl transition-colors cursor-pointer shrink-0 self-start sm:self-auto"
              >
                Show All Orders ({currentOrders.length})
              </button>
            </motion.div>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-left border-separate border-spacing-0">
              <thead>
                <tr className="text-[9px] font-black text-secondary/60 uppercase tracking-widest bg-surface-container-low/20">
                  <th className="px-6 py-4 w-12 text-center border-b border-outline-variant/15">
                    <input
                      type="checkbox"
                      className="w-4 h-4 rounded border-neutral-300 dark:border-neutral-700 text-primary focus:ring-primary/20 accent-primary cursor-pointer transition-all"
                      checked={selectedOrders.length === filteredOrders.length && filteredOrders.length > 0}
                      onChange={handleSelectAll}
                    />
                  </th>
                  <th className="px-6 py-4 border-b border-outline-variant/15">Buyer Entity Detail</th>
                  <th className="px-6 py-4 border-b border-outline-variant/15">Product Variety</th>
                  <th className="px-6 py-4 text-right border-b border-outline-variant/15 font-mono">Volume (QTLS)</th>
                  <th className="px-6 py-4 text-right border-b border-outline-variant/15 font-mono">Agreed Rate</th>
                  <th className="px-6 py-4 border-b border-outline-variant/15">Priority Tier</th>
                  <th className="px-6 py-4 border-b border-outline-variant/15 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-outline-variant/10">
                {filteredOrders.map((order, idx) => {
                  const firstSelectedOrder = currentOrders.find(o => selectedOrders.includes(o.id));
                  const selectedSupplier = firstSelectedOrder ? sanitizeSupplierName(firstSelectedOrder.supplier, '') : null;
                  const isAccepted = order.status === 'Awaiting Grouping' || order.status === 'Approved' || order.status === 'Accepted';
                  const isSelectionDisabled = selectedSupplier && sanitizeSupplierName(order.supplier, '') !== selectedSupplier;
                  const canBeTicked = isAccepted && !isSelectionDisabled;
                  const isExpanded = expandedOrderId === order.id;

                  return (
                    <React.Fragment key={order.id}>
                      <motion.tr
                        initial={{ opacity: 0, y: 8 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ delay: idx * 0.04 }}
                        className={cn(
                          "interactive-tr group cursor-pointer",
                          selectedOrders.includes(order.id) && "bg-primary/[0.04] dark:bg-primary/[0.08]",
                          isExpanded && "bg-primary/[0.03] dark:bg-primary/[0.06] border-b border-primary/20",
                          isSelectionDisabled && "opacity-45 select-none hover:bg-transparent pointer-events-none"
                        )}
                        onClick={() => {
                          if (isSelectionDisabled) return;
                          handleOpenMerchantModal(order.buyer);
                        }}
                      >
                        <td className="px-6 py-4.5 w-12 text-center" onClick={(e) => {
                          if (!canBeTicked) {
                            e.preventDefault();
                            e.stopPropagation();
                            return;
                          }
                          e.stopPropagation();
                        }}>
                          <input
                            type="checkbox"
                            disabled={!canBeTicked}
                            className={cn(
                              "w-4 h-4 rounded border-neutral-300 dark:border-neutral-700 text-primary focus:ring-primary/20 accent-primary cursor-pointer transition-all",
                              !canBeTicked && "cursor-not-allowed opacity-30 pointer-events-none"
                            )}
                            checked={selectedOrders.includes(order.id)}
                            onChange={() => {
                              if (canBeTicked) toggleOrder(order.id);
                            }}
                          />
                        </td>
                        <td className="px-6 py-4.5">
                          <div className="flex items-center gap-3">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setExpandedOrderId(prev => prev === order.id ? null : order.id);
                              }}
                              className="p-1 rounded-lg text-slate-400 hover:text-primary hover:bg-primary/10 transition-colors cursor-pointer"
                              title={expandedOrderId === order.id ? "Collapse specifications" : "Expand specifications"}
                            >
                              <ChevronDown className={cn("w-4 h-4 transition-transform duration-200", expandedOrderId === order.id && "rotate-180 text-primary")} />
                            </button>
                            <div className={cn(
                              "w-10 h-10 rounded-2xl flex items-center justify-center font-black text-[11px] transition-all duration-300 shadow-sm border",
                              selectedOrders.includes(order.id)
                                ? "bg-primary text-on-primary border-primary shadow-primary/10 scale-105"
                                : "bg-surface-container border-outline-variant/30 text-neutral-600 dark:text-neutral-400 group-hover:border-primary/40 group-hover:bg-primary/5 group-hover:text-primary"
                            )}>
                              {order.initials}
                            </div>
                            <div>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleOpenMerchantModal(order.buyer);
                                }}
                                className="text-left text-xs font-bold text-on-surface hover:text-primary transition-colors hover:underline decoration-dotted block uppercase tracking-wide leading-snug"
                              >
                                {order.buyer}
                              </button>
                              <p className="text-[9px] text-secondary/60 font-black uppercase tracking-widest font-mono mt-0.5 flex items-center gap-1.5 flex-wrap">
                                <span className={order.supplierSubOrderNo ? "text-primary font-black" : ""}>
                                  {order.supplierSubOrderNo || getOrderBillNo(order.id)}
                                </span>
                                {order.supplierSubOrderNo && order.buyerRequestNo && order.buyerRequestNo !== order.supplierSubOrderNo && (
                                  <span className="opacity-50 text-[8px]">({order.buyerRequestNo})</span>
                                )}
                                <span className="opacity-40">•</span>
                                <span>{order.date}</span>
                                <span className={cn(
                                  "px-1.5 py-0.2 rounded text-[8px] font-black uppercase tracking-wider inline-flex items-center",
                                  order.orderType === 'manual'
                                    ? "bg-purple-500/15 text-purple-700 dark:text-purple-300 border border-purple-500/25"
                                    : "bg-blue-500/15 text-blue-700 dark:text-blue-300 border border-blue-500/25"
                                )}>
                                  {order.orderType === 'manual' ? 'Manual' : 'Store'}
                                </span>
                              </p>
                            </div>
                          </div>
                        </td>
                        <td className="px-6 py-4.5">
                          {(order as any).product ? (
                            <span className="text-[9px] font-black text-primary uppercase tracking-widest px-2.5 py-1 bg-primary/5 rounded-xl border border-primary/10">
                              {(order as any).product}
                            </span>
                          ) : (
                            <span className="text-[9px] font-bold text-secondary italic opacity-40">Unspecified</span>
                          )}
                        </td>
                        <td className="px-6 py-4.5 text-right font-mono">
                          <div className="flex flex-col items-end">
                            <span className="font-black text-sm text-on-surface">{(Number(order.qty) || 0).toFixed(2)}</span>
                            <span className="text-[8px] font-black uppercase text-secondary/60 tracking-wider">QTLS</span>
                          </div>
                        </td>
                        <td className="px-6 py-4.5 text-right font-mono font-bold text-xs text-on-surface/90">
                          ₹ {formatINR(order.rate)}
                        </td>
                        <td className="px-6 py-4.5">
                          <span className={cn(
                            "px-2.5 py-1 rounded-full text-[8px] font-black uppercase tracking-widest border shadow-sm inline-flex items-center gap-1.5",
                            order.color === 'red' ? "bg-rose-50 text-rose-600 border-rose-100 dark:bg-rose-950/20 dark:border-rose-900/30" :
                              order.color === 'orange' ? "bg-orange-50 text-orange-600 border-orange-100 dark:bg-orange-950/20 dark:border-orange-900/30" :
                                "bg-surface-container text-secondary border-outline-variant/30"
                          )}>
                            <div className={cn("w-1 h-1 rounded-full",
                              order.color === 'red' ? "bg-rose-500 animate-pulse" :
                                order.color === 'orange' ? "bg-orange-500" :
                                  "bg-secondary"
                            )} />
                            {order.urgency}
                          </span>
                        </td>
                        <td className="px-6 py-4.5 text-right" onClick={(e) => e.stopPropagation()}>
                          <div className="flex justify-end items-center gap-2">
                            {isPendingApproval(order.status) ? (
                              <>
                                <button
                                  onClick={() => handleAction(order.id, 'accept')}
                                  disabled={actionLoadingId === order.id}
                                  className="btn-tactile px-3 py-1.5 bg-emerald-500/10 hover:bg-emerald-600 text-emerald-600 dark:text-emerald-400 hover:text-white border border-emerald-500/20 rounded-xl text-[9px] font-black uppercase tracking-wider transition-all shadow-sm cursor-pointer disabled:opacity-50 flex items-center gap-1"
                                >
                                  {actionLoadingId === order.id && <Loader2 className="w-3 h-3 animate-spin" />}
                                  Approve
                                </button>
                                <button
                                  onClick={() => handleAction(order.id, 'reject')}
                                  disabled={actionLoadingId === order.id}
                                  className="btn-tactile px-3 py-1.5 bg-rose-500/10 hover:bg-rose-600 text-rose-600 dark:text-rose-400 hover:text-white border border-rose-500/20 rounded-xl text-[9px] font-black uppercase tracking-wider transition-all shadow-sm cursor-pointer disabled:opacity-50 flex items-center gap-1"
                                >
                                  {actionLoadingId === order.id && <Loader2 className="w-3 h-3 animate-spin" />}
                                  Reject
                                </button>
                              </>
                            ) : (
                              <div className="flex items-center gap-1.5">
                                <span className={cn(
                                  "text-[9px] font-black uppercase tracking-widest px-2.5 py-1 rounded-xl border",
                                  order.status === 'Approved' || order.status === 'Accepted'
                                    ? "bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 border-emerald-300/30"
                                    : "bg-neutral-100 dark:bg-neutral-800 text-neutral-500 border-outline-variant/30"
                                )}>
                                  {order.status}
                                </span>
                              </div>
                            )}
                            <button
                              onClick={() => handleDeleteOrder(order.id)}
                              disabled={actionLoadingId === order.id}
                              title="Remove Order"
                              className="btn-tactile p-1.5 bg-rose-500/10 hover:bg-rose-600 text-rose-600 dark:text-rose-400 hover:text-white border border-rose-500/20 rounded-xl transition-all shadow-sm cursor-pointer disabled:opacity-50"
                            >
                              {actionLoadingId === order.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                            </button>
                          </div>
                        </td>
                      </motion.tr>

                      {/* Expandable Dropdown Drawer Row */}
                      {isExpanded && (
                        <tr className="table-dropdown-drawer">
                          <td colSpan={7} className="p-0">
                            <motion.div
                              initial={{ opacity: 0, height: 0 }}
                              animate={{ opacity: 1, height: 'auto' }}
                              exit={{ opacity: 0, height: 0 }}
                              transition={{ duration: 0.25, ease: "easeInOut" }}
                              className="overflow-hidden border-y border-red-500/20 dark:border-primary/20 bg-slate-900/80 dark:bg-black/80 p-6 backdrop-blur-md"
                            >
                              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-4">
                                <div className="p-4 rounded-2xl bg-white/5 dark:bg-white/[0.03] border border-white/10 space-y-1.5">
                                  <div className="flex items-center gap-2 text-xs font-bold text-red-600 dark:text-red-400">
                                    <User className="w-4 h-4" />
                                    <span>Buyer Entity</span>
                                  </div>
                                  <p className="text-sm font-bold text-on-surface uppercase">{order.buyer}</p>
                                  <p className="text-[10px] text-secondary/70 font-mono">PO: {getOrderBillNo(order.id)}</p>
                                  <p className="text-[10px] text-secondary/70 font-mono">Date: {order.date}</p>
                                  <p className="text-[10px] text-secondary/70 font-mono">
                                    Type: <span className="font-black uppercase text-primary">{order.orderType === 'manual' ? 'Manual Indent' : 'Store Order'}</span>
                                  </p>
                                </div>

                                <div className="p-4 rounded-2xl bg-white/5 dark:bg-white/[0.03] border border-white/10 space-y-1.5">
                                  <div className="flex items-center gap-2 text-xs font-bold text-primary">
                                    <Package className="w-4 h-4" />
                                    <span>Product & Supplier</span>
                                  </div>
                                  <p className="text-sm font-bold text-on-surface">{(order as any).product || 'Standard Rice'}</p>
                                  <p className="text-[10px] text-secondary/70">Mill: {order.supplier || 'DIRECT MILL'}</p>
                                  <span className="inline-block px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider bg-primary/10 text-primary border border-primary/20">
                                    Tier: {order.urgency}
                                  </span>
                                </div>

                                <div className="p-4 rounded-2xl bg-white/5 dark:bg-white/[0.03] border border-white/10 space-y-1.5">
                                  <div className="flex items-center gap-2 text-xs font-bold text-emerald-500">
                                    <TrendingUp className="w-4 h-4" />
                                    <span>Volume & Valuation</span>
                                  </div>
                                  <p className="text-sm font-black font-mono text-on-surface">
                                    {(Number(order.qty) || 0).toFixed(2)} QTLS @ ₹{formatINR(order.rate)}
                                  </p>
                                  <p className="text-xs font-bold text-emerald-400 font-mono">
                                    Gross: ₹ {formatINR((Number(order.qty) || 0) * (Number(order.rate) || 0))}
                                  </p>
                                  <p className="text-[9px] text-secondary/60">Estimated cargo value</p>
                                </div>

                                <div className="p-4 rounded-2xl bg-white/5 dark:bg-white/[0.03] border border-white/10 space-y-1.5">
                                  <div className="flex items-center gap-2 text-xs font-bold text-blue-400">
                                    <Activity className="w-4 h-4" />
                                    <span>Status Workflow</span>
                                  </div>
                                  <p className="text-xs font-black uppercase tracking-wider text-on-surface">{order.status}</p>
                                  <p className="text-[10px] text-secondary/70">
                                    {isAccepted ? 'Ready for purchase order grouping' : 'Pending verification review'}
                                  </p>
                                </div>

                                {/* PO Logistics (Loading Days & Unloading Point) */}
                                <div className="p-4 rounded-2xl bg-white/5 dark:bg-white/[0.03] border border-white/10 space-y-2">
                                  <div className="flex items-center justify-between">
                                    <div className="flex items-center gap-2 text-xs font-bold text-red-600 dark:text-red-400">
                                      <Truck className="w-4 h-4" />
                                      <span>PO Details</span>
                                    </div>
                                    {editingLogisticsId !== order.id ? (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setEditingLogisticsId(order.id);
                                          setEditLogisticsDays(order.loadingDays !== undefined ? order.loadingDays : 0);
                                          setEditLogisticsPoint(order.unloadingPoint || 'shop');
                                          setEditLogisticsRemarks(order.remarks || '');
                                        }}
                                        className="p-1 rounded-md bg-red-500/10 hover:bg-red-500/20 text-red-600 dark:text-red-400 text-[10px] flex items-center gap-1 font-bold cursor-pointer transition-colors"
                                        title="Edit loading days and unloading point"
                                      >
                                        <Edit3 className="w-3 h-3" />
                                        <span>Edit</span>
                                      </button>
                                    ) : (
                                      <button
                                        type="button"
                                        onClick={() => handleSaveOrderLogistics(order.id)}
                                        className="px-2 py-0.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-[10px] flex items-center gap-1 font-bold cursor-pointer shadow-xs transition-colors"
                                      >
                                        <Check className="w-3 h-3" />
                                        <span>Save</span>
                                      </button>
                                    )}
                                  </div>

                                  {editingLogisticsId === order.id ? (
                                    <div className="space-y-2 pt-1">
                                      <div>
                                        <label className="text-[9px] font-bold text-secondary uppercase block">Loading Days:</label>
                                        <input
                                          type="number"
                                          min="0"
                                          max="30"
                                          value={editLogisticsDays}
                                          onChange={(e) => setEditLogisticsDays(parseInt(e.target.value) || 0)}
                                          className="w-20 px-2 py-1 text-xs font-bold bg-white dark:bg-neutral-900 border border-slate-300 dark:border-neutral-700 focus:border-red-500 rounded text-on-surface font-mono"
                                        />
                                      </div>
                                      <div>
                                        <label className="text-[9px] font-bold text-secondary uppercase block">Unload Point:</label>
                                        <input
                                          type="text"
                                          value={editLogisticsPoint}
                                          onChange={(e) => setEditLogisticsPoint(e.target.value)}
                                          className="w-full px-2 py-1 text-xs bg-white dark:bg-neutral-900 border border-slate-300 dark:border-neutral-700 focus:border-red-500 rounded text-on-surface"
                                        />
                                      </div>
                                      <div>
                                        <label className="text-[9px] font-bold text-secondary uppercase block">Remarks:</label>
                                        <input
                                          type="text"
                                          value={editLogisticsRemarks}
                                          onChange={(e) => setEditLogisticsRemarks(e.target.value)}
                                          placeholder="e.g. 50kg bags, special gate..."
                                          className="w-full px-2 py-1 text-xs bg-white dark:bg-neutral-900 border border-amber-500/40 rounded text-on-surface"
                                        />
                                      </div>
                                    </div>
                                  ) : (
                                    <div className="text-xs space-y-1">
                                      <div className="flex items-center justify-between">
                                        <span className="text-[10px] text-secondary">Loading Days:</span>
                                        <strong className="font-mono text-red-700 dark:text-red-400 font-bold">{order.loadingDays !== undefined ? order.loadingDays : 0} days</strong>
                                      </div>
                                      <div className="flex items-center justify-between">
                                        <span className="text-[10px] text-secondary">Unloading:</span>
                                        <strong className="text-on-surface font-bold capitalize">{order.unloadingPoint || 'shop'}</strong>
                                      </div>
                                      {order.remarks && (
                                        <div className="flex items-start justify-between pt-1 border-t border-white/10 text-[10px]">
                                          <span className="text-secondary shrink-0">Remarks:</span>
                                          <span className="text-on-surface font-medium truncate ml-2 text-right" title={order.remarks}>{order.remarks}</span>
                                        </div>
                                      )}
                                    </div>
                                  )}
                                </div>
                              </div>

                              <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-white/10">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="text-[10px] font-bold text-secondary uppercase tracking-wider">Quick Actions:</span>
                                  <button
                                    type="button"
                                    onClick={() => handleOpenMerchantModal(order.buyer)}
                                    className="btn-tactile px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-on-surface text-[10px] font-bold uppercase tracking-wider flex items-center gap-1.5 border border-white/10 cursor-pointer"
                                  >
                                    <User className="w-3.5 h-3.5 text-primary" />
                                    Merchant History
                                  </button>

                                  <button
                                    type="button"
                                    onClick={() => {
                                      const buyerProf = resolveBuyerProfile(order.buyer);
                                      const phone = buyerProf?.phone || localStorage.getItem('userPhone') || '9945351166';
                                      const cleanPhone = phone.replace(/[^0-9]/g, '');
                                      const finalPhone = cleanPhone.length === 10 ? `91${cleanPhone}` : cleanPhone;
                                      const brand = ((order as any).product || 'keshar kali').replace(/\(\d+.*$/, '').trim();
                                      const qty = order.qty || 40;
                                      const rate = order.rate || 10000;
                                      const msg = encodeURIComponent(
                                        `Hello ${order.buyer},\n\nOrder placed successfully.\n\nBrand: ${brand}\nQuantity: ${qty} QTL\nRate: ₹${rate}/QTL\n\nThank you,\nTejas Canvassing`
                                      );
                                      window.open(`https://wa.me/${finalPhone}?text=${msg}`, '_blank');
                                    }}
                                    className="btn-tactile px-3 py-1.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-400 text-[10px] font-bold uppercase tracking-wider flex items-center gap-1.5 border border-emerald-500/20 cursor-pointer"
                                  >
                                    <MessageSquare className="w-3.5 h-3.5" />
                                    WhatsApp Buyer
                                  </button>

                                  <button
                                    type="button"
                                    onClick={() => {
                                      navigator.clipboard.writeText(order.id);
                                      setCopiedId(order.id);
                                      setTimeout(() => setCopiedId(null), 2000);
                                    }}
                                    className="btn-tactile px-3 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 text-secondary text-[10px] font-bold uppercase tracking-wider flex items-center gap-1.5 border border-white/10 cursor-pointer"
                                  >
                                    {copiedId === order.id ? (
                                      <>
                                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                                        <span className="text-emerald-400">Copied</span>
                                      </>
                                    ) : (
                                      <>
                                        <Copy className="w-3.5 h-3.5" />
                                        <span>Copy ID</span>
                                      </>
                                    )}
                                  </button>
                                </div>

                                <div className="flex items-center gap-2">
                                  {isPendingApproval(order.status) && (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() => handleAction(order.id, 'accept')}
                                        disabled={actionLoadingId === order.id}
                                        className="btn-tactile px-4 py-1.5 bg-emerald-500 hover:bg-emerald-600 text-white rounded-xl text-[10px] font-black uppercase tracking-wider flex items-center gap-1.5 shadow-sm disabled:opacity-50 cursor-pointer"
                                      >
                                        {actionLoadingId === order.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                                        Approve Indent
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => handleAction(order.id, 'reject')}
                                        disabled={actionLoadingId === order.id}
                                        className="btn-tactile px-4 py-1.5 bg-rose-500/20 hover:bg-rose-500 text-rose-400 hover:text-white rounded-xl text-[10px] font-black uppercase tracking-wider flex items-center gap-1.5 border border-rose-500/30 disabled:opacity-50 cursor-pointer"
                                      >
                                        {actionLoadingId === order.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <X className="w-3.5 h-3.5" />}
                                        Reject Indent
                                      </button>
                                    </>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteOrder(order.id)}
                                    disabled={actionLoadingId === order.id}
                                    className="btn-tactile p-2 rounded-xl bg-rose-500/10 hover:bg-rose-600 text-rose-400 hover:text-white border border-rose-500/20 transition-colors disabled:opacity-50 cursor-pointer"
                                    title="Delete this order"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </div>
                            </motion.div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
                {filteredOrders.length === 0 && (
                  <tr>
                    <td colSpan={7} className="px-6 py-16 text-center">
                      <div className="flex flex-col items-center justify-center max-w-sm mx-auto space-y-3">
                        <div className="w-14 h-14 rounded-2xl bg-primary/10 border border-primary/20 flex items-center justify-center text-primary">
                          <Inbox className="w-7 h-7" />
                        </div>
                        <div className="space-y-1 text-center">
                          <h4 className="text-sm font-bold text-on-surface uppercase tracking-wide">
                            {searchQuery || filterSupplier || filterProduct ? "No matching procurement requests" : "No active procurement intents"}
                          </h4>
                          <p className="text-xs text-secondary/60">
                            {searchQuery || filterSupplier || filterProduct
                              ? "Try clearing your search query or adjusting the supplier/product filter criteria."
                              : "All current trade indents have either been batched into purchase orders or cleared."}
                          </p>
                        </div>
                        <div className="pt-2 flex items-center gap-2">
                          {(searchQuery || filterSupplier || filterProduct) ? (
                            <button
                              type="button"
                              onClick={() => {
                                setSearchQuery('');
                                setFilterSupplier('');
                                setFilterProduct('');
                              }}
                              className="btn-tactile px-4 py-2 bg-primary/10 hover:bg-primary/20 text-primary border border-primary/20 rounded-xl text-[10px] font-black uppercase tracking-wider flex items-center gap-2 cursor-pointer"
                            >
                              <RefreshCw className="w-3.5 h-3.5" />
                              Reset Filters
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setIsCreateModalOpen(true)}
                              className="btn-tactile px-4 py-2 bg-primary hover:bg-primary/90 text-on-primary rounded-xl text-[10px] font-black uppercase tracking-wider flex items-center gap-2 shadow-sm cursor-pointer"
                            >
                              <Plus className="w-3.5 h-3.5" />
                              Create Manual Order
                            </button>
                          )}
                        </div>
                      </div>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <div className="p-4 bg-surface-container-low/40 border-t border-outline-variant/15 flex flex-col sm:flex-row items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-semibold text-secondary">
                Active procurement requests: <strong className="text-on-surface font-mono">{filteredOrders.length}</strong>
              </span>
            </div>
            <div className="flex items-center gap-3">
              <button
                onClick={handleToggleArchived}
                disabled={isLoadingArchived}
                className="inline-flex items-center gap-2 px-4 py-2 bg-secondary/10 hover:bg-secondary/20 text-on-surface border border-outline-variant/20 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all cursor-pointer shadow-sm active:scale-95 disabled:opacity-50"
              >
                {isLoadingArchived ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-primary" />
                    Loading Archives...
                  </>
                ) : (
                  <>
                    <History className="w-3.5 h-3.5 text-primary" />
                    {isArchivedExpanded ? 'Hide Previous Orders' : `Show Previous & Archived Orders (${archivedOrders.length})`}
                    {isArchivedExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                  </>
                )}
              </button>
              {archivedFeedback && (
                <span className="text-xs font-bold text-emerald-600 dark:text-emerald-400 animate-fade-in flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4" />
                  {archivedFeedback}
                </span>
              )}
            </div>
          </div>
        </motion.div>

        {/* Expandable Previous & Archived Orders Section */}
        <AnimatePresence>
          {isArchivedExpanded && (
            <motion.div
              initial={{ opacity: 0, height: 0, y: -10 }}
              animate={{ opacity: 1, height: 'auto', y: 0 }}
              exit={{ opacity: 0, height: 0, y: -10 }}
              transition={{ duration: 0.3, ease: 'easeInOut' }}
              className="liquid-glass rounded-3xl overflow-hidden premium-border bg-gradient-to-b from-surface to-surface-dim/30 shadow-lg border-primary/20"
            >
              {/* Header */}
              <div className="p-6 border-b border-outline-variant/20 bg-surface-container-low/50 backdrop-blur-md space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-2xl bg-red-500/10 border border-red-500/20 flex items-center justify-center text-red-600 dark:text-red-400">
                      <History className="w-5 h-5" />
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <h3 className="text-sm font-black uppercase tracking-widest text-on-surface">
                          Previous & Archived Orders
                        </h3>
                        <span className="text-[10px] font-black uppercase bg-red-500/10 text-red-600 dark:text-red-400 px-2.5 py-0.5 rounded-full border border-red-500/20 font-mono">
                          {filteredArchivedOrders.length} Records
                        </span>
                      </div>
                      <p className="text-[10px] text-secondary font-semibold uppercase tracking-wider mt-0.5 opacity-70">
                        Historical accepted, completed, and archived procurement transactions
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2.5 flex-wrap">
                    <button
                      onClick={() => fetchArchivedRecords(true)}
                      disabled={isLoadingArchived}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-on-surface/5 hover:bg-on-surface/10 text-on-surface border border-outline-variant/20 rounded-xl text-[10px] font-black uppercase tracking-wider transition-all cursor-pointer"
                    >
                      <RefreshCw className={cn("w-3 h-3 text-primary", isLoadingArchived && "animate-spin")} />
                      Sync Cloud Archives
                    </button>
                    <button
                      onClick={() => setIsArchivedExpanded(false)}
                      className="p-1.5 bg-on-surface/5 hover:bg-on-surface/10 text-secondary hover:text-on-surface border border-outline-variant/20 rounded-xl transition-all cursor-pointer"
                      title="Close Previous Orders"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {/* Filter & Search Bar for Archived Orders */}
                <div className="flex flex-wrap gap-2.5 items-center pt-3 border-t border-outline-variant/10">
                  <div className="relative flex-1 min-w-[200px]">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-secondary/65" />
                    <input
                      type="text"
                      placeholder="Search previous orders by ID, buyer, product, mill..."
                      value={archivedSearchQuery}
                      onChange={(e) => setArchivedSearchQuery(e.target.value)}
                      className="w-full bg-on-surface/5 border border-outline-variant/20 rounded-xl py-2 pl-9 pr-4 text-xs font-bold outline-none focus:ring-2 focus:ring-primary/10 focus:border-primary/30 transition-all text-on-surface placeholder:text-secondary/50"
                    />
                  </div>

                  <div className="relative">
                    <select
                      value={archivedSupplierFilter}
                      onChange={(e) => setArchivedSupplierFilter(e.target.value)}
                      className="bg-on-surface/[0.04] hover:bg-on-surface/[0.07] border border-outline-variant/20 rounded-xl py-2 pl-3.5 pr-8 text-[10px] font-black uppercase tracking-wider outline-none focus:ring-2 focus:ring-primary/15 transition-all appearance-none text-on-surface cursor-pointer"
                    >
                      <option value="">All Suppliers</option>
                      {availableSuppliers.map(s => <option key={s.id} value={s.name}>{s.name}</option>)}
                    </select>
                    <ChevronDown className="absolute right-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-secondary pointer-events-none opacity-60" />
                  </div>

                  {/* Status Filter: All / Approved / Rejected */}
                  <div className="relative">
                    <select
                      value={archivedStatusFilter}
                      onChange={(e) => setArchivedStatusFilter(e.target.value as 'all' | 'approved' | 'rejected')}
                      className="bg-on-surface/[0.04] hover:bg-on-surface/[0.07] border border-outline-variant/20 rounded-xl py-2 pl-3.5 pr-8 text-[10px] font-black uppercase tracking-wider outline-none focus:ring-2 focus:ring-primary/15 transition-all appearance-none text-on-surface cursor-pointer"
                    >
                      <option value="all">All Statuses (Approved & Rejected)</option>
                      <option value="approved">Approved & Completed</option>
                      <option value="rejected">Rejected Orders</option>
                    </select>
                    <ChevronDown className="absolute right-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-secondary pointer-events-none opacity-60" />
                  </div>

                  {(archivedSearchQuery || archivedSupplierFilter || archivedStatusFilter !== 'all') && (
                    <button
                      onClick={() => { setArchivedSearchQuery(''); setArchivedSupplierFilter(''); setArchivedStatusFilter('all'); }}
                      className="text-[9px] font-black uppercase tracking-widest text-primary hover:text-primary/85 bg-primary/10 border border-primary/15 px-3 py-2 rounded-xl transition-all cursor-pointer"
                    >
                      Reset
                    </button>
                  )}
                </div>
              </div>

              {/* Table */}
              <div className="overflow-x-auto max-h-[500px] overflow-y-auto">
                <table className="w-full text-left border-separate border-spacing-0">
                  <thead className="sticky top-0 z-10">
                    <tr className="text-[9px] font-black text-secondary/70 uppercase tracking-widest bg-surface-container-low/95 backdrop-blur-md border-b border-outline-variant/20 shadow-sm">
                      <th className="px-6 py-3.5 border-b border-outline-variant/15">Order ID & Date</th>
                      <th className="px-6 py-3.5 border-b border-outline-variant/15">Buyer Entity</th>
                      <th className="px-6 py-3.5 border-b border-outline-variant/15">Product & Variety</th>
                      <th className="px-6 py-3.5 text-right border-b border-outline-variant/15 font-mono">Volume (QTLS)</th>
                      <th className="px-6 py-3.5 text-right border-b border-outline-variant/15 font-mono">Rate (₹)</th>
                      <th className="px-6 py-3.5 border-b border-outline-variant/15">Supplier / Mill</th>
                      <th className="px-6 py-3.5 border-b border-outline-variant/15">Status</th>
                      <th className="px-6 py-3.5 border-b border-outline-variant/15 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-outline-variant/10">
                    {filteredArchivedOrders.map((order, idx) => {
                      const val = (Number(order.qty) || 0) * (Number(order.rate) || 0);
                      return (
                        <tr
                          key={order.id || idx}
                          className="hover:bg-on-surface/[0.02] transition-colors"
                        >
                          <td className="px-6 py-3.5">
                            <div className="flex items-center gap-2">
                              <span className="font-mono text-xs font-bold text-on-surface">{order.id}</span>
                            </div>
                            <span className="text-[10px] text-secondary font-medium">{order.date || 'Historical'}</span>
                          </td>
                          <td className="px-6 py-3.5">
                            <div className="flex items-center gap-2.5">
                              <div className="w-7 h-7 rounded-xl bg-secondary/10 flex items-center justify-center font-bold text-[10px] text-secondary">
                                {String(order.buyer || 'VK').slice(0, 2).toUpperCase()}
                              </div>
                              <span className="text-xs font-bold text-on-surface">{order.buyer}</span>
                            </div>
                          </td>
                          <td className="px-6 py-3.5">
                            <span className="text-xs font-semibold text-on-surface">{order.product}</span>
                            {order.category && (
                              <p className="text-[9px] text-secondary font-medium">{order.category}</p>
                            )}
                          </td>
                          <td className="px-6 py-3.5 text-right font-mono text-xs font-bold text-on-surface">
                            {order.qty} QTLS
                          </td>
                          <td className="px-6 py-3.5 text-right">
                            <div className="font-mono text-xs font-bold text-on-surface">₹{order.rate}</div>
                            <div className="text-[9px] font-mono text-secondary">₹{formatINR(val)}</div>
                          </td>
                          <td className="px-6 py-3.5">
                            <span className="text-[11px] font-bold text-secondary uppercase tracking-tight line-clamp-1 max-w-[200px]" title={order.supplier}>
                              {order.supplier}
                            </span>
                          </td>
                          <td className="px-6 py-3.5">
                            {order.status === 'Rejected' ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/20">
                                <X className="w-3 h-3" />
                                Rejected
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
                                <CheckCircle2 className="w-3 h-3" />
                                {order.status || 'Approved'}
                              </span>
                            )}
                          </td>
                          <td className="px-6 py-3.5 text-right">
                            <div className="flex items-center justify-end gap-2">
                              <button
                                onClick={() => handleReorderArchivedItem(order)}
                                title="Clone / Re-Order into Active Intents"
                                className="inline-flex items-center gap-1 px-2.5 py-1 bg-primary/10 hover:bg-primary text-primary hover:text-white border border-primary/20 rounded-xl text-[10px] font-black uppercase tracking-wider transition-all cursor-pointer"
                              >
                                <Plus className="w-3 h-3" />
                                Re-Order
                              </button>
                              <button
                                onClick={() => setSelectedArchivedOrder(order)}
                                title="View Full Specifications"
                                className="p-1.5 bg-on-surface/5 hover:bg-on-surface/10 text-secondary hover:text-on-surface border border-outline-variant/20 rounded-xl transition-all cursor-pointer"
                              >
                                <Eye className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                    {filteredArchivedOrders.length === 0 && (
                      <tr>
                        <td colSpan={8} className="px-6 py-12 text-center text-secondary/60 text-xs font-semibold uppercase tracking-wider italic">
                          No archived or previous orders match your filter criteria
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>

              {/* Summary Footer */}
              <div className="p-4 bg-surface-container-low/60 border-t border-outline-variant/15 flex flex-wrap items-center justify-between gap-4 text-xs font-medium text-secondary">
                <div className="flex items-center gap-6">
                  <div>
                    <span className="text-[9px] font-black uppercase tracking-widest text-secondary/60 block">Total Volume</span>
                    <span className="font-mono font-bold text-on-surface text-sm">
                      {filteredArchivedOrders.reduce((sum, o) => sum + (Number(o.qty) || 0), 0)} QTLS
                    </span>
                  </div>
                  <div>
                    <span className="text-[9px] font-black uppercase tracking-widest text-secondary/60 block">Total Historical Value</span>
                    <span className="font-mono font-bold text-emerald-600 text-sm">
                      ₹ {formatINR(filteredArchivedOrders.reduce((sum, o) => sum + ((Number(o.qty) || 0) * (Number(o.rate) || 0)), 0))}
                    </span>
                  </div>
                </div>
                <div className="text-[10px] font-semibold text-secondary/70">
                  Showing {filteredArchivedOrders.length} of {archivedOrders.length} historical records
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Trade Volume Section below Active Requests */}
        <div className="grid grid-cols-1 gap-8">
          <motion.div
            initial={{ opacity: 0, y: 24, scale: 0.99 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={{ duration: 0.52, delay: 0.26, ease: [0.16, 1, 0.3, 1] }}
            className="liquid-glass p-8 rounded-3xl premium-border bg-gradient-to-br from-surface to-surface-dim/20 shadow-md"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
              <div>
                <h3 className="font-display font-bold text-base text-on-surface">Weekly Transaction & Volume Flow</h3>
                <p className="text-[9px] text-secondary font-black uppercase tracking-widest opacity-60">Quantity placed per day • Real-time dynamic aggregates</p>
              </div>
              <div className="flex items-center gap-3">
                {/* Range Tabs (7D / 14D / 30D) */}
                <div className="flex items-center p-0.5 bg-surface-container rounded-xl border border-outline-variant/30 text-[10px] font-black">
                  {(['7d', '14d', '30d'] as const).map((r) => (
                    <button
                      key={r}
                      type="button"
                      onClick={() => setChartRange(r)}
                      className={cn(
                        "px-2.5 py-1 rounded-lg transition-all uppercase tracking-wider cursor-pointer",
                        chartRange === r
                          ? "bg-primary text-white shadow-xs"
                          : "text-secondary hover:text-on-surface"
                      )}
                    >
                      {r.toUpperCase()}
                    </button>
                  ))}
                </div>
                <div className="w-8 h-8 rounded-xl bg-primary/10 border border-primary/15 flex items-center justify-center">
                  <TrendingUp className="w-4 h-4 text-primary" />
                </div>
              </div>
            </div>
            <div className="h-48 w-full min-w-0">
              <ResponsiveContainer width="100%" height="100%" minWidth={100} minHeight={100} initialDimension={{ width: 300, height: 180 }}>
                <AreaChart data={chartData}>
                  <defs>
                    <linearGradient id="colorVal" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="var(--color-primary)" stopOpacity={0.2} />
                      <stop offset="95%" stopColor="var(--color-primary)" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--color-outline-variant)" opacity={0.15} />
                  <XAxis dataKey="name" stroke="var(--color-on-surface)" fontSize={10} tickLine={false} opacity={0.6} />
                  <Tooltip
                    contentStyle={{
                      borderRadius: '16px',
                      backgroundColor: 'var(--color-surface)',
                      border: '1px solid var(--color-outline-variant)',
                      boxShadow: '0 20px 40px rgba(0,0,0,0.12)',
                      padding: '12px'
                    }}
                    formatter={(val: any, _name: any, item: any) => {
                      const qtl = Number(val || 0).toLocaleString('en-IN', { minimumFractionDigits: 1, maximumFractionDigits: 2 });
                      const count = item?.payload?.ordersCount || 0;
                      return [
                        `${qtl} QTL${count > 0 ? ` (${count} order${count > 1 ? 's' : ''})` : ''}`,
                        'Quantity Placed'
                      ];
                    }}
                    labelFormatter={(_label, payload) => {
                      if (payload && payload[0] && payload[0].payload?.fullDate) {
                        return `${payload[0].payload.name} • ${payload[0].payload.fullDate}`;
                      }
                      return _label;
                    }}
                  />
                  <Area
                    type="monotone"
                    dataKey="value"
                    stroke="var(--color-primary)"
                    strokeWidth={3}
                    fillOpacity={1}
                    fill="url(#colorVal)"
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mt-6 pt-6 border-t border-outline-variant/15">
              <div className="flex items-center gap-6">
                <div>
                  <p className="text-[9px] font-black uppercase tracking-widest text-secondary/60">
                    {chartRange === '7d' ? '7-Day Placed Volume' : `${chartRange.toUpperCase()} Placed Volume`}
                  </p>
                  <p className="text-xl font-display font-bold text-primary font-mono">
                    {chartTotalQty.toLocaleString('en-IN', { minimumFractionDigits: 1, maximumFractionDigits: 2 })} QTL
                  </p>
                </div>
                <div className="border-l border-outline-variant/30 pl-6">
                  <p className="text-[9px] font-black uppercase tracking-widest text-secondary/60">Daily Average</p>
                  <p className="text-xl font-display font-bold text-emerald-600 font-mono">
                    {chartAvgDailyQty.toLocaleString('en-IN', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} QTL/day
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => navigate('/placed-orders')}
                  className="px-4 py-2 bg-primary/10 hover:bg-primary/20 text-primary border border-primary/20 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all shadow-xs cursor-pointer flex items-center gap-1.5"
                >
                  <Package className="w-3.5 h-3.5" />
                  View Placed Orders
                </button>
                <button
                  onClick={() => navigate('/analytics')}
                  className="px-4 py-2 bg-on-background text-background hover:bg-on-background/90 rounded-xl text-[10px] font-black uppercase tracking-widest hover:opacity-95 transition-all shadow-md cursor-pointer"
                >
                  Full Analytics Panel
                </button>
              </div>
            </div>
          </motion.div>
        </div>
      </div>

      {/* Batch Action Bar */}
      <AnimatePresence>
        {selectedOrders.length > 0 && (
          <motion.div
            initial={{ y: 100, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: 100, opacity: 0 }}
            className="fixed bottom-8 left-1/2 -translate-x-1/2 w-full max-w-4xl px-4 z-50"
          >
            <div className="bg-on-background text-background p-6 rounded-3xl shadow-2xl flex flex-wrap items-center justify-between gap-8 border border-white/10 backdrop-blur-xl">
              <div className="flex items-center gap-6">
                <div className="flex -space-x-3">
                  {selectedOrders.slice(0, 3).map((id, i) => (
                    <div key={id} className="w-10 h-10 rounded-full bg-primary border-2 border-on-background flex items-center justify-center text-[10px] font-black z-20">
                      {currentOrders.find(o => o.id === id)?.initials || '??'}
                    </div>
                  ))}
                  {selectedOrders.length > 3 && (
                    <div className="w-10 h-10 rounded-full bg-surface-container-highest text-on-surface border-2 border-on-background flex items-center justify-center text-[10px] font-black z-10">
                      +{selectedOrders.length - 3}
                    </div>
                  )}
                </div>
                <div className="space-y-0.5">
                  <p className="text-[10px] font-black uppercase tracking-widest text-background/40">Selected Assets</p>
                  <div className="flex items-center gap-3">
                    <p className="text-base font-black italic text-background">{(Number(totalSelectedQty) || 0).toFixed(2)} <span className="text-xs non-italic opacity-60 text-background/70">QTLS</span></p>
                    <span className="text-background/20 font-bold">|</span>
                    <p className="text-base font-black text-primary">₹ {formatINR(totalSelectedAmt)}</p>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-4">
                <div className="space-y-1.5 text-left">
                  <span className="text-[9px] font-black uppercase tracking-widest text-background/40 block">Assigned Supplier</span>
                  <div className="flex items-center gap-2 bg-white/10 border border-white/20 rounded-2xl px-5 py-3 max-w-[280px]" title="Locked to selected order's supplier.">
                    <Lock className="w-3.5 h-3.5 text-white/50 shrink-0" />
                    <span className="text-xs font-black text-white/95 truncate uppercase tracking-widest">{assignedBatchSupplier || 'Auto-Assigned'}</span>
                  </div>
                </div>

                <button
                  onClick={handleDeleteSelectedOrders}
                  className="bg-rose-600 hover:bg-rose-700 text-white px-5 py-3.5 rounded-2xl font-black flex items-center gap-2 shadow-xl shadow-rose-600/20 hover:scale-[1.02] active:scale-[0.98] transition-all text-sm cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                  Remove Selected ({selectedOrders.length})
                </button>

                <button
                  onClick={handleGroupAndPlace}
                  className="bg-primary text-on-primary px-8 py-3.5 rounded-2xl font-black flex items-center gap-2 shadow-xl shadow-primary/20 hover:scale-[1.02] active:scale-[0.98] transition-all text-sm group cursor-pointer"
                >
                  <ShoppingCart className="w-4 h-4 group-hover:rotate-12 transition-transform" />
                  {selectedOrders.length === 1 ? 'Place Single Order' : `Group & Place Orders (${selectedOrders.length})`}
                </button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Create Order Modal */}
      <AnimatePresence>
        {isCreateModalOpen && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setIsCreateModalOpen(false)}
              className="absolute inset-0 bg-black/60 backdrop-blur-sm"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 20 }}
              className="relative w-full max-w-3xl bg-white dark:bg-neutral-900 p-8 rounded-3xl shadow-2xl premium-border border border-neutral-200 dark:border-neutral-800 text-on-surface"
            >
              {/* Modal Header */}
              <div className="flex justify-between items-start mb-8 pb-4 border-b border-neutral-100 dark:border-neutral-800">
                <div>
                  <h3 className="text-2xl font-black tracking-tight text-neutral-900 dark:text-white">Manual Procurement Entry</h3>
                  <p className="text-xs text-neutral-500 font-bold uppercase tracking-widest mt-1">Authorized Internal Order Booking System</p>
                </div>
                <button
                  onClick={() => setIsCreateModalOpen(false)}
                  className="p-2 hover:bg-neutral-100 dark:hover:bg-neutral-800 rounded-xl transition-all"
                >
                  <X className="w-5 h-5 text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-100" />
                </button>
              </div>

              {/* Form Content in Two Columns */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-8">

                {/* Left Column: Commercial & Priority */}
                <div className="space-y-6">
                  <div>
                    <h4 className="text-xs font-black uppercase tracking-wider text-primary mb-4 pb-1 border-b border-neutral-100 dark:border-neutral-800">01. Stakeholders & Urgency</h4>
                  </div>

                  <div className="space-y-2">
                    <label className="text-[10px] font-black uppercase tracking-widest text-neutral-500 ml-1">Buyer Entity</label>
                    <SearchableSelect
                      options={availableBuyers.map(b => b.name)}
                      value={newOrder.buyer}
                      onChange={(val) => {
                        const prof = resolveBuyerProfile(val);
                        setNewOrder(prev => ({
                          ...prev,
                          buyer: val,
                          phone: prof?.phone || prev.phone || ''
                        }));
                      }}
                      placeholder="Select Buyer or enter merchant name..."
                      allowCustom={true}
                    />


                    {/* Small WhatsApp Phone Preview after selecting buyer */}
                    {newOrder.buyer && (
                      <div className="flex items-center justify-between px-3 py-1.5 bg-emerald-500/[0.06] dark:bg-emerald-500/[0.04] border border-emerald-500/20 rounded-xl text-xs">
                        <div className="flex items-center gap-1.5">
                          <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" />
                          <span className="text-[10px] font-black uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
                            WhatsApp:
                          </span>
                          <input
                            type="tel"
                            value={newOrder.phone}
                            onChange={(e) => setNewOrder({ ...newOrder, phone: e.target.value })}
                            placeholder="10-digit mobile"
                            className="bg-transparent font-mono font-bold text-emerald-700 dark:text-emerald-400 text-xs outline-none border-b border-dashed border-emerald-400/40 hover:border-emerald-500 focus:border-emerald-600 w-28 py-0 px-0.5"
                            title="Click to edit WhatsApp phone"
                          />
                        </div>
                        <span className="text-[9px] font-bold text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded-full">
                          Meta Order Notification
                        </span>
                      </div>
                    )}
                  </div>

                  <div className="space-y-2">
                    <div className="flex justify-between items-center">
                      <label className="text-[10px] font-black uppercase tracking-widest text-neutral-500 ml-1">Assigned Supplier</label>
                      {newOrder.supplier && (
                        <span className="text-[9px] font-bold text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded-full">
                          Supplier Selected
                        </span>
                      )}
                    </div>
                    <SearchableSelect
                      options={availableSuppliers.map(s => s.name)}
                      value={newOrder.supplier}
                      onChange={handleSupplierChange}
                      placeholder="Select Mill/Supplier (or type custom)..."
                      allowCustom={true}
                    />
                  </div>
                </div>

                {/* Right Column: Specifications & Live Financial Calculation */}
                <div className="space-y-6">
                  <div>
                    <h4 className="text-xs font-black uppercase tracking-wider text-primary mb-4 pb-1 border-b border-neutral-100 dark:border-neutral-800">02. Material Specs & Financials</h4>
                  </div>

                  <div className="space-y-2">
                    <div className="flex justify-between items-center">
                      <label className="text-[10px] font-black uppercase tracking-widest text-neutral-500 ml-1">Brand Name / Product</label>
                      {newOrder.supplier ? (
                        <span className="text-[9px] font-bold text-primary bg-primary/10 px-2 py-0.5 rounded-full font-mono">
                          {availableBrands.length} Brand{availableBrands.length !== 1 ? 's' : ''} Available
                        </span>
                      ) : (
                        <span className="text-[9px] font-bold text-neutral-500 bg-neutral-100 dark:bg-neutral-800 px-2 py-0.5 rounded-full">
                          All Varieties
                        </span>
                      )}
                    </div>
                    <SearchableSelect
                      options={
                        newOrder.supplier
                          ? availableBrands
                          : Array.from(new Set(inventoryProducts.map(p => (p.name || p.brand)?.trim()).filter(Boolean))).sort()
                      }
                      value={newOrder.product}
                      onChange={(val) => {
                        if (!newOrder.supplier) {
                          const match = inventoryProducts.find(p => (p.name || p.brand)?.trim().toLowerCase() === val.trim().toLowerCase());
                          if (match?.supplier) {
                            setNewOrder(prev => ({ ...prev, product: val, supplier: match.supplier }));
                            return;
                          }
                        }
                        setNewOrder(prev => ({ ...prev, product: val }));
                      }}
                      placeholder={newOrder.supplier ? (availableBrands.length > 0 ? `Select Brand for ${newOrder.supplier}...` : `Type custom brand for ${newOrder.supplier}...`) : "Select or type rice variety..."}
                      allowCustom={true}
                    />
                    {newOrder.supplier && (
                      <p className="text-[9px] font-medium text-neutral-500 ml-1">
                        {availableBrands.length > 0 ? (
                          <>Showing brands exclusively for <strong className="text-neutral-700 dark:text-neutral-300">{newOrder.supplier}</strong></>
                        ) : (
                          <>No inventory brands registered under <strong className="text-neutral-700 dark:text-neutral-300">{newOrder.supplier}</strong> (type custom brand above)</>
                        )}
                      </p>
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <label className="text-[10px] font-black uppercase tracking-widest text-neutral-500 ml-1">Volume (QTLS)</label>
                      <input
                        type="number"
                        placeholder="500.00"
                        value={newOrder.qty}
                        onChange={(e) => setNewOrder({ ...newOrder, qty: e.target.value })}
                        className="w-full bg-neutral-50 dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 rounded-2xl px-5 py-3 text-sm font-bold outline-none focus:ring-2 focus:ring-primary/20 transition-all placeholder:text-neutral-400 text-neutral-900 dark:text-white"
                      />
                    </div>
                    <div className="space-y-2">
                      <label className="text-[10px] font-black uppercase tracking-widest text-neutral-500 ml-1">Rate (₹/QTLS)</label>
                      <input
                        type="number"
                        placeholder="4250"
                        value={newOrder.rate}
                        onChange={(e) => setNewOrder({ ...newOrder, rate: e.target.value })}
                        className="w-full bg-neutral-50 dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 rounded-2xl px-5 py-3 text-sm font-bold outline-none focus:ring-2 focus:ring-primary/20 transition-all placeholder:text-neutral-400 text-neutral-900 dark:text-white"
                      />
                    </div>
                  </div>


                </div>

                {/* Section 03: PO Logistics Details (No of days for loading & Unloading Point) */}
                <div className="col-span-1 md:col-span-2 pt-4 border-t border-neutral-200 dark:border-neutral-800">
                  <div className="flex items-center justify-between mb-4 pb-1 border-b border-neutral-100 dark:border-neutral-800">
                    <h4 className="text-xs font-black uppercase tracking-wider text-primary flex items-center gap-1.5">
                      <Truck className="w-3.5 h-3.5" />
                      03. Purchase Order Logistics (PO Details)
                    </h4>
                    <span className="text-[10px] text-neutral-500 dark:text-neutral-400 font-semibold">
                      Directly populates the PO &quot;Details&quot; column
                    </span>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6 bg-red-500/[0.03] dark:bg-red-500/[0.02] border border-red-500/20 p-5 rounded-2xl">
                    {/* No of days for loading */}
                    <div className="space-y-2">
                      <div className="flex justify-between items-center">
                        <label className="text-[10px] font-black uppercase tracking-widest text-neutral-700 dark:text-neutral-300 ml-1">
                          No of days for loading
                        </label>
                        <span className="text-[9px] font-bold text-red-700 dark:text-red-400 bg-red-500/10 px-2 py-0.5 rounded-full font-mono">
                          {newOrder.loadingDays} Day{newOrder.loadingDays !== 1 ? 's' : ''}
                        </span>
                      </div>
                      <div className="space-y-2">
                        <input
                          type="number"
                          min="0"
                          max="30"
                          placeholder="0"
                          value={newOrder.loadingDays}
                          onChange={(e) => setNewOrder({ ...newOrder, loadingDays: parseInt(e.target.value) || 0 })}
                          className="w-full bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 rounded-xl px-4 py-2.5 text-sm font-bold outline-none focus:ring-2 focus:ring-primary/20 transition-all text-neutral-900 dark:text-white font-mono"
                        />
                        <div className="flex items-center gap-1 flex-wrap">
                          {[0, 1, 2, 3, 5, 7].map((d) => (
                            <button
                              key={d}
                              type="button"
                              onClick={() => setNewOrder({ ...newOrder, loadingDays: d })}
                              className={cn(
                                "px-2.5 py-1 rounded-lg text-[10px] font-bold transition-all border cursor-pointer",
                                newOrder.loadingDays === d
                                  ? "bg-primary text-on-primary border-primary shadow-xs"
                                  : "bg-white dark:bg-neutral-900 text-neutral-600 dark:text-neutral-400 border-neutral-200 dark:border-neutral-800 hover:border-primary/40"
                              )}
                            >
                              {d}d
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>

                    {/* Unloading Point */}
                    <div className="space-y-2">
                      <div className="flex justify-between items-center">
                        <label className="text-[10px] font-black uppercase tracking-widest text-neutral-700 dark:text-neutral-300 ml-1">
                          Unloading Point
                        </label>
                        <span className="text-[9px] font-medium text-neutral-500">
                          Destination
                        </span>
                      </div>
                      <div className="space-y-2">
                        <input
                          type="text"
                          placeholder="shop, godown, warehouse..."
                          value={newOrder.unloadingPoint}
                          onChange={(e) => setNewOrder({ ...newOrder, unloadingPoint: e.target.value })}
                          className="w-full bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 rounded-xl px-4 py-2.5 text-sm font-medium outline-none focus:ring-2 focus:ring-primary/20 transition-all placeholder:text-neutral-400 text-neutral-900 dark:text-white"
                        />
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {['shop', 'godown', 'warehouse', 'APMC Yard'].map((pt) => (
                            <button
                              key={pt}
                              type="button"
                              onClick={() => setNewOrder({ ...newOrder, unloadingPoint: pt })}
                              className={cn(
                                "px-2 py-1 rounded-md text-[9px] font-bold uppercase tracking-wider transition-all border cursor-pointer",
                                (newOrder.unloadingPoint || '').toLowerCase() === pt.toLowerCase()
                                  ? "bg-primary text-on-primary border-primary shadow-xs"
                                  : "bg-white dark:bg-neutral-900 text-neutral-600 dark:text-neutral-400 border-neutral-200 dark:border-neutral-800 hover:border-primary/40"
                              )}
                            >
                              {pt}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>

                    {/* Remarks / Excess Details */}
                    <div className="col-span-1 md:col-span-2 space-y-1.5 pt-3 border-t border-red-500/15">
                      <div className="flex justify-between items-center">
                        <label className="text-[10px] font-black uppercase tracking-widest text-neutral-700 dark:text-neutral-300 ml-1">
                          Remarks
                        </label>
                        <span className="text-[9px] text-neutral-400 font-medium">
                          Optional • Notes for PO
                        </span>
                      </div>
                      <input
                        type="text"
                        placeholder="e.g. 50kg bags, extra stitches, direct mill loading, specific gate..."
                        value={newOrder.remarks || ''}
                        onChange={(e) => setNewOrder({ ...newOrder, remarks: e.target.value })}
                        className="w-full bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 rounded-xl px-4 py-2 text-xs font-medium outline-none focus:ring-2 focus:ring-primary/20 transition-all placeholder:text-neutral-400 text-neutral-900 dark:text-white"
                      />
                    </div>
                  </div>
                </div>

              </div>

              {/* Action Buttons */}
              <div className="mt-8 pt-6 border-t border-neutral-100 dark:border-neutral-800 flex flex-col sm:flex-row sm:items-center sm:justify-end gap-4">
                <button
                  type="button"
                  onClick={() => setIsCreateModalOpen(false)}
                  className="px-6 py-3.5 rounded-2xl font-black text-xs uppercase tracking-widest text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-all cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  onClick={handleCreateOrder}
                  disabled={!newOrder.buyer || !newOrder.qty || !newOrder.rate || !newOrder.product}
                  className="bg-primary hover:bg-primary/95 text-on-primary px-8 py-4 rounded-2xl font-black text-sm uppercase tracking-wider shadow-xl shadow-primary/25 hover:scale-[1.02] active:scale-[0.98] transition-all disabled:opacity-50 disabled:grayscale disabled:scale-100 flex items-center gap-2 cursor-pointer"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Confirm &amp; Book Manual Order</span>
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {selectedMerchant && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setSelectedMerchant(null)}
              className="absolute inset-0 bg-black/60 backdrop-blur-md"
            />

            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 20 }}
              className="relative w-full max-w-4xl bg-surface border border-outline-variant/30 rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[85vh] z-10 text-on-surface"
            >
              {/* Header */}
              <div className="p-6 border-b border-outline-variant/20 flex items-start justify-between bg-surface-container-low">
                <div className="flex items-center gap-4">
                  <div className="w-14 h-14 rounded-2xl bg-primary/10 border border-primary/20 flex items-center justify-center text-primary font-black text-lg">
                    {selectedMerchant.split(' ').filter(Boolean).map(n => n[0]).join('').toUpperCase().slice(0, 2)}
                  </div>
                  <div>
                    <h3 className="text-xl font-black text-on-surface flex items-center gap-2">
                      {selectedMerchant}
                      <span className="text-[10px] font-black uppercase bg-primary/10 text-primary px-2.5 py-1 rounded-full tracking-widest leading-none border border-primary/15">B2B Merchant</span>
                    </h3>
                    <p className="text-xs text-secondary mt-1 font-medium flex items-center gap-3">
                      <span>GSTIN: <span className="font-mono font-bold text-on-surface">{merchantHistory?.profile?.gstin || '29AAGCV7712M1ZP'}</span></span>
                      <span className="opacity-30">•</span>
                      <span>Phone: <span className="font-mono font-bold text-on-surface">{merchantHistory?.profile?.phone || '+91 99453 51166'}</span></span>
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => setSelectedMerchant(null)}
                  className="p-2 hover:bg-surface-container rounded-full text-secondary hover:text-on-surface transition-colors"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Body Content */}
              {merchantHistoryLoading ? (
                <div className="p-16 flex flex-col items-center justify-center gap-3 text-secondary">
                  <RefreshCw className="w-8 h-8 animate-spin text-primary" />
                  <span className="text-xs font-black uppercase tracking-widest">Loading merchant histories...</span>
                </div>
              ) : (
                <div className="flex-1 overflow-y-auto p-6 space-y-6">
                  {/* Stats Ribbon */}
                  <div className="grid grid-cols-4 gap-4">
                    <div className="bg-surface-container-low border border-outline-variant/20 p-4 rounded-2xl text-center">
                      <p className="text-[9px] font-black uppercase tracking-widest text-secondary">Total Orders</p>
                      <h4 className="text-xl font-black text-on-surface mt-1">{merchantHistory?.orders.length || 0}</h4>
                    </div>
                    <div className="bg-surface-container-low border border-outline-variant/20 p-4 rounded-2xl text-center">
                      <p className="text-[9px] font-black uppercase tracking-widest text-secondary">Total Arrived Order Qty</p>
                      <h4 className="text-xl font-black text-primary mt-1">
                        {merchantHistory?.orders.filter(o => o.status === 'Arrived').reduce((sum, o) => sum + (Number(o.qty) || 0), 0).toFixed(2)} <span className="text-[10px] uppercase text-secondary font-medium">Qty</span>
                      </h4>
                    </div>
                    <div className="bg-surface-container-low border border-outline-variant/20 p-4 rounded-2xl text-center">
                      <p className="text-[9px] font-black uppercase tracking-widest text-secondary">Settled Payments</p>
                      <h4 className="text-xl font-black text-emerald-600 mt-1">
                        ₹ {formatINR(merchantHistory?.payments.filter(p => p.status === 'Cleared').reduce((sum, p) => sum + p.amount, 0) || 0)}
                      </h4>
                    </div>
                    <div className="bg-surface-container-low border border-outline-variant/20 p-4 rounded-2xl text-center">
                      <p className="text-[9px] font-black uppercase tracking-widest text-secondary">Outstanding Payments</p>
                      <h4 className="text-xl font-black text-orange-600 mt-1">
                        ₹ {formatINR(merchantHistory?.payments.filter(p => p.status !== 'Cleared').reduce((sum, p) => sum + p.amount, 0) || 0)}
                      </h4>
                    </div>
                  </div>

                  {/* Address Box */}
                  <div className="bg-primary/[0.02] border border-primary/10 p-4 rounded-2xl text-xs">
                    <span className="font-extrabold uppercase text-primary tracking-widest block mb-1 text-[9px]">Registered Shipping Address</span>
                    <span className="text-on-surface/80 font-medium leading-relaxed">{merchantHistory?.profile?.address || 'No. 15, APMC Yard, Yeshwanthpur, Bangalore, Karnataka - 560022'}</span>
                  </div>

                  {/* Tabs */}
                  <div className="flex border-b border-outline-variant/20">
                    <button
                      type="button"
                      onClick={() => setActiveHistoryTab('orders')}
                      className={cn(
                        "flex-1 pb-3 text-xs font-black uppercase tracking-widest border-b-2 transition-all",
                        activeHistoryTab === 'orders'
                          ? "border-primary text-primary"
                          : "border-transparent text-secondary hover:text-on-surface"
                      )}
                    >
                      Order History ({merchantHistory?.orders.length || 0})
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveHistoryTab('payments')}
                      className={cn(
                        "flex-1 pb-3 text-xs font-black uppercase tracking-widest border-b-2 transition-all",
                        activeHistoryTab === 'payments'
                          ? "border-primary text-primary"
                          : "border-transparent text-secondary hover:text-on-surface"
                      )}
                    >
                      Payments to be Collected ({merchantHistory?.payments.filter(p => p.status !== 'Cleared').length || 0})
                    </button>
                  </div>

                  {/* Active Panel */}
                  <div className="min-h-[250px]">
                    {activeHistoryTab === 'orders' ? (
                      <div className="space-y-3">
                        <div className="flex items-center justify-between bg-surface-container-low/50 p-2.5 rounded-2xl border border-outline-variant/10">
                          <p className="text-[11px] text-secondary font-semibold">
                            Showing {showArrivedOrdersOnly ? 'only arrived' : 'all'} orders for this merchant
                          </p>
                          <button
                            type="button"
                            onClick={() => setShowArrivedOrdersOnly(!showArrivedOrdersOnly)}
                            className={cn(
                              "px-3 py-1.5 rounded-xl text-[10px] font-black uppercase tracking-widest border transition-all flex items-center gap-1.5",
                              showArrivedOrdersOnly
                                ? "bg-primary text-on-primary border-primary shadow-sm shadow-primary/10"
                                : "bg-surface-container border-outline-variant/30 text-secondary hover:text-on-surface"
                            )}
                          >
                            <span className={cn("w-1.5 h-1.5 rounded-full", showArrivedOrdersOnly ? "bg-on-primary animate-pulse" : "bg-secondary")} />
                            {showArrivedOrdersOnly ? "Arrived Only" : "Show Arrived Only"}
                          </button>
                        </div>

                        {(() => {
                          const ordersToShow = showArrivedOrdersOnly
                            ? (merchantHistory?.orders || []).filter(o => o.status === 'Arrived')
                            : (merchantHistory?.orders || []);

                          if (ordersToShow.length > 0) {
                            return (
                              <div className="border border-outline-variant/20 rounded-2xl overflow-hidden">
                                <table className="w-full text-left text-xs bg-surface-container-lowest">
                                  <thead>
                                    <tr className="bg-surface-container-low text-secondary font-black uppercase tracking-wider text-[10px]">
                                      <th className="p-4">Order ID</th>
                                      <th className="p-4">Date</th>
                                      <th className="p-4">Product</th>
                                      <th className="p-4 text-right">Volume</th>
                                      <th className="p-4 text-right">Rate</th>
                                      <th className="p-4 text-right">Total</th>
                                      <th className="p-4">Stage</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-outline-variant/10 font-medium text-on-surface">
                                    {ordersToShow.map((o, oIdx) => {
                                      const qty = Number(o.qty) || 0;
                                      const rate = Number(o.rate) || 0;
                                      const totalVal = qty * rate;
                                      return (
                                        <tr key={`${o.id}-${oIdx}`} className="hover:bg-primary/[0.02]">
                                          <td className="p-4 font-mono font-bold">{getOrderBillNo(o.id)}</td>
                                          <td className="p-4 text-secondary">{o.date}</td>
                                          <td className="p-4">
                                            <span className="font-bold text-primary">{o.product || 'Premium Rice'}</span>
                                          </td>
                                          <td className="p-4 text-right font-mono font-bold">{qty.toFixed(2)} QTLS</td>
                                          <td className="p-4 text-right font-mono text-secondary">₹ {formatINR(rate)}</td>
                                          <td className="p-4 text-right font-mono font-black">₹ {formatINR(totalVal)}</td>
                                          <td className="p-4">
                                            <span className={cn(
                                              "px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider",
                                              o.status === 'Pending Approval' ? "bg-amber-100/85 text-amber-800 border border-amber-300/30" :
                                                o.status === 'Awaiting Grouping' ? "bg-blue-100/85 text-blue-800 border border-blue-300/30" :
                                                  o.status === 'Accepted' || o.status === 'Arrived' ? "bg-emerald-100/85 text-emerald-800 border border-emerald-300/30" :
                                                    "bg-neutral-100/85 text-neutral-800 border border-neutral-300/30"
                                            )}>
                                              {o.status}
                                            </span>
                                          </td>
                                        </tr>
                                      );
                                    })}
                                  </tbody>
                                </table>
                              </div>
                            );
                          } else {
                            return (
                              <div className="p-12 text-center text-secondary bg-surface-container-low rounded-2xl border border-dashed border-outline-variant/40">
                                <Package className="w-10 h-10 mx-auto text-secondary/40 mb-2" />
                                <p className="text-xs font-bold uppercase tracking-widest">
                                  {showArrivedOrdersOnly ? "No arrived orders found" : "No active orders found"}
                                </p>
                              </div>
                            );
                          }
                        })()}
                      </div>
                    ) : (
                      <div className="space-y-4">
                        {/* Info Banner showing purpose */}
                        <div className="flex items-center justify-between bg-red-500/5 dark:bg-red-500/10 border border-red-500/15 p-3 rounded-2xl">
                          <div className="flex items-center gap-2">
                            <span className="w-1.5 h-1.5 rounded-full bg-red-500 animate-pulse" />
                            <p className="text-xs font-bold text-red-800 dark:text-red-300">
                              Outstanding payments pending collection for physically arrived cargo & completed trade orders
                            </p>
                          </div>
                        </div>

                        {(() => {
                          const list = merchantHistory?.payments || [];
                          const filtered = list.filter(p => p.status !== 'Cleared');

                          if (filtered.length > 0) {
                            return (
                              <div className="border border-outline-variant/20 rounded-2xl overflow-hidden">
                                <table className="w-full text-left text-xs bg-surface-container-lowest">
                                  <thead>
                                    <tr className="bg-surface-container-low text-secondary font-black uppercase tracking-wider text-[10px]">
                                      <th className="p-4">Bill No</th>
                                      <th className="p-4">Date</th>
                                      <th className="p-4">Type</th>
                                      <th className="p-4">Product/Variety</th>
                                      <th className="p-4 text-right">Volume</th>
                                      <th className="p-4 text-right">Rate</th>
                                      <th className="p-4 text-right">Total Amount</th>
                                      <th className="p-4">Status</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-outline-variant/10 font-medium text-on-surface">
                                    {filtered.map((p, pIdx) => (
                                      <tr key={`${p.id}-${pIdx}`} className="hover:bg-primary/[0.02]">
                                        <td className="p-4 font-mono font-bold">
                                          <span>{p.id}</span>
                                        </td>
                                        <td className="p-4 text-secondary">{p.date}</td>
                                        <td className="p-4">
                                          <span className={cn(
                                            "px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider",
                                            p.type === 'Trade Order' ? "bg-purple-100 text-purple-800" : "bg-blue-100 text-blue-800"
                                          )}>
                                            {p.type || 'Physical Cargo'}
                                          </span>
                                        </td>
                                        <td className="p-4 text-primary font-bold">{p.product}</td>
                                        <td className="p-4 text-right font-mono font-bold">{p.qty.toFixed(2)} QTLS</td>
                                        <td className="p-4 text-right font-mono text-secondary">₹ {formatINR(p.rate)}</td>
                                        <td className="p-4 text-right font-mono font-black text-on-surface">₹ {formatINR(p.amount)}</td>
                                        <td className="p-4 font-black">
                                          <span className={cn(
                                            "px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider inline-flex items-center gap-1",
                                            "bg-amber-50 text-amber-600 border border-amber-100"
                                          )}>
                                            <span className="w-1 h-1 rounded-full bg-amber-500" />
                                            {p.status}
                                          </span>
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            );
                          } else {
                            return (
                              <div className="p-12 text-center text-secondary bg-surface-container-low rounded-2xl border border-dashed border-outline-variant/40">
                                <CreditCard className="w-10 h-10 mx-auto text-secondary/40 mb-2" />
                                <p className="text-xs font-bold uppercase tracking-widest">
                                  No pending payments to be collected
                                </p>
                              </div>
                            );
                          }
                        })()}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Footer */}
              <div className="p-4 bg-surface-container-low border-t border-outline-variant/20 flex justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setSelectedMerchant(null)}
                  className="px-6 py-2.5 bg-neutral-200 dark:bg-neutral-800 hover:opacity-90 text-[#0e0c0a] dark:text-[#faf8f5] rounded-xl text-xs font-black uppercase tracking-widest transition-all"
                >
                  Close Profile
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Automated Dispatch Overlay */}
      <AnimatePresence>
        {autoDispatchStatus && autoDispatchStatus.isSending && (
          <div className="fixed inset-0 z-[150] flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="absolute inset-0 bg-slate-950/80 backdrop-blur-md"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.9, y: 30 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.9, y: 30 }}
              className="relative w-full max-w-lg bg-slate-900 border border-emerald-500/30 p-6 md:p-8 rounded-3xl shadow-2xl shadow-emerald-500/10 font-sans text-slate-100 overflow-hidden"
            >
              {/* Pulse radial background */}
              <div className="absolute top-0 right-0 w-64 h-64 bg-emerald-500/5 rounded-full blur-3xl -mr-16 -mt-16 pointer-events-none" />

              <div className="flex items-center gap-4 mb-6 relative z-10">
                <div className="w-12 h-12 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shrink-0">
                  <RefreshCw className="w-6 h-6 animate-spin text-emerald-400" />
                </div>
                <div className="flex-1 min-w-0">
                  <h3 className="text-lg font-black tracking-tight text-white uppercase tracking-wider">Automated Alerts Engine</h3>
                  <p className="text-[10px] text-emerald-400/80 font-mono mt-0.5 uppercase tracking-widest font-black">SYSTEM STATUS: AUTO-DISPATCH ACTIVE</p>
                </div>
              </div>

              {/* Progress Indicator */}
              <div className="space-y-2 mb-6 relative z-10">
                <div className="flex justify-between items-center text-xs">
                  <span className="font-bold text-slate-300">{autoDispatchStatus.currentAction}</span>
                  <span className="font-mono font-black text-emerald-400">{autoDispatchStatus.progress}%</span>
                </div>
                <div className="w-full h-2.5 bg-slate-800 rounded-full overflow-hidden border border-slate-700/50">
                  <motion.div
                    initial={{ width: 0 }}
                    animate={{ width: `${autoDispatchStatus.progress}%` }}
                    transition={{ duration: 0.3 }}
                    className="h-full bg-gradient-to-r from-emerald-500 to-teal-400"
                  />
                </div>
              </div>

              {/* Clean Step Checklist (replacing technical terminal logs code) */}
              <div className="space-y-3 mb-6 bg-slate-950/40 border border-slate-800/80 rounded-2xl p-5 relative z-10 text-xs">
                <div className="text-[10px] uppercase font-black tracking-widest text-slate-500 border-b border-slate-800/40 pb-2.5 mb-3 flex justify-between items-center">
                  <span>DISPATCH PIPELINE STEPS</span>
                  <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0 animate-pulse" style={{ boxShadow: '0 0 8px #10b981' }} />
                </div>

                {/* Step 1 */}
                <div className="flex items-center justify-between py-1 border-b border-slate-900/40">
                  <div className="flex items-center gap-2.5">
                    {autoDispatchStatus.progress >= 25 ? (
                      <div className="w-4 h-4 rounded-full bg-emerald-500/10 border border-emerald-500 flex items-center justify-center text-emerald-400 text-[9px] font-bold">✓</div>
                    ) : (
                      <div className="w-4 h-4 rounded-full border border-slate-700 animate-pulse flex items-center justify-center text-slate-500 text-[9px] font-mono">•</div>
                    )}
                    <span className={cn("font-medium", autoDispatchStatus.progress >= 25 ? "text-slate-200" : "text-slate-500")}>
                      Resolving Supplier & Buyer database profiles
                    </span>
                  </div>
                  {autoDispatchStatus.progress >= 25 ? (
                    <span className="text-[9px] font-mono text-emerald-400 font-bold uppercase tracking-wider">Completed</span>
                  ) : (
                    <span className="text-[9px] font-mono text-amber-500 animate-pulse uppercase tracking-wider">Active...</span>
                  )}
                </div>

                {/* Step 2 */}
                <div className="flex items-center justify-between py-1 border-b border-slate-900/40">
                  <div className="flex items-center gap-2.5">
                    {autoDispatchStatus.progress >= 55 ? (
                      <div className="w-4 h-4 rounded-full bg-emerald-500/10 border border-emerald-500 flex items-center justify-center text-emerald-400 text-[9px] font-bold">✓</div>
                    ) : (
                      <div className="w-4 h-4 rounded-full border border-slate-700 flex items-center justify-center text-slate-500 text-[9px] font-mono">
                        {autoDispatchStatus.progress >= 25 ? "•" : " "}
                      </div>
                    )}
                    <span className={cn("font-medium", autoDispatchStatus.progress >= 55 ? "text-slate-200" : "text-slate-500")}>
                      Compiling Consolidated Batch PO & Ledger specs
                    </span>
                  </div>
                  {autoDispatchStatus.progress >= 55 ? (
                    <span className="text-[9px] font-mono text-emerald-400 font-bold uppercase tracking-wider">Completed</span>
                  ) : autoDispatchStatus.progress >= 25 ? (
                    <span className="text-[9px] font-mono text-amber-500 animate-pulse uppercase tracking-wider">Active...</span>
                  ) : (
                    <span className="text-[9px] font-mono text-slate-600 uppercase tracking-wider">Pending</span>
                  )}
                </div>

                {/* Step 3 */}
                <div className="flex items-center justify-between py-1 border-b border-slate-900/40">
                  <div className="flex items-center gap-2.5">
                    {autoDispatchStatus.progress >= 80 ? (
                      <div className="w-4 h-4 rounded-full bg-emerald-500/10 border border-emerald-500 flex items-center justify-center text-emerald-400 text-[9px] font-bold">✓</div>
                    ) : (
                      <div className="w-4 h-4 rounded-full border border-slate-700 flex items-center justify-center text-slate-500 text-[9px] font-mono">
                        {autoDispatchStatus.progress >= 55 ? "•" : " "}
                      </div>
                    )}
                    <span className={cn("font-medium", autoDispatchStatus.progress >= 80 ? "text-slate-200" : "text-slate-500")}>
                      Transmitting Bulk PO to Supplier via SMTP relay
                    </span>
                  </div>
                  {autoDispatchStatus.progress >= 80 ? (
                    <span className="text-[9px] font-mono text-emerald-400 font-bold uppercase tracking-wider">Completed</span>
                  ) : autoDispatchStatus.progress >= 55 ? (
                    <span className="text-[9px] font-mono text-amber-500 animate-pulse uppercase tracking-wider">Active...</span>
                  ) : (
                    <span className="text-[9px] font-mono text-slate-600 uppercase tracking-wider">Pending</span>
                  )}
                </div>

                {/* Step 4 */}
                <div className="flex items-center justify-between py-1">
                  <div className="flex items-center gap-2.5">
                    {autoDispatchStatus.progress >= 100 ? (
                      <div className="w-4 h-4 rounded-full bg-emerald-500/10 border border-emerald-500 flex items-center justify-center text-emerald-400 text-[9px] font-bold">✓</div>
                    ) : (
                      <div className="w-4 h-4 rounded-full border border-slate-700 flex items-center justify-center text-slate-500 text-[9px] font-mono">
                        {autoDispatchStatus.progress >= 80 ? "•" : " "}
                      </div>
                    )}
                    <span className={cn("font-medium", autoDispatchStatus.progress >= 100 ? "text-slate-200" : "text-slate-500")}>
                      Dispatching WhatsApp Alerts to Buyers (3-5 Days Arrival)
                    </span>
                  </div>
                  {autoDispatchStatus.progress >= 100 ? (
                    <span className="text-[9px] font-mono text-emerald-400 font-bold uppercase tracking-wider">Completed</span>
                  ) : autoDispatchStatus.progress >= 80 ? (
                    <span className="text-[9px] font-mono text-amber-500 animate-pulse uppercase tracking-wider">Active...</span>
                  ) : (
                    <span className="text-[9px] font-mono text-slate-600 uppercase tracking-wider">Pending</span>
                  )}
                </div>
              </div>

              {/* Secure Delivery Assurance Note */}
              <div className="text-[10px] text-slate-400 flex items-center gap-2 border-t border-slate-800 pt-4 font-medium leading-normal relative z-10">
                <div className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse shrink-0" />
                <span>We transmit all financial trade items securely via authenticated TLS/SSL SMTP servers and WhatsApp API channels.</span>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Archived Order Details Modal */}
      <AnimatePresence>
        {selectedArchivedOrder && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setSelectedArchivedOrder(null)}
              className="absolute inset-0 bg-black/60 backdrop-blur-md"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 20 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 20 }}
              className="relative w-full max-w-lg bg-surface border border-outline-variant/30 rounded-3xl shadow-2xl overflow-hidden flex flex-col z-10 text-on-surface"
            >
              <div className="p-6 border-b border-outline-variant/20 flex items-start justify-between bg-surface-container-low">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono font-black text-primary text-base">{selectedArchivedOrder.id}</span>
                    <span className="px-2 py-0.5 text-[9px] font-black uppercase tracking-widest bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 rounded-full border border-emerald-500/20">
                      {selectedArchivedOrder.status || 'Accepted'}
                    </span>
                  </div>
                  <p className="text-xs text-secondary mt-1">Historical Transaction Record</p>
                </div>
                <button
                  onClick={() => setSelectedArchivedOrder(null)}
                  className="p-2 text-secondary hover:text-on-surface bg-on-surface/5 rounded-full transition-all cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-6 space-y-4 text-xs">
                <div className="grid grid-cols-2 gap-4">
                  <div className="p-3.5 bg-on-surface/[0.03] rounded-2xl border border-outline-variant/15 space-y-1">
                    <span className="text-[9px] font-black uppercase tracking-widest text-secondary">Buyer Entity</span>
                    <p className="font-bold text-on-surface text-sm">{selectedArchivedOrder.buyer}</p>
                  </div>
                  <div className="p-3.5 bg-on-surface/[0.03] rounded-2xl border border-outline-variant/15 space-y-1">
                    <span className="text-[9px] font-black uppercase tracking-widest text-secondary">Date Placed</span>
                    <p className="font-bold text-on-surface text-sm">{selectedArchivedOrder.date || 'Historical'}</p>
                  </div>
                </div>

                <div className="p-3.5 bg-on-surface/[0.03] rounded-2xl border border-outline-variant/15 space-y-1">
                  <span className="text-[9px] font-black uppercase tracking-widest text-secondary">Supplier / Mill</span>
                  <p className="font-bold text-on-surface">{selectedArchivedOrder.supplier}</p>
                </div>

                <div className="grid grid-cols-3 gap-3">
                  <div className="p-3 bg-on-surface/[0.03] rounded-xl border border-outline-variant/15 space-y-1">
                    <span className="text-[9px] font-black uppercase tracking-widest text-secondary">Product</span>
                    <p className="font-bold text-on-surface truncate">{selectedArchivedOrder.product}</p>
                  </div>
                  <div className="p-3 bg-on-surface/[0.03] rounded-xl border border-outline-variant/15 space-y-1">
                    <span className="text-[9px] font-black uppercase tracking-widest text-secondary">Volume</span>
                    <p className="font-bold text-on-surface font-mono">{selectedArchivedOrder.qty} QTLS</p>
                  </div>
                  <div className="p-3 bg-on-surface/[0.03] rounded-xl border border-outline-variant/15 space-y-1">
                    <span className="text-[9px] font-black uppercase tracking-widest text-secondary">Unit Rate</span>
                    <p className="font-bold text-on-surface font-mono">₹{selectedArchivedOrder.rate}</p>
                  </div>
                </div>

                <div className="p-4 bg-emerald-500/10 rounded-2xl border border-emerald-500/20 flex justify-between items-center">
                  <span className="text-[10px] font-black uppercase tracking-widest text-emerald-800 dark:text-emerald-300">Total Invoice Valuation</span>
                  <span className="font-mono font-black text-lg text-emerald-600 dark:text-emerald-400">
                    ₹ {formatINR((Number(selectedArchivedOrder.qty) || 0) * (Number(selectedArchivedOrder.rate) || 0))}
                  </span>
                </div>
              </div>

              <div className="p-4 border-t border-outline-variant/20 bg-surface-container-low flex justify-end gap-3">
                <button
                  onClick={() => {
                    handleReorderArchivedItem(selectedArchivedOrder);
                    setSelectedArchivedOrder(null);
                  }}
                  className="px-4 py-2.5 bg-primary text-on-primary rounded-xl text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 shadow-md shadow-primary/20 hover:scale-[1.02] active:scale-[0.98] transition-all cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Clone / Re-Order into Active
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Today Approved & Placed Orders History Modal */}
      <AnimatePresence>
        {isTodayHistoryModalOpen && (
          <div className="fixed inset-0 z-[120] flex items-center justify-center p-3 sm:p-6">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setIsTodayHistoryModalOpen(false)}
              className="absolute inset-0 bg-slate-950/75 backdrop-blur-md"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 15 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 15 }}
              className="relative w-full max-w-4xl max-h-[90vh] bg-surface border border-outline-variant/30 rounded-3xl shadow-2xl overflow-hidden flex flex-col z-10 text-on-surface"
            >
              {/* Modal Header */}
              <div className="p-5 sm:p-6 border-b border-outline-variant/20 flex items-center justify-between bg-surface-container-low/60 gap-4">
                <div className="flex items-center gap-3">
                  <div className="p-2.5 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-600 dark:text-emerald-400">
                    <Calendar className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-base sm:text-lg font-black text-on-surface flex items-center gap-2">
                      Everyday Placed Orders History (Daily Ledger)
                    </h3>
                    <p className="text-[11px] text-secondary font-bold font-mono">
                      {new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })} • Chronological Daily Dispatch & Placed Indents
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => setIsTodayHistoryModalOpen(false)}
                  className="p-2 text-secondary hover:text-on-surface bg-on-surface/5 hover:bg-on-surface/10 rounded-full transition-all cursor-pointer"
                  title="Close history modal"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Summary KPIs Banner */}
              <div className="p-4 sm:p-6 bg-surface-container-lowest border-b border-outline-variant/15">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="p-3.5 rounded-2xl bg-primary/5 border border-primary/15 space-y-1">
                    <span className="text-[9px] font-black uppercase tracking-widest text-primary">Total Placed Volume</span>
                    <p className="text-xl font-black font-mono text-on-surface">{totalApprovedQtls.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} QTLS</p>
                    <p className="text-[10px] text-secondary font-medium">{totalApprovedCount} placed orders till date</p>
                  </div>

                  <div className="p-3.5 rounded-2xl bg-emerald-500/5 border border-emerald-500/15 space-y-1">
                    <span className="text-[9px] font-black uppercase tracking-widest text-emerald-600 dark:text-emerald-400">Placed in POs Today</span>
                    <p className="text-xl font-black font-mono text-emerald-600 dark:text-emerald-400">{todayPlacedQtls.toFixed(2)} QTLS</p>
                    <p className="text-[10px] text-secondary font-medium">{todayPlacedOrders.length} Purchase Order(s) dispatched today</p>
                  </div>

                  <div className="p-3.5 rounded-2xl bg-blue-500/5 border border-blue-500/15 space-y-1">
                    <span className="text-[9px] font-black uppercase tracking-widest text-blue-600 dark:text-blue-400">Daily History Scope</span>
                    <p className="text-xl font-black font-mono text-blue-600 dark:text-blue-400">{dailyPlacedHistory.length} Days Recorded</p>
                    <p className="text-[10px] text-secondary font-medium">Expand dates to view all customer orders</p>
                  </div>
                </div>

                {/* Filter Tabs */}
                <div className="flex items-center gap-1.5 p-1 bg-surface-container rounded-xl border border-outline-variant/20 self-start mt-4 pt-1">
                  <button
                    type="button"
                    onClick={() => setTodayHistoryTab('placed')}
                    className={cn(
                      "px-3 py-1.5 rounded-lg text-xs font-black uppercase tracking-wider transition-all cursor-pointer",
                      todayHistoryTab !== 'approved'
                        ? "bg-surface text-emerald-600 dark:text-emerald-400 shadow-xs"
                        : "text-secondary hover:text-on-surface"
                    )}
                  >
                    Everyday Placed History ({dailyPlacedHistory.length} Days)
                  </button>
                  <button
                    type="button"
                    onClick={() => setTodayHistoryTab('approved')}
                    className={cn(
                      "px-3 py-1.5 rounded-lg text-xs font-black uppercase tracking-wider transition-all cursor-pointer",
                      todayHistoryTab === 'approved'
                        ? "bg-surface text-blue-600 dark:text-blue-400 shadow-xs"
                        : "text-secondary hover:text-on-surface"
                    )}
                  >
                    Today's Approved Indents ({todayApprovedOrders.length})
                  </button>
                </div>
              </div>

              {/* Scrollable Order Records */}
              <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4">
                {todayHistoryTab !== 'approved' ? (
                  renderEverydayHistoryList(true)
                ) : (
                  <div className="space-y-3">
                    {todayApprovedOrders.length === 0 ? (
                      <div className="py-12 text-center space-y-2 bg-surface-container-lowest rounded-2xl border border-outline-variant/20">
                        <Inbox className="w-10 h-10 text-secondary/40 mx-auto" />
                        <p className="text-sm font-bold text-on-surface">No pending approved indents today</p>
                        <p className="text-xs text-secondary">All approved indents have either been grouped into POs or none are pending.</p>
                      </div>
                    ) : (
                      todayApprovedOrders.map((o, idx) => (
                        <div
                          key={`approved-${o.id || idx}`}
                          className="p-4 rounded-2xl bg-surface-container-lowest border border-outline-variant/20 hover:border-blue-500/30 transition-all space-y-2 shadow-2xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <span className="px-2.5 py-1 rounded-lg bg-blue-500/10 border border-blue-500/25 text-blue-700 dark:text-blue-400 font-mono font-black text-xs">
                                {o.id}
                              </span>
                              <span className="px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-400 border border-blue-200 dark:border-blue-800">
                                Approved Indent
                              </span>
                            </div>
                            <div className="text-right">
                              <span className="text-sm font-black font-mono text-blue-600 dark:text-blue-400">
                                {(Number(o.qty) || 0).toFixed(2)} QTLS
                              </span>
                              {o.rate && (
                                <span className="text-xs font-mono font-bold text-secondary ml-2">@ ₹{formatINR(o.rate)}/QTL</span>
                              )}
                            </div>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
                            <div>
                              <span className="text-[9px] font-black uppercase tracking-wider text-secondary">Buyer:</span>
                              <p className="font-bold text-on-surface truncate">{o.buyer}</p>
                            </div>
                            <div>
                              <span className="text-[9px] font-black uppercase tracking-wider text-secondary">Brand / Variety:</span>
                              <p className="font-bold text-on-surface truncate">{o.brand || o.product || 'Rice Variety'}</p>
                            </div>
                            <div>
                              <span className="text-[9px] font-black uppercase tracking-wider text-secondary">Target Mill:</span>
                              <p className="font-bold text-on-surface truncate">{o.supplier || 'Direct Mill'}</p>
                            </div>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>

              {/* Modal Footer */}
              <div className="p-4 border-t border-outline-variant/20 bg-surface-container-low flex justify-between items-center text-xs">
                <span className="text-secondary font-medium font-mono text-[11px]">
                  Today's Placed: {todayPlacedQtls.toFixed(2)} QTLS • {dailyPlacedHistory.length} Days in ledger
                </span>
                <button
                  type="button"
                  onClick={() => setIsTodayHistoryModalOpen(false)}
                  className="px-4 py-2 bg-on-surface text-surface hover:opacity-90 rounded-xl text-xs font-black uppercase tracking-wider transition-all cursor-pointer"
                >
                  Close History
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Floating Action Button for Instant Manual Order Booking */}
      <motion.button
        initial={{ scale: 0, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        whileHover={{ scale: 1.05 }}
        whileTap={{ scale: 0.95 }}
        onClick={() => setIsCreateModalOpen(true)}
        className="fixed bottom-6 right-6 z-40 bg-primary hover:bg-primary/95 text-on-primary pl-4 pr-5 py-3.5 rounded-full shadow-2xl shadow-primary/40 border-2 border-white/20 flex items-center gap-2.5 cursor-pointer backdrop-blur-md group"
        title="Create Manual Order Instantly"
      >
        <div className="w-7 h-7 rounded-full bg-white/20 flex items-center justify-center group-hover:rotate-90 transition-transform duration-300">
          <Plus className="w-4 h-4 text-white" />
        </div>
        <span className="text-xs font-black uppercase tracking-wider text-white">Create Manual Order</span>
      </motion.button>
    </div>
  );
}
