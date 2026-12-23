import { fetchAdmin } from '../lib/auth';
import { isOfflinePlacedOrder } from '../utils/offlineOrderPolicy';
import React, { useState, useEffect, useMemo, lazy, Suspense } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate, useLocation, useSearchParams } from 'react-router-dom';
import { 
  Package, 
  ClipboardList,
  Truck, 
  Clock, 
  MapPin, 
  Search, 
  ChevronRight, 
  ChevronDown,
  PhoneCall,
  Layers, 
  Share2, 
  Mail, 
  Copy, 
  Check, 
  ExternalLink, 
  Send, 
  Terminal, 
  Loader2,
  FileCheck2,
  X,
  MessageSquare,
  Building,
  Building2,
  CheckCircle2,
  XCircle,
  Filter,
  Printer,
  Download,
  FileText,
  Eye,
  EyeOff,
  Trash2,
  ShieldAlert,
  AlertTriangle,
  AlertCircle,
  Lock,
  ArrowLeft,
  ArrowRight,
  RefreshCw,
  Activity,
  Plus,
  PlusCircle,
  RotateCcw,
  Pencil,
  History,
  ArrowUpDown
} from 'lucide-react';
import { cn, formatINR, getRegisteredSuppliers, sanitizeSupplierName, getDeletedPlacedOrderIds, addDeletedPlacedOrderIds, removeDeletedPlacedOrderId, addDeletedProcurementIds, resolveBuyerProfile as resolveActiveBuyerProfile } from '../lib/utils';
import { auth, getCollectionDocs, getSingleDoc, setCollectionDoc, deleteCollectionDoc, markLedgerEntriesAsArrived, autoCreateArrivalEntryForIncomingLog, updateLedgersForLifting, removeArrivalEntryForSubOrder, db, runPlacedOrderTransaction, seedCollectionCache, waitForAuthenticatedFirebaseUser } from '../lib/firebase';
import { onAuthStateChanged } from 'firebase/auth';
import { getSubOrderStableKey, mergeSubOrderNotificationOutcomes, applyEmailFailureGuard, applyWhatsAppFailureGuard } from '../utils/orderNotificationMerge';
import {
  applySubOrderArrivalUpdate,
  applySubOrderArrivalRevert,
  calculateGroupedPoTotalAmount,
  getSubOrderCompositeKey,
  resolveUniqueSubOrderIndex,
  type SubOrderArrivalSpec
} from '../utils/arrivalOrderMerge';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { verifyActionWithServer, getVerifiedUserRole, getValidAuthToken } from '../lib/auth';
import { generateSupplierPOEmailHtml, generateSupplierPOA4PrintHtml, printPoDocument, resolveBuyerProfile, formatPoDate, resolveSupplierProfile, isAuthenticSupplierEmail } from '../utils/poEmailTemplate';
import EmailTrackingModal, { getStatusBadgeConfig } from '../components/EmailTrackingModal';
import { dispatchPurchaseOrderEmail } from '../services/poEmailClient';
import { dispatchOrderPlacedWhatsApp } from '../lib/whatsapp';
import { retryDurableOrderNotifications } from '../services/durableNotificationClient';
import { sortOrdersByPlacement, sortOrdersNewestPlacementFirst, type OrderPlacementSortDirection } from '../utils/orderChronology';
import type { CorrectionPlan } from '../services/placedOrderCorrectionService';

const SupplierPortalSyncModal = lazy(() => import('../components/SupplierPortalSyncModal'));
const BuyerLedgerModal = lazy(() => import('../components/BuyerLedgerModal'));
const EditPlacedOrderModal = lazy(() => import('../components/EditPlacedOrderModal'));
const PlacedOrderChangeLogsModal = lazy(() => import('../components/PlacedOrderChangeLogsModal'));
const OfflineOrderComposer = lazy(() => import('../components/OfflineOrderComposer'));
import { motion, AnimatePresence } from 'motion/react';
import {
  purgeOperationalAndLedgerRecords, 
  purgeAllOperationalAndLedgerRecords, 
  resolveSubOrderNumber, 
  resolveGroupedPoNumber, 
  normalizePlacedOrdersSequential, 
  invalidateOperationalOrdersCache,
  getPlacedOrderVolume,
  parseOperationalDate,
  getValidDeduplicatedPlacedOrders
} from '../utils/orderOperations';
import { perfMark, perfStart, perfEnd } from '../utils/perfMonitor';
import PageFallback from '../components/PageFallback';

const BUYER_PROFILES: Record<string, { address: string; gstin: string; phone: string; email: string }> = {};

const SUPPLIER_PROFILES: Record<string, { name: string; contact: string; email: string; phone: string; gstin: string; address: string }> = {};

const getSupplierProfile = (supplierName: string) => {
  const norm = (supplierName || '').trim().toUpperCase()
    .replace(/\s*\(LLC\)/gi, '')
    .replace(/\.$/, '');

  // 1. Check dynamic stakeholders stored in localStorage (stakeholders / stakeholders_v2 / users)
  try {
    for (const key of ['stakeholders_v2', 'stakeholders', 'registered_suppliers', 'users']) {
      const saved = localStorage.getItem(key);
      if (saved) {
        const parsed = JSON.parse(saved);
        const suppliersList = Array.isArray(parsed) 
          ? parsed 
          : (parsed.suppliers || parsed.users || []);
        
        const matched = suppliersList.find((s: any) => {
          const sName = (s.name || s.businessName || s.displayName || s.userName || '').trim().toUpperCase();
          return sName && (sName === norm || sName.includes(norm) || norm.includes(sName));
        });

        if (matched) {
          return {
            name: matched.name || supplierName,
            email: matched.email || (matched.name ? `${matched.name.toLowerCase().replace(/[^a-z0-9]/g, '')}@gmail.com` : 'supplier@gmail.com'),
            phone: matched.phone || '9440188941',
            contact: matched.contact || matched.contactPerson || 'Operations Desk',
            gstin: matched.gstin || '',
            address: matched.address || 'Industrial APMC Commercial Hub'
          };
        }
      }
    }
  } catch (e) {
    console.warn('Error reading dynamic supplier profile from storage:', e);
  }

  // 2. Check static dictionary
  if (SUPPLIER_PROFILES[norm]) {
    return SUPPLIER_PROFILES[norm];
  }
  for (const k of Object.keys(SUPPLIER_PROFILES)) {
    if (norm.includes(k) || k.includes(norm)) {
      return SUPPLIER_PROFILES[k];
    }
  }

  // 3. Dynamic Registered Suppliers Fallback
  const registered = getRegisteredSuppliers();
  const effectiveName = sanitizeSupplierName(supplierName, registered[0]?.name || 'DIRECT MILL');

  return {
    name: effectiveName,
    email: `${effectiveName.toLowerCase().replace(/[^a-z0-9]/g, '') || 'supplier'}@gmail.com`,
    phone: '9440188941',
    contact: 'Operations Desk',
    gstin: '',
    address: 'Industrial APMC Commercial Hub'
  };
};

const getBuyerProfile = (buyerName: string) => {
  const norm = (buyerName || '').trim().toUpperCase()
    .replace(/\s*\(LLC\)/gi, '')
    .replace(/\.$/, '');
    
  if (BUYER_PROFILES[norm]) {
    return BUYER_PROFILES[norm];
  }
  
  for (const k of Object.keys(BUYER_PROFILES)) {
    if (norm.includes(k) || k.includes(norm)) {
      return BUYER_PROFILES[k];
    }
  }

  return resolveBuyerProfile(buyerName);
};

const formatDateLong = (dateStr: string | any): string => {
  if (!dateStr) {
    return '12-Jun-2026';
  }
  let cleanDateStr = String(dateStr);
  
  if (/^\d{1,2}-[A-Za-z]+-\d{4}$/i.test(cleanDateStr)) {
    return cleanDateStr;
  }

  let parsed: Date;
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(cleanDateStr)) {
    const [dd, mm, yyyy] = cleanDateStr.split('/');
    parsed = new Date(Number(yyyy), Number(mm) - 1, Number(dd));
  } else {
    parsed = new Date(cleanDateStr);
  }

  if (!isNaN(parsed.getTime())) {
    const day = parsed.getDate();
    const monthNames = [
      'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
      'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'
    ];
    const m = monthNames[parsed.getMonth()];
    const yyyy = parsed.getFullYear();
    return `${day}-${m}-${yyyy}`;
  }
  return cleanDateStr;
};

const getMerchantStatus = (status: string) => {
  const norm = String(status || '').toLowerCase().trim();
  if (norm === 'pending approval' || norm === 'awaiting settlement') {
    return {
      text: 'Processing',
      className: 'bg-blue-500/10 text-blue-700 dark:text-blue-300 border border-blue-500/25'
    };
  }
  if (norm === 'awaiting grouping' || norm === 'accepted') {
    return {
      text: 'Accepted',
      className: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25'
    };
  }
  if (norm === 'rejected') {
    return {
      text: 'Under Review',
      className: 'bg-amber-500/10 text-amber-800 dark:text-amber-300 border border-amber-500/30'
    };
  }
  if (norm === 'in transit') {
    return {
      text: 'In Transit',
      className: 'bg-orange-500/10 text-orange-700 dark:text-orange-300 border border-orange-500/25'
    };
  }
  if (norm === 'arrived' || norm === 'delivered' || norm === 'settled') {
    return {
      text: 'Arrived',
      className: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25'
    };
  }
  return {
    text: status || 'Processing',
    className: 'bg-neutral-500/10 text-neutral-600 dark:text-neutral-400 border border-neutral-200'
  };
};

// Resolves actual high quality rice bag image for orders preview
export const getOrderBagImage = (order: any): string => {
  if (!order) return '/images/keshar_kali.png';
  if (order.image && typeof order.image === 'string' && order.image.trim().length > 0) {
    return order.image;
  }
  const text = `${order.items || ''} ${order.product || ''} ${order.variety || ''} ${order.category || ''}`.toLowerCase();
  if (text.includes('keshar kali') || text.includes('kali')) {
    return '/images/keshar_kali.png';
  }
  if (text.includes('madhuram') || text.includes('keshar')) {
    return '/images/keshar_madhuram.png';
  }
  if (text.includes('simha') || text.includes('lion') || text.includes('sona')) {
    return '/images/simha.png';
  }
  if (text.includes('bell') || text.includes('bellric')) {
    return '/images/bellric.png';
  }
  if (text.includes('cow') || text.includes('kamadhenu')) {
    return '/images/cow.jpg';
  }
  if (text.includes('jmr')) {
    return '/images/jmr.jpg';
  }
  if (text.includes('jasmine')) {
    return 'https://lh3.googleusercontent.com/aida-public/AB6AXuB-zw5USNmhSWJ7W6KYNTxtxlvbucTGBqM91aYmN9ZxAlgvZIBCtLu_HO1Y6j9huJHOUICTW230tfwmeYNZI89Quj-o1n6dnY7tVzThXMjnw50G_5ZUVyBb9v-fkOlF3OOsh5q8N6x1ZNmKG64sKYprqc-gQ5WdOd8ZKy7r_r44wx2qzB0srt6O205GYTyY5is626j2iSoylgKkn9ktJSrD1UhQuuITJU9Ka26Vej9j0oHRlpcaqL73YbujaFhOQ7Ly71Qt9ofGdr';
  }
  if (text.includes('basmati') || text.includes('1121') || text.includes('sella')) {
    return 'https://lh3.googleusercontent.com/aida-public/AB6AXuBm-XMaGdzxCjePQf6HZQOYwr69Zxd_uImfU8ASz83aco_TNkafvvB-t0733UI0fDTWC3wi9pQSVnG9w3qwPRkWNJtZFfCchbPI9xjyqSb9veIK4ypfBYDZwvKvlc9BKauhSKHl5r33cNwMa_vB5-KtU-2NWfwjBT2BBro7NA2hMwxtu9OaCg4Od4Gp0_NkBdnV_kOLR5mkQnZZdf9IJ8vI_GZT2CJ0DED3KfwlWc2HJooTd6KuSiu0vEWJXK80aG9OVARp4OxxFi52';
  }
  return '/images/keshar_kali.png';
};

export const isOrderArrived = (order: any): boolean => {
  if (!order) return false;
  const statusStr = String(order.status || '').toLowerCase().trim();
  const progress = Number(order.progress) || 0;
  if (statusStr === 'arrived' || statusStr === 'delivered' || progress >= 100) {
    return true;
  }
  if (order.arrivalHistory && Array.isArray(order.arrivalHistory) && order.arrivalHistory.length > 0) {
    const totalArrived = order.arrivalHistory.reduce((sum: number, h: any) => sum + (Number(h.qty) || 0), 0);
    const ordered = Number(order.totalQty || order.qty) || 0;
    if (ordered > 0 && totalArrived >= ordered) return true;
  }
  return false;
};

export const isOrderDelivered = (order: any): boolean => {
  if (!order) return false;
  const s = String(order.status || '').toLowerCase().trim();
  const p = Number(order.progress) || 0;
  return isOrderArrived(order) || s === 'arrived' || s === 'delivered' || s === 'unloaded' || s === 'completed' || p >= 100;
};

export const isOrderDispatched = (order: any): boolean => {
  if (!order) return false;
  if (isOrderDelivered(order)) return true;
  const s = String(order.status || '').toLowerCase().trim();
  const p = Number(order.progress) || 0;
  const hasTruck = Boolean(order.truckNo || order.vehicleNo || order.lorryNo);
  return s === 'in transit' || s === 'dispatched' || s === 'loaded' || s === 'partial arrival' || (p >= 50 && p < 100) || hasTruck;
};

export const isOrderApproaching = (order: any): boolean => {
  if (!order) return false;
  const s = String(order.status || '').toLowerCase().trim();
  const p = Number(order.progress) || 0;
  return s === 'out for delivery' || s === 'approaching' || (s === 'in transit' && p >= 75);
};

export const isOrderConfirmed = (order: any): boolean => {
  if (!order) return false;
  if (isOrderDispatched(order)) return true;
  const s = String(order.status || '').toLowerCase().trim();
  const p = Number(order.progress) || 0;
  return (
    s === 'confirmed' ||
    s === 'accepted' ||
    s === 'approved' ||
    s === 'awaiting grouping' ||
    s === 'awaiting settlement' ||
    s === 'pending loading' ||
    s === 'po sent' ||
    s === 'po generated' ||
    s === 'po dispatched' ||
    Boolean(order.parentBatchId) ||
    Boolean(order.isGroupedBatch) ||
    Boolean(order.poAcknowledged) ||
    Boolean(order.acknowledgedAt) ||
    p >= 25
  );
};

export const buildOrderTimelineSteps = (order: any) => {
  const isDelivered = isOrderDelivered(order);
  const isDispatched = isOrderDispatched(order);
  const isApproaching = isOrderApproaching(order);
  const isConfirmed = isOrderConfirmed(order);
  const isPlaced = true;

  return [
    {
      id: 1,
      title: 'Order Placed',
      time: formatDateLong(order.date),
      desc: 'Order received by Tejas Canvassing brokerage desk.',
      completed: isPlaced,
      active: !isConfirmed
    },
    {
      id: 2,
      title: 'Order Confirmed',
      time: isConfirmed 
        ? (order.confirmedAt || order.approvedAt || formatDateLong(order.date)) 
        : 'Pending Broker Desk Confirmation',
      desc: isConfirmed
        ? (order.parentBatchId 
            ? `Trade contract confirmed & purchase order allocated to mill (${sanitizeSupplierName(order.supplier, 'Mill Partner')}).` 
            : 'Trade contract accepted and verified by brokerage desk.')
        : 'Pending trade contract review and mill allocation.',
      completed: isConfirmed,
      active: isConfirmed && !isDispatched
    },
    {
      id: 3,
      title: 'Dispatched from Mill',
      time: isDispatched ? (order.dispatchDate || 'In Transit') : 'Scheduled',
      desc: isDispatched 
        ? (order.truckNo 
            ? `Ex-mill loading target completed on Lorry ${order.truckNo}. En route to APMC Yard.` 
            : 'Ex-mill loading target confirmed. Logistics freight allocated and in transit.')
        : `Estimated loading within ${order.loadingDays !== undefined ? order.loadingDays : 5} days. Logistics freight being arranged.`,
      completed: isDispatched,
      active: isDispatched && !isDelivered && !isApproaching
    },
    {
      id: 4,
      title: 'Out for Delivery',
      time: isDelivered ? 'Arrived' : isApproaching ? 'Approaching APMC Yard' : isDispatched ? 'Pending Transit' : 'Pending Loading',
      desc: isDelivered 
        ? 'Truck reached destination APMC Yard unloading dock.'
        : isApproaching
        ? 'Truck approaching destination APMC Yard unloading bay.'
        : isDispatched
        ? 'Freight moving along national highway corridor towards Bangalore.'
        : 'Awaiting mill dispatch before APMC Yard arrival.',
      completed: isDelivered,
      active: isApproaching && !isDelivered
    },
    {
      id: 5,
      title: 'Delivered & Unloaded',
      time: isDelivered ? (order.arrivalDate || 'Completed') : 'Pending Arrival',
      desc: isDelivered 
        ? 'Shipment received, verified, and weighed at unloading yard.'
        : 'Shipment will be inspected and weighed upon APMC Yard arrival.',
      completed: isDelivered,
      active: false
    }
  ];
};

function MerchantOrdersView({ 
  orders, 
  isLoading, 
  onRefresh,
  onLoadMore,
  sortOrder,
  onSortOrderChange,
}: { 
  orders: any[], 
  isLoading: boolean, 
  onRefresh: () => void,
  onLoadMore?: () => void,
  sortOrder: OrderPlacementSortDirection,
  onSortOrderChange: (nextSort: OrderPlacementSortDirection) => void,
}) {
  const [expandedOrderId, setExpandedOrderId] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'PENDING' | 'CONFIRMED' | 'DISPATCHED' | 'DELIVERED'>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const navigate = useNavigate();

  // Filtered orders list using comprehensive status checking
  const filteredOrders = orders.filter(order => {
    const isDelivered = isOrderDelivered(order);
    const isDispatched = isOrderDispatched(order);
    const isConfirmed = isOrderConfirmed(order);
    const isPending = !isDelivered && !isDispatched && !isConfirmed;

    if (statusFilter === 'PENDING' && !isPending) return false;
    if (statusFilter === 'CONFIRMED' && !isConfirmed) return false;
    if (statusFilter === 'DISPATCHED' && !isDispatched) return false;
    if (statusFilter === 'DELIVERED' && !isDelivered) return false;

    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      const matchBill = String(order.billNo ?? order.id ?? '').toLowerCase().includes(q);
      const matchItems = String(order.items ?? order.product ?? '').toLowerCase().includes(q);
      const matchSupplier = String(order.supplier ?? '').toLowerCase().includes(q);
      if (!matchBill && !matchItems && !matchSupplier) return false;
    }
    return true;
  });

  const getOrderStatusPill = (statusStr: string, progress: number = 0, order?: any) => {
    if (order) {
      if (isOrderDelivered(order)) {
        return {
          label: 'Delivered',
          className: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800'
        };
      }
      if (isOrderDispatched(order)) {
        return {
          label: 'Dispatched',
          className: 'bg-blue-50 text-blue-700 dark:bg-blue-950/40 dark:text-blue-400 border border-blue-200 dark:border-blue-800'
        };
      }
      if (isOrderConfirmed(order)) {
        return {
          label: 'Confirmed',
          className: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800'
        };
      }
    }

    const s = String(statusStr || '').toLowerCase().trim();
    if (s === 'arrived' || s === 'delivered' || s === 'unloaded' || s === 'completed' || progress >= 100) {
      return {
        label: 'Delivered',
        className: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800'
      };
    }
    if (s === 'in transit' || s === 'dispatched' || s === 'loaded' || (progress >= 50 && progress < 100)) {
      return {
        label: 'Dispatched',
        className: 'bg-blue-50 text-blue-700 dark:bg-blue-950/40 dark:text-blue-400 border border-blue-200 dark:border-blue-800'
      };
    }
    if (s === 'confirmed' || s === 'accepted' || s === 'approved' || s === 'awaiting grouping' || s === 'awaiting settlement' || s === 'pending loading' || progress >= 25) {
      return {
        label: 'Confirmed',
        className: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800'
      };
    }
    return {
      label: 'Pending',
      className: 'bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-400 border border-amber-200 dark:border-amber-800'
    };
  };

  // Screen 7: My Orders List View
  return (
    <div className="max-w-2xl mx-auto px-3 sm:px-6 py-4 pb-28 space-y-4 font-sans text-[#111827] dark:text-slate-100">
      {/* Top Header matching Screen 7: My Orders */}
      <header className="flex items-center justify-between pb-2 border-b border-[#E5E7EB] dark:border-neutral-800">
        <h1 className="text-xl font-bold tracking-tight text-[#111827] dark:text-white">
          My Orders
        </h1>
        <button
          type="button"
          onClick={onRefresh}
          className="p-1.5 text-[#6B7280] hover:text-[#111827] dark:text-slate-400 dark:hover:text-white rounded-lg transition-colors cursor-pointer"
          title="Refresh"
        >
          {isLoading ? <Loader2 className="w-4 h-4 animate-spin text-[#C22424]" /> : <RefreshCw className="w-4 h-4" />}
        </button>
      </header>

      {/* Filter Pills matching Screen 7 */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1 no-scrollbar">
        {[
          { id: 'ALL', label: `All (${orders.length})` },
          { id: 'PENDING', label: 'Pending' },
          { id: 'CONFIRMED', label: 'Confirmed' },
          { id: 'DISPATCHED', label: 'Dispatched' },
          { id: 'DELIVERED', label: 'Delivered' },
        ].map((f) => (
          <button
            key={f.id}
            type="button"
            onClick={() => setStatusFilter(f.id as any)}
            className={cn(
              "px-3 py-1.5 rounded-full text-xs font-bold transition-all whitespace-nowrap cursor-pointer",
              statusFilter === f.id
                ? "bg-[#C22424] text-white shadow-xs"
                : "bg-white dark:bg-[#141414] text-[#111827] dark:text-neutral-300 border border-[#E5E7EB] dark:border-[#262626] hover:bg-neutral-50"
            )}
          >
            {f.label}
          </button>
        ))}
      </div>

      {/* Search & Sort Bar */}
      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-[#6B7280] absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by Order ID, rice variety..."
            className="w-full pl-9 pr-4 py-2 bg-white dark:bg-[#141414] border border-[#E5E7EB] dark:border-[#262626] rounded-xl text-xs text-[#111827] dark:text-white outline-none focus:border-[#C22424] shadow-2xs"
          />
        </div>
        <button
          type="button"
          onClick={() => onSortOrderChange(sortOrder === 'newest' ? 'oldest' : 'newest')}
          aria-label="Toggle order sort direction"
          className="px-3 py-2 bg-white dark:bg-[#141414] border border-[#E5E7EB] dark:border-[#262626] rounded-xl text-xs font-bold text-[#111827] dark:text-neutral-200 hover:border-[#C22424] flex items-center gap-1.5 whitespace-nowrap cursor-pointer shadow-2xs transition-colors"
          title={sortOrder === 'newest' ? 'Showing Newest to Oldest' : 'Showing Oldest to Newest'}
        >
          <ArrowUpDown className="w-3.5 h-3.5 text-[#C22424]" />
          <span>{sortOrder === 'newest' ? 'Newest First' : 'Oldest First'}</span>
        </button>
      </div>

      {/* Orders List matching Screen 7 Cards */}
      {isLoading && orders.length === 0 ? (
        <PageFallback fullScreen={false} label="Loading orders..." />
      ) : filteredOrders.length === 0 ? (
        <div className="bg-white dark:bg-[#141414] border border-[#E5E7EB] dark:border-[#262626] rounded-2xl p-8 text-center space-y-3 shadow-xs">
          <Package className="w-8 h-8 mx-auto text-neutral-300" />
          <p className="text-xs font-bold text-[#6B7280]">No orders found matching this filter.</p>
          <button
            type="button"
            onClick={() => navigate('/store')}
            className="text-xs font-bold text-[#C22424] hover:underline cursor-pointer"
          >
            Explore Rice Catalog
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          {filteredOrders.map((order) => {
            const parseNum = (val: any): number => {
              if (typeof val === 'number') return isNaN(val) ? 0 : val;
              if (!val) return 0;
              const cl = String(val).replace(/[^0-9.-]/g, '');
              const n = parseFloat(cl);
              return isNaN(n) ? 0 : n;
            };

            const isExpanded = expandedOrderId === order.id;
            const pill = getOrderStatusPill(order.status, order.progress, order);
            const steps = buildOrderTimelineSteps(order);

            const orderQty = order.originalOrders && order.originalOrders.length > 0
              ? order.originalOrders.reduce((sum: number, sub: any) => sum + parseNum(sub.qty), 0)
              : (parseNum(order.qty) || parseNum(order.totalQty) || 0);

            let unitRate = parseNum(order.rate || order.price);
            if (!unitRate && order.originalOrders && order.originalOrders.length > 0) {
              unitRate = parseNum(order.originalOrders[0].rate || order.originalOrders[0].price);
            }

            let totalVal = parseNum(order.total);
            if (!totalVal && orderQty > 0 && unitRate > 0) {
              totalVal = orderQty * unitRate;
            }
            if (!unitRate && totalVal > 0 && orderQty > 0) {
              unitRate = Math.round(totalVal / orderQty);
            }

            const formattedRate = unitRate > 0 ? `₹${formatINR(unitRate)}` : null;
            const formattedTotal = totalVal > 0 ? `₹${formatINR(totalVal)}` : (orderQty > 0 ? `₹${formatINR(orderQty * 4200)}` : '—');

            return (
              <motion.div
                key={order.id}
                whileHover={{ y: -1 }}
                className={cn(
                  "bg-white dark:bg-[#141414] border rounded-xl p-3 shadow-2xs transition-all text-left space-y-2.5",
                  isExpanded 
                    ? "border-[#C22424]/60 ring-1 ring-[#C22424]/20 shadow-xs" 
                    : "border-[#E5E7EB] dark:border-[#262626] hover:border-[#C22424]/40"
                )}
              >
                {/* Compact Header: Order ID, Highlighted Date & Status Pill */}
                <div 
                  onClick={() => setExpandedOrderId(isExpanded ? null : order.id)}
                  className="flex items-center justify-between gap-2 cursor-pointer pb-2 border-b border-[#E5E7EB]/80 dark:border-neutral-800/80"
                >
                  <div className="flex items-center gap-2 flex-wrap min-w-0">
                    <span className="font-bold text-xs font-mono text-[#111827] dark:text-white">
                      #{order.billNo || order.id}
                    </span>
                    <span className="text-[11px] font-bold text-amber-800 dark:text-amber-300 bg-amber-100/80 dark:bg-amber-950/50 px-2 py-0.5 rounded-md border border-amber-300/70 dark:border-amber-800/60 shadow-2xs">
                      {formatDateLong(order.date)}
                    </span>
                  </div>
                  <span className={cn("px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0", pill.className)}>
                    {pill.label}
                  </span>
                </div>

                {/* Compact Item & Pricing Row */}
                <div className="flex items-center justify-between gap-2.5 pt-0.5">
                  <div 
                    onClick={() => setExpandedOrderId(isExpanded ? null : order.id)}
                    className="flex items-center gap-2.5 min-w-0 flex-1 cursor-pointer"
                  >
                    <div className="w-10 h-10 rounded-lg bg-slate-50 dark:bg-neutral-800 border border-[#E5E7EB] dark:border-neutral-700 flex items-center justify-center shrink-0 p-1 overflow-hidden shadow-2xs">
                      <img 
                        src={getOrderBagImage(order)} 
                        alt={order.items || order.product || 'Rice Bag'} 
                        className="w-full h-full object-contain"
                        loading="lazy"
                        onError={(e) => {
                          (e.currentTarget as HTMLImageElement).src = '/images/keshar_kali.png';
                        }}
                      />
                    </div>

                    <div className="min-w-0 flex-1">
                      <h4 className="font-bold text-xs sm:text-sm text-[#111827] dark:text-white truncate">
                        {order.items || order.product || 'Direct Mill Grain'}
                      </h4>
                      <div className="flex items-center gap-1.5 text-[11px] text-neutral-600 dark:text-neutral-400 mt-0.5">
                        <span className="font-bold text-neutral-900 dark:text-neutral-200">
                          {orderQty} QTL
                        </span>
                        {formattedRate && (
                          <>
                            <span className="text-neutral-400">•</span>
                            <span className="text-neutral-600 dark:text-neutral-300">@{formattedRate}/Qtl</span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Right: Total Value & Timeline Toggle */}
                  <div className="flex flex-col items-end shrink-0 gap-1">
                    <span className="font-mono font-extrabold text-xs sm:text-sm text-[#C22424] dark:text-[#E05252]">
                      {formattedTotal}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setExpandedOrderId(isExpanded ? null : order.id);
                      }}
                      className={cn(
                        "px-2 py-0.5 rounded-md border text-[10px] font-bold transition-all cursor-pointer flex items-center gap-1",
                        isExpanded 
                          ? "bg-[#C22424]/10 border-[#C22424]/30 text-[#C22424]" 
                          : "bg-neutral-50 hover:bg-neutral-100 dark:bg-neutral-800/80 dark:hover:bg-neutral-700/80 border-neutral-200 dark:border-neutral-700 text-neutral-600 dark:text-neutral-300"
                      )}
                      title={isExpanded ? "Collapse Timeline" : "View Shipment Timeline"}
                      aria-expanded={isExpanded}
                    >
                      <span>{isExpanded ? 'Hide' : 'Timeline'}</span>
                      <ChevronDown 
                        className={cn(
                          "w-3 h-3 transition-transform duration-200",
                          isExpanded && "rotate-180 text-[#C22424]"
                        )} 
                      />
                    </button>
                  </div>
                </div>

                {/* Inline Shipment Timeline Section (shows here only, instead of full screen animation) */}
                <AnimatePresence initial={false}>
                  {isExpanded && (
                    <motion.div
                      initial={{ opacity: 0, height: 0 }}
                      animate={{ opacity: 1, height: 'auto' }}
                      exit={{ opacity: 0, height: 0 }}
                      transition={{ duration: 0.2 }}
                      className="overflow-hidden"
                    >
                      <div className="pt-2.5 mt-2 border-t border-dashed border-[#E5E7EB] dark:border-neutral-800 space-y-2.5">
                        {/* Compact Logistics Strip */}
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] bg-neutral-50 dark:bg-neutral-900/60 p-2 rounded-lg border border-neutral-200/70 dark:border-neutral-800">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <Building className="w-3.5 h-3.5 text-[#C22424] shrink-0" />
                            <span className="text-neutral-500 dark:text-neutral-400">Mill:</span>
                            <span className="font-semibold text-neutral-900 dark:text-white truncate max-w-[120px] sm:max-w-[200px]">
                              {sanitizeSupplierName(order.supplier, 'Direct Mill Partner')}
                            </span>
                          </div>

                          <div className="flex items-center gap-1.5 min-w-0">
                            <MapPin className="w-3.5 h-3.5 text-[#C22424] shrink-0" />
                            <span className="text-neutral-500 dark:text-neutral-400">Dest:</span>
                            <span className="font-semibold text-neutral-900 dark:text-white truncate max-w-[130px] sm:max-w-[200px]">
                              {order.destination || order.address || 'APMC Yard, Bangalore'}
                            </span>
                          </div>

                          {(order.truckNo || order.vehicleNo || order.lorryNo) && (
                            <div className="w-full flex items-center gap-1.5 pt-1 border-t border-neutral-200/60 dark:border-neutral-800">
                              <Truck className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                              <span className="text-neutral-500">Lorry:</span>
                              <span className="font-mono font-bold text-neutral-900 dark:text-white">
                                {order.truckNo || order.vehicleNo || order.lorryNo}
                              </span>
                            </div>
                          )}
                        </div>

                        {/* 5-Step Order Status Timeline */}
                        <div className="space-y-2">
                          <div className="flex items-center justify-between pb-0.5">
                            <h5 className="text-[10px] font-bold uppercase tracking-wider text-neutral-700 dark:text-neutral-300 flex items-center gap-1.5">
                              <Clock className="w-3 h-3 text-[#C22424]" />
                              Shipment Timeline
                            </h5>
                            <span className="text-[10px] font-medium text-neutral-500 dark:text-neutral-400">
                              {order.loadingDays !== undefined ? `Est. ~${order.loadingDays}d` : 'Daily updates'}
                            </span>
                          </div>

                          <div className="relative pl-4 space-y-2.5">
                            {/* Vertical connector line */}
                            <div className="absolute left-[7px] top-2 bottom-2 w-0.5 bg-[#E5E7EB] dark:bg-neutral-800" />

                            {steps.map((st) => (
                              <div key={st.id} className="relative flex items-start gap-2">
                                {/* Timeline Node */}
                                <div 
                                  className={cn(
                                    "absolute -left-4 w-4 h-4 rounded-full flex items-center justify-center text-white shrink-0 z-10 transition-all",
                                    st.completed 
                                      ? "bg-[#C22424] shadow-2xs" 
                                      : st.active
                                      ? "bg-white dark:bg-[#141414] border-2 border-[#C22424] text-[#C22424]"
                                      : "bg-neutral-100 dark:bg-neutral-800 border border-neutral-300 dark:border-neutral-700 text-neutral-400"
                                  )}
                                >
                                  {st.completed ? (
                                    <Check className="w-2.5 h-2.5 stroke-[3]" />
                                  ) : st.active ? (
                                    <span className="w-1 h-1 rounded-full bg-[#C22424] animate-ping" />
                                  ) : (
                                    <span className="w-1 h-1 rounded-full bg-neutral-300 dark:bg-neutral-600" />
                                  )}
                                </div>

                                <div className="min-w-0 flex-1 pl-1">
                                  <div className="flex items-center justify-between gap-2">
                                    <span className={cn(
                                      "text-[11px] font-bold leading-tight",
                                      st.completed || st.active ? "text-[#111827] dark:text-white" : "text-[#6B7280] dark:text-neutral-500"
                                    )}>
                                      {st.title}
                                    </span>
                                    <span className="text-[10px] text-[#6B7280] dark:text-neutral-400 shrink-0 font-medium">
                                      {st.time}
                                    </span>
                                  </div>
                                  <p className="text-[10px] text-[#6B7280] dark:text-neutral-400 leading-snug mt-0.5">
                                    {st.desc}
                                  </p>
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>

                        {/* Broker Support Button */}
                        <div className="pt-0.5">
                          <a
                            href="tel:+919916416995"
                            onClick={(e) => e.stopPropagation()}
                            className="w-full py-1.5 px-2.5 bg-neutral-50 hover:bg-neutral-100 dark:bg-neutral-800 dark:hover:bg-neutral-700 text-neutral-700 dark:text-neutral-200 border border-[#E5E7EB] dark:border-neutral-700 rounded-lg font-semibold text-[10px] flex items-center justify-center gap-1.5 transition-all no-underline"
                          >
                            <PhoneCall className="w-3 h-3 text-[#C22424]" />
                            <span>Broker Desk: +91 99164 16995</span>
                          </a>
                        </div>
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </motion.div>
            );
          })}
        </div>
      )}
      {onLoadMore && (
        <button type="button" disabled={isLoading} onClick={onLoadMore}
          className="mx-auto block rounded-xl bg-[#C22424] px-5 py-3 text-sm font-semibold text-white disabled:opacity-60">
          {isLoading ? 'Loading…' : 'Load More Orders'}
        </button>
      )}
    </div>
  );
}

interface PlacedOrdersProps {
  forceMerchantView?: boolean;
  offlineOnly?: boolean;
}

export default function PlacedOrders({ forceMerchantView, offlineOnly = false }: PlacedOrdersProps = {}) {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const role = localStorage.getItem('userRole') || 'admin';
  const portalParam = searchParams.get('portal');

  // Stricter merchant view detection:
  // If forceMerchantView is true, OR route is /my-orders, OR role is merchant, OR portal param is merchant
  const isMerchant = Boolean(
    forceMerchantView ||
    location.pathname === '/my-orders' ||
    role === 'merchant' ||
    portalParam === 'merchant'
  );
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [currentPlacedOrders, setCurrentPlacedOrders] = useState<any[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [supplierFilter, setSupplierFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'arrived' | 'in_transit'>('all');
  const [sortOrder, setSortOrder] = useState<OrderPlacementSortDirection>('newest');
  const sortOrderRef = React.useRef<OrderPlacementSortDirection>('newest');
  const [showAutoSentBanner, setShowAutoSentBanner] = useState(false);
  const [offlineContactOrder, setOfflineContactOrder] = useState<any>(null);
  const [isOfflineOrderComposerOpen, setIsOfflineOrderComposerOpen] = useState(false);

  // Email Tracking states (Section 7, 10)
  const [selectedBuyerForLedger, setSelectedBuyerForLedger] = useState<string | null>(null);
  const [selectedOrderForTracking, setSelectedOrderForTracking] = useState<any | null>(null);
  const [selectedOrderForPortalSync, setSelectedOrderForPortalSync] = useState<any | null>(null);
  const [trackingRecordMap, setTrackingRecordMap] = useState<Record<string, any>>({});
  const [orderSearch, setOrderSearch] = useState('');
  const [emailFilter, setEmailFilter] = useState<'all' | 'queued' | 'sent_unconfirmed' | 'delivered' | 'bounced' | 'awaiting_ack' | 'acknowledged'>('all');
  const [retryingOrderEmail, setRetryingOrderEmail] = useState<string | null>(null);
  const [retryingOrderWhatsApp, setRetryingOrderWhatsApp] = useState<string | null>(null);

  const fetchTrackingRecords = async () => {
    try {
      const res = await fetchAdmin('/api/po-tracking?_path=/api/po-tracking', {
        headers: { 'x-requested-path': '/api/po-tracking' }
      });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.records)) {
          const map: Record<string, any> = {};
          data.records.forEach((r: any) => {
            if (r.orderId) map[r.orderId] = r;
          });
          setTrackingRecordMap(map);

          try {
            const raw = localStorage.getItem('placed_orders');
            if (raw) {
              const placed = JSON.parse(raw);
              let changed = false;
              const updated = placed.map((p: any) => {
                const trkRec = map[p.id];
                if (trkRec) {
                  const emailSent = Boolean(trkRec.status === 'Sent' || trkRec.gmailMessageId);
                  const emailFailed = Boolean(trkRec.status === 'Failed');
                  const waSent = Boolean(trkRec.whatsappSent || trkRec.whatsappMessageId || trkRec.whatsappStatus === 'Accepted' || trkRec.whatsappStatus === 'Delivered');
                  const waFailed = Boolean(trkRec.whatsappStatus === 'Failed');
                  const needsEmailUpdate = (emailSent && (!p.purchaseOrderSent || p.poEmailStatus !== 'Sent' || p.poEmailError)) || (emailFailed && p.poEmailStatus !== 'Failed');
                  const needsWaUpdate = (waSent && (!p.whatsappSent || p.whatsappStatus !== (trkRec.whatsappStatus || 'Accepted') || p.whatsappError)) || (waFailed && p.whatsappStatus !== 'Failed');
                  if (needsEmailUpdate || needsWaUpdate) {
                    changed = true;
                    return {
                      ...p,
                      purchaseOrderSent: emailSent ? true : (emailFailed ? false : p.purchaseOrderSent),
                      purchaseOrderSentAt: trkRec.sentAt || p.purchaseOrderSentAt || (emailSent ? new Date().toISOString() : undefined),
                      poEmailStatus: emailSent ? 'Sent' : (emailFailed ? 'Failed' : p.poEmailStatus),
                      poEmailError: emailFailed ? (trkRec.error || p.poEmailError) : (emailSent ? null : p.poEmailError),
                      smtpMessageId: trkRec.gmailMessageId || p.smtpMessageId,
                      whatsappSent: waSent ? true : (waFailed ? false : p.whatsappSent),
                      whatsappStatus: trkRec.whatsappStatus || (waSent ? 'Accepted' : (waFailed ? 'Failed' : p.whatsappStatus)),
                      whatsappError: waFailed ? (trkRec.whatsappError || p.whatsappError) : (waSent ? null : p.whatsappError),
                      whatsappSentAt: trkRec.whatsappSentAt || p.whatsappSentAt || (waSent ? new Date().toISOString() : undefined),
                      whatsappMessageId: trkRec.whatsappMessageId || p.whatsappMessageId || (waSent ? 'sent' : undefined)
                    };
                  }
                }
                return p;
              });
              if (changed) {
                localStorage.setItem('placed_orders', JSON.stringify(updated));
                setCurrentPlacedOrders(getValidDeduplicatedPlacedOrders(updated));
              }
            }
          } catch {}
        }
      }
    } catch (e) {
      console.warn("Could not fetch PO email tracking records:", e);
    }
  };

  useEffect(() => {
    // Cancel a superseded mount before starting a network request.
    let active = true;
    queueMicrotask(() => { if (active) void fetchTrackingRecords(); });
    return () => { active = false; };
  }, []);

  const [isCheckingBounces, setIsCheckingBounces] = useState(false);
  const handleCheckBounces = async () => {
    setIsCheckingBounces(true);
    try {
      const res = await fetchAdmin('/api/po-tracking/check-bounces');
      const data = await res.json();
      await fetchTrackingRecords();
      setToastMessage(`Gmail mailbox scan complete. Bounces updated: ${data.bouncesFound || 0}`);
    } catch (err) {
      setToastMessage("Failed to check Gmail for bounce notices.");
    } finally {
      setIsCheckingBounces(false);
    }
  };

  const handleRetryEmail = async (order: any, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    if (!order || !order.id) return;
    if (isOfflinePlacedOrder(order)) {
      setOfflineContactOrder(order);
      return;
    }


    setRetryingOrderEmail(order.id);
    try {
      const supplierName = sanitizeSupplierName(order.supplier || (order.originalOrders && order.originalOrders[0]?.supplier), 'Direct Mill');
      const supplierProfile = resolveSupplierProfile(supplierName);
      const poRecipient = (order.sellerEmail || supplierProfile.email || '').trim();

      if (!poRecipient || !isAuthenticSupplierEmail(poRecipient)) {
        const errorMsg = `Cannot send PO email: No valid authentic email configured for supplier "${supplierName}". Please configure an authentic email in Supplier Settings.`;
        const emailValidationFailure = {
          poEmailStatus: 'Failed' as const,
          poEmailError: errorMsg,
          purchaseOrderSent: false
        };
        await setCollectionDoc('placed_orders', order.id, emailValidationFailure);
        setCurrentPlacedOrders(prev => prev.map(o => o.id === order.id ? { ...o, ...emailValidationFailure } : o));
        alert(errorMsg);
        return;
      }

      const subOrders = order.originalOrders && Array.isArray(order.originalOrders) && order.originalOrders.length > 0
        ? order.originalOrders
        : [{
            id: order.id,
            buyer: order.buyer || 'Valued Merchant',
            product: order.product || order.brand || "KESHAR KALI",
            qty: parseFloat(order.qty || '80'),
            rate: parseFloat(order.rate || '8400') || 8400,
            date: order.date || new Date(),
            loadingDays: order.loadingDays !== undefined ? order.loadingDays : 0,
            unloadingPoint: order.unloadingPoint || 'shop',
            remarks: order.remarks || ''
          }];

      const emailHtml = generateSupplierPOEmailHtml(supplierName, order, subOrders);
      const poSender = order.companyEmail || localStorage.getItem('companyEmail') || 'nani@tejasc.in';
      const poSubject = `Tejas Canvassing: Purchase Order #${order.id} - ${supplierName}`;

      const durableRes = await retryDurableOrderNotifications({
        orderId: order.id,
        poNumber: order.id,
        channel: 'email',
        forceResendEmail: true,
        emailRequest: {
          to: poRecipient,
          from: poSender,
          subject: poSubject,
          html: emailHtml,
          supplierName,
          poNumber: order.id,
        },
      });

      const emailOutcome = durableRes.emailResult;
      const isEmailSent = Boolean(emailOutcome && emailOutcome.status === 'Sent');
      const isEmailSimulated = Boolean(emailOutcome && emailOutcome.status === 'Simulated');

      if (isEmailSimulated) {
        const emailDryRunFields = {
          purchaseOrderSent: false,
          poEmailStatus: 'Simulated' as const,
          poEmailDryRun: true,
          poEmailError: null,
          lastEmailDispatchedAt: new Date().toISOString(),
          smtpMessageId: emailOutcome?.messageId || null,
        };
        setCurrentPlacedOrders(prev => prev.map(o => o.id === order.id ? { ...o, ...emailDryRunFields } : o));
      } else if (isEmailSent) {
        const nowIso = new Date().toISOString();
        const emailSuccessFields = {
          purchaseOrderSent: true,
          // Preserve original purchaseOrderSentAt and NEVER overwrite officialPlacedAt / placedAt / createdAt
          purchaseOrderSentAt: order.purchaseOrderSentAt || nowIso,
          lastEmailDispatchedAt: nowIso,
          poEmailStatus: 'Sent' as const,
          poEmailError: null,
          smtpMessageId: emailOutcome?.messageId || order.smtpMessageId || null,
          sellerEmail: poRecipient
        };
        await runPlacedOrderTransaction(order.id, (currentDoc) => ({
          updateFields: {
            ...emailSuccessFields,
            purchaseOrderSentAt: currentDoc?.purchaseOrderSentAt || emailSuccessFields.purchaseOrderSentAt,
          }
        }));
        setCurrentPlacedOrders(prev => prev.map(o => o.id === order.id ? { ...o, ...emailSuccessFields } : o));
        fetchTrackingRecords();
      } else {
        let errorMsg = emailOutcome?.error || durableRes.error || 'Live email transmission failed.';
        if (errorMsg.toLowerCase().includes('unauthorized') || errorMsg.toLowerCase().includes('admin privileges') || durableRes.httpStatus === 401) {
          errorMsg = 'Admin authentication required. Please sign in with an authorized Admin account to dispatch purchase orders.';
        }

        // Concurrency guard in atomic transaction: Do NOT overwrite a newer successful Sent state with a delayed failure
        const txnRes = await runPlacedOrderTransaction(order.id, (currentDoc) => {
          return applyEmailFailureGuard(currentDoc, errorMsg);
        });

        if (!txnRes?.aborted) {
          const emailFailureFields = {
            purchaseOrderSent: false,
            poEmailStatus: 'Failed' as const,
            poEmailError: errorMsg
          };
          setCurrentPlacedOrders(prev => prev.map(o => o.id === order.id ? { ...o, ...emailFailureFields } : o));
          alert(`PO Email Retry Failed: ${errorMsg}`);
        } else {
          console.warn(`[PO Email Retry] Guarded against delayed failure overwrite in transaction: order ${order.id} is already in Sent state.`);
        }
      }
    } catch (err: any) {
      console.error('Error retrying PO email:', err);
      let errorMsg = err.message || 'PO email dispatch error';
      if (errorMsg.toLowerCase().includes('unauthorized') || errorMsg.toLowerCase().includes('admin privileges')) {
        errorMsg = 'Admin authentication required. Please sign in with an authorized Admin account to dispatch purchase orders.';
      }

      // Concurrency guard in atomic transaction: Do NOT overwrite a newer successful Sent state with a delayed exception
      const txnRes = await runPlacedOrderTransaction(order.id, (currentDoc) => {
        return applyEmailFailureGuard(currentDoc, errorMsg);
      }).catch(() => null);

      if (!txnRes?.aborted) {
        const emailFailureFields = {
          purchaseOrderSent: false,
          poEmailStatus: 'Failed' as const,
          poEmailError: errorMsg
        };
        setCurrentPlacedOrders(prev => prev.map(o => o.id === order.id ? { ...o, ...emailFailureFields } : o));
        alert(`PO Email Retry Failed: ${errorMsg}`);
      } else {
        console.warn(`[PO Email Retry] Guarded against delayed exception overwrite in transaction: order ${order.id} is already in Sent state.`);
      }
    } finally {
      setRetryingOrderEmail(null);
    }
  };

  const handleRetryWhatsApp = async (order: any, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    if (!order || !order.id) return;
    if (isOfflinePlacedOrder(order)) {
      setOfflineContactOrder(order);
      return;
    }


    setRetryingOrderWhatsApp(order.id);
    try {
      const subs = order.originalOrders && Array.isArray(order.originalOrders) && order.originalOrders.length > 0
        ? order.originalOrders
        : [order];

      const whatsappRetryPayloads = subs.map((sub: any) => {
        const buyerName = (sub.buyer || order.buyer || '').trim();
        const prof = buyerName ? resolveBuyerProfile(buyerName) : null;
        const rawPhone = String(sub.phone || (prof ? prof.phone : '') || '').replace(/\D/g, '');
        let targetPhone = '';
        if (rawPhone.length === 10) targetPhone = `91${rawPhone}`;
        else if (rawPhone.length === 12 && rawPhone.startsWith('91')) targetPhone = rawPhone;

        const brand = (sub.brand || sub.product || order.brand || order.product || 'Rice').replace(/\(\d+.*$/, '').trim();
        const qty = String(parseFloat(sub.qty || order.qty || 0) || sub.qty || order.qty || '');
        const rate = String(parseFloat(sub.rate || order.rate || 0) || sub.rate || order.rate || '');

        return {
          to: targetPhone,
          buyerName: buyerName || 'Valued Buyer',
          brand,
          qty,
          rate,
          poNumber: order.id,
          subOrderId: sub.id,
          supplierSubOrderNo: sub.supplierSubOrderNo,
          subOrderNo: sub.subOrderNo,
          buyerRequestNo: sub.buyerRequestNo,
          orderNo: sub.orderNo,
        };
      });

      const durableRes = await retryDurableOrderNotifications({
        orderId: order.id,
        poNumber: order.id,
        channel: 'whatsapp',
        whatsappRequests: whatsappRetryPayloads,
      });

      if (durableRes.httpStatus === 401 || durableRes.httpStatus === 403 || (durableRes.error && durableRes.whatsappResults.length === 0)) {
        throw new Error(durableRes.error || 'Admin authentication required to retry WhatsApp notifications.');
      }

      const updatedSubsOutcomes = subs.map((sub: any) => {
        const stableKey = getSubOrderStableKey(sub);
        const match = durableRes.whatsappResults.find(
          (w) =>
            (sub.id && w.subOrderId === sub.id) ||
            (sub.supplierSubOrderNo && w.supplierSubOrderNo === sub.supplierSubOrderNo) ||
            w.jobId?.endsWith(`__${stableKey}`)
        );
        if (!match) {
          const alreadyOk = sub.whatsappStatus === 'Delivered' || sub.whatsappStatus === 'Accepted' || sub.whatsappSent;
          return {
            stableKey,
            subId: sub.id || null,
            supplierSubOrderNo: sub.supplierSubOrderNo || null,
            subOrderNo: sub.subOrderNo || null,
            buyerRequestNo: sub.buyerRequestNo || null,
            orderNo: sub.orderNo || null,
            phone: sub.phone || '',
            whatsappSent: alreadyOk,
            whatsappStatus: alreadyOk ? (sub.whatsappStatus || 'Accepted') : ('Failed' as const),
            whatsappError: alreadyOk ? undefined : (durableRes.error || 'No retry outcome recorded'),
            whatsappMessageId: sub.whatsappMessageId,
            whatsappSentAt: sub.whatsappSentAt,
          };
        }

        const isSimulated = match.status === 'Simulated';
        const isAccepted = !isSimulated && (match.status === 'Accepted' || match.status === 'Sent' || match.status === 'Delivered' || match.status === 'Read');
        const mappedStatus =
          isSimulated
            ? ('Simulated' as const)
            : match.status === 'Delivered' || match.status === 'Read'
            ? ('Delivered' as const)
            : isAccepted
            ? ('Accepted' as const)
            : ('Failed' as const);

        return {
          stableKey,
          subId: sub.id || null,
          supplierSubOrderNo: sub.supplierSubOrderNo || null,
          subOrderNo: sub.subOrderNo || null,
          buyerRequestNo: sub.buyerRequestNo || null,
          orderNo: sub.orderNo || null,
          phone: match.recipient || sub.phone || '',
          whatsappSent: isAccepted,
          whatsappStatus: mappedStatus,
          whatsappError: (isAccepted || isSimulated) ? undefined : (match.error || 'WhatsApp notification failed'),
          whatsappMessageId: match.messageId || sub.whatsappMessageId,
          whatsappSentAt: isAccepted ? (sub.whatsappSentAt || new Date().toISOString()) : sub.whatsappSentAt,
        };
      });

      // Atomic transaction: Read fresh document inside transaction, match sub-orders strictly by stable unique ID,
      // and update notification outcomes without overwriting concurrent sub-order modifications.
      const txnResult = await runPlacedOrderTransaction(order.id, (currentDoc) => {
        const latestOriginalOrders = (currentDoc && Array.isArray(currentDoc.originalOrders) && currentDoc.originalOrders.length > 0)
          ? currentDoc.originalOrders
          : (order.originalOrders || subs);

        const { mergedSubOrders, overallWaStatus, overallWaError } = mergeSubOrderNotificationOutcomes(
          latestOriginalOrders,
          updatedSubsOutcomes,
          currentDoc
        );

        const isWaDryRun = durableRes.whatsappResults.length > 0 && durableRes.whatsappResults.every((w) => w.status === 'Simulated');
        const waNotificationFields = {
          originalOrders: mergedSubOrders,
          whatsappSent: isWaDryRun ? false : (overallWaStatus === 'Delivered' || overallWaStatus === 'Accepted'),
          whatsappStatus: isWaDryRun ? ('Simulated' as const) : overallWaStatus,
          whatsappDryRun: isWaDryRun,
          whatsappError: isWaDryRun ? null : overallWaError,
          whatsappSentAt: (!isWaDryRun && (overallWaStatus === 'Delivered' || overallWaStatus === 'Accepted'))
            ? (currentDoc?.whatsappSentAt || order.whatsappSentAt || new Date().toISOString())
            : (currentDoc?.whatsappSentAt || order.whatsappSentAt || null)
        };

        return { 
          updateFields: waNotificationFields, 
          result: { 
            waNotificationFields, 
            anySubFailed: overallWaStatus === 'Failed', 
            overallWaError 
          } 
        };
      });

      const committedUpdate = txnResult?.result?.waNotificationFields || {
        originalOrders: subs,
        whatsappSent: false,
        whatsappStatus: 'Failed' as const,
        whatsappError: 'Could not complete atomic transaction'
      };

      setCurrentPlacedOrders(prev => prev.map(o => o.id === order.id ? { ...o, ...committedUpdate } : o));

      try {
        const saved = JSON.parse(localStorage.getItem('placed_orders') || '[]');
        const updatedSaved = saved.map((o: any) => o.id === order.id ? { ...o, ...committedUpdate } : o);
        localStorage.setItem('placed_orders', JSON.stringify(updatedSaved));
      } catch {}

      if (txnResult?.result?.anySubFailed && txnResult?.result?.overallWaError) {
        let friendlyMsg = txnResult.result.overallWaError;
        if (friendlyMsg.toLowerCase().includes('unauthorized') || friendlyMsg.toLowerCase().includes('admin privileges')) {
          friendlyMsg = 'Admin authentication required. Please sign in with an authorized Admin account to dispatch customer WhatsApp notifications.';
        }
        alert(`Customer WhatsApp Retry issue: ${friendlyMsg}`);
      }
    } catch (err: any) {
      console.error('Error retrying WhatsApp:', err);
      let errorMsg = err.message || 'WhatsApp dispatch error';
      if (errorMsg.toLowerCase().includes('unauthorized') || errorMsg.toLowerCase().includes('admin privileges')) {
        errorMsg = 'Admin authentication required. Please sign in with an authorized Admin account to dispatch customer WhatsApp notifications.';
      }

      // Concurrency guard in atomic transaction: Do NOT overwrite a newer successful Accepted/Delivered state with a delayed exception
      await runPlacedOrderTransaction(order.id, (currentDoc) => {
        return applyWhatsAppFailureGuard(currentDoc, errorMsg);
      }).catch(() => null);

      alert(`Customer WhatsApp Retry Failed: ${errorMsg}`);
    } finally {
      setRetryingOrderWhatsApp(null);
    }
  };

  // Delete whole placed orders modal states
  const [isDeleteAllModalOpen, setIsDeleteAllModalOpen] = useState(false);
  const [deletePassword, setDeletePassword] = useState('');
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [isDeletingAll, setIsDeletingAll] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  useEffect(() => {
    if (localStorage.getItem('just_placed_order') === 'true') {
      setShowAutoSentBanner(true);
      localStorage.removeItem('just_placed_order');
    }
  }, []);

  // Automatic Self-Healing Cleanup for accidentally cascaded sub-orders (e.g. BRI-0007 inheriting bill 1300 from BRI-0006)
  useEffect(() => {
    const cleanupGhostSubOrders = async () => {
      try {
        const cleanupKey = 'cleanup_duplicate_1300_suborders_done_v4';
        if (sessionStorage.getItem(cleanupKey)) return;

        const rawPlaced = localStorage.getItem('placed_orders');
        if (!rawPlaced) return;
        const orders = JSON.parse(rawPlaced);
        if (!Array.isArray(orders)) return;

        let hadModifications = false;
        const modifiedOrders = orders.map((order: any) => {
          if (!order.originalOrders || !Array.isArray(order.originalOrders) || order.originalOrders.length <= 1) {
            return order;
          }

          // Check if multiple sub-orders in the same batch duplicate the exact same bill number (e.g. 1300)
          const billCounts: { [b: string]: number } = {};
          order.originalOrders.forEach((sub: any) => {
            const b = (sub.billNo || sub.actualSupplierBillNo || '').trim();
            if (b) billCounts[b] = (billCounts[b] || 0) + 1;
          });

          const duplicatedBills = Object.keys(billCounts).filter(b => billCounts[b] > 1);
          if (duplicatedBills.length === 0) return order;

          hadModifications = true;
          const seenBills = new Set<string>();
          const cleanedSubs = order.originalOrders.map((sub: any, sIdx: number) => {
            const bill = (sub.billNo || sub.actualSupplierBillNo || '').trim();
            if (!bill || !duplicatedBills.includes(bill)) return sub;

            if (!seenBills.has(bill)) {
              // Keep the first sub-order that received the bill
              seenBills.add(bill);
              return sub;
            }

            // Subsequent sub-orders sharing this same bill are accidental cascades! Revert them!
            removeArrivalEntryForSubOrder(order.id, sub.id || sub.supplierSubOrderNo || `sub-${sIdx}`, bill, sub.buyer);
            const { actualSupplierBillNo, billNo, arrivedAt, arrivedQty, settledRate, lh, lhPerQtl, lhAccepted, ...rest } = sub;
            return {
              ...rest,
              isArrived: false,
              status: 'Approved'
            };
          });

          const remainingArrived = cleanedSubs.filter((s: any) => s.isArrived === true || s.status === 'Arrived').length;
          return {
            ...order,
            status: remainingArrived === cleanedSubs.length ? 'Arrived' : (remainingArrived > 0 ? 'In Transit' : 'Approved'),
            progress: remainingArrived === 0 ? 50 : Math.round((remainingArrived / cleanedSubs.length) * 100),
            originalOrders: cleanedSubs
          };
        });

        if (hadModifications) {
          localStorage.setItem('placed_orders', JSON.stringify(modifiedOrders));
          setCurrentPlacedOrders(modifiedOrders);
          sessionStorage.setItem(cleanupKey, 'true');
          modifiedOrders.forEach((o: any) => {
            setCollectionDoc('placed_orders', o.id, o).catch(() => {});
          });
        } else {
          sessionStorage.setItem(cleanupKey, 'true');
        }
      } catch (e) {
        console.warn("Auto cleanup ghost sub-orders error:", e);
      }
    };

    cleanupGhostSubOrders();
  }, []);

  const ordersInView = React.useMemo(
    () => offlineOnly ? currentPlacedOrders.filter((order) => isOfflinePlacedOrder(order)) : currentPlacedOrders,
    [currentPlacedOrders, offlineOnly],
  );

  const totalVolumeAll = React.useMemo(() => {
    return ordersInView.reduce((sum, ord) => {
      return sum + getPlacedOrderVolume(ord);
    }, 0);
  }, [ordersInView]);

  const totalValueAll = React.useMemo(() => {
    return ordersInView.reduce((sum, ord) => {
      return sum + calculateGroupedPoTotalAmount(ord);
    }, 0);
  }, [ordersInView]);

  const allSuppliers = React.useMemo(() => {
    const suppliersSet = new Set<string>();
    ordersInView.forEach(o => {
      if (o.supplier) {
        suppliersSet.add(o.supplier);
      }
      if (o.originalOrders && Array.isArray(o.originalOrders)) {
        o.originalOrders.forEach((sub: any) => {
          const s = sub.supplier || sub.seller;
          if (s) suppliersSet.add(s);
        });
      }
    });
    return Array.from(suppliersSet).filter(Boolean).sort();
  }, [ordersInView]);

  const counts = React.useMemo(() => {
    let arrived = 0;
    let inTransit = 0;
    ordersInView.forEach(o => {
      if (isOrderArrived(o)) {
        arrived++;
      } else {
        inTransit++;
      }
    });
    return {
      all: ordersInView.length,
      arrived,
      inTransit
    };
  }, [ordersInView]);

  const emailCounts = React.useMemo(() => {
    let queued = 0;
    let sentUnconfirmed = 0;
    let delivered = 0;
    let bounced = 0;
    let awaitingAck = 0;
    let acknowledged = 0;

    ordersInView.forEach(o => {
      const trk = trackingRecordMap[o.id];
      const status = trk?.status || (o.purchaseOrderSent ? 'Sent' : isOfflinePlacedOrder(o) ? (o.poEmailStatus || 'Not Sent') : 'Queued');
      const acked = Boolean(trk?.acknowledgedAt);

      if (status === 'Queued' || status === 'Sending') queued++;
      if (status === 'Sent' || status === 'Delivery unconfirmed') sentUnconfirmed++;
      if (status === 'Delivered') delivered++;
      if (status === 'Bounced/Failed') bounced++;
      if (!acked && (status === 'Sent' || status === 'Delivery unconfirmed' || status === 'Opened')) awaitingAck++;
      if (status === 'Acknowledged' || acked) acknowledged++;
    });

    return {
      all: ordersInView.length,
      queued,
      sentUnconfirmed,
      delivered,
      bounced,
      awaitingAck,
      acknowledged
    };
  }, [ordersInView, trackingRecordMap]);

  const filteredPlacedOrders = React.useMemo(() => {
    let list = ordersInView;

    // Arrived status filter
    if (statusFilter === 'arrived') {
      list = list.filter(o => isOrderArrived(o));
    } else if (statusFilter === 'in_transit') {
      list = list.filter(o => !isOrderArrived(o));
    }

    // Email Tracking status filter (Section 10)
    if (emailFilter !== 'all') {
      list = list.filter(o => {
        const trk = trackingRecordMap[o.id];
        const status = trk?.status || (o.purchaseOrderSent ? 'Sent' : isOfflinePlacedOrder(o) ? (o.poEmailStatus || 'Not Sent') : 'Queued');
        const acked = Boolean(trk?.acknowledgedAt);

        if (emailFilter === 'queued') {
          return status === 'Queued' || status === 'Sending';
        }
        if (emailFilter === 'sent_unconfirmed') {
          return status === 'Sent' || status === 'Delivery unconfirmed';
        }
        if (emailFilter === 'delivered') {
          return status === 'Delivered';
        }
        if (emailFilter === 'bounced') {
          return status === 'Bounced/Failed';
        }
        if (emailFilter === 'awaiting_ack') {
          return !acked && (status === 'Sent' || status === 'Delivery unconfirmed' || status === 'Opened');
        }
        if (emailFilter === 'acknowledged') {
          return status === 'Acknowledged' || acked;
        }
        return true;
      });
    }

    // Supplier filter
    if (supplierFilter !== 'all') {
      list = list.filter(o => {
        if (o.supplier && o.supplier.trim().toLowerCase() === supplierFilter.trim().toLowerCase()) {
          return true;
        }
        if (o.originalOrders && Array.isArray(o.originalOrders)) {
          return o.originalOrders.some((sub: any) => {
            const s = sub.supplier || sub.seller;
            return s && s.trim().toLowerCase() === supplierFilter.trim().toLowerCase();
          });
        }
        return false;
      });
    }
    const search = orderSearch.trim().toLowerCase();
    if (search) {
      const matches = (entry: any) => [
        entry.id, entry.poNumber, entry.supplier, entry.buyer, entry.product,
        entry.brand, entry.orderNo, entry.subOrderNo, entry.supplierSubOrderNo,
      ].some((value) => String(value ?? '').toLowerCase().includes(search));
      list = list.filter((order) =>
        matches(order) || (Array.isArray(order.originalOrders) && order.originalOrders.some(matches)) ||
        resolveGroupedPoNumber(order).toLowerCase().includes(search)
      );
    }
    return sortOrdersByPlacement(list, sortOrder);
  }, [ordersInView, statusFilter, emailFilter, supplierFilter, trackingRecordMap, sortOrder, orderSearch]);

  const [visibleCardCount, setVisibleCardCount] = useState(30);
  useEffect(() => {
    setVisibleCardCount(30);
  }, [statusFilter, emailFilter, supplierFilter, sortOrder, orderSearch]);

  const displayedPlacedOrders = React.useMemo(
    () => filteredPlacedOrders.slice(0, visibleCardCount),
    [filteredPlacedOrders, visibleCardCount]
  );

  // Modal states
  const [shareOrder, setShareOrder] = useState<any | null>(null);
  const [poOrder, setPoOrder] = useState<any | null>(null);
  const [a4PreviewOrder, setA4PreviewOrder] = useState<any | null>(null);
  const [a4PreviewSubOrders, setA4PreviewSubOrders] = useState<any[]>([]);
  const [arrivalConfirmOrder, setArrivalConfirmOrder] = useState<any | null>(null);
  const [arrivalTargetSubId, setArrivalTargetSubId] = useState<string | null>(null);
  const [arrivalQuantities, setArrivalQuantities] = useState<{[subId: string]: number}>({});
  const [arrivalRates, setArrivalRates] = useState<{[subId: string]: number}>({});
  const [actualSupplierBillNo, setActualSupplierBillNo] = useState<string>('');
  const [arrivalSupplierBillNos, setArrivalSupplierBillNos] = useState<{[subId: string]: string}>({});
  const [arrivalIncludedSubIds, setArrivalIncludedSubIds] = useState<{[subId: string]: boolean}>({});
  const [vehicleLhRate, setVehicleLhRate] = useState<string>('');
  const [vehicleLhAccepted, setVehicleLhAccepted] = useState<boolean>(true);

  // Lifting To Modal state
  const [liftingOrder, setLiftingOrder] = useState<any | null>(null);
  const [liftingShopName, setLiftingShopName] = useState<string>('');
  const [liftingBillNo, setLiftingBillNo] = useState<string>('');
  const [liftingQtls, setLiftingQtls] = useState<string>('');
  const [liftingRate, setLiftingRate] = useState<string>('');
  const [liftingNotes, setLiftingNotes] = useState<string>('');
  const [isSavingLifting, setIsSavingLifting] = useState<boolean>(false);
  const [liftingScope, setLiftingScope] = useState<'whole' | 'suborders'>('whole');
  const [selectedSubOrderIds, setSelectedSubOrderIds] = useState<string[]>([]);

  // Miller Attached Bill Viewer Modal
  const [viewingMillerBill, setViewingMillerBill] = useState<{ isOpen: boolean; photoUrl: string; title: string; poNo?: string; billNo?: string } | null>(null);

  // Order Correction & Audit Change Logs modals
  const [editingCorrectionOrder, setEditingCorrectionOrder] = useState<any | null>(null);
  const [changeLogsOrder, setChangeLogsOrder] = useState<any | null>(null);
  const isVerifiedAdmin = !isMerchant && getVerifiedUserRole() === 'admin';

  // Form / Action states
  const [isCopied, setIsCopied] = useState(false);
  const [isMailCopied, setIsMailCopied] = useState(false);
  const [shareMessage, setShareMessage] = useState('');

  // PO email form states
  const [poSender, setPoSender] = useState(() => {
    const stored = localStorage.getItem('companyEmail') || localStorage.getItem('userEmail');
    if (stored && stored !== 'nani@tejasc.in' && stored !== 'nani@tejasc.in') {
      return stored;
    }
    return 'nani@tejasc.in';
  });
  const [poRecipient, setPoRecipient] = useState('');
  const [poSubject, setPoSubject] = useState('');
  const [isSendingPO, setIsSendingPO] = useState(false);
  const [poLogs, setPoLogs] = useState<string[]>([]);
  const [sendingSuccess, setSendingSuccess] = useState(false);

  // Sort permanently by immutable original placement time (newest first);
  // NEVER re-sort on email/WhatsApp resend or order/ledger edits.
  const sortNewestFirst = (arr: any[]) => sortOrdersNewestPlacementFirst(arr);

  const buildMerchantOrders = (
    placedList: any[], 
    procList: any[], 
    arrivalList: any[], 
    merchantName: string,
    merchantEmail: string,
    merchantUserId: string
  ) => {
    const normMerchant = (merchantName || '').trim().toLowerCase();
    const normEmail = (merchantEmail || '').trim().toLowerCase();
    const normUid = (merchantUserId || '').trim().toLowerCase();

    const activeBuyer = resolveActiveBuyerProfile();
    const activeBuyerName = (activeBuyer?.name || '').trim().toLowerCase();
    const activeBuyerUser = (activeBuyer?.username || '').trim().toLowerCase();
    const activeBuyerPhone = (activeBuyer?.phone || localStorage.getItem('userPhone') || '').replace(/\D/g, '');

    const isMerchantMatch = (item: any) => {
      if (!item) return false;
      const b = String(item.buyer || item.buyerName || '').trim().toLowerCase();
      const em = String(item.buyerEmail || item.email || item.companyEmail || '').trim().toLowerCase();
      const uid = String(item.userId || item.buyerId || '').trim().toLowerCase();
      const buyerIdsArr = Array.isArray(item.buyerIds)
        ? item.buyerIds.map((x: any) => String(x || '').trim().toLowerCase()).filter(Boolean)
        : [];
      const callerIds = Array.from(new Set([
        normUid,
        activeBuyer?.id ? String(activeBuyer.id).trim().toLowerCase() : '',
      ].filter(Boolean)));
      const ph = String(item.phone || item.customerPhone || item.recipientPhone || '').replace(/\D/g, '');

      // Enforce immutable ID isolation when explicit buyerId/userId exists so sibling
      // sub-orders in grouped POs never leak via substring names or shared phone numbers.
      if (uid && callerIds.length > 0) {
        return callerIds.includes(uid);
      }
      if (callerIds.length > 0 && buyerIdsArr.length > 0 && !item.originalOrders) {
        return buyerIdsArr.some((id: string) => callerIds.includes(id));
      }
      if (normEmail && em && em === normEmail) return true;
      if (activeBuyerPhone && ph && ph.length >= 7 && activeBuyerPhone.length >= 7) {
        if (ph === activeBuyerPhone || ph.endsWith(activeBuyerPhone) || activeBuyerPhone.endsWith(ph)) return true;
      }

      const targetNames = [normMerchant, activeBuyerName, activeBuyerUser].filter(Boolean);
      for (const tName of targetNames) {
        if (b === tName) return true;
        if (tName.length >= 3 && b.includes(tName)) return true;
        if (b.length >= 3 && tName.includes(b)) return true;
      }
      return false;
    };

    const deletedPlacedSet = getDeletedPlacedOrderIds();
    const isDeleted = (id: any) => {
      if (!id) return false;
      const norm = String(id).trim().toLowerCase().replace(/^#/, '');
      return deletedPlacedSet.has(norm);
    };

    const isCleared = (localStorage.getItem('cleared_placed_orders') === 'true' || localStorage.getItem('placed_orders_cleared_all') === 'true');

    const isApprovedStatus = (s: any) => {
      const norm = String(s || '').trim().toLowerCase();
      return (
        norm === 'approved' ||
        norm === 'accepted' ||
        norm === 'awaiting settlement' ||
        norm === 'confirmed' ||
        norm === 'in transit' ||
        norm === 'dispatched' ||
        norm === 'arrived' ||
        norm === 'unloaded' ||
        norm === 'delivered' ||
        norm === 'completed'
      );
    };

    const filterIgnored = (list: any[]) => (list || []).filter(
      (o: any) => o && 
        o.id !== 'ORD-TC-1024' && 
        !String(o.id).startsWith('#ORD-99') && 
        !String(o.id).startsWith('TC-0000') && 
        !isDeleted(o.id) &&
        o.status !== 'Draft Order' && 
        o.status !== 'Rejected'
    );

    const validPlaced = normalizePlacedOrdersSequential(filterIgnored(placedList).filter((o: any) => !isDeleted(o?.id)));
    const validProc = (procList || []).filter(
      (o: any) => o && 
        o.id !== 'ORD-TC-1024' && 
        !String(o.id).startsWith('#ORD-99') && 
        !String(o.id).startsWith('TC-0000') && 
        !isDeleted(o.id) &&
        o.status !== 'Draft Order' && 
        o.status !== 'Rejected'
    );

    // Map batch live tracking statuses by sub-order ID
    const batchStatusMap = new Map<string, any>();
    validPlaced.forEach((p: any) => {
      if (!p) return;
      if (p.originalOrders && Array.isArray(p.originalOrders)) {
        p.originalOrders.forEach((sub: any) => {
          if (sub && sub.id) {
            const subKey = String(sub.id).trim().toLowerCase().replace(/^#/, '');
            batchStatusMap.set(subKey, {
              parentBatchId: p.id,
              status: p.status || 'Approved',
              progress: p.progress || 35,
              supplier: p.supplier || sub.supplier,
              billNo: p.billNo || sub.billNo,
              origin: p.origin || 'Mill Dispatch Hub',
              destination: sub.destination || sub.unloadingPoint || p.destination,
              arrivalHistory: p.arrivalHistory,
              loadingDays: p.loadingDays !== undefined ? p.loadingDays : sub.loadingDays,
            });
          }
        });
      }
    });

    const results: any[] = [];
    const addedKeys = new Set<string>();

    // 1. Direct procurement requests (placed from store/bag/cart)
    validProc.forEach((proc: any) => {
      if (!proc || !proc.id) return;
      const key = String(proc.id).trim().toLowerCase().replace(/^#/, '');
      if (isMerchantMatch(proc)) {
        const batchInfo = batchStatusMap.get(key);
        const isApproved = isApprovedStatus(proc.status) || Boolean(batchInfo);
        const effectiveStatus = batchInfo?.status || (isApproved ? (proc.status || 'Approved') : 'Pending Approval');
        const effectiveProgress = batchInfo?.progress || (isApproved ? 35 : 15);

        const orderObj = {
          ...proc,
          status: effectiveStatus,
          progress: effectiveProgress,
          supplier: batchInfo?.supplier || proc.supplier || 'Direct Mill',
          billNo: batchInfo?.billNo || proc.billNo || proc.id,
          origin: batchInfo?.origin || proc.origin || 'Mill Dispatch Hub',
          destination: batchInfo?.destination || proc.destination || proc.address || 'APMC Yard, Bangalore',
          arrivalHistory: batchInfo?.arrivalHistory || proc.arrivalHistory,
          parentBatchId: batchInfo?.parentBatchId,
          originalOrders: proc.originalOrders && Array.isArray(proc.originalOrders) && proc.originalOrders.length > 0 ? proc.originalOrders : [proc],
        };
        results.push(orderObj);
        addedKeys.add(key);
      }
    });

    // 2. Placed orders: Extract ONLY merchant's own sub-orders from batches, or direct merchant orders
    validPlaced.forEach((placed: any) => {
      if (!placed || !placed.id) return;
      const isBatch = placed.isGroupedBatch || 
                      String(placed.id).startsWith('TC-') || 
                      String(placed.items || '').toLowerCase().includes('grouped orders') ||
                      placed.placedBy === 'admin';

      if (isBatch && placed.originalOrders && Array.isArray(placed.originalOrders)) {
        // DO NOT show the admin batch PO to the merchant!
        // Instead, extract any sub-orders belonging to this merchant
        placed.originalOrders.forEach((sub: any) => {
          if (!sub || !sub.id || isDeleted(sub.id)) return;
          const subKey = String(sub.id).trim().toLowerCase().replace(/^#/, '');
          if (addedKeys.has(subKey)) return;

          if (isMerchantMatch(sub)) {
            const subSupplier = placed.supplier || sub.supplier || 'Direct Mill';
            const subRef = sub.supplierSubOrderNo || resolveSubOrderNumber(sub, 0, subSupplier);
            results.push({
              id: sub.id,
              supplierSubOrderNo: subRef,
              subOrderNo: subRef,
              buyerRequestNo: sub.buyerRequestNo || sub.orderNo || sub.id,
              billNo: placed.billNo || subRef,
              items: sub.product || sub.items || 'Bulk Grain Lot',
              product: sub.product || sub.name,
              qty: sub.qty,
              rate: sub.rate || sub.price,
              total: sub.total || (Number(sub.qty || 0) * Number(sub.rate || 0)) || placed.total,
              buyer: sub.buyer || merchantName,
              supplier: subSupplier,
              status: placed.status || 'Approved',
              progress: placed.progress || 35,
              date: sub.date || placed.date || placed.createdAt || new Date().toISOString(),
              destination: sub.destination || sub.unloadingPoint || 'APMC Yard, Bangalore',
              origin: placed.origin || 'Mill Dispatch Hub',
              loadingDays: sub.loadingDays !== undefined ? sub.loadingDays : placed.loadingDays,
              parentBatchId: placed.id,
              originalOrders: [sub],
            });
            addedKeys.add(subKey);
          }
        });
      } else if (!isBatch && isMerchantMatch(placed)) {
        // Direct non-batch order placed by merchant
        const placedKey = String(placed.id).trim().toLowerCase().replace(/^#/, '');
        if (!addedKeys.has(placedKey)) {
          results.push(placed);
          addedKeys.add(placedKey);
        }
      }
    });

    // If an arrival entry exists in physical arrival sheet matching this order or parent batch, link it
    const mapped = results.map((o: any) => {
      const matchingArrival = (arrivalList || []).find(row => 
        row && row.purchaseOrderNo && (
          String(row.purchaseOrderNo).trim().toLowerCase().replace(/^#/, '') === String(o.id).trim().toLowerCase().replace(/^#/, '') ||
          (o.parentBatchId && String(row.purchaseOrderNo).trim().toLowerCase().replace(/^#/, '') === String(o.parentBatchId).trim().toLowerCase().replace(/^#/, ''))
        )
      );
      const obj = { ...o };
      if (matchingArrival?.billNo) {
        obj.billNo = matchingArrival.billNo;
      }
      const arrStatus = String(matchingArrival?.status || '').toLowerCase();
      if (arrStatus === 'arrived' || arrStatus === 'unloaded' || matchingArrival?.dateOfArrival) {
        obj.status = 'Arrived';
        obj.progress = 100;
      }
      return obj;
    });

    return sortNewestFirst(mapped);
  };

    const buildAdminOrders = (
    placedList: any[], 
    procList: any[], 
    arrivalList: any[]
  ) => {
    const deletedPlacedSet = getDeletedPlacedOrderIds();
    const isDeleted = (id: any) => {
      if (!id) return false;
      const norm = String(id).trim().toLowerCase().replace(/^#/, '');
      return deletedPlacedSet.has(norm);
    };

    const isCleared = (localStorage.getItem('cleared_placed_orders') === 'true' || localStorage.getItem('placed_orders_cleared_all') === 'true');

    const isApprovedStatus = (s: any) => {
      const norm = String(s || '').trim().toLowerCase();
      return (
        norm === 'approved' ||
        norm === 'accepted' ||
        norm === 'awaiting settlement' ||
        norm === 'confirmed' ||
        norm === 'in transit' ||
        norm === 'dispatched' ||
        norm === 'arrived' ||
        norm === 'unloaded' ||
        norm === 'delivered' ||
        norm === 'completed'
      );
    };

    const filterIgnored = (list: any[]) => (list || []).filter(
      (o: any) => {
        if (!o || !o.id) return false;
        if (o.id === 'ORD-TC-1024' || String(o.id).startsWith('#ORD-99') || String(o.id).startsWith('TC-0000')) return false;
        if (isDeleted(o.id)) return false;
        if (o.status === 'Pending Approval' || o.status === 'Draft Order' || o.status === 'Rejected') return false;
        return true;
      }
    );

    const validPlaced = normalizePlacedOrdersSequential(filterIgnored(placedList));

    let combined = [...validPlaced];

    const uniqueMap = new Map<string, any>();
    combined.forEach(item => {
      if (!item || !item.id) return;
      const normKey = String(item.id).trim().toLowerCase().replace(/^#/, '');
      if (isDeleted(normKey)) return;
      if (!uniqueMap.has(normKey)) {
        uniqueMap.set(normKey, item);
      }
    });

    let unique = Array.from(uniqueMap.values());

    const mappedUnique = unique.map((o: any) => {
      const matchingArrival = (arrivalList || []).find(row => 
        row && row.purchaseOrderNo && String(row.purchaseOrderNo).trim().toLowerCase().replace(/^#/, '') === String(o.id).trim().toLowerCase().replace(/^#/, '')
      );
      const obj = { ...o };
      const bNo = matchingArrival?.billNo || o.billNo;
      if (bNo) {
        obj.billNo = bNo;
      }
      return obj;
    });

    return sortNewestFirst(mappedUnique);
  };

  // Permanently delete a single placed order (both batch and constituent sub-orders)
  const handleDeleteSinglePlacedOrder = async (order: any, e?: React.MouseEvent) => {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    if (!order || !order.id) return;

    const displayId = String(order.id).trim().replace(/^#/, '');
    const isConfirmed = window.confirm(
      `Are you sure you want to permanently delete Placed Order #${displayId}?\n\nThis will remove it from Placed Orders and delete all associated records.`
    );
    if (!isConfirmed) return;

    setIsLoading(true);
    try {
      // 1. Gather all associated IDs (the main order ID and any sub-order IDs)
      const idsToDelete: string[] = [order.id, displayId, `#${displayId}`];
      if (Array.isArray(order.originalOrders)) {
        order.originalOrders.forEach((sub: any) => {
          if (sub?.id) {
            const subRaw = String(sub.id).trim();
            const subNorm = subRaw.replace(/^#/, '');
            idsToDelete.push(subRaw, subNorm, `#${subNorm}`);
          }
        });
      }

      const uniqueIdsToDelete = Array.from(new Set(idsToDelete.filter(Boolean)));

      // 2. Mark permanently in deleted sets
      addDeletedPlacedOrderIds(uniqueIdsToDelete);
      addDeletedProcurementIds(uniqueIdsToDelete);

      // 3. Delete from Firestore in placed_orders AND procurement_requests
      const deletePromises: Promise<any>[] = [];
      uniqueIdsToDelete.forEach(id => {
        deletePromises.push(deleteCollectionDoc('placed_orders', id).catch(() => {}));
        deletePromises.push(deleteCollectionDoc('procurement_requests', id).catch(() => {}));
      });
      await Promise.allSettled(deletePromises);

      // Purge corresponding details in Pending Loadings and Ledger across Firestore & LocalStorage
      await purgeOperationalAndLedgerRecords(uniqueIdsToDelete);

      // 4. Purge from localStorage placed_orders
      try {
        const rawPlaced = localStorage.getItem('placed_orders');
        if (rawPlaced) {
          const parsed = JSON.parse(rawPlaced);
          if (Array.isArray(parsed)) {
            const normDelSet = new Set(uniqueIdsToDelete.map(id => String(id).trim().toLowerCase().replace(/^#/, '')));
            const filtered = parsed.filter((item: any) => {
              if (!item || !item.id) return false;
              const itemNorm = String(item.id).trim().toLowerCase().replace(/^#/, '');
              if (normDelSet.has(itemNorm)) return false;
              if (Array.isArray(item.originalOrders)) {
                item.originalOrders = item.originalOrders.filter((sub: any) => {
                  const subNorm = String(sub?.id || '').trim().toLowerCase().replace(/^#/, '');
                  return !normDelSet.has(subNorm);
                });
                if (item.originalOrders.length === 0 && (String(item.id).startsWith('TC-') || item.isGroupedBatch)) {
                  return false;
                }
              }
              return true;
            });
            localStorage.setItem('placed_orders', JSON.stringify(filtered));
          }
        }
      } catch (e) {}

      // 5. Purge from localStorage procurement_requests
      try {
        const rawProc = localStorage.getItem('procurement_requests');
        if (rawProc) {
          const parsed = JSON.parse(rawProc);
          if (Array.isArray(parsed)) {
            const normDelSet = new Set(uniqueIdsToDelete.map(id => String(id).trim().toLowerCase().replace(/^#/, '')));
            const filtered = parsed.filter((item: any) => {
              const itemNorm = String(item?.id || '').trim().toLowerCase().replace(/^#/, '');
              return !normDelSet.has(itemNorm);
            });
            localStorage.setItem('procurement_requests', JSON.stringify(filtered));
          }
        }
      } catch (e) {}

      // 6. Update local state immediately
      const normDelSet = new Set(uniqueIdsToDelete.map(id => String(id).trim().toLowerCase().replace(/^#/, '')));
      setCurrentPlacedOrders(prev => prev.filter(o => {
        const oNorm = String(o?.id || '').trim().toLowerCase().replace(/^#/, '');
        return !normDelSet.has(oNorm);
      }));

      setToastMessage(`Placed order #${displayId} permanently deleted.`);
      setTimeout(() => setToastMessage(null), 4000);
    } catch (err) {
      console.error(`Failed to delete placed order #${displayId}:`, err);
      setToastMessage(`Error deleting order #${displayId}. Please try again.`);
      setTimeout(() => setToastMessage(null), 4000);
    } finally {
      setIsLoading(false);
    }
  };

  const handleDeleteWholePlacedOrders = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsDeletingAll(true);
    setPasswordError(null);

    const check = await verifyActionWithServer('delete_whole_placed_orders', deletePassword.trim());
    if (!check.success) {
      setPasswordError(check.error || 'Incorrect authorization password. Deletion cancelled.');
      setIsDeletingAll(false);
      return;
    }

    try {
      // 1. Gather all order IDs and sub-order IDs currently present in state
      const allIdsToDelete: string[] = [];
      currentPlacedOrders.forEach(o => {
        if (o?.id) allIdsToDelete.push(String(o.id).trim());
        if (Array.isArray(o?.originalOrders)) {
          o.originalOrders.forEach((sub: any) => {
            if (sub?.id) allIdsToDelete.push(String(sub.id).trim());
          });
        }
      });

      // 2. Fetch all cloud placed orders and cloud procurement requests
      const [cloudPlaced, cloudProcurements] = await Promise.all([
        getCollectionDocs('placed_orders').catch(() => []),
        getCollectionDocs('procurement_requests').catch(() => [])
      ]);

      (cloudPlaced || []).forEach((doc: any) => {
        if (doc?.id) allIdsToDelete.push(String(doc.id).trim());
        if (Array.isArray(doc?.originalOrders)) {
          doc.originalOrders.forEach((sub: any) => {
            if (sub?.id) allIdsToDelete.push(String(sub.id).trim());
          });
        }
      });

      const isApprovedStatus = (s: any) => {
        const norm = String(s || '').trim().toLowerCase();
        return (
          norm === 'approved' ||
          norm === 'accepted' ||
          norm === 'awaiting settlement' ||
          norm === 'confirmed' ||
          norm === 'in transit' ||
          norm === 'dispatched' ||
          norm === 'arrived' ||
          norm === 'unloaded' ||
          norm === 'delivered' ||
          norm === 'completed'
        );
      };

      // Also gather approved procurement requests from Firestore
      (cloudProcurements || []).forEach((p: any) => {
        if (p && isApprovedStatus(p.status) && p.id) {
          allIdsToDelete.push(String(p.id).trim());
        }
      });

      const uniqueIdsToDelete = Array.from(new Set(allIdsToDelete.filter(Boolean)));

      // 3. Persistently mark all IDs in deleted sets
      addDeletedPlacedOrderIds(uniqueIdsToDelete);
      addDeletedProcurementIds(uniqueIdsToDelete);

      // 4. Delete all documents in placed_orders and matching procurement_requests in Firestore
      const deletePromises: Promise<any>[] = [];
      (cloudPlaced || []).forEach((doc: any) => {
        if (doc?.id) deletePromises.push(deleteCollectionDoc('placed_orders', doc.id).catch(() => {}));
      });
      uniqueIdsToDelete.forEach(id => {
        deletePromises.push(deleteCollectionDoc('placed_orders', id).catch(() => {}));
        deletePromises.push(deleteCollectionDoc('procurement_requests', id).catch(() => {}));
      });
      await Promise.allSettled(deletePromises);

      // Purge all corresponding details in Pending Loadings and Ledger
      await purgeAllOperationalAndLedgerRecords();

      // 5. Clear local storage records
      localStorage.removeItem('placed_orders');
      localStorage.setItem('placed_orders', '[]');
      localStorage.setItem('placed_orders_cleared_all', 'true');
      localStorage.setItem('cleared_placed_orders', 'true');
      localStorage.removeItem('just_placed_order');

      // Purge approved procurements from local procurement_requests
      try {
        const savedProc = JSON.parse(localStorage.getItem('procurement_requests') || '[]');
        const normDelSet = new Set(uniqueIdsToDelete.map(id => String(id).trim().toLowerCase().replace(/^#/, '')));
        const remainingProc = savedProc.filter((p: any) => {
          const normId = String(p?.id || '').trim().toLowerCase().replace(/^#/, '');
          return !normDelSet.has(normId) && !isApprovedStatus(p?.status);
        });
        localStorage.setItem('procurement_requests', JSON.stringify(remainingProc));
      } catch (e) {}

      // Also mark pending loadings cleared flag so pending loadings reflects the wipe
      localStorage.setItem('pending_loadings_cleared_all', 'true');
      localStorage.setItem('cleared_pending_loadings', 'true');

      // 6. Clear local state
      setCurrentPlacedOrders([]);
      setIsDeleteAllModalOpen(false);
      setDeletePassword('');
      setShowPassword(false);
      setToastMessage('All placed orders have been permanently deleted.');
      setTimeout(() => setToastMessage(null), 4000);
    } catch (err) {
      console.error('Failed to wipe placed orders:', err);
      setPasswordError('Error deleting records from server. Please try again.');
    } finally {
      setIsDeletingAll(false);
    }
  };

  const [buyerAfter, setBuyerAfter] = useState<string | null>(null);
  const buyerRequest = React.useRef(0);
  const buyerSession = React.useRef('');
  const sessionKey = () => JSON.stringify([auth.currentUser?.uid, localStorage.getItem('userId')]);

  const loadOrders = async (
    forceRefresh = false,
    after: string | null = null,
    sortOrderOverride?: OrderPlacementSortDirection
  ) => {
    const activeSort: OrderPlacementSortDirection = sortOrderOverride ?? sortOrderRef.current;
    const request = ++buyerRequest.current;
    const loadStartedAt = perfStart();
    perfMark('placed_orders:load_start');
    try {
      // Verified Buyers use the server-side buyer projection (/api/buyer/my-orders) exclusively
      // so grouped PO documents never cross the Firestore wire with sibling buyers' private fields.
      if (isMerchant) {
        setIsLoading(true);
        let token: string | null = null;
        try {
          if (typeof auth.authStateReady === 'function') {
            await Promise.race([
              auth.authStateReady(),
              new Promise((r) => setTimeout(r, 1500)),
            ]).catch(() => {});
          }
          token = (await auth.currentUser?.getIdToken().catch(() => null)) || (await getValidAuthToken());
        } catch {}

        if (request !== buyerRequest.current) return;
        const session = sessionKey();
        const stillCurrent = () => request === buyerRequest.current && sessionKey() === session;
        if (session !== buyerSession.current) {
          buyerSession.current = session;
          setCurrentPlacedOrders([]);
          after = null;
        }
        if (!after) setBuyerAfter(null);
        if (token) {
          try {
            const url =
              '/api/buyer/my-orders?limit=50&sortOrder=' +
              encodeURIComponent(activeSort) +
              (after ? '&after=' + encodeURIComponent(after) : '');
            const res = await fetch(url, {
              headers: { Authorization: `Bearer ${token}` },
              cache: 'no-store',
            });
            if (!stillCurrent()) return;
            if (res.ok) {
              const payload = await res.json();
              if (!stillCurrent()) return;
              if (payload?.success && Array.isArray(payload.orders)) {
                setCurrentPlacedOrders(prev => after ? [...prev, ...payload.orders] : payload.orders);
                setBuyerAfter(payload.nextAfter ?? null);
                return;
              }
            }
            if (res.status === 401 || res.status === 403) {
              setBuyerAfter(null);
              setCurrentPlacedOrders([]);
              return;
            }
          } catch (apiErr) {
            console.warn('Buyer My Orders projection endpoint unavailable:', apiErr);
          }
        }
        if (!stillCurrent()) return;
        if (after) {
          setToastMessage('Could not load more orders. Please try again.');
          setTimeout(() => setToastMessage(null), 4000);
          return;
        }

        // Strict offline/startup fallback: own procurement_requests ONLY (never unscoped placed_orders)
        const uid = (auth.currentUser?.uid || localStorage.getItem('userId') || '').trim();
        const ownProcs = await getCollectionDocs('procurement_requests', false).catch(() => []);
        const filteredOwnProcs = (ownProcs || []).filter(
          (p: any) => p && uid && (String(p.buyerId || '') === uid || String(p.userId || '') === uid)
        );
        if (stillCurrent()) setCurrentPlacedOrders(sortOrdersByPlacement(filteredOwnProcs, activeSort));
        return;
      }

      const merchantName = (localStorage.getItem('userName') || '').trim().toLowerCase();
      const merchantEmail = (localStorage.getItem('userEmail') || '').trim().toLowerCase();
      const merchantUserId = (localStorage.getItem('userId') || '').trim().toLowerCase();

      const isCleared = localStorage.getItem('cleared_placed_orders') === 'true' || localStorage.getItem('placed_orders_cleared_all') === 'true';

      const savedPlaced = JSON.parse(localStorage.getItem('placed_orders') || '[]');
      const effectiveSavedPlaced = Array.isArray(savedPlaced) ? savedPlaced : [];

      // 1. Read local storage first for INSTANT local rendering (0ms delay)
      const savedProcurements = JSON.parse(localStorage.getItem('procurement_requests') || '[]');
      const localArrivals = JSON.parse(localStorage.getItem('arrival_entry_data_v4') || '[]');

      const localOrders = buildAdminOrders(effectiveSavedPlaced, savedProcurements, localArrivals);

      if (localOrders.length > 0) {
        setCurrentPlacedOrders(localOrders);
        setIsLoading(false);
      } else {
        setIsLoading(true);
      }

      // 2. Fetch Firestore documents via SWR cache by default (reusing Dashboard's live cache in 0ms;
      // forceRefresh=true is reserved for manual refresh and post-mutation sync).
      const [cloudPlacedRaw, cloudProcurementsRaw, cloudArrivals] = await Promise.all([
        getCollectionDocs('placed_orders', forceRefresh).catch(() => []),
        getCollectionDocs('procurement_requests', forceRefresh).catch(() => []),
        getCollectionDocs('arrival_entries', forceRefresh).catch(() => [])
      ]);

      if (cloudPlacedRaw && cloudPlacedRaw.length > 0) {
        try {
          localStorage.removeItem('cleared_placed_orders');
          localStorage.removeItem('placed_orders_cleared_all');
        } catch (e) {}
      }

      const deletedPlacedSet = getDeletedPlacedOrderIds();
      const isDeleted = (id: any) => {
        if (!id) return false;
        const norm = String(id).trim().toLowerCase().replace(/^#/, '');
        return deletedPlacedSet.has(norm);
      };

      const cloudPlaced = (cloudPlacedRaw || []).filter((o: any) => o && o.id && !isDeleted(o.id)).map((order: any) => {
        if (!order || !Array.isArray(order.originalOrders) || order.originalOrders.length <= 1) return order;
        const billCounts: { [b: string]: number } = {};
        order.originalOrders.forEach((sub: any) => {
          const b = (sub.billNo || sub.actualSupplierBillNo || '').trim();
          if (b) billCounts[b] = (billCounts[b] || 0) + 1;
        });
        const dupes = Object.keys(billCounts).filter(b => billCounts[b] > 1);
        if (dupes.length === 0) return order;

        const seen = new Set<string>();
        const cleanedSubs = order.originalOrders.map((sub: any, sIdx: number) => {
          const b = (sub.billNo || sub.actualSupplierBillNo || '').trim();
          if (!b || !dupes.includes(b)) return sub;
          if (!seen.has(b)) {
            seen.add(b);
            return sub;
          }
          const { actualSupplierBillNo, billNo, arrivedAt, arrivedQty, settledRate, lh, lhPerQtl, lhAccepted, ...rest } = sub;
          return {
            ...rest,
            isArrived: false,
            status: 'Approved'
          };
        });
        const remaining = cleanedSubs.filter((s: any) => s.isArrived === true || s.status === 'Arrived').length;
        return {
          ...order,
          status: remaining === cleanedSubs.length ? 'Arrived' : (remaining > 0 ? 'In Transit' : 'Approved'),
          progress: remaining === 0 ? 50 : Math.round((remaining / cleanedSubs.length) * 100),
          originalOrders: cleanedSubs
        };
      });
      const cloudProcurements = (cloudProcurementsRaw || []).filter((o: any) => o && o.id && !isDeleted(o.id));

      if (cloudPlaced.length > 0) {
        try {
          const localExisting = JSON.parse(localStorage.getItem('placed_orders') || '[]');
          const cloudIds = new Set(cloudPlaced.map((c: any) => String(c.id).trim().toLowerCase().replace(/^#/, '')));
          const localUnsynced = Array.isArray(localExisting)
            ? localExisting.filter((loc: any) => loc && loc.id && !cloudIds.has(String(loc.id).trim().toLowerCase().replace(/^#/, '')))
            : [];
          const mergedToSave = [...localUnsynced, ...cloudPlaced];
          localStorage.setItem('placed_orders', JSON.stringify(mergedToSave));
        } catch (e) {}
      }

      let finalArrivals = [...localArrivals];
      if (cloudArrivals && cloudArrivals.length > 0) {
        const grid = Array(Math.max(30, cloudArrivals.length, localArrivals.length)).fill(0).map((_, i) => localArrivals[i] || {});
        cloudArrivals.forEach(row => {
          const idx = parseInt(row.id?.replace('row-', '') || '');
          if (!isNaN(idx) && idx >= 0) {
            const { id, ...cloudRow } = row;
            const localRow = grid[idx];
            const isCloudReal = !!(cloudRow.partyName || cloudRow.millerName || cloudRow.billNo);
            const isLocalReal = !!(localRow && (localRow.partyName || localRow.millerName || localRow.billNo));

            if (!isLocalReal && isCloudReal) {
              grid[idx] = row;
            } else if (isLocalReal && isCloudReal) {
              const localTime = localRow.lastUpdated ? new Date(localRow.lastUpdated).getTime() : 0;
              const cloudTime = cloudRow.lastUpdated ? new Date(cloudRow.lastUpdated).getTime() : 0;
              if (cloudTime > localTime || !localRow.lastUpdated) {
                grid[idx] = row;
              }
            }
          }
        });
        finalArrivals = grid.filter(g => g && Object.keys(g).length > 0);
      }

      const mergedPlaced = [...effectiveSavedPlaced, ...cloudPlaced];
      const mergedProc = [...cloudProcurements, ...savedProcurements];

      const cloudOrders = isMerchant
        ? buildMerchantOrders(mergedPlaced, mergedProc, finalArrivals, merchantName, merchantEmail, merchantUserId)
        : buildAdminOrders(mergedPlaced, mergedProc, finalArrivals);

      setCurrentPlacedOrders(cloudOrders);
      perfMark('placed_orders:data_ready');
      perfEnd('placed_orders:load', loadStartedAt, { rows: cloudOrders.length });
    } catch (e) {
      console.error('Failed to load placed orders:', e);
    } finally {
      if (request === buyerRequest.current) setIsLoading(false);
    }
  };

  useEffect(() => {
    perfMark('placed_orders:mounted');
    loadOrders();
    return () => { buyerRequest.current++; };
  }, [isMerchant]);

  // Real-time Firestore listeners for immediate cross-device sync (debounced & seeded without redundant forceFresh downloads)
  useEffect(() => {
    let isMounted = true;
    let unsubPlaced: (() => void) | null = null;
    let unsubProc: (() => void) | null = null;
    let debounceTimer: any = null;
    let initialPlaced = true;
    let initialProc = true;

    const scheduleReload = () => {
      if (!isMounted) return;
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        if (isMounted) loadOrders(false);
      }, 250);
    };

    const detachListeners = () => {
      if (unsubPlaced) {
        unsubPlaced();
        unsubPlaced = null;
      }
      if (unsubProc) {
        unsubProc();
        unsubProc = null;
      }
    };

    const attachListeners = () => {
      if (!isMounted || unsubPlaced || unsubProc) return;
      try {
        const uid = auth.currentUser?.uid;
        if (!uid) return;
        // Buyers never listen directly on placed_orders (multi-buyer docs blocked by Firestore rules);
        // their procurement_requests updates re-trigger loadOrders() -> /api/buyer/my-orders.
        const placedTarget = isMerchant
          ? null
          : collection(db, 'placed_orders');
        const procTarget = isMerchant
          ? query(collection(db, 'procurement_requests'), where('buyerId', '==', uid))
          : collection(db, 'procurement_requests');

        if (placedTarget) {
          unsubPlaced = onSnapshot(placedTarget, (snap) => {
            if (!isMounted) return;
            if (!snap.metadata?.fromCache) {
              const docs = snap.docs.map((d) => ({ id: d.id.replace(/^#/, ''), ...d.data() }));
              seedCollectionCache('placed_orders', docs);
            }
            if (initialPlaced) {
              initialPlaced = false;
              if (snap.metadata?.fromCache) return;
            }
            scheduleReload();
          }, (err) => console.warn('Placed orders snapshot notice:', err?.message || err));
        }

        if (procTarget) {
          unsubProc = onSnapshot(procTarget, (snap) => {
            if (!isMounted) return;
            if (!isMerchant && !snap.metadata?.fromCache) {
              const docs = snap.docs.map((d) => ({ id: d.id.replace(/^#/, ''), ...d.data() }));
              seedCollectionCache('procurement_requests', docs);
            }
            if (initialProc) {
              initialProc = false;
              return;
            }
            scheduleReload();
          }, (err) => console.warn('Procurement requests snapshot notice in PlacedOrders:', err?.message || err));
        }
      } catch (e) {
        console.warn('Real-time listener setup notice in PlacedOrders:', e);
      }
    };

    let unsubAuthState: (() => void) | null = null;
    (async () => {
      const fbAuth = await waitForAuthenticatedFirebaseUser();
      if (!isMounted) return;
      if (fbAuth.authenticated) {
        attachListeners();
      }
      unsubAuthState = onAuthStateChanged(auth, (fbUser) => {
        if (!isMounted) return;
        if (fbUser) {
          attachListeners();
        } else {
          detachListeners();
        }
      });
    })();

    return () => {
      isMounted = false;
      if (unsubAuthState) unsubAuthState();
      if (debounceTimer) clearTimeout(debounceTimer);
      detachListeners();
    };
  }, [isMerchant]);

  // Intercept Ctrl+P / Cmd+P while A4 Purchase Order preview modal is open
  useEffect(() => {
    if (!a4PreviewOrder) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 'p' || e.key === 'P')) {
        e.preventDefault();
        handleDirectPrintA4(a4PreviewOrder, a4PreviewSubOrders);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [a4PreviewOrder, a4PreviewSubOrders]);

  const handleOpenShare = (order: any, e: React.MouseEvent) => {
    e.stopPropagation();
    setShareOrder(order);
    
    const finalTotalAmt = calculateGroupedPoTotalAmount(order);
    const finalTotal = finalTotalAmt > 0 ? `₹ ${formatINR(finalTotalAmt)}` : (typeof order.total === 'number' ? `₹ ${formatINR(order.total)}` : (order.total || '₹ 0'));

    const buyerName = order.buyer || 'Vision stores';

    let message = '';
    if (order.originalOrders && Array.isArray(order.originalOrders) && order.originalOrders.length > 1) {
      const itemsList = order.originalOrders.map((sub: any, idx: number) => {
        const sBrand = (sub.product || sub.brand || 'Rice').replace(/\(\d+.*$/, '').trim();
        const sQty = sub.qty || 0;
        const sRate = sub.rate || 0;
        const sRef = sub.supplierSubOrderNo || sub.orderNo || sub.id;
        return `${idx + 1}. Brand: ${sBrand}\n   Quantity: ${sQty} QTL\n   Rate: ₹${sRate}/QTL${sRef ? `\n   Ref: ${sRef}` : ''}`;
      }).join('\n\n');

      message = `Hello ${buyerName},\n\nOrder placed successfully.\n\nIndividual Order Particulars:\n${itemsList}\n\nTotal Volume: ${order.qty || parseFloat(order.items?.match(/\d+/)?.[0] || '0')} QTL\nTotal Value: ${finalTotal}\n\nThank you,\nTejas Canvassing`;
    } else {
      const firstSub = order.originalOrders && order.originalOrders.length > 0 ? order.originalOrders[0] : null;
      const brand = (firstSub?.product || order.items || order.product || 'keshar kali').replace(/\(\d+.*$/, '').trim();
      const qty = firstSub?.qty || order.qty || parseFloat(order.items?.match(/\d+/)?.[0] || '40');
      const rate = firstSub?.rate || order.rate || 10000;
      message = `Hello ${buyerName},\n\nOrder placed successfully.\n\nBrand: ${brand}\nQuantity: ${qty} QTL\nRate: ₹${rate}/QTL\n\nThank you,\nTejas Canvassing`;
    }

    setShareMessage(message);
    setIsCopied(false);
  };

  const handleCopyMessage = () => {
    navigator.clipboard.writeText(shareMessage);
    setIsCopied(true);
    setTimeout(() => setIsCopied(false), 2000);
  };

  const handleOpenPO = (order: any, e: React.MouseEvent) => {
    e.stopPropagation();
    setPoOrder(order);
    setPoSubject("Tejas Canvassing: New purchase orders");
    
    const supplierName = sanitizeSupplierName(order.supplier || order.origin || order.sellerName, 'DIRECT MILL');
    const supplierProfile = resolveSupplierProfile(supplierName);
    let inferredRecipient = '';
    if (order.sellerEmail && isAuthenticSupplierEmail(order.sellerEmail)) {
      inferredRecipient = order.sellerEmail.trim();
    } else if (supplierProfile.isConfigured && isAuthenticSupplierEmail(supplierProfile.email)) {
      inferredRecipient = supplierProfile.email.trim();
    }

    setPoRecipient(inferredRecipient);
    const resolvedSender = (order.companyEmail && !order.companyEmail.includes('riceaggregator.com'))
      ? order.companyEmail
      : ((localStorage.getItem('companyEmail') && !localStorage.getItem('companyEmail')?.includes('riceaggregator.com'))
          ? localStorage.getItem('companyEmail')!
          : 'nani@tejasc.in');
    setPoSender(resolvedSender);
    setSendingSuccess(false);
    setPoLogs([]);
  };

  const handleCopyEmailHTML = () => {
    if (!poOrder) return;
    const supplierName = sanitizeSupplierName(poOrder.supplier || poOrder.origin, 'DIRECT MILL');
    const subOrders = poOrder.originalOrders && poOrder.originalOrders.length > 0
      ? poOrder.originalOrders
      : [{
          id: poOrder.id,
          poNumber: poOrder.poNumber || poOrder.id,
          buyer: poOrder.buyer || "Authorized Merchant",
          product: poOrder.items?.replace(/\(\d+.*$/, '').trim() || poOrder.product || "KESHAR KALI",
          qty: parseFloat(poOrder.qty || poOrder.items?.match(/\d+/)?.[0] || '80'),
          rate: parseFloat(poOrder.rate || '8400') || 8400,
          date: poOrder.date || new Date(),
          loadingDays: poOrder.loadingDays !== undefined ? poOrder.loadingDays : 0,
          unloadingPoint: poOrder.unloadingPoint || 'shop',
          remarks: poOrder.remarks || ''
        }];

    const emailHtml = generateSupplierPOEmailHtml(supplierName, poOrder, subOrders);
    
    try {
      const blobHtml = new Blob([emailHtml], { type: 'text/html' });
      const blobText = new Blob([emailHtml.replace(/<[^>]*>?/gm, ' ')], { type: 'text/plain' });
      const data = [new ClipboardItem({ 'text/html': blobHtml, 'text/plain': blobText })];
      navigator.clipboard.write(data);
    } catch (e) {
      navigator.clipboard.writeText(emailHtml);
    }
    setIsMailCopied(true);
    setTimeout(() => setIsMailCopied(false), 2000);
  };

  const handleUpdatePoDetail = (subIdx: number, field: 'loadingDays' | 'unloadingPoint' | 'remarks', val: any) => {
    if (!poOrder) return;
    const currentSubs = (poOrder.originalOrders && poOrder.originalOrders.length > 0)
      ? poOrder.originalOrders.map((sub: any) => ({ ...sub }))
      : [{
          id: poOrder.id,
          buyer: poOrder.buyer || "Authorized Merchant",
          product: poOrder.items?.replace(/\(\d+.*$/, '').trim() || poOrder.product || "KESHAR KALI",
          qty: parseFloat(poOrder.qty || poOrder.items?.match(/\d+/)?.[0] || '80'),
          rate: parseFloat(poOrder.rate || '8400') || 8400,
          date: poOrder.date || new Date(),
          loadingDays: poOrder.loadingDays !== undefined ? poOrder.loadingDays : 0,
          unloadingPoint: poOrder.unloadingPoint || 'shop',
          remarks: poOrder.remarks || ''
        }];

    if (currentSubs[subIdx]) {
      currentSubs[subIdx][field] = val;
    }

    const updatedPo = {
      ...poOrder,
      originalOrders: currentSubs,
      loadingDays: field === 'loadingDays' ? val : (poOrder.loadingDays !== undefined ? poOrder.loadingDays : 0),
      unloadingPoint: field === 'unloadingPoint' ? val : (poOrder.unloadingPoint || 'shop'),
      remarks: field === 'remarks' ? val : (poOrder.remarks || '')
    };

    setPoOrder(updatedPo);

    try {
      const raw = localStorage.getItem('placed_orders');
      if (raw) {
        const list = JSON.parse(raw);
        const idx = list.findIndex((o: any) => String(o.id) === String(poOrder.id));
        if (idx !== -1) {
          list[idx] = { ...list[idx], ...updatedPo };
          localStorage.setItem('placed_orders', JSON.stringify(list));
        }
      }
      setCurrentPlacedOrders(prev => prev.map(o => String(o.id) === String(poOrder.id) ? { ...o, ...updatedPo } : o));
    } catch (e) {
      console.warn("Error updating placed_orders with edited PO details:", e);
    }
  };

  const handleOpenA4Preview = (order: any, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    const subOrders = order.originalOrders && order.originalOrders.length > 0
      ? order.originalOrders
      : [{
          id: order.id,
          poNumber: order.poNumber || order.id,
          buyer: order.buyer || "Authorized Merchant",
          product: order.items?.replace(/\(\d+.*$/, '').trim() || order.product || "KESHAR KALI",
          qty: parseFloat(order.qty || order.items?.match(/\d+/)?.[0] || '80'),
          rate: parseFloat(order.rate || '8400') || 8400,
          date: order.date || new Date(),
          loadingDays: order.loadingDays !== undefined ? order.loadingDays : 0,
          unloadingPoint: order.unloadingPoint || 'shop',
          remarks: order.remarks || ''
        }];

    setA4PreviewOrder(order);
    setA4PreviewSubOrders(subOrders);
  };

  const handleDownloadPoPdf = async (order: any, subOrders: any[]) => {
    try {
      const { buildPoPdfDocument, getPoPdfFileName } = await import('../utils/poPdfGenerator');
      const doc = buildPoPdfDocument(order, subOrders);
      const fileName = getPoPdfFileName(order);
      doc.save(fileName);
    } catch (err) {
      console.error("PDF generation error:", err);
    }
  };

  const handleDirectPrintA4 = (order: any, subOrders: any[]) => {
    const el = document.getElementById('a4-printable-po-document');
    if (!el) {
      const supplierName = sanitizeSupplierName(order?.supplier || order?.origin, 'DIRECT MILL');
      printPoDocument(supplierName, order, subOrders);
      return;
    }

    // Clean up any stale print frames
    const oldFrame = document.getElementById('po-isolated-print-frame');
    if (oldFrame && document.body.contains(oldFrame)) {
      document.body.removeChild(oldFrame);
    }

    // Create an isolated hidden iframe dedicated ONLY to printing the PO
    const printFrame = document.createElement('iframe');
    printFrame.id = 'po-isolated-print-frame';
    printFrame.style.position = 'fixed';
    printFrame.style.right = '0';
    printFrame.style.bottom = '0';
    printFrame.style.width = '0';
    printFrame.style.height = '0';
    printFrame.style.border = '0';
    printFrame.style.visibility = 'hidden';
    document.body.appendChild(printFrame);

    const frameDoc = printFrame.contentWindow?.document;
    if (!frameDoc) {
      const supplierName = sanitizeSupplierName(order?.supplier || order?.origin, 'DIRECT MILL');
      printPoDocument(supplierName, order, subOrders);
      return;
    }

    // Collect all stylesheets from the current page to preserve typography & Tailwind rules
    let headStyles = '';
    document.querySelectorAll('link[rel="stylesheet"], style').forEach(node => {
      headStyles += node.outerHTML;
    });

    frameDoc.open();
    frameDoc.write(`
      <!DOCTYPE html>
      <html>
        <head>
          <title></title>
          ${headStyles}
          <style>
            @page {
              size: A4 portrait;
              margin: 0;
            }
            *, *::before, *::after {
              -webkit-print-color-adjust: exact !important;
              print-color-adjust: exact !important;
              box-sizing: border-box !important;
            }
            html, body {
              margin: 0 !important;
              padding: 10mm !important;
              background: #ffffff !important;
              color: #0f172a !important;
              font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif !important;
            }
            #a4-printable-po-document {
              border: none !important;
              box-shadow: none !important;
              padding: 0 !important;
              margin: 0 auto !important;
              width: 100% !important;
              max-width: 100% !important;
              min-height: auto !important;
              background: #ffffff !important;
              color: #0f172a !important;
            }
          </style>
        </head>
        <body class="bg-white text-slate-900">
          <div style="width: 100%; max-width: 210mm; margin: 0 auto; background: #ffffff;">
            ${el.outerHTML}
          </div>
        </body>
      </html>
    `);
    frameDoc.close();

    // Trigger printing once the iframe has completed rendering
    setTimeout(() => {
      try {
        printFrame.contentWindow?.focus();
        printFrame.contentWindow?.print();
      } catch (err) {
        console.warn("Iframe print fallback to printPoDocument:", err);
        const supplierName = sanitizeSupplierName(order?.supplier || order?.origin, 'DIRECT MILL');
        printPoDocument(supplierName, order, subOrders);
      } finally {
        setTimeout(() => {
          if (document.body.contains(printFrame)) {
            document.body.removeChild(printFrame);
          }
        }, 5000);
      }
    }, 350);
  };

  const handleOpenStandaloneA4 = (order: any, subOrders: any[]) => {
    const supplierName = sanitizeSupplierName(order?.supplier || order?.origin, 'DIRECT MILL');
    const html = generateSupplierPOA4PrintHtml(supplierName, order, subOrders);
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    window.open(url, '_blank');
  };

  const handlePrintPO = () => {
    if (!poOrder) return;
    handleOpenA4Preview(poOrder);
  };

  const handleSendPO = async () => {
    if (!poRecipient || !poSubject) return;
    if (!isAuthenticSupplierEmail(poRecipient)) {
      alert("Please enter a valid, authentic supplier email address. Dispatching to random or dummy emails is prevented.");
      return;
    }
    setIsSendingPO(true);
    setPoLogs([]);
    
    setPoLogs(prev => [...prev, `[${new Date().toLocaleTimeString()}] Initializing Tejas Canvassing PO Dispatch Controller...`]);
    setPoLogs(prev => [...prev, `[${new Date().toLocaleTimeString()}] Connecting to SMTP and Phone Dispatch Gateway...`]);

    try {
      const supplierName = sanitizeSupplierName(poOrder.supplier || poOrder.origin, 'DIRECT MILL');
      const subOrders = poOrder.originalOrders && poOrder.originalOrders.length > 0
        ? poOrder.originalOrders
        : [{
            id: poOrder.id,
            buyer: poOrder.buyer || "Authorized Merchant",
            product: poOrder.items?.replace(/\(\d+.*$/, '').trim() || poOrder.product || "KESHAR KALI",
            qty: parseFloat(poOrder.qty || poOrder.items?.match(/\d+/)?.[0] || '80'),
            rate: parseFloat(poOrder.rate || '8400') || 8400,
            date: poOrder.date || new Date(),
            loadingDays: poOrder.loadingDays !== undefined ? poOrder.loadingDays : 0,
            unloadingPoint: poOrder.unloadingPoint || 'shop',
            remarks: poOrder.remarks || ''
          }];

      const calculatedAmt = subOrders.reduce((sum: number, sub: any) => sum + ((parseFloat(sub.qty) || 0) * (parseFloat(sub.rate) || 8400)), 0);
      const totalQty = subOrders.reduce((sum: number, sub: any) => sum + (parseFloat(sub.qty) || 0), 0);

      // Generate exact visual layout matching reference specification
      const emailHtml = generateSupplierPOEmailHtml(supplierName, poOrder, subOrders);

      // 1. Dispatch PO to supplier via robust multi-path client
      const dispatchRes = await dispatchPurchaseOrderEmail({
        to: poRecipient,
        from: poSender || 'nani@tejasc.in',
        subject: poSubject,
        html: emailHtml,
        orderId: poOrder.id,
        poNumber: poOrder.id,
        batchId: poOrder.id,
        supplierName: supplierName,
        orderDetails: poOrder,
        manualOfflineSend: isOfflinePlacedOrder(poOrder),
      });

      if (dispatchRes.success && (dispatchRes.isLiveSent || dispatchRes.status === 'Sent')) {
        setPoLogs(prev => [...prev, `[${new Date().toLocaleTimeString()}] Dispatch Success: PO email transmitted (${dispatchRes.method || 'SMTP'}) - ID: ${dispatchRes.messageId || 'OK'}`]);

        const nowIso = new Date().toISOString();
        const emailNotificationFields = {
          purchaseOrderSent: true,
          purchaseOrderSentAt: poOrder.purchaseOrderSentAt || nowIso,
          lastEmailDispatchedAt: nowIso,
          poEmailStatus: 'Sent' as const,
          poEmailError: null,
          companyEmail: poSender || 'nani@tejasc.in',
          sellerEmail: poRecipient
        };

        await runPlacedOrderTransaction(poOrder.id, (currentDoc) => ({
          updateFields: {
            ...emailNotificationFields,
            purchaseOrderSentAt: currentDoc?.purchaseOrderSentAt || emailNotificationFields.purchaseOrderSentAt,
          }
        })).catch(async () => {
          await setCollectionDoc('placed_orders', poOrder.id, emailNotificationFields);
        });
        setCurrentPlacedOrders(prev => prev.map(o => o.id === poOrder.id ? { ...o, ...emailNotificationFields } : o));
        
        const saved = JSON.parse(localStorage.getItem('placed_orders') || '[]');
        const updatedSaved = saved.map((o: any) => o.id === poOrder.id ? { ...o, ...emailNotificationFields } : o);
        localStorage.setItem('placed_orders', JSON.stringify(updatedSaved));
        localStorage.setItem('companyEmail', poSender || 'nani@tejasc.in');

        setSendingSuccess(true);
      } else {
        const errorDetail = dispatchRes.error || 'Live email transmission failed.';
        setPoLogs(prev => [
          ...prev,
          `[${new Date().toLocaleTimeString()}] Error: ${errorDetail}`,
          `[${new Date().toLocaleTimeString()}] You can open Gmail Web Compose using the button below to dispatch instantly.`
        ]);
        // Concurrency guard in atomic transaction: check if order was already marked Sent
        const txnRes = await runPlacedOrderTransaction(poOrder.id, (currentDoc) => {
          return applyEmailFailureGuard(currentDoc, errorDetail);
        }).catch(() => null);

        if (!txnRes?.aborted) {
          const emailFailureFields = {
            purchaseOrderSent: false,
            poEmailStatus: 'Failed' as const,
            poEmailError: errorDetail
          };
          setCurrentPlacedOrders(prev => prev.map(o => o.id === poOrder.id ? { ...o, ...emailFailureFields } : o));
          const saved = JSON.parse(localStorage.getItem('placed_orders') || '[]');
          const updatedSaved = saved.map((o: any) => o.id === poOrder.id ? { ...o, ...emailFailureFields } : o);
          localStorage.setItem('placed_orders', JSON.stringify(updatedSaved));
          setSendingSuccess(false);
        } else {
          console.warn(`[PO Modal Dispatch] Guarded against delayed failure overwrite in transaction: order ${poOrder.id} is already in Sent state.`);
        }
      }
    } catch (e: any) {
      console.error(e);
      const errorMsg = e.message || 'Communication error';
      setPoLogs(prev => [...prev, `[${new Date().toLocaleTimeString()}] Error: ${errorMsg}`]);

      // Concurrency guard in atomic transaction: check if order was already marked Sent
      const txnRes = await runPlacedOrderTransaction(poOrder.id, (currentDoc) => {
        return applyEmailFailureGuard(currentDoc, errorMsg);
      }).catch(() => null);

      if (!txnRes?.aborted) {
        const emailFailureFields = {
          purchaseOrderSent: false,
          poEmailStatus: 'Failed' as const,
          poEmailError: errorMsg
        };
        setCurrentPlacedOrders(prev => prev.map(o => o.id === poOrder.id ? { ...o, ...emailFailureFields } : o));
        setSendingSuccess(false);
      } else {
        console.warn(`[PO Modal Dispatch] Guarded against delayed exception overwrite in transaction: order ${poOrder.id} is already in Sent state.`);
      }
    } finally {
      setIsSendingPO(false);
    }
  };

  const handleMarkAsArrived = async (
    orderId: string, 
    customQtys?: {[subId: string]: number}, 
    customRates?: {[subId: string]: number},
    billNoToUse?: string | {[subId: string]: string},
    customLhRate?: number,
    customLhAccepted?: boolean,
    targetSubId?: string
  ) => {
    try {
      const normOrderId = String(orderId || '').trim().toLowerCase().replace(/^#/, '');
      const targetOrder = currentPlacedOrders.find(o => {
        const oId = String(o?.id || '').trim().toLowerCase().replace(/^#/, '');
        const oPo = String(o?.purchaseOrderNo || o?.poNumber || '').trim().toLowerCase().replace(/^#/, '');
        return oId === normOrderId || (oPo && oPo === normOrderId);
      }) || (arrivalConfirmOrder && (String(arrivalConfirmOrder.id || '').trim().toLowerCase().replace(/^#/, '') === normOrderId || arrivalConfirmOrder.id === orderId) ? arrivalConfirmOrder : null);

      if (!targetOrder) return;

      const billMapToUse: {[key: string]: string} = (typeof billNoToUse === 'object' && billNoToUse !== null)
        ? billNoToUse
        : (typeof arrivalSupplierBillNos === 'object' && arrivalSupplierBillNos !== null ? arrivalSupplierBillNos : {});

      const fallbackBillNo = (typeof billNoToUse === 'string' && billNoToUse.trim())
        ? billNoToUse.trim()
        : (actualSupplierBillNo || targetOrder.actualSupplierBillNo || targetOrder.billNo || '').trim();

      const lhRateToUse = customLhRate !== undefined 
        ? customLhRate 
        : (parseFloat(vehicleLhRate) || 0);

      const isLhAccepted = customLhAccepted !== undefined 
        ? customLhAccepted 
        : vehicleLhAccepted;

      const arrivalNowIso = new Date().toISOString();
      const specs: SubOrderArrivalSpec[] = [];

      const lookupSubMapValue = <T,>(map: {[k: string]: T} | undefined, sub: any, stableKey: string): T | undefined => {
        if (!map || !sub) return undefined;
        const candidates = [
          stableKey,
          sub.id,
          sub.supplierSubOrderNo,
          sub.subOrderNo,
          sub.buyerRequestNo,
          sub.orderNo,
          getSubOrderCompositeKey(sub)
        ].filter(Boolean) as string[];
        for (const k of candidates) {
          if (map[k] !== undefined) return map[k];
        }
        return undefined;
      };

      if (Array.isArray(targetOrder.originalOrders) && targetOrder.originalOrders.length > 0) {
        if (targetSubId) {
          // Resolve targeted sub-order strictly without positional or buyer-only ambiguity
          const resolved = resolveUniqueSubOrderIndex(targetOrder.originalOrders, targetSubId);
          if (resolved.index === -1) {
            setToastMessage(resolved.error || 'Cannot uniquely identify target buyer sub-order for Arrival Entry.');
            setTimeout(() => setToastMessage(null), 5000);
            return;
          }
          const sub = targetOrder.originalOrders[resolved.index];
          const stableKey = getSubOrderStableKey(sub);
          const customQ = lookupSubMapValue(customQtys, sub, stableKey);
          const customR = lookupSubMapValue(customRates, sub, stableKey);
          const customB = lookupSubMapValue(billMapToUse, sub, stableKey);

          specs.push({
            targetKey: stableKey,
            id: sub.id,
            supplierSubOrderNo: sub.supplierSubOrderNo,
            subOrderNo: sub.subOrderNo,
            buyerRequestNo: sub.buyerRequestNo,
            orderNo: sub.orderNo,
            compositeKey: getSubOrderCompositeKey(sub),
            arrivedQty: customQ !== undefined ? customQ : (parseFloat(sub.qty) || parseFloat(sub.totalQty) || 0),
            settledRate: customR !== undefined ? customR : (parseFloat(sub.rate) || parseFloat(targetOrder.rate) || 4200),
            billNo: customB !== undefined ? String(customB) : '',
            lhPerQtl: lhRateToUse,
            lhAccepted: isLhAccepted,
            arrivedAt: arrivalNowIso
          });
        } else {
          targetOrder.originalOrders.forEach((sub: any) => {
            if (!sub || typeof sub !== 'object') return;
            const stableKey = getSubOrderStableKey(sub);
            const isIncluded = Boolean(lookupSubMapValue(arrivalIncludedSubIds, sub, stableKey) ?? false);
            if (!isIncluded) return;

            const customQ = lookupSubMapValue(customQtys, sub, stableKey);
            const customR = lookupSubMapValue(customRates, sub, stableKey);
            const customB = lookupSubMapValue(billMapToUse, sub, stableKey);

            specs.push({
              targetKey: stableKey,
              id: sub.id,
              supplierSubOrderNo: sub.supplierSubOrderNo,
              subOrderNo: sub.subOrderNo,
              buyerRequestNo: sub.buyerRequestNo,
              orderNo: sub.orderNo,
              compositeKey: getSubOrderCompositeKey(sub),
              arrivedQty: customQ !== undefined ? customQ : (parseFloat(sub.qty) || parseFloat(sub.totalQty) || 0),
              settledRate: customR !== undefined ? customR : (parseFloat(sub.rate) || parseFloat(targetOrder.rate) || 4200),
              billNo: customB !== undefined ? String(customB) : '',
              lhPerQtl: lhRateToUse,
              lhAccepted: isLhAccepted,
              arrivedAt: arrivalNowIso
            });
          });
        }
      } else {
        const totalQty = (customQtys && customQtys[orderId] !== undefined)
          ? customQtys[orderId]
          : parseFloat(targetOrder.items?.match(/\d+(\.\d+)?/)?.[0] || targetOrder.totalQty || targetOrder.qty || "10");
        const settledR = (customRates && customRates[orderId] !== undefined)
          ? customRates[orderId]
          : (parseFloat(targetOrder.rate) || 4200);
        const singleBill = (billMapToUse[orderId] || fallbackBillNo).trim();
        specs.push({
          targetKey: String(targetOrder.id || orderId),
          arrivedQty: totalQty,
          settledRate: settledR,
          billNo: singleBill,
          lhPerQtl: lhRateToUse,
          lhAccepted: isLhAccepted,
          arrivedAt: arrivalNowIso
        });
      }

      if (specs.length === 0) {
        setToastMessage('No sub-orders selected for Arrival Entry.');
        setTimeout(() => setToastMessage(null), 4000);
        return;
      }

      const mergeOptions = {
        updates: specs,
        lhRate: lhRateToUse,
        lhAccepted: isLhAccepted,
        fallbackOrderBillNo: fallbackBillNo,
        defaultArrivedAt: arrivalNowIso
      };

      // Validate update against local snapshot first so ambiguous targets reject cleanly
      const localOutcome = applySubOrderArrivalUpdate(targetOrder, mergeOptions);
      if (localOutcome.shouldAbort || !localOutcome.data) {
        setToastMessage(localOutcome.abortReason || 'Unable to update arrival safely.');
        setTimeout(() => setToastMessage(null), 5000);
        return;
      }

      // Perform concurrency-safe Firestore transaction BEFORE finalizing local cache so stale state never overwrites other buyers
      let canonicalUpdatedOrder = localOutcome.data;
      try {
        const txnRes = await runPlacedOrderTransaction(orderId, (currentDoc) => {
          return applySubOrderArrivalUpdate(currentDoc, mergeOptions);
        });
        if (txnRes?.aborted) {
          setToastMessage(txnRes.abortReason || 'Arrival update aborted to prevent overwriting conflicting order data.');
          setTimeout(() => setToastMessage(null), 5000);
          return;
        }
        if (txnRes?.data) {
          canonicalUpdatedOrder = txnRes.data;
        } else if (txnRes === null) {
          // Order exists locally but not yet in Firestore; persist the validated update
          await setCollectionDoc('placed_orders', orderId, canonicalUpdatedOrder).catch(() => {});
        }
      } catch (txnErr) {
        console.warn('Firestore arrival transaction notice (falling back to validated local state):', txnErr);
      }

      const resolvedTargetSubId = specs.length === 1 && targetSubId
        ? (specs[0].id || specs[0].supplierSubOrderNo || specs[0].targetKey || targetSubId)
        : undefined;

      // 1. Update React state with the reconciled transaction result
      setCurrentPlacedOrders(prev => {
        const exists = prev.some(o => {
          const oId = String(o?.id || '').trim().toLowerCase().replace(/^#/, '');
          const oPo = String(o?.purchaseOrderNo || o?.poNumber || '').trim().toLowerCase().replace(/^#/, '');
          return oId === normOrderId || (oPo && oPo === normOrderId);
        });
        if (exists) {
          return prev.map(o => {
            const oId = String(o?.id || '').trim().toLowerCase().replace(/^#/, '');
            const oPo = String(o?.purchaseOrderNo || o?.poNumber || '').trim().toLowerCase().replace(/^#/, '');
            return (oId === normOrderId || (oPo && oPo === normOrderId)) ? canonicalUpdatedOrder : o;
          });
        }
        return [canonicalUpdatedOrder, ...prev];
      });

      // 2. Update localStorage IMMEDIATELY with the reconciled order
      const saved = JSON.parse(localStorage.getItem('placed_orders') || '[]');
      let matched = false;
      const updatedSaved = saved.map((o: any) => {
        const oId = String(o?.id || '').trim().toLowerCase().replace(/^#/, '');
        const oPo = String(o?.purchaseOrderNo || o?.poNumber || '').trim().toLowerCase().replace(/^#/, '');
        if (oId === normOrderId || (oPo && oPo === normOrderId)) {
          matched = true;
          return canonicalUpdatedOrder;
        }
        return o;
      });
      if (!matched) {
        updatedSaved.unshift(canonicalUpdatedOrder);
      }
      localStorage.setItem('placed_orders', JSON.stringify(updatedSaved));

      // 3. Ensure local Arrival Entry logs and sheets are updated with calculated L.H and sub-order bill numbers
      await autoCreateArrivalEntryForIncomingLog(orderId, canonicalUpdatedOrder, customQtys, customRates, billMapToUse, lhRateToUse, resolvedTargetSubId).catch(err => {
        console.error("Arrival Registry automatic auto-creation error:", err);
      });

      // 4. Sync ledger entries in background
      markLedgerEntriesAsArrived(orderId, canonicalUpdatedOrder, customQtys, customRates, resolvedTargetSubId).catch(err => {
        console.error("Ledger automatic arrival sync error:", err);
      });

      // Invalidate operational orders cache and notify ledger views
      invalidateOperationalOrdersCache();
      window.dispatchEvent(new Event('storage'));

      setToastMessage(targetSubId ? "Arrival Entry recorded for sub-order!" : "Order marked as Arrived!");
      setTimeout(() => setToastMessage(null), 4000);
    } catch (err) {
      console.error("Failed to mark order as arrived:", err);
    }
  };

  const handleRevertSubOrderArrival = async (
    order: any, 
    sub: any, 
    sIdx: number, 
    e: React.MouseEvent
  ) => {
    e.stopPropagation();
    try {
      const orderId = order.id;
      const stableKey = getSubOrderStableKey(sub) || sub.id || sub.supplierSubOrderNo;
      const subParty = sub.buyer || 'Sub-Order';
      const subBill = (sub.actualSupplierBillNo || sub.billNo || '').trim();

      const revertOpts = {
        subOrderId: sub.id || stableKey,
        supplierSubOrderNo: sub.supplierSubOrderNo,
        subOrderNo: sub.subOrderNo,
        compositeKey: getSubOrderCompositeKey(sub),
        billNo: subBill,
        partyName: subParty
      };

      const localOutcome = applySubOrderArrivalRevert(order, revertOpts);
      if (localOutcome.shouldAbort || !localOutcome.data) {
        setToastMessage(localOutcome.abortReason || 'Cannot uniquely identify sub-order to revert.');
        setTimeout(() => setToastMessage(null), 4000);
        return;
      }

      let canonicalUpdatedOrder = localOutcome.data;
      try {
        const txnRes = await runPlacedOrderTransaction(orderId, (currentDoc) => {
          return applySubOrderArrivalRevert(currentDoc, revertOpts);
        });
        if (txnRes?.aborted) {
          setToastMessage(txnRes.abortReason || 'Revert aborted to prevent modifying wrong sub-order.');
          setTimeout(() => setToastMessage(null), 4000);
          return;
        }
        if (txnRes?.data) {
          canonicalUpdatedOrder = txnRes.data;
        } else if (txnRes === null) {
          await setCollectionDoc('placed_orders', orderId, canonicalUpdatedOrder).catch(() => {});
        }
      } catch (err) {
        console.error("Cloud revert placed_order transaction error:", err);
      }

      // 3. Update React state immediately
      setCurrentPlacedOrders(prev => prev.map(o => o.id === orderId ? canonicalUpdatedOrder : o));

      // 4. Update localStorage
      const saved = JSON.parse(localStorage.getItem('placed_orders') || '[]');
      const updatedSaved = saved.map((o: any) => o.id === orderId ? canonicalUpdatedOrder : o);
      localStorage.setItem('placed_orders', JSON.stringify(updatedSaved));

      // 5. Remove the arrival row from sheets and Firestore
      await removeArrivalEntryForSubOrder(orderId, stableKey || sub.id, subBill, subParty);

      // Invalidate operational orders cache and notify ledger views
      invalidateOperationalOrdersCache();

      // 7. Dispatch storage and show toast
      window.dispatchEvent(new Event('storage'));
      setToastMessage(`Arrival removed for ${subParty}. Reverted to pending Arrival Entry.`);
      setTimeout(() => setToastMessage(null), 4000);
    } catch (err) {
      console.error("Failed to revert sub-order arrival:", err);
      setToastMessage("Failed to revert sub-order arrival.");
      setTimeout(() => setToastMessage(null), 4000);
    }
  };

  const handleOpenArrivalConfirm = (order: any, e: React.MouseEvent, targetSubId?: string) => {
    e.stopPropagation();
    setArrivalConfirmOrder(order);
    setArrivalTargetSubId(targetSubId || null);
    
    const qtyMap: {[key: string]: number} = {};
    const rateMap: {[key: string]: number} = {};
    const billMap: {[key: string]: string} = {};
    const includedMap: {[key: string]: boolean} = {};
    
    const defaultLh = order.lhPerQtl !== undefined 
      ? String(order.lhPerQtl) 
      : (order.totalLh && order.totalQty ? String(Math.round(order.totalLh / order.totalQty)) : '');
    setVehicleLhRate(defaultLh);
    setVehicleLhAccepted(true);

    if (order.originalOrders && order.originalOrders.length > 0) {
      const targetIdx = targetSubId
        ? resolveUniqueSubOrderIndex(order.originalOrders, targetSubId).index
        : -1;

      // Track ID frequencies so duplicate IDs do not silently overwrite sibling form fields
      const idCounts = new Map<string, number>();
      order.originalOrders.forEach((s: any) => {
        [getSubOrderStableKey(s), s?.id, s?.supplierSubOrderNo, s?.subOrderNo, s?.buyerRequestNo, s?.orderNo]
          .filter(Boolean)
          .forEach((k: string) => {
            idCounts.set(k, (idCounts.get(k) || 0) + 1);
          });
      });

      order.originalOrders.forEach((sub: any, sIdx: number) => {
        const subId = getSubOrderStableKey(sub) || sub.id || sub.supplierSubOrderNo || getSubOrderCompositeKey(sub);
        const alreadyArrived = Boolean(sub.isArrived === true || sub.status === 'Arrived');
        const q = parseFloat(sub.arrivedQty || sub.qty) || parseFloat(sub.totalQty) || 0;
        const r = parseFloat(sub.settledRate || sub.rate) || parseFloat(order.rate) || 4200;
        const mappedBill = (order.supplierBillNos && (
          (subId && order.supplierBillNos[subId]) ||
          (sub.id && order.supplierBillNos[sub.id]) ||
          (sub.supplierSubOrderNo && order.supplierBillNos[sub.supplierSubOrderNo])
        )) || '';
        const b = String(sub.actualSupplierBillNo || sub.billNo || mappedBill || '').trim();

        const isMatchedTarget = Boolean(targetSubId && targetIdx === sIdx);

        // NEVER key by sub.buyer or positional sub-${sIdx} when unique identifiers exist
        const keys = Array.from(new Set(
          [subId, sub.id, sub.supplierSubOrderNo, sub.subOrderNo, sub.buyerRequestNo, sub.orderNo]
            .filter((k): k is string => Boolean(k) && (idCounts.get(k) || 0) === 1)
        ));
        if (keys.length === 0 && subId) {
          keys.push(subId);
        }

        keys.forEach(k => {
          qtyMap[k] = q;
          rateMap[k] = r;
          billMap[k] = b;
          includedMap[k] = targetSubId ? isMatchedTarget : !alreadyArrived;
        });
      });
    } else {
      const totalQty = parseFloat(order.items?.match(/\d+(\.\d+)?/)?.[0] || order.totalQty || "10");
      const orderRate = parseFloat(order.rate) || 4200;
      const orderBill = (order.actualSupplierBillNo || order.billNo || '').trim();
      const keys = [order.id, order.purchaseOrderNo, order.poNumber].filter(Boolean) as string[];
      keys.forEach(k => {
        qtyMap[k] = totalQty;
        rateMap[k] = orderRate;
        billMap[k] = orderBill;
        includedMap[k] = true;
      });
      qtyMap[order.id] = totalQty;
      rateMap[order.id] = orderRate;
      billMap[order.id] = orderBill;
      includedMap[order.id] = true;
    }
    
    setArrivalQuantities(qtyMap);
    setArrivalRates(rateMap);
    setArrivalSupplierBillNos(billMap);
    setArrivalIncludedSubIds(includedMap);
    setActualSupplierBillNo(order.actualSupplierBillNo || order.billNo || '');
  };

  const handleOpenLiftingModal = (order: any, e: React.MouseEvent) => {
    e.stopPropagation();
    setLiftingOrder(order);
    setLiftingShopName('');
    
    const defaultBillNo = order.actualSupplierBillNo || order.billNo 
      ? `${order.actualSupplierBillNo || order.billNo}-LFT` 
      : `LFT-${Math.floor(10000 + Math.random() * 90000)}`;
      
    setLiftingBillNo(defaultBillNo);
    
    const hasSubOrders = order.originalOrders && Array.isArray(order.originalOrders) && order.originalOrders.length > 0;
    
    if (hasSubOrders) {
      setLiftingScope('suborders');
      const allSubIds = order.originalOrders.map((sub: any, idx: number) => sub.id || `sub-${idx}`);
      setSelectedSubOrderIds(allSubIds);
      
      const totalSubQty = order.originalOrders.reduce((sum: number, sub: any) => sum + (parseFloat(sub.qty) || parseFloat(sub.totalQty) || 0), 0);
      const avgRate = order.originalOrders.length > 0 
        ? order.originalOrders.reduce((sum: number, sub: any) => sum + (parseFloat(sub.rate) || 4200), 0) / order.originalOrders.length
        : parseFloat(order.rate) || 4200;
        
      setLiftingQtls(String(totalSubQty || 10));
      setLiftingRate(String(Math.round(avgRate) || 4200));
    } else {
      setLiftingScope('whole');
      setSelectedSubOrderIds([]);
      const totalQty = parseFloat(order.totalQty || order.items?.match(/\d+(\.\d+)?/)?.[0] || order.qty || "10");
      const totalRate = parseFloat(order.rate) || 4200;
      
      setLiftingQtls(String(totalQty || 10));
      setLiftingRate(String(totalRate || 4200));
    }
    
    setLiftingNotes('Customer denied receipt upon vehicle arrival. Stock redirected to new shop.');
  };

  const handleToggleSubOrderForLifting = (subId: string) => {
    if (!liftingOrder || !liftingOrder.originalOrders) return;
    
    let updated: string[];
    if (selectedSubOrderIds.includes(subId)) {
      updated = selectedSubOrderIds.filter(id => id !== subId);
    } else {
      updated = [...selectedSubOrderIds, subId];
    }
    setSelectedSubOrderIds(updated);

    const selectedSubs = liftingOrder.originalOrders.filter((sub: any, idx: number) => {
      const sId = sub.id || `sub-${idx}`;
      return updated.includes(sId);
    });

    const sumQty = selectedSubs.reduce((sum: number, sub: any) => sum + (parseFloat(sub.qty) || parseFloat(sub.totalQty) || 0), 0);
    const avgRate = selectedSubs.length > 0
      ? selectedSubs.reduce((sum: number, sub: any) => sum + (parseFloat(sub.rate) || 4200), 0) / selectedSubs.length
      : parseFloat(liftingOrder.rate) || 4200;

    setLiftingQtls(String(sumQty));
    setLiftingRate(String(Math.round(avgRate)));
  };

  const handleSaveLifting = async () => {
    if (!liftingOrder || !liftingShopName.trim()) return;
    setIsSavingLifting(true);

    try {
      const orderId = liftingOrder.id;
      const qtlsVal = parseFloat(liftingQtls) || 0;
      const rateVal = parseFloat(liftingRate) || 0;
      const amountVal = qtlsVal * rateVal;

      let selectedSubOrdersList: any[] = [];
      if (liftingScope === 'suborders' && liftingOrder.originalOrders) {
        selectedSubOrdersList = liftingOrder.originalOrders.filter((sub: any, idx: number) => {
          const sId = sub.id || `sub-${idx}`;
          return selectedSubOrderIds.includes(sId);
        });
      }

      const newRecord = {
        id: `LFT-${Date.now()}`,
        orderId,
        originalBuyer: liftingOrder.buyer || liftingOrder.partyName || 'Original Buyer',
        shopName: liftingShopName.trim(),
        newBillNo: liftingBillNo.trim(),
        qtls: qtlsVal,
        rate: rateVal,
        totalAmount: amountVal,
        notes: liftingNotes.trim(),
        date: new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }),
        timestamp: new Date().toISOString(),
        product: liftingOrder.product || 'Rice Grain Product',
        supplier: liftingOrder.supplier || 'Supplier',
        scope: liftingScope,
        selectedSubOrderIds: selectedSubOrderIds,
        selectedSubOrders: selectedSubOrdersList
      };

      const existingHistory = liftingOrder.liftingRecords || [];
      const updatedHistory = [newRecord, ...existingHistory];

      let updatedOriginalOrders = liftingOrder.originalOrders;
      if (liftingScope === 'suborders' && updatedOriginalOrders && Array.isArray(updatedOriginalOrders)) {
        updatedOriginalOrders = updatedOriginalOrders.map((sub: any, idx: number) => {
          const sId = sub.id || `sub-${idx}`;
          if (selectedSubOrderIds.includes(sId)) {
            return {
              ...sub,
              redirectedTo: liftingShopName.trim(),
              liftingBillNo: liftingBillNo.trim(),
              isLifted: true
            };
          }
          return sub;
        });
      }

      const updatedOrder = {
        ...liftingOrder,
        liftingRecords: updatedHistory,
        originalOrders: updatedOriginalOrders,
        currentShop: liftingShopName.trim(),
        lastLiftedAt: new Date().toISOString(),
        redirectedShop: liftingShopName.trim(),
        actualSupplierBillNo: liftingBillNo.trim() || liftingOrder.actualSupplierBillNo || liftingOrder.billNo
      };

      // 1. Update state
      setCurrentPlacedOrders(prev => prev.map(o => o.id === orderId ? updatedOrder : o));

      // 2. Save in placed_orders localStorage
      const saved = JSON.parse(localStorage.getItem('placed_orders') || '[]');
      const updatedSaved = saved.map((o: any) => o.id === orderId ? updatedOrder : o);
      localStorage.setItem('placed_orders', JSON.stringify(updatedSaved));

      // 3. Save to global lifting_entries in localStorage
      const localLiftings = JSON.parse(localStorage.getItem('lifting_entries_v1') || '[]');
      localStorage.setItem('lifting_entries_v1', JSON.stringify([newRecord, ...localLiftings]));

      // 4. Update arrival entry ledger sheet with the new redirected shop and bill no
      await autoCreateArrivalEntryForIncomingLog(
        orderId, 
        {
          ...updatedOrder,
          buyer: liftingShopName.trim(),
          partyName: liftingShopName.trim(),
          billNo: liftingBillNo.trim()
        }, 
        { [orderId]: qtlsVal }, 
        { [orderId]: rateVal }, 
        liftingBillNo.trim()
      ).catch(err => console.error("Lifting arrival entry sync error:", err));

      // 4b. Also update buyer ledger records so payment and trade history are tracked under the new shop
      await updateLedgersForLifting(
        orderId,
        liftingShopName.trim(),
        liftingBillNo.trim(),
        newRecord,
        selectedSubOrderIds
      ).catch(err => console.error("Lifting ledgers update error:", err));

      // 5. Fire-and-forget background cloud updates
      (async () => {
        try {
          await setCollectionDoc('placed_orders', orderId, updatedOrder);
          await setCollectionDoc('lifting_entries', newRecord.id, newRecord);
        } catch (err) {
          console.error("Background lifting cloud sync failed:", err);
        }
      })();

      setLiftingOrder(null);
    } catch (err) {
      console.error("Error saving lifting details:", err);
    } finally {
      setIsSavingLifting(false);
    }
  };

  const renderDeleteAllModal = () => (
    typeof document !== 'undefined' ? createPortal(
      <AnimatePresence>
        {isDeleteAllModalOpen && (
          <div className="fixed inset-0 bg-neutral-950/75 backdrop-blur-md z-[100] flex items-center justify-center p-4">
          <motion.div 
            initial={{ opacity: 0, scale: 0.95, y: 20 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 20 }}
            className="bg-surface border border-outline-variant/60 w-full max-w-lg rounded-3xl overflow-hidden shadow-2xl flex flex-col"
          >
            {/* Modal Header */}
            <div className="p-6 border-b border-outline-variant/30 bg-surface-container/50 flex items-start gap-4">
              <div className="w-12 h-12 rounded-2xl bg-red-500/20 border border-red-500/40 flex items-center justify-center text-red-600 dark:text-red-400 shrink-0">
                <ShieldAlert className="w-6 h-6" />
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-lg font-black text-on-surface tracking-tight">Delete Whole Placed Orders</h3>
                  <button
                    onClick={() => {
                      setIsDeleteAllModalOpen(false);
                      setDeletePassword('');
                      setPasswordError(null);
                      setShowPassword(false);
                    }}
                    className="p-1.5 hover:bg-surface-container rounded-xl text-secondary hover:text-on-surface transition-colors cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
                <p className="text-xs text-secondary mt-1">
                  Permanent action. Master authorization password verification is required to erase all placed order records.
                </p>
              </div>
            </div>

            {/* Scope Summary */}
            <form onSubmit={handleDeleteWholePlacedOrders} className="p-6 space-y-5">
              <div className="p-4 rounded-2xl bg-red-500/5 border border-red-500/20 space-y-3">
                <div className="flex items-center gap-2 text-xs font-bold text-red-600 dark:text-red-400">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>The following records will be permanently erased:</span>
                </div>
                <div className="grid grid-cols-3 gap-3 pt-1">
                  <div className="p-3 bg-surface rounded-xl border border-red-500/20 text-center">
                    <span className="text-[10px] font-bold text-secondary uppercase block">Orders</span>
                    <span className="text-sm font-black text-on-surface font-mono mt-0.5 block">{ordersInView.length}</span>
                  </div>
                  <div className="p-3 bg-surface rounded-xl border border-red-500/20 text-center">
                    <span className="text-[10px] font-bold text-secondary uppercase block">Volume</span>
                    <span className="text-sm font-black text-on-surface font-mono mt-0.5 block">{totalVolumeAll.toFixed(1)} Q</span>
                  </div>
                  <div className="p-3 bg-surface rounded-xl border border-red-500/20 text-center">
                    <span className="text-[10px] font-bold text-secondary uppercase block">Value</span>
                    <span className="text-xs font-black text-on-surface font-mono mt-0.5 block">₹ {formatINR(totalValueAll)}</span>
                  </div>
                </div>
                <p className="text-[11px] text-secondary leading-relaxed font-medium">
                  This will purge all placed order documents from both Cloud Firestore and browser storage. This operation cannot be reversed.
                </p>
              </div>

              {/* Password Input */}
              <div className="space-y-2">
                <label className="text-xs font-bold text-on-surface flex items-center justify-between">
                  <span className="flex items-center gap-1.5">
                    <Lock className="w-3.5 h-3.5 text-primary" />
                    Enter Master Password to Confirm
                  </span>
                  <span className="text-[10px] text-secondary font-mono">Master Authorization Required</span>
                </label>
                <div className="relative">
                  <input
                    type={showPassword ? "text" : "password"}
                    value={deletePassword}
                    onChange={(e) => {
                      setDeletePassword(e.target.value);
                      if (passwordError) setPasswordError(null);
                    }}
                    placeholder="Enter password..."
                    autoFocus
                    className="w-full bg-surface-container border border-outline-variant/50 rounded-xl px-4 py-2.5 text-xs text-on-surface placeholder:text-secondary focus:outline-none focus:border-red-500 transition-colors pr-10 font-mono font-bold"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-secondary hover:text-on-surface p-1 transition-colors cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                {passwordError && (
                  <p className="text-[11px] text-red-500 font-bold flex items-center gap-1.5 mt-1">
                    <AlertTriangle className="w-3 h-3" />
                    {passwordError}
                  </p>
                )}
              </div>

              {/* Action Buttons */}
              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setIsDeleteAllModalOpen(false);
                    setDeletePassword('');
                    setPasswordError(null);
                    setShowPassword(false);
                  }}
                  disabled={isDeletingAll}
                  className="px-5 py-2.5 rounded-xl border border-outline-variant/30 text-xs font-bold text-secondary hover:text-on-surface hover:bg-surface-container transition-all cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isDeletingAll || !deletePassword}
                  className="px-5 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 active:scale-95 text-white text-xs font-black uppercase tracking-wider transition-all flex items-center justify-center gap-2 shadow-lg shadow-red-600/25 cursor-pointer disabled:opacity-50"
                >
                  {isDeletingAll ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Deleting Whole Placed Orders...</span>
                    </>
                  ) : (
                    <>
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Permanently Delete All</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </motion.div>
        </div>
      )}
    </AnimatePresence>,
    document.body
  ) : null);

  const renderToast = () => (
    <AnimatePresence>
      {toastMessage && (
        <motion.div
          initial={{ opacity: 0, y: 50, scale: 0.95 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 20, scale: 0.95 }}
          className="fixed bottom-8 right-8 z-[100] bg-neutral-900 text-white border border-neutral-700 shadow-2xl px-5 py-3.5 rounded-2xl flex items-center gap-3 text-xs font-bold"
        >
          <div className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse" />
          <span>{toastMessage}</span>
        </motion.div>
      )}
    </AnimatePresence>
  );

  if (isMerchant) {
    return (
      <>
        <MerchantOrdersView 
          orders={currentPlacedOrders} 
          isLoading={isLoading} 
          onRefresh={() => loadOrders(true)}
          onLoadMore={buyerAfter ? () => loadOrders(false, buyerAfter) : undefined}
          sortOrder={sortOrder}
          onSortOrderChange={(nextSort) => {
            sortOrderRef.current = nextSort;
            setSortOrder(nextSort);
            setBuyerAfter(null);
            loadOrders(true, null, nextSort);
          }}
        />
        {renderToast()}
      </>
    );
  }

  return (
    <div className="p-4 sm:p-8 space-y-8 max-w-7xl mx-auto pb-32">
      <div className="flex flex-col justify-between gap-4 md:flex-row md:items-end">
        <div className="space-y-1">
          <h1 className="flex items-center gap-2.5 text-3xl font-black tracking-tight">
            {offlineOnly && <ClipboardList className="h-7 w-7 text-sky-600 dark:text-sky-400" />}
            {offlineOnly ? 'Offline Orders' : 'Logistics Pipeline'}
          </h1>
          <p className="text-sm font-medium text-secondary">
            {offlineOnly ? 'Tracking and history of offline procurement shipments.' : 'Tracking and history of all procurement shipments with Firestore integration.'}
          </p>
        </div>
        <div className="flex items-center gap-3 flex-wrap">
          {offlineOnly && (
            <button type="button" onClick={() => setIsOfflineOrderComposerOpen(true)}
              className="flex items-center gap-2 rounded-xl bg-sky-700 px-4 py-2 text-xs font-black uppercase tracking-wider text-white hover:bg-sky-800">
              <PlusCircle className="size-4" /> Create Offline Order
            </button>
          )}
          {!offlineOnly && <button
            type="button"
            onClick={() => {
              setIsDeleteAllModalOpen(true);
              setDeletePassword('');
              setPasswordError(null);
              setShowPassword(false);
            }}
            className="flex items-center gap-2 px-4 py-2 bg-red-500/10 hover:bg-red-500/20 text-red-600 dark:text-red-400 rounded-xl text-xs font-black transition-all border border-red-500/25 shadow-sm hover:border-red-500/40 cursor-pointer"
            title="Delete Whole Placed Orders"
          >
            <Trash2 className="w-3.5 h-3.5 text-red-500" />
            <span>Delete Whole Placed Orders</span>
          </button>}
          <button 
            onClick={() => loadOrders(true)}
            className={cn(
              "px-4 py-2 rounded-xl text-xs font-black uppercase tracking-wider transition-all flex items-center gap-2 shadow-sm cursor-pointer",
              offlineOnly
                ? "border border-sky-500/25 bg-sky-500/5 text-sky-700 hover:bg-sky-500/10 dark:text-sky-300"
                : "border border-outline-variant bg-surface hover:bg-surface-container text-primary",
            )}
          >
            {isLoading ? <Loader2 className="w-3 h-3 animate-spin" /> : offlineOnly ? "Refresh Offline Orders" : "Refresh Pipeline"}
          </button>
        </div>
      </div>

      <AnimatePresence>
        {!offlineOnly && showAutoSentBanner && (
          <motion.div
            initial={{ opacity: 0, y: -20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -20 }}
            className="p-5 bg-gradient-to-r from-emerald-50 to-teal-500/10 dark:from-emerald-950/10 dark:to-teal-950/5 border border-emerald-500/20 rounded-2xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 shadow-md shadow-emerald-500/5 font-sans"
          >
            <div className="flex items-start gap-3.5">
              <div className="w-10 h-10 rounded-full bg-emerald-500/10 flex items-center justify-center text-emerald-600 dark:text-emerald-400 shrink-0 border border-emerald-500/25">
                <CheckCircle2 className="w-5 h-5 animate-pulse" />
              </div>
              <div className="space-y-1.5">
                <p className="text-sm font-black text-slate-950 dark:text-slate-100 leading-none">Order Grouped & Dispatched Automatically!</p>
                <p className="text-xs text-secondary/90 font-medium leading-relaxed max-w-2xl">
                  The system has automatically compiled your multipart purchase order (PO) and transmitted it via <strong className="text-emerald-700 dark:text-emerald-400 font-bold">SMTP Mail</strong> to the assigned supplier's inbox, and also dispatched an automated <strong className="text-emerald-700 dark:text-emerald-400 font-bold">WhatsApp notification</strong> to the buyer consignee(s).
                </p>
              </div>
            </div>
            <button
              onClick={() => setShowAutoSentBanner(false)}
              className="px-3 py-1.5 hover:bg-emerald-500/15 dark:hover:bg-emerald-400/10 rounded-lg text-[10px] font-black uppercase tracking-widest text-emerald-700 dark:text-emerald-400 transition-colors border border-emerald-500/15"
            >
              Dismiss
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Filter Control Bar with Arrived and Supplier Channels */}
      <motion.div 
        initial={{ opacity: 0, y: 16, scale: 0.99 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.42, ease: [0.16, 1, 0.3, 1] }}
        className={cn(
          "flex flex-col lg:flex-row lg:items-center justify-between gap-3 liquid-glass p-3.5 sm:p-4 rounded-2xl shadow-sm",
          "premium-border",
        )}
      >
        {/* Status / Arrived Filter Tabs */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 text-xs font-black text-secondary uppercase tracking-widest mr-1">
            <Filter className={cn("w-4 h-4", "text-primary")} />
            <span>Filter:</span>
          </div>

          <button
            type="button"
            onClick={() => setStatusFilter('all')}
            className={cn(
              "px-3.5 py-2 rounded-xl text-xs font-black uppercase tracking-wider transition-all cursor-pointer border flex items-center gap-2",
              statusFilter === 'all'
                ? "bg-primary text-on-primary border-primary shadow-sm"
                : "bg-surface text-secondary hover:bg-surface-container border-outline-variant/40"
            )}
            aria-pressed={statusFilter === 'all'}
          >
            <span>All Orders</span>
            <span className={cn(
              "text-[10px] px-1.5 py-0.5 rounded font-mono font-bold",
              statusFilter === 'all' ? "bg-black/20 text-white" : "bg-neutral-200 dark:bg-neutral-800 text-secondary"
            )}>
              {counts.all}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setStatusFilter('arrived')}
            className={cn(
              "px-3.5 py-2 rounded-xl text-xs font-black uppercase tracking-wider transition-all cursor-pointer border flex items-center gap-2",
              statusFilter === 'arrived'
                ? "bg-emerald-600 text-white border-emerald-600 shadow-md shadow-emerald-600/20"
                : "bg-surface text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/10 border-outline-variant/40"
            )}
            aria-pressed={statusFilter === 'arrived'}
          >
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
            <span>Arrived</span>
            <span className={cn(
              "text-[10px] px-1.5 py-0.5 rounded font-mono font-bold",
              statusFilter === 'arrived' ? "bg-white/20 text-white" : "bg-emerald-500/15 text-emerald-800 dark:text-emerald-300"
            )}>
              {counts.arrived}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setStatusFilter('in_transit')}
            className={cn(
              "px-3.5 py-2 rounded-xl text-xs font-black uppercase tracking-wider transition-all cursor-pointer border flex items-center gap-2",
              statusFilter === 'in_transit'
                ? "bg-amber-600 text-white border-amber-600 shadow-md shadow-amber-600/20"
                : "bg-surface text-secondary hover:bg-surface-container border-outline-variant/40"
            )}
            aria-pressed={statusFilter === 'in_transit'}
          >
            <Truck className="w-3.5 h-3.5 text-amber-500" />
            <span>In Transit</span>
            <span className={cn(
              "text-[10px] px-1.5 py-0.5 rounded font-mono font-bold",
              statusFilter === 'in_transit' ? "bg-white/20 text-white" : "bg-neutral-200 dark:bg-neutral-800 text-secondary"
            )}>
              {counts.inTransit}
            </span>
          </button>
        </div>

        {/* Dropdown Selectors */}
        <div className="flex flex-wrap items-center gap-2.5">
          <label className="relative w-full sm:w-48">
            <Search aria-hidden="true" className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-secondary" />
            <input
              aria-label="Search placed orders"
              value={orderSearch}
              onChange={(event) => setOrderSearch(event.target.value)}
              placeholder="Search PO, buyer, brand…"
              className="w-full rounded-xl border border-outline-variant bg-surface-container py-2.5 pl-9 pr-3 text-xs text-on-surface focus:outline-none focus:ring-1 focus:ring-primary"
            />
          </label>
          {/* Date Sort Order Dropdown */}
          <div className="w-full sm:w-40">
            <select
              aria-label="Sort placed orders by date"
              value={sortOrder}
              onChange={(e) => {
                const nextSort = e.target.value as OrderPlacementSortDirection;
                sortOrderRef.current = nextSort;
                setSortOrder(nextSort);
              }}
              className="w-full bg-surface-container text-on-surface text-xs font-bold px-3 py-2.5 rounded-xl border border-outline-variant focus:outline-none focus:ring-1 focus:ring-primary cursor-pointer tracking-wider"
            >
              <option value="newest">Newest First</option>
              <option value="oldest">Oldest First</option>
            </select>
          </div>

          {/* Status Dropdown Filter */}
          <div className="w-full sm:w-44">
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as any)}
              className="w-full bg-surface-container text-on-surface text-xs font-bold px-3 py-2.5 rounded-xl border border-outline-variant focus:outline-none focus:ring-1 focus:ring-primary cursor-pointer tracking-wider"
            >
              <option value="all">📦 Status: All Orders</option>
              <option value="arrived">✅ Status: Arrived</option>
              <option value="in_transit">🚚 Status: In Transit</option>
            </select>
          </div>

          {/* Supplier Dropdown Filter */}
          {allSuppliers.length > 0 && (
            <div className="w-full sm:w-52">
              <select
                value={supplierFilter}
                onChange={(e) => setSupplierFilter(e.target.value)}
                className="w-full bg-surface-container text-on-surface text-xs font-bold px-3 py-2.5 rounded-xl border border-outline-variant focus:outline-none focus:ring-1 focus:ring-primary cursor-pointer tracking-wider"
              >
                <option value="all">🌐 All Regional Suppliers</option>
                {allSuppliers.map((sup) => (
                  <option key={sup} value={sup}>🌾 {sup}</option>
                ))}
              </select>
            </div>
          )}
        </div>
      </motion.div>

      {(isOfflineOrderComposerOpen || offlineContactOrder) && (
        <Suspense fallback={<PageFallback fullScreen={false} label="Opening offline order form…" />}>
          <OfflineOrderComposer
            supplierOptions={allSuppliers}
            initialOrder={offlineContactOrder}
            onClose={() => {
              setIsOfflineOrderComposerOpen(false);
              setOfflineContactOrder(null);
            }}
            onPlaced={(order) => {
              setCurrentPlacedOrders((current) => [order, ...current.filter((item) => String(item.id) !== String(order.id))]);
              setStatusFilter('all');
              setOrderSearch('');
              setSupplierFilter('all');
              setEmailFilter('all');
              setVisibleCardCount(30);
            }}
          />
        </Suspense>
      )}

      {/* PO Email Tracking Filter Sub-Bar */}
      <motion.div
        initial={{ opacity: 0, y: 12, scale: 0.99 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
        className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 bg-surface-container-low/70 dark:bg-neutral-900/60 p-3.5 rounded-2xl border border-outline-variant/30 text-xs shadow-xs"
      >
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="flex items-center gap-1 text-[11px] font-black text-secondary uppercase tracking-wider mr-2">
            <Mail className="w-3.5 h-3.5 text-primary" />
            <span>PO Email:</span>
          </div>

          {[
            { id: 'all', label: 'All Emails', count: emailCounts.all },
            { id: 'queued', label: 'Queued / Sending', count: emailCounts.queued },
            { id: 'sent_unconfirmed', label: 'Sent / Unconfirmed', count: emailCounts.sentUnconfirmed },
            { id: 'delivered', label: 'Delivered', count: emailCounts.delivered },
            { id: 'bounced', label: 'Bounced / Failed', count: emailCounts.bounced },
            { id: 'awaiting_ack', label: 'Awaiting Ack', count: emailCounts.awaitingAck },
            { id: 'acknowledged', label: 'Acknowledged', count: emailCounts.acknowledged },
          ].map(tab => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setEmailFilter(tab.id as any)}
              className={cn(
                "px-2.5 py-1.5 rounded-xl text-[11px] font-bold tracking-tight transition-all cursor-pointer border flex items-center gap-1.5",
                emailFilter === tab.id
                  ? "bg-primary text-white border-primary shadow-xs"
                  : "bg-surface text-secondary hover:bg-surface-container border-outline-variant/30"
              )}
            >
              <span>{tab.label}</span>
              <span className={cn(
                "text-[9.5px] px-1.5 py-0.2 rounded font-mono font-bold",
                emailFilter === tab.id ? "bg-black/25 text-white" : "bg-neutral-200 dark:bg-neutral-800 text-secondary"
              )}>
                {tab.count}
              </span>
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2 self-end lg:self-auto shrink-0">
          <button
            type="button"
            onClick={handleCheckBounces}
            disabled={isCheckingBounces}
            className="px-3 py-1.5 bg-surface hover:bg-surface-container text-secondary hover:text-on-surface border border-outline-variant/50 rounded-xl text-[11px] font-bold tracking-tight flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-50"
            title="Scan Gmail mailbox via gmail.readonly for Mailer-Daemon bounce notifications"
          >
            {isCheckingBounces ? (
              <Loader2 className="w-3.5 h-3.5 text-primary animate-spin" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5 text-secondary" />
            )}
            <span>Scan Bounces</span>
          </button>
        </div>
      </motion.div>

      <div className="grid grid-cols-12 gap-2 sm:gap-8 font-sans">
        <div className="col-span-12 space-y-6">
          {isLoading && ordersInView.length === 0 ? (
            <PageFallback fullScreen={false} label="Loading orders..." />
          ) : ordersInView.length === 0 ? (
            <div className="p-16 text-center select-none bg-surface border border-dashed border-outline-variant rounded-2xl">
              <p className="text-sm text-secondary italic">
                {offlineOnly ? 'No offline POs yet. Create one here when an order was agreed outside the app.' : 'No orders placed yet. Group active requests in the Orders view to begin.'}
              </p>
            </div>
          ) : filteredPlacedOrders.length === 0 ? (
            <div className="p-16 text-center select-none bg-surface border border-dashed border-outline-variant rounded-2xl space-y-3">
              <p className="text-xs text-secondary italic font-bold uppercase tracking-wider">
                No orders match the current filters.
              </p>
              {(statusFilter !== 'all' || supplierFilter !== 'all' || emailFilter !== 'all' || orderSearch.trim()) && (
                <button
                  type="button"
                  onClick={() => {
                    setStatusFilter('all');
                    setSupplierFilter('all');
                    setEmailFilter('all');
                    setOrderSearch('');
                  }}
                  className="px-4 py-1.5 bg-primary/10 hover:bg-primary/20 text-primary rounded-xl text-xs font-black uppercase tracking-wider transition-all cursor-pointer"
                >
                  Reset All Filters
                </button>
              )}
            </div>
          ) : (
            displayedPlacedOrders.map((order: any, idx: number) => {
              const calculatedAmt = calculateGroupedPoTotalAmount(order);
              const displayTotalStr = calculatedAmt > 0 ? `₹ ${formatINR(calculatedAmt)}` : (typeof order.total === 'number' ? `₹ ${formatINR(order.total)}` : (order.total || '₹ 0'));

              return (
                <motion.div 
                  key={order.id}
                  layout="position"
                  initial={{ opacity: 0, y: 10, scale: 0.99 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  whileHover={{ y: -3, transition: { type: 'spring', stiffness: 360, damping: 28 } }}
                  transition={{
                    layout: { type: 'spring', stiffness: 320, damping: 32 },
                    opacity: { duration: 0.2, delay: Math.min(idx, 6) * 0.018, ease: 'easeOut' },
                    y: { type: 'spring', stiffness: 280, damping: 26, delay: Math.min(idx, 6) * 0.018 },
                    scale: { duration: 0.2, delay: Math.min(idx, 6) * 0.018, ease: 'easeOut' },
                  }}
                  className="floating-card liquid-glass p-6 rounded-2xl flex flex-col gap-6 relative overflow-hidden group interactive-card premium-border transition-all duration-300"
                >
                  <div className="absolute -right-8 -top-8 w-28 h-28 rounded-full bg-primary/10 blur-3xl pointer-events-none opacity-30 group-hover:opacity-70 transition-opacity" />
                  <div className="flex flex-col md:flex-row gap-6 relative z-10">
                  {/* Expand controls */}
                  <div 
                    className="absolute top-0 right-0 w-12 h-16 bg-primary/5 opacity-40 hover:opacity-100 transition-opacity flex items-center justify-center cursor-pointer z-10 rounded-bl-xl border-l border-b border-outline-variant/30"
                    onClick={() => setExpandedId(expandedId === order.id ? null : order.id)}
                  >
                    <ChevronRight className={cn("w-5 h-5 text-primary transition-transform duration-500", expandedId === order.id && "rotate-90")} />
                  </div>

                  <div className="flex flex-col items-start md:items-center gap-2 shrink-0 w-auto md:w-20">
                    <div className="w-16 h-16 rounded-2xl bg-surface-container flex items-center justify-center shrink-0 border border-outline-variant shadow-2xs">
                      {order.id.startsWith('TC') || order.id.startsWith('PO') ? <Layers className="w-8 h-8 text-primary" /> : 
                       order.status === 'In Transit' ? <Truck className="w-8 h-8 text-primary" /> : <Package className="w-8 h-8 text-secondary" />}
                    </div>

                    {/* Dispatch Notification Status Icons (Mail & WhatsApp) positioned directly under the icon */}
                    {(() => {
                      const trk = trackingRecordMap[order.id];

                      // 1. MAIL NOTIFICATION STATUS:
                      // Green: Gmail API confirms successful email submission.
                      // Blue: Email dispatch is currently in progress.
                      // Red: Email dispatch failed.
                      // Grey: Email has not been attempted.
                      const isEmailInProgress = retryingOrderEmail === order.id || order.poEmailStatus === 'Sending' || order.poEmailStatus === 'In Progress';
                      const isEmailSent = !isEmailInProgress && Boolean(
                        order.poEmailStatus === 'Sent' || 
                        trk?.status === 'Sent' || 
                        trk?.gmailMessageId || 
                        (order.purchaseOrderSent && order.poEmailStatus !== 'Failed' && trk?.status !== 'Failed')
                      );
                      const isEmailFailed = !isEmailInProgress && !isEmailSent && Boolean(
                        order.poEmailStatus === 'Failed' || 
                        trk?.status === 'Failed'
                      );
                      const emailState: 'green' | 'blue' | 'red' | 'grey' = 
                        isEmailInProgress ? 'blue' : 
                        isEmailSent ? 'green' : 
                        isEmailFailed ? 'red' : 'grey';

                      const emailTooltip = 
                        emailState === 'green' ? "Gmail API confirmed: Purchase order email submitted successfully" :
                        emailState === 'blue' ? "PO email dispatch is currently in progress..." :
                        emailState === 'red' ? (order.poEmailError || trk?.error ? `PO email failed: ${order.poEmailError || trk?.error}` : "PO email dispatch failed") :
                        "PO email has not been attempted";

                      // 2. WHATSAPP NOTIFICATION STATUS:
                      // Green: Meta WhatsApp Cloud API successfully accepted the message.
                      // Blue: WhatsApp dispatch is in progress.
                      // Red: WhatsApp dispatch failed.
                      // Grey: WhatsApp dispatch has not been attempted.
                      // Important: "Accepted" means accepted by Meta Cloud API; "Delivered" requires confirmed delivery webhook.
                      const isWaInProgress = retryingOrderWhatsApp === order.id || order.whatsappStatus === 'Sending' || order.whatsappStatus === 'In Progress';
                      const isWaDelivered = Boolean(order.whatsappStatus === 'Delivered' || trk?.whatsappStatus === 'Delivered');
                      const isWaAccepted = !isWaInProgress && Boolean(
                        isWaDelivered || 
                        order.whatsappStatus === 'Accepted' || 
                        trk?.whatsappStatus === 'Accepted' || 
                        (order.whatsappSent && order.whatsappStatus !== 'Failed' && trk?.whatsappStatus !== 'Failed')
                      );
                      const isWaFailed = !isWaInProgress && !isWaAccepted && Boolean(
                        order.whatsappStatus === 'Failed' || 
                        trk?.whatsappStatus === 'Failed' ||
                        (order.originalOrders && order.originalOrders.some((s: any) => s.whatsappStatus === 'Failed'))
                      );
                      const waState: 'green' | 'blue' | 'red' | 'grey' = 
                        isWaInProgress ? 'blue' : 
                        isWaAccepted ? 'green' : 
                        isWaFailed ? 'red' : 'grey';

                      const waTooltip = 
                        waState === 'green' ? (isWaDelivered ? "Meta WhatsApp: Delivery confirmed to customer device" : "Meta WhatsApp: Message accepted by Cloud API") :
                        waState === 'blue' ? "WhatsApp dispatch is currently in progress..." :
                        waState === 'red' ? (order.whatsappError || trk?.whatsappError ? `WhatsApp failed: ${order.whatsappError || trk?.whatsappError}` : "WhatsApp dispatch failed") :
                        "WhatsApp dispatch has not been attempted";

                      return (
                        <div className="flex flex-row md:flex-col items-center gap-1.5 w-auto md:w-full">
                          {/* MAIL STATUS INDICATOR */}
                          <div 
                            className={cn(
                              "w-full inline-flex items-center justify-center gap-1 py-1 px-1.5 rounded-lg text-[9px] font-black uppercase tracking-wider border transition-all select-none cursor-default",
                              emailState === 'green' && "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30 shadow-2xs",
                              emailState === 'blue' && "bg-blue-500/10 text-blue-700 dark:text-blue-300 border-blue-500/30 shadow-2xs animate-pulse",
                              emailState === 'red' && "bg-red-500/10 text-red-700 dark:text-red-300 border-red-500/30 shadow-2xs",
                              emailState === 'grey' && "bg-neutral-100 dark:bg-neutral-800/40 text-neutral-400 dark:text-neutral-500 border-neutral-200 dark:border-neutral-800 opacity-60"
                            )}
                            title={emailTooltip}
                          >
                            <Mail className={cn(
                              "w-3 h-3 shrink-0",
                              emailState === 'green' && "text-emerald-600 dark:text-emerald-400",
                              emailState === 'blue' && "text-blue-600 dark:text-blue-400",
                              emailState === 'red' && "text-red-600 dark:text-red-400",
                              emailState === 'grey' && "text-neutral-400 dark:text-neutral-500"
                            )} />
                            <span>Mail</span>
                            {emailState === 'green' && <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" />}
                            {emailState === 'blue' && <Loader2 className="w-2.5 h-2.5 animate-spin text-blue-600 dark:text-blue-400 shrink-0" />}
                            {emailState === 'red' && <span className="w-1.5 h-1.5 rounded-full bg-red-500 shrink-0" />}
                          </div>

                          {/* WHATSAPP STATUS INDICATOR */}
                          <div 
                            className={cn(
                              "w-full inline-flex items-center justify-center gap-1 py-1 px-1.5 rounded-lg text-[9px] font-black uppercase tracking-wider border transition-all select-none cursor-default",
                              waState === 'green' && "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30 shadow-2xs",
                              waState === 'blue' && "bg-blue-500/10 text-blue-700 dark:text-blue-300 border-blue-500/30 shadow-2xs animate-pulse",
                              waState === 'red' && "bg-red-500/10 text-red-700 dark:text-red-300 border-red-500/30 shadow-2xs",
                              waState === 'grey' && "bg-neutral-100 dark:bg-neutral-800/40 text-neutral-400 dark:text-neutral-500 border-neutral-200 dark:border-neutral-800 opacity-60"
                            )}
                            title={waTooltip}
                          >
                            <svg 
                              className={cn(
                                "w-3 h-3 fill-current shrink-0",
                                waState === 'green' && "text-emerald-600 dark:text-emerald-400",
                                waState === 'blue' && "text-blue-600 dark:text-blue-400",
                                waState === 'red' && "text-red-600 dark:text-red-400",
                                waState === 'grey' && "text-neutral-400 dark:text-neutral-500"
                              )} 
                              viewBox="0 0 24 24"
                            >
                              <path d="M.057 24l1.687-6.163c-1.041-1.804-1.588-3.849-1.587-5.946.003-6.556 5.338-11.891 11.893-11.891 3.181.001 6.167 1.24 8.413 3.488 2.245 2.248 3.481 5.236 3.48 8.414-.003 6.557-5.338 11.892-11.893 11.892-1.99-.001-3.951-.5-5.688-1.448l-6.305 1.654zm6.597-3.807c1.676.995 3.276 1.591 5.392 1.592 5.448 0 9.886-4.434 9.889-9.885.002-5.462-4.415-9.89-9.881-9.892-5.452 0-9.887 4.434-9.889 9.884-.001 2.225.651 3.891 1.746 5.634l-.999 3.648 3.742-.981zm11.387-5.464c-.074-.124-.272-.198-.57-.347-.297-.149-1.758-.868-2.031-.967-.272-.099-.47-.149-.669.149-.198.297-.768.967-.941 1.165-.173.198-.347.223-.644.074-.297-.149-1.255-.462-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.297-.347.446-.521.151-.172.2-.296.3-.495.099-.198.05-.372-.025-.521-.075-.148-.669-1.611-.916-2.206-.242-.579-.487-.501-.669-.51l-.57-.01c-.198 0-.52.074-.792.372s-1.04 1.016-1.04 2.479 1.065 2.876 1.213 3.074c.149.198 2.095 3.2 5.076 4.487.709.306 1.263.489 1.694.626.712.226 1.36.194 1.872.118.571-.085 1.758-.719 2.006-1.413.248-.695.248-1.29.173-1.414z"/>
                            </svg>
                            <span className="truncate">WhatsApp</span>
                            {waState === 'green' && <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" />}
                            {waState === 'blue' && <Loader2 className="w-2.5 h-2.5 animate-spin text-blue-600 dark:text-blue-400 shrink-0" />}
                            {waState === 'red' && <span className="w-1.5 h-1.5 rounded-full bg-red-500 shrink-0" />}
                          </div>
                        </div>
                      );
                    })()}
                  </div>

                  <div className="flex-1 space-y-4 pr-12">
                    <div className="flex flex-col md:flex-row md:items-center justify-between gap-2">
                      <div>
                        <h3 className="font-black text-lg flex flex-wrap items-center gap-2">
                          <span className="font-mono text-primary font-black tracking-wide text-lg" title="Encrypted Confidential Purchase Order Reference">
                            {resolveGroupedPoNumber(order)}
                          </span>
                        {isOfflinePlacedOrder(order) && (
                          <span className="rounded-full border border-sky-500/20 bg-sky-500/10 px-2.5 py-0.5 text-[9px] font-black uppercase tracking-wider text-sky-700 dark:text-sky-300">
                            Offline PO
                          </span>
                        )}
                          {order.supplierSubOrderNo && (
                            <span className="text-xs font-mono font-bold px-2.5 py-0.5 rounded bg-blue-50 dark:bg-blue-900/30 border border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-300" title="Supplier Sub-Order Reference">
                              {order.supplierSubOrderNo}
                            </span>
                          )}
                          {(() => {
                            const trk = trackingRecordMap[order.id];
                            const status = trk?.status || (isOfflinePlacedOrder(order)
                              ? (order.poEmailStatus || 'Not Sent')
                              : (order.purchaseOrderSent || order.poEmailStatus === 'Sent' ? 'Sent' : 'Queued'));
                            const cfg = getStatusBadgeConfig(status);
                            const supplierEmail = trk?.recipientEmail || order.sellerEmail || '';
                            const isQueued = status === 'Queued' || status === 'Ready' || status === 'Pending';
                            const remarksStr = order.remarks || (order.originalOrders && order.originalOrders[0]?.remarks) || 'Standard dispatch';
                            const gmailComposeUrl = supplierEmail ? `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(supplierEmail)}&cc=nani@tejasc.in&su=${encodeURIComponent(`Tejas Canvassing: Purchase Order ${order.id} - ${order.supplier || 'Supplier'}`)}&body=${encodeURIComponent(`Official Purchase Order ${order.id}\nSupplier: ${order.supplier || 'Supplier'}\nTotal: ${order.total}\nRemarks: ${remarksStr}\n\nPlease confirm delivery.`)}` : '';

                            return (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSelectedOrderForTracking(order);
                                }}
                                className={cn(
                                  "text-[10px] px-2.5 py-0.5 rounded-full font-black uppercase tracking-wider flex items-center gap-1.5 border transition-all cursor-pointer hover:opacity-90 shadow-2xs",
                                  cfg.bg
                                )}
                                title="Click to view Email Delivery & Acknowledgement Tracking"
                              >
                                <Mail className="w-3 h-3" />
                                <span>PO Email: {status}</span>
                                {trk?.acknowledgedAt && <CheckCircle2 className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />}
                              </button>
                            );
                          })()}
                        </h3>
                        {(() => {
                          let qtyDisplay = String(order.items || '').trim();
                          // Strip any "TC Grouped Orders" wrapping or parentheses
                          if (/TC Grouped Orders/i.test(qtyDisplay)) {
                            qtyDisplay = qtyDisplay.replace(/TC Grouped Orders\s*\(?([^)]*)\)?/i, '$1').trim();
                          }
                          // Fallback to calculated sum from sub-orders or order.qty
                          if (!qtyDisplay || qtyDisplay === 'Bulk Grain Lot') {
                            if (order.originalOrders && Array.isArray(order.originalOrders) && order.originalOrders.length > 0) {
                              const sumQtl = order.originalOrders.reduce((sum: number, so: any) => sum + (Number(so.qty) || 0), 0);
                              if (sumQtl > 0) qtyDisplay = `${sumQtl.toFixed(2)} QTLS`;
                            } else if (order.qty) {
                              const q = Number(order.qty);
                              if (!isNaN(q) && q > 0) qtyDisplay = `${q.toFixed(2)} QTLS`;
                            }
                          }

                          return (
                            <div className="flex items-center gap-2 text-base font-black text-on-surface tracking-tight">
                              <span>{qtyDisplay}</span>
                            </div>
                          );
                        })()}
                      </div>
                      <div className="md:text-right">
                        <p className="text-base font-black text-on-surface">{displayTotalStr}</p>
                        <p className="text-[10px] font-bold text-secondary uppercase italic">{order.date}</p>
                      </div>
                    </div>

                    {/* Supplier & Consignee Buyers Info Panel (Replacing Progress Bar) */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 bg-surface-container-low/60 dark:bg-neutral-900/40 p-4 rounded-xl border border-outline-variant/30">
                      <div className="space-y-1">
                        <span className="text-[9px] font-black tracking-widest text-secondary uppercase block">
                          MILLER
                        </span>
                        <p className="text-xs font-black text-on-surface uppercase flex items-center gap-1.5">
                          <span className="w-1.5 h-1.5 rounded-full bg-amber-550" />
                          {sanitizeSupplierName(order.supplier || (order.originalOrders && order.originalOrders[0]?.supplier), 'Direct Mill')}
                        </p>
                      </div>

                      <div className="space-y-1.5">
                        <span className="text-[9px] font-black tracking-widest text-secondary uppercase block">
                          BUYERS
                        </span>
                        <div className="flex flex-wrap gap-1.5">
                          {(() => {
                            const buyersList = (() => {
                              if (order.originalOrders && Array.isArray(order.originalOrders) && order.originalOrders.length > 0) {
                                const list = Array.from(new Set(
                                  order.originalOrders
                                    .map((sub: any) => (sub.buyer || sub.customerName || sub.shopName || '').trim())
                                    .filter(Boolean)
                                ));
                                if (list.length > 0) return list;
                              }
                              if (order.buyer) {
                                return [order.buyer];
                              }
                              return ['Unassigned Buyer'];
                            })();

                            return buyersList.map((buyerName: string, bIdx: number) => (
                              <span 
                                key={bIdx} 
                                className="px-2 py-0.5 rounded-md bg-[#faf8f5] dark:bg-neutral-900 border border-outline-variant/40 text-[10px] font-bold text-neutral-800 dark:text-neutral-200 uppercase tracking-wide flex items-center gap-1 shadow-2xs"
                              >
                                <span className="w-1 h-1 rounded-full bg-primary/60 shrink-0" />
                                <span>{buyerName}</span>
                              </span>
                            ));
                          })()}
                        </div>
                      </div>
                    </div>

                    {/* Notification Diagnostics Panel */}
                    {(() => {
                      const trk = trackingRecordMap[order.id];

                      // 1. Supplier PO Email: Sent / Simulated / Failed / Pending
                      const emailStatus: 'Sent' | 'Simulated' | 'Failed' | 'Pending' = (() => {
                        if (order.poEmailStatus === 'Simulated' || order.poEmailDryRun) {
                          return 'Simulated';
                        }
                        if (order.purchaseOrderSent || order.poEmailStatus === 'Sent' || trk?.status === 'Sent' || trk?.gmailMessageId) {
                          return 'Sent';
                        }
                        if (order.poEmailStatus === 'Failed' || trk?.status === 'Failed') {
                          return 'Failed';
                        }
                        return 'Pending';
                      })();
                      const emailError = order.poEmailError || trk?.error || '';

                      // 2. Customer WhatsApp: Accepted / Delivered / Simulated / Failed / Pending
                      // NOTE: We do NOT claim delivery solely because Meta accepted a message, nor treat Simulated dry-runs as sent.
                      const waStatus: 'Accepted' | 'Delivered' | 'Simulated' | 'Failed' | 'Pending' = (() => {
                        if (order.whatsappStatus === 'Simulated' || order.whatsappDryRun) {
                          return 'Simulated';
                        }
                        if (order.whatsappStatus === 'Delivered' || trk?.whatsappStatus === 'Delivered') {
                          return 'Delivered';
                        }
                        if (order.whatsappStatus === 'Accepted' || trk?.whatsappStatus === 'Accepted' || (order.whatsappSent && !order.whatsappStatus)) {
                          return 'Accepted';
                        }
                        if (order.whatsappStatus === 'Failed' || trk?.whatsappStatus === 'Failed') {
                          return 'Failed';
                        }
                        return 'Pending';
                      })();
                      const waError = order.whatsappError || trk?.whatsappError || '';

                      const activeEmailError = emailStatus === 'Failed' ? (emailError || 'PO email dispatch failed') : '';
                      const activeWaError = waStatus === 'Failed' ? (waError || 'Customer WhatsApp dispatch failed') : '';

                      const lastErrorMessage = (() => {
                        if (activeEmailError && activeWaError) {
                          return `PO Email: ${activeEmailError} | Customer WhatsApp: ${activeWaError}`;
                        }
                        if (activeEmailError) {
                          return activeEmailError.toLowerCase().includes('po email') || activeEmailError.toLowerCase().includes('purchase order')
                            ? activeEmailError
                            : `PO Email: ${activeEmailError}`;
                        }
                        if (activeWaError) {
                          return activeWaError.toLowerCase().includes('whatsapp')
                            ? activeWaError
                            : `Customer WhatsApp: ${activeWaError}`;
                        }
                        return '';
                      })();

                      const canRetryEmail = emailStatus !== 'Sent';
                      const canRetryWhatsApp = waStatus !== 'Delivered' && waStatus !== 'Accepted';

                      return (
                        <div className="bg-surface-container-low/70 dark:bg-neutral-900/50 p-3.5 rounded-xl border border-outline-variant/30 space-y-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-[9px] font-black tracking-widest text-secondary uppercase flex items-center gap-1">
                                <Activity className="w-3 h-3 text-primary" />
                                Notifications:
                              </span>

                              {/* Supplier PO Email Badge */}
                              <span className={cn(
                                "inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider border shadow-2xs",
                                emailStatus === 'Sent'
                                  ? "bg-blue-500/10 text-blue-700 dark:text-blue-300 border-blue-500/30"
                                  : emailStatus === 'Simulated'
                                  ? "bg-violet-500/10 text-violet-700 dark:text-violet-300 border-violet-500/30"
                                  : emailStatus === 'Failed'
                                  ? "bg-red-500/10 text-red-700 dark:text-red-300 border-red-500/30"
                                  : "bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30"
                              )}
                              title={emailStatus === 'Simulated' ? 'Preview Dry-Run: Supplier PO Email simulated (not actually sent)' : emailError ? `Supplier PO Email: ${emailStatus} - ${emailError}` : `Supplier PO Email: ${emailStatus}`}
                              >
                                <Mail className="w-3 h-3" />
                                <span>PO Email: {emailStatus}</span>
                                {emailStatus === 'Sent' && <CheckCircle2 className="w-2.5 h-2.5 text-blue-600 dark:text-blue-400" />}
                                {emailStatus === 'Failed' && <XCircle className="w-2.5 h-2.5 text-red-600 dark:text-red-400" />}
                              </span>

                              {/* Customer WhatsApp Badge */}
                              <span className={cn(
                                "inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider border shadow-2xs",
                                waStatus === 'Delivered'
                                  ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30"
                                  : waStatus === 'Accepted'
                                  ? "bg-blue-500/10 text-blue-700 dark:text-blue-300 border-blue-500/30"
                                  : waStatus === 'Simulated'
                                  ? "bg-violet-500/10 text-violet-700 dark:text-violet-300 border-violet-500/30"
                                  : waStatus === 'Failed'
                                  ? "bg-red-500/10 text-red-700 dark:text-red-300 border-red-500/30"
                                  : "bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30"
                              )}
                              title={waStatus === 'Simulated' ? 'Preview Dry-Run: Customer WhatsApp simulated (not actually sent)' : waError ? `Customer WhatsApp: ${waStatus} - ${waError}` : `Customer WhatsApp: ${waStatus}`}
                              >
                                <MessageSquare className="w-3 h-3" />
                                <span>Customer WhatsApp: {waStatus}</span>
                                {waStatus === 'Delivered' && <CheckCircle2 className="w-2.5 h-2.5 text-emerald-600 dark:text-emerald-400" />}
                                {waStatus === 'Accepted' && <span className="w-1.5 h-1.5 rounded-full bg-blue-500 animate-pulse" />}
                                {waStatus === 'Failed' && <XCircle className="w-2.5 h-2.5 text-red-600 dark:text-red-400" />}
                              </span>
                            </div>

                            {/* Retry Buttons */}
                            <div className="flex items-center gap-2">
                              {canRetryEmail && (
                                <button
                                  type="button"
                                  disabled={retryingOrderEmail === order.id}
                                  onClick={(e) => handleRetryEmail(order, e)}
                                  className="btn-tactile inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-blue-500/10 hover:bg-blue-600 text-blue-700 dark:text-blue-300 hover:text-white text-[10px] font-black uppercase tracking-wider border border-blue-500/30 transition-all cursor-pointer shadow-2xs disabled:opacity-50"
                                  title="Retry sending PO Email to supplier"
                                >
                                  {retryingOrderEmail === order.id ? (
                                    <Loader2 className="w-3 h-3 animate-spin" />
                                  ) : (
                                    <RefreshCw className="w-3 h-3" />
                                  )}
                                  <span>Retry PO Email</span>
                                </button>
                              )}

                              {canRetryWhatsApp && (
                                <button
                                  type="button"
                                  disabled={retryingOrderWhatsApp === order.id}
                                  onClick={(e) => handleRetryWhatsApp(order, e)}
                                  className="btn-tactile inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-500/10 hover:bg-emerald-600 text-emerald-700 dark:text-emerald-300 hover:text-white text-[10px] font-black uppercase tracking-wider border border-emerald-500/30 transition-all cursor-pointer shadow-2xs disabled:opacity-50"
                                  title="Retry sending WhatsApp notification to buyer(s)"
                                >
                                  {retryingOrderWhatsApp === order.id ? (
                                    <Loader2 className="w-3 h-3 animate-spin" />
                                  ) : (
                                    <RefreshCw className="w-3 h-3" />
                                  )}
                                  <span>Retry WhatsApp</span>
                                </button>
                              )}
                            </div>
                          </div>

                          {/* Last Error Message Display */}
                          {lastErrorMessage && (
                            <div className="flex items-start gap-1.5 p-2 rounded-lg bg-red-500/10 border border-red-500/20 text-red-700 dark:text-red-300 text-[11px] font-medium">
                              <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-red-600 dark:text-red-400" />
                              <div className="flex-1 break-words">
                                <span className="font-bold">Notification Error: </span>
                                <span>{lastErrorMessage}</span>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })()}


                    {order.liftingRecords && order.liftingRecords.length > 0 && (
                      <div className="flex items-center gap-2 px-3 py-2 bg-purple-500/10 border border-purple-500/20 rounded-xl text-purple-700 dark:text-purple-300 text-xs font-bold">
                        <Truck className="w-4 h-4 text-purple-600 shrink-0" />
                        <span className="flex-1">
                          <strong>Lifted / Redirected to:</strong> {order.currentShop || order.liftingRecords[0]?.shopName} • 
                          <span className="font-mono ml-1">Bill #: {order.liftingRecords[0]?.newBillNo}</span> • 
                          <span className="font-mono ml-1">{order.liftingRecords[0]?.qtls} QTLS @ ₹{formatINR(order.liftingRecords[0]?.rate)}/QTL</span>
                        </span>
                      </div>
                    )}

                    {/* Miller Dispatch & Attached Bill Status Banner */}
                    {(order.isAcknowledged || order.truckNo || order.vehicleNo || order.billPhoto || order.billPhotoUrl || order.billAttachment || order.actualSupplierBillNo) && (
                      <div className="flex flex-wrap items-center gap-2 p-2.5 rounded-xl bg-surface-container/70 border border-outline-variant/30 text-xs">
                        {order.isAcknowledged && (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 font-bold text-[10px]">
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                            <span>Acknowledged by Mill</span>
                          </span>
                        )}

                        {(order.truckNo || order.vehicleNo) && (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-blue-500/15 text-blue-800 dark:text-blue-300 font-bold text-[10px]">
                            <Truck className="w-3.5 h-3.5 text-blue-600" />
                            <span>Lorry: {order.truckNo || order.vehicleNo}</span>
                            {order.driverPhone && <span className="opacity-75">({order.driverPhone})</span>}
                          </span>
                        )}

                        {(() => {
                          const subOrdersWithBills = Array.isArray(order.originalOrders)
                            ? order.originalOrders.filter((s: any) => s.billPhoto || s.billPhotoUrl || s.billAttachment)
                            : [];

                          if (subOrdersWithBills.length > 1) {
                            return subOrdersWithBills.map((sub: any, sIdx: number) => {
                              const sBillNo = sub.actualSupplierBillNo || sub.billNo || (order.supplierBillNos && order.supplierBillNos[sub.id || sub.buyer]);
                              const sPhoto = sub.billPhoto || sub.billPhotoUrl || sub.billAttachment || (order.supplierBillPhotos && order.supplierBillPhotos[sub.id || sub.buyer]);

                              return (
                                <button
                                  key={sIdx}
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setViewingMillerBill({
                                      isOpen: true,
                                      photoUrl: sPhoto,
                                      title: `Mill Bill • ${sub.buyer || order.buyer}`,
                                      poNo: order.id,
                                      billNo: sBillNo
                                    });
                                  }}
                                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-black text-[10px] shadow-xs cursor-pointer transition-all active:scale-95"
                                >
                                  <FileText className="w-3.5 h-3.5" />
                                  <span>Bill ({sub.buyer}): {sBillNo || 'View'}</span>
                                </button>
                              );
                            });
                          }

                          const mainPhoto = order.billPhoto || order.billPhotoUrl || order.billAttachment || (subOrdersWithBills[0] && (subOrdersWithBills[0].billPhoto || subOrdersWithBills[0].billPhotoUrl));
                          if (mainPhoto) {
                            return (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setViewingMillerBill({
                                    isOpen: true,
                                    photoUrl: mainPhoto,
                                    title: `Mill Invoice • PO #${order.id}`,
                                    poNo: order.id,
                                    billNo: order.actualSupplierBillNo || order.billNo || (subOrdersWithBills[0] && (subOrdersWithBills[0].actualSupplierBillNo || subOrdersWithBills[0].billNo))
                                  });
                                }}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-black text-[10px] shadow-xs cursor-pointer transition-all active:scale-95"
                              >
                                <FileText className="w-3.5 h-3.5" />
                                <span>View Mill Bill ({order.actualSupplierBillNo || order.billNo || 'Attached'})</span>
                              </button>
                            );
                          }
                          return null;
                        })()}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-start gap-2 pt-3 mt-1 border-t border-outline-variant/15">
                      {/* View / Edit PO button */}
                      <button 
                        onClick={(e) => handleOpenPO(order, e)}
                        className="btn-tactile inline-flex items-center gap-1.5 px-3 py-1.5 bg-primary/10 hover:bg-primary text-primary hover:text-on-primary rounded-lg text-[10px] font-black uppercase tracking-wider transition-all border border-primary/25 cursor-pointer shadow-2xs"
                        title="Open Purchase Order to edit loading days, unloading point, and dispatch to supplier"
                      >
                        <FileText className="w-3.5 h-3.5" />
                        View / Edit PO
                      </button>
                        
                      {/* PO Email Tracking Modal trigger */}
                      <button 
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedOrderForTracking(order);
                        }}
                        className="btn-tactile inline-flex items-center gap-1.5 px-3 py-1.5 bg-blue-500/[0.08] hover:bg-blue-500/[0.18] rounded-lg text-[10px] font-black uppercase tracking-wider transition-all text-blue-700 dark:text-blue-300 border border-blue-500/25 cursor-pointer shadow-2xs"
                        title="View PO Email dispatch status, Gmail message IDs, and Supplier Acknowledgement audit timeline"
                      >
                        <Activity className="w-3.5 h-3.5" />
                        Track Email
                      </button>

                      {/* Direct Print A4 PO for filing */}
                      <button 
                        onClick={(e) => handleOpenA4Preview(order, e)}
                        className="btn-tactile inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 rounded-lg text-[10px] font-black uppercase tracking-wider transition-all text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 cursor-pointer shadow-2xs"
                        title="Print Purchase Order on A4 Sheet for Paperwork / Filing"
                      >
                        <Printer className="w-3.5 h-3.5 text-slate-600 dark:text-slate-300" />
                        Print A4
                      </button>

                      {/* Mark as arrived button */}
                      {(() => {
                        const hasSubs = order.originalOrders && Array.isArray(order.originalOrders) && order.originalOrders.length > 0;
                        const arrivedSubs = hasSubs ? order.originalOrders.filter((s: any) => s.isArrived || s.status === 'Arrived').length : (order.status === 'Arrived' ? 1 : 0);
                        const totalSubs = hasSubs ? order.originalOrders.length : 1;
                        const isFullyArrived = hasSubs ? arrivedSubs === totalSubs : (order.status === 'Arrived');
                        const isPartial = hasSubs && arrivedSubs > 0 && arrivedSubs < totalSubs;

                        if (!isFullyArrived) {
                          return (
                            <button 
                              onClick={(e) => handleOpenArrivalConfirm(order, e)}
                              className={cn(
                                "btn-tactile inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-wider transition-all border cursor-pointer shadow-2xs",
                                isPartial 
                                  ? "bg-amber-500/15 hover:bg-amber-500/25 text-amber-800 dark:text-amber-300 border-amber-500/40"
                                  : "bg-emerald-600/[0.1] hover:bg-emerald-600 text-emerald-600 hover:text-white border-emerald-600/20"
                              )}
                              title={isPartial ? `Arrive Remaining sub-orders (${arrivedSubs}/${totalSubs} arrived)` : "Mark order as Arrived and complete logistics pipeline"}
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              {isPartial ? `Arrive Remaining (${arrivedSubs}/${totalSubs})` : 'Mark Arrived'}
                            </button>
                          );
                        }

                        if (!isMerchant) {
                          return (
                            <button 
                              onClick={(e) => {
                                e.stopPropagation();
                                const targetBill = order.actualSupplierBillNo || order.billNo || order.purchaseOrderNo || order.id;
                                if (targetBill) {
                                  sessionStorage.setItem('goto_arrival_bill', String(targetBill).trim());
                                }
                                navigate('/arrival-entry');
                              }}
                              className="btn-tactile inline-flex items-center gap-1.5 px-3 py-1.5 bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-950/20 dark:hover:bg-emerald-950/40 text-emerald-700 hover:text-emerald-800 dark:text-emerald-400 dark:hover:text-emerald-300 rounded-lg text-[10px] font-black uppercase tracking-wider border border-emerald-200/50 transition-all cursor-pointer shadow-2xs"
                              title="This order is marked as arrived. Click to view or edit details in the Arrival Entry spreadsheet."
                            >
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                              Arrived • Go to Arrival Entry
                              <ChevronRight className="w-3 h-3 ml-0.5 text-emerald-500" />
                            </button>
                          );
                        }

                        return (
                          <span className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 rounded-lg text-[10px] font-black uppercase tracking-wider border border-emerald-200/50 shadow-2xs">
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                            Arrived
                          </span>
                        );
                      })()}

                      {/* Lifting To button */}
                      <button 
                        type="button"
                        onClick={(e) => handleOpenLiftingModal(order, e)}
                        className="btn-tactile inline-flex items-center gap-1.5 px-3 py-1.5 bg-purple-500/10 hover:bg-purple-600 text-purple-600 dark:text-purple-400 hover:text-white rounded-lg text-[10px] font-black uppercase tracking-wider transition-all border border-purple-500/20 shadow-2xs cursor-pointer"
                        title="If customer denies arrival, redirect truck load to another shop"
                      >
                        <Truck className="w-3.5 h-3.5" />
                        {order.liftingRecords && order.liftingRecords.length > 0 ? `Lifting To (${order.liftingRecords.length})` : "Lifting To"}
                      </button>

                      {/* Edit Order button (Verified Admin only) */}
                      {isVerifiedAdmin && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setEditingCorrectionOrder(order);
                          }}
                          className="btn-tactile inline-flex items-center gap-1.5 px-3 py-1.5 bg-amber-500/10 hover:bg-amber-600 text-amber-700 dark:text-amber-300 hover:text-white rounded-lg text-[10px] font-black uppercase tracking-wider transition-all border border-amber-500/25 shadow-2xs cursor-pointer"
                          title="Correct buyer spelling, transfer sub-order to another buyer, or edit sub-order details with audit log"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                          Edit Order
                        </button>
                      )}

                      {/* Change Logs button */}
                      {!isMerchant && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setChangeLogsOrder(order);
                          }}
                          className="btn-tactile inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-500/10 hover:bg-slate-700 text-slate-700 dark:text-slate-300 hover:text-white rounded-lg text-[10px] font-black uppercase tracking-wider transition-all border border-slate-500/25 shadow-2xs cursor-pointer"
                          title="View chronological order edit and buyer transfer audit trail"
                        >
                          <History className="w-3.5 h-3.5" />
                          Change Logs
                        </button>
                      )}

                      {/* Delete single placed order button (Admin only) */}
                      {!isMerchant && (
                        <button 
                          type="button"
                          onClick={(e) => handleDeleteSinglePlacedOrder(order, e)}
                          className="btn-tactile inline-flex items-center gap-1.5 px-3 py-1.5 bg-red-500/10 hover:bg-red-600 text-red-600 dark:text-red-400 hover:text-white rounded-lg text-[10px] font-black uppercase tracking-wider transition-all border border-red-500/20 shadow-2xs cursor-pointer"
                          title={`Permanently delete placed order #${String(order.id).replace(/^#/, '')}`}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          Delete
                        </button>
                      )}
                    </div>
                    </div>
                  </div>

                {expandedId === order.id && (
                  <motion.div 
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: 'auto', opacity: 1 }}
                    className="pt-6 border-t border-outline-variant/30 space-y-4"
                  >
                    <div className="flex flex-col md:flex-row md:items-center justify-between gap-2">
                       <h4 className="text-[10px] font-black uppercase tracking-widest text-primary">Batch Summary & Individual Payment Tracking</h4>
                       {order.purchaseOrderSentAt && (
                         <span className="text-[9px] text-secondary font-mono italic">
                           PO sent on: {new Date(order.purchaseOrderSentAt).toLocaleString()}
                         </span>
                       )}
                     </div>
                     <div className="space-y-2">
                      {(() => {
                        const displaySubOrders: any[] = (order.originalOrders && Array.isArray(order.originalOrders) && order.originalOrders.length > 0)
                          ? order.originalOrders
                          : [{
                              id: order.id,
                              buyer: order.buyer || order.partyName || "Authorized Merchant",
                              product: order.product || order.brand || order.itemName || order.items?.replace(/\(\d+.*$/, '').trim() || "Standard Rice",
                              supplier: order.supplier || order.seller || order.millerName || "Direct Mill",
                              qty: parseFloat(order.qty || order.quantity || order.totalQty || order.items?.match(/\d+(\.\d+)?/)?.[0] || '0') || 0,
                              rate: parseFloat(order.rate || order.price) || 0,
                              status: order.status || 'Approved',
                              paymentStatus: order.paymentStatus || 'Awaiting Proof',
                              date: order.date,
                              remarks: order.remarks || ''
                            }];

                        return (
                          <>
                            {displaySubOrders.map((sub: any, sIdx: number) => {
                              const subQty = parseFloat(sub.qty) || parseFloat(sub.totalQty) || 0;
                              const subRate = parseFloat(sub.rate) || parseFloat(order.rate) || 4200;
                              const subAmount = subQty * subRate;
                              const subProduct = sub.product || sub.items?.replace(/\(\d+.*$/, '').trim() || "1121 Sella Rice";
                              const subBrand = sub.brand || sub.product || sub.items?.replace(/\(\d+.*$/, '').trim() || order.brand || order.product || "Standard Rice";
                              const subSupplier = sub.supplier || sub.seller || order.supplier || "Amritsar Grain Export Ltd.";
                              const subOrderNo = sub.supplierSubOrderNo || resolveSubOrderNumber(sub, sIdx, subSupplier);

                              return (
                                <div key={`${sub.id}-${sIdx}`} className="flex flex-col sm:flex-row sm:items-center justify-between p-4 bg-primary/5 rounded-2xl border border-primary/10 gap-4">
                                  <div className="flex items-start gap-4">
                                     <div className="px-2.5 py-1.5 rounded-lg bg-surface flex items-center justify-center text-[11px] font-black font-mono text-primary border border-outline-variant shadow-sm text-center shrink-0 mt-0.5">
                                       {subOrderNo}
                                     </div>
                                     <div className="space-y-1">
                                        <div className="flex items-center gap-2">
                                          <button
                                            type="button"
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              setSelectedBuyerForLedger(sub.buyer || order.buyer || 'Authorized Merchant');
                                            }}
                                            className="text-sm font-bold text-on-surface hover:text-primary hover:underline transition-colors cursor-pointer text-left flex items-center gap-1.5 group/buyer"
                                            title="Click to view Buyer Ledger & Commercial Balance"
                                          >
                                            <span>{sub.buyer || order.buyer || 'Authorized Merchant'}</span>
                                            <ExternalLink className="w-3 h-3 opacity-0 group-hover/buyer:opacity-100 text-primary transition-opacity" />
                                          </button>
                                          {subProduct && subBrand && subProduct.trim().toLowerCase() !== subBrand.trim().toLowerCase() && (
                                            <span className="text-[9px] font-mono text-secondary bg-surface-container border border-outline-variant/30 px-1.5 py-0.5 rounded">
                                              {subProduct}
                                            </span>
                                          )}
                                          {sub.buyerRequestNo && sub.buyerRequestNo !== subOrderNo && (
                                            <span className="text-[9px] font-mono text-secondary/70 bg-surface-container border border-outline-variant/30 px-1.5 py-0.5 rounded" title="Original Buyer Request Number">
                                              Req: {sub.buyerRequestNo}
                                            </span>
                                          )}
                                        </div>
                                        <p className="text-[10px] text-secondary font-medium">
                                          Brand: <strong className="text-on-surface">{subBrand}</strong>
                                        </p>
                                        <p className="text-xs font-semibold text-secondary/80">
                                          Price: <span className="font-bold text-primary font-mono">{subQty.toFixed(2)} QTLS</span> @ <span className="font-bold font-mono">₹{formatINR(subRate)} / QTL</span>
                                        </p>
                                        {(sub.remarks || order.remarks) && (
                                          <div className="mt-1 px-2 py-0.5 rounded bg-amber-500/10 border border-amber-500/20 text-amber-800 dark:text-amber-300 text-[10px] font-medium w-fit">
                                            <strong>Remarks:</strong> {sub.remarks || order.remarks}
                                          </div>
                                        )}
                                     </div>
                                  </div>
                                  <div className="flex items-center justify-between sm:justify-end gap-4 sm:gap-6 border-t sm:border-t-0 border-outline-variant/10 pt-3 sm:pt-0 flex-wrap">
                                     <div className="text-left sm:text-right">
                                        <p className="text-[8px] font-black text-secondary uppercase tracking-widest mb-1">Subtotal Amount</p>
                                        <p className="text-sm font-black text-on-surface font-mono">₹ {formatINR(subAmount)}</p>
                                     </div>
                                     <div className="text-right">
                                        <p className="text-[8px] font-black text-secondary uppercase tracking-tighter mb-1">Pay Status</p>
                                        <span className={cn(
                                          "px-2 py-0.5 rounded-full text-[9px] font-black uppercase border block w-fit",
                                          sub.status === 'Settled' || sub.paymentStatus === 'Received' ? "bg-emerald-50 text-emerald-600 border-emerald-100" : "bg-amber-50 text-amber-600 border-amber-100"
                                        )}>
                                          {sub.status || sub.paymentStatus || 'Awaiting Proof'}
                                        </span>
                                      </div>

                                     {/* Sub-order Mill Bill Action */}
                                     {(() => {
                                       const subPhoto = sub.billPhoto || sub.billPhotoUrl || sub.billAttachment || (order.supplierBillPhotos && order.supplierBillPhotos[sub.id || sub.buyer]);
                                       const subBillNumber = (sub.actualSupplierBillNo || sub.billNo || (order.supplierBillNos && order.supplierBillNos[sub.id || sub.buyer]) || '').trim();

                                       if (!subPhoto && !subBillNumber) return null;

                                       return (
                                         <div className="flex flex-col items-end gap-1 shrink-0">
                                           <p className="text-[8px] font-black text-secondary uppercase tracking-tighter mb-0.5">Mill Bill</p>
                                           {subPhoto ? (
                                             <button
                                               type="button"
                                               onClick={(e) => {
                                                 e.stopPropagation();
                                                 setViewingMillerBill({
                                                   isOpen: true,
                                                   photoUrl: subPhoto,
                                                   title: `Mill Bill • ${sub.buyer || order.buyer}`,
                                                   poNo: order.id,
                                                   billNo: subBillNumber
                                                 });
                                               }}
                                               className="btn-tactile inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-400 rounded-lg text-[10px] font-black uppercase tracking-wider transition-all border border-emerald-500/30 cursor-pointer shadow-2xs"
                                               title={`View mill bill attached for ${sub.buyer || order.buyer}`}
                                             >
                                               <FileText className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                                               <span>{subBillNumber || 'View Bill'}</span>
                                             </button>
                                           ) : (
                                             <span className="px-2 py-1 bg-surface rounded-md border border-outline-variant/30 text-[10px] font-mono font-bold text-on-surface">
                                               {subBillNumber}
                                             </span>
                                           )}
                                         </div>
                                       );
                                     })()}

                                     {/* Individual Sub-order Arrival Action */}
                                     {(() => {
                                       // CRITICAL FIX: Sub-order arrival is strictly isolated to this sub-order itself!
                                       // Sub-orders NEVER inherit parent order.status or parent order.billNo!
                                       const isSubArrived = Boolean(
                                         (sub.isArrived === true || sub.status === 'Arrived') && 
                                         (sub.actualSupplierBillNo || sub.billNo || sub.arrivedAt)
                                       );
                                       const subBill = (sub.actualSupplierBillNo || sub.billNo || '').trim();

                                       return (
                                         <div className="flex flex-col items-end gap-1 shrink-0">
                                           <p className="text-[8px] font-black text-secondary uppercase tracking-tighter mb-0.5">Arrival Log</p>
                                           {isSubArrived ? (
                                             <div className="flex items-center gap-1.5">
                                                <button
                                                  type="button"
                                                  onClick={(e) => {
                                                    e.stopPropagation();
                                                    const targetBill = subBill || order.actualSupplierBillNo || order.billNo || order.purchaseOrderNo || order.id;
                                                    if (targetBill) sessionStorage.setItem('goto_arrival_bill', String(targetBill).trim());
                                                    navigate('/arrival-entry');
                                                  }}
                                                  className="btn-tactile inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-400 rounded-lg text-[10px] font-black uppercase tracking-wider transition-all border border-emerald-500/30 cursor-pointer shadow-2xs"
                                                  title={`Sub-order Arrived (${subBill || 'View in Sheet'}). Click to view in Arrival Entry.`}
                                                >
                                                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                                                  <span>Arrived</span>
                                                  {subBill && (
                                                    <span className="font-mono text-[9px] opacity-80 max-w-[80px] truncate">
                                                      • {subBill}
                                                    </span>
                                                  )}
                                                  <ChevronRight className="w-3 h-3 text-emerald-500 opacity-60" />
                                                </button>
                                                <button
                                                  type="button"
                                                  onClick={(e) => handleRevertSubOrderArrival(order, sub, sIdx, e)}
                                                  className="btn-tactile p-1.5 hover:bg-rose-500/10 text-secondary hover:text-rose-600 rounded-lg border border-outline-variant/30 hover:border-rose-300 transition-all cursor-pointer"
                                                  title="Undo arrival for this sub-order (remove from Arrival Entry and mark unarrived)"
                                                >
                                                  <RotateCcw className="w-3.5 h-3.5" />
                                                </button>
                                              </div>
                                            ) : (
                                              <button
                                                type="button"
                                                onClick={(e) => handleOpenArrivalConfirm(order, e, getSubOrderStableKey(sub) || sub.id || sub.supplierSubOrderNo || getSubOrderCompositeKey(sub))}
                                                className="btn-tactile inline-flex items-center gap-1.5 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-[10px] font-black uppercase tracking-wider transition-all shadow-xs cursor-pointer hover:shadow"
                                                title="Record Arrival Entry for this specific sub-order (arriving separately)"
                                              >
                                                <Truck className="w-3.5 h-3.5" />
                                                <span>Arrival Entry</span>
                                              </button>
                                           )}
                                         </div>
                                       );
                                     })()}

                                     {/* Sub-order WhatsApp Action */}
                                     {(() => {
                                       const subBuyer = (sub.buyer || order.buyer || '').trim();
                                       const prof = subBuyer ? resolveBuyerProfile(subBuyer) : null;
                                       const rawPhone = (sub.phone || '').replace(/[^0-9]/g, '');
                                       const cleanPhone = (rawPhone.length >= 10 && rawPhone !== '9845012345' && rawPhone !== '9845000000')
                                         ? (rawPhone.length === 10 ? `91${rawPhone}` : rawPhone)
                                         : (prof?.phone ? (prof.phone.length === 10 ? `91${prof.phone}` : prof.phone) : '');
                                       const subItemBrand = (subBrand || 'Rice').replace(/\(\d+.*$/, '').trim();
                                       const waMsg = encodeURIComponent(
                                         `Hello ${subBuyer},\n\nOrder placed successfully.\n\nBrand: ${subItemBrand}\nQuantity: ${subQty.toFixed(2)} QTL\nRate: ₹${formatINR(subRate)}/QTL\n\nThank you,\nTejas Canvassing`
                                       );

                                       return (
                                         <div className="flex flex-col items-end gap-1 shrink-0">
                                           <p className="text-[8px] font-black text-secondary uppercase tracking-tighter mb-0.5">WhatsApp</p>
                                           <a
                                             href={cleanPhone ? `https://wa.me/${cleanPhone}?text=${waMsg}` : '#'}
                                             target="_blank"
                                             rel="noopener noreferrer"
                                             onClick={(e) => {
                                               e.stopPropagation();
                                               if (!cleanPhone) {
                                                 e.preventDefault();
                                                 alert(`No valid phone number found for buyer "${subBuyer || 'Buyer'}".`);
                                               }
                                             }}
                                             className="btn-tactile inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-400 rounded-lg text-[10px] font-black uppercase tracking-wider transition-all border border-emerald-500/30 cursor-pointer shadow-2xs no-underline"
                                             title={`Send WhatsApp confirmation to ${subBuyer} for ${subItemBrand} (${subQty.toFixed(2)} QTL @ ₹${formatINR(subRate)})`}
                                           >
                                             <MessageSquare className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                                             <span>WhatsApp</span>
                                           </a>
                                         </div>
                                       );
                                     })()}
                                  </div>
                                </div>
                              );
                            })}
                            {displaySubOrders.length === 0 && (
                               <div className="p-8 text-center bg-surface-container-low rounded-2xl border border-dashed border-outline-variant">
                                  <p className="text-xs text-secondary italic">Individual tracking unavailable for legacy records.</p>
                               </div>
                            )}
                          </>
                        );
                      })()}
                    </div>
                  </motion.div>
                )}
              </motion.div>
              );
            })
          )}
          {filteredPlacedOrders.length > displayedPlacedOrders.length && (
            <div className="flex flex-col sm:flex-row items-center justify-between gap-3 p-4 rounded-2xl bg-surface-container-low border border-outline-variant/30">
              <span className="text-xs font-semibold text-secondary">
                Showing {displayedPlacedOrders.length} of {filteredPlacedOrders.length} placed purchase orders
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setVisibleCardCount((c) => c + 40)}
                  className="px-4 py-1.5 rounded-xl bg-primary text-white text-xs font-bold hover:opacity-90 transition-all cursor-pointer"
                >
                  Load +40 More
                </button>
                <button
                  type="button"
                  onClick={() => setVisibleCardCount(filteredPlacedOrders.length)}
                  className="px-4 py-1.5 rounded-xl bg-surface border border-outline-variant text-xs font-bold text-on-surface hover:bg-surface-container transition-all cursor-pointer"
                >
                  Show All ({filteredPlacedOrders.length})
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* MODAL 1: SHARE CUSTOMER SUMMARY & DEFAULT MESSAGING */}
      {typeof document !== 'undefined' && createPortal(
        <AnimatePresence>
          {shareOrder && (
            <div className="fixed inset-0 bg-black/60 backdrop-blur-md flex items-center justify-center z-[100] p-4">
              <motion.div 
                initial={{ scale: 0.95, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                exit={{ scale: 0.95, opacity: 0 }}
                className="bg-surface border border-outline-variant w-full max-w-lg rounded-2xl overflow-hidden shadow-2xl"
              >
              <div className="p-6 border-b border-outline-variant flex items-center justify-between">
                <div className="flex items-center gap-2 text-primary">
                  <MessageSquare className="w-5 h-5" />
                  <h3 className="font-black text-lg">Share Order Summary</h3>
                </div>
                <button 
                  onClick={() => setShareOrder(null)}
                  className="p-1 hover:bg-surface-container rounded-lg transition-colors text-secondary hover:text-on-surface"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="p-6 space-y-5">
                <div className="space-y-1">
                  <p className="text-[11px] font-black uppercase tracking-widest text-secondary">Target Recipient</p>
                  <p className="text-sm font-bold text-on-surface bg-surface-container-low px-3  py-2 rounded-xl border border-outline-variant/30">
                    {shareOrder.buyer || 'Unified Logistics Client'}
                  </p>
                </div>

                <div className="space-y-2">
                  <div className="flex justify-between items-center">
                    <label className="text-[11px] font-black uppercase tracking-widest text-secondary">Default CRM Messaging Template</label>
                    <span className="text-[10px] text-emerald-600 bg-emerald-50 dark:bg-emerald-950/20 px-2 py-0.5 rounded-full font-bold uppercase tracking-wider">CRM Ready</span>
                  </div>
                  <textarea
                    rows={8}
                    value={shareMessage}
                    onChange={(e) => setShareMessage(e.target.value)}
                    className="w-full p-4 bg-surface-container border border-outline-variant rounded-xl outline-none text-xs font-bold text-on-surface leading-five font-sans focus:border-primary focus:ring-2 focus:ring-primary/10"
                  />
                  <p className="text-[10px] text-secondary font-medium tracking-tight leading-normal">
                    This default summary is formatted dynamically and is copyable to facilitate quick client routing via external messengers.
                  </p>
                </div>
              </div>

              <div className="p-6 bg-surface-container border-t border-outline-variant flex flex-col sm:flex-row items-center justify-between gap-4">
                <div className="flex items-center gap-2">
                  <Check className={cn("w-4 h-4 text-emerald-500 transition-opacity", isCopied ? "opacity-100" : "opacity-0")} />
                  <span className={cn("text-[11px] font-black text-emerald-600 uppercase transition-opacity", isCopied ? "opacity-100" : "opacity-0")}>
                    Copied to clipboard!
                  </span>
                </div>
                <div className="flex items-center gap-2 w-full sm:w-auto">
                  <button
                    onClick={handleCopyMessage}
                    className="flex-1 sm:flex-initial flex items-center justify-center gap-2 px-4 py-2.5 bg-surface hover:bg-surface-container rounded-xl border border-outline-variant text-xs font-black uppercase tracking-wider transition-all text-on-surface"
                  >
                    <Copy className="w-4 h-4 text-secondary" />
                    {isCopied ? "Copied" : "Copy Message"}
                  </button>
                  <a
                    href={`https://wa.me/?text=${encodeURIComponent(shareMessage)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex-1 sm:flex-initial flex items-center justify-center gap-2 px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-black uppercase tracking-wider transition-all shadow-md shadow-emerald-600/10"
                  >
                    <ExternalLink className="w-4 h-4" />
                    Open WhatsApp
                  </a>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>,
      document.body
    )}

      {/* MODAL 2: SEND PURCHASE ORDER TO SELLER FROM COMPANY MAIL */}
      {typeof document !== 'undefined' && createPortal(
        <AnimatePresence>
          {poOrder && (() => {
          const rawSupplierName = poOrder.supplier || (poOrder.originalOrders && poOrder.originalOrders[0]?.supplier) || poOrder.origin;
          const supplierName = sanitizeSupplierName(rawSupplierName, 'DIRECT MILL');

          const poOrderCalculatedAmt = calculateGroupedPoTotalAmount(poOrder);
          const poOrderDisplayTotal = poOrderCalculatedAmt > 0 ? `₹ ${formatINR(poOrderCalculatedAmt)}` : (typeof poOrder.total === 'number' ? `₹ ${formatINR(poOrder.total)}` : (poOrder.total || '₹ 0'));

          const subOrders = poOrder.originalOrders && poOrder.originalOrders.length > 0
            ? poOrder.originalOrders
            : [{
                id: poOrder.id,
                buyer: poOrder.buyer || "G.K.UDYOG",
                product: poOrder.items?.replace(/\(\d+.*$/, '').trim() || "KESHAR KALI",
                qty: parseFloat(poOrder.items?.match(/\d+/)?.[0] || '24'),
                rate: 8000,
                date: poOrder.date || '12 June, 2026',
                loadingDays: 0,
                unloadingPoint: 'shop',
                remarks: poOrder.remarks || ''
              }];

          const handleCopyEmailHTML = () => {
            const emailHtml = generateSupplierPOEmailHtml(supplierName, poOrder, subOrders);
            const textContent = `Tejas Canvassing\nBangalore\n\nDear ${supplierName.toUpperCase()},\n\nToday's orders:\n\n` + 
              subOrders.map((s: any) => {
                const profile = getBuyerProfile(s.buyer);
                return `- ${s.buyer} (${s.product || 'KESHAR KALI'}): ${s.qty} QTLS @ Rate ${s.rate || 8000}\n  Address: ${profile.address}\n  GSTIN: ${profile.gstin} | Phone: ${profile.phone}${profile.email ? ` | Email: ${profile.email}` : ''}${s.remarks ? `\n  Remarks: ${s.remarks}` : ''}\n  Loading days: ${s.loadingDays !== undefined ? s.loadingDays : 0} | Unloading point: ${s.unloadingPoint || 'shop'}`;
              }).join('\n\n');
            
            try {
              const blobHTML = new Blob([emailHtml], { type: 'text/html' });
              const blobText = new Blob([textContent], { type: 'text/plain' });
              const item = new ClipboardItem({
                'text/html': blobHTML,
                'text/plain': blobText
              });
              navigator.clipboard.write([item]).then(() => {
                setIsMailCopied(true);
                setTimeout(() => setIsMailCopied(false), 2000);
              }).catch(err => {
                console.error("Failed to copy rich HTML email:", err);
                navigator.clipboard.writeText(emailHtml);
                setIsMailCopied(true);
                setTimeout(() => setIsMailCopied(false), 2000);
              });
            } catch (e) {
              navigator.clipboard.writeText(emailHtml);
              setIsMailCopied(true);
              setTimeout(() => setIsMailCopied(false), 2000);
            }
          };

          return (
            <div className="fixed inset-0 bg-black/60 backdrop-blur-md flex items-center justify-center z-[100] p-4">
            <motion.div 
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="bg-surface border border-outline-variant w-full max-w-5xl rounded-2xl overflow-hidden shadow-2xl flex flex-col max-h-[90vh]"
            >
              <div className="p-6 border-b border-outline-variant flex items-center justify-between shrink-0">
                <div className="flex items-center gap-2.5">
                  <Mail className="w-5 h-5 text-primary" />
                  <h3 className="font-black text-lg text-on-surface">Send Purchase Order (PO)</h3>
                  {poOrder && (
                    <span className="font-mono font-black text-xs px-2.5 py-0.5 rounded-md bg-blue-50 dark:bg-blue-900/30 border border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-300">
                      {resolveGroupedPoNumber(poOrder)}
                    </span>
                  )}
                </div>
                <button 
                  onClick={() => setPoOrder(null)}
                  className="p-1 hover:bg-surface-container rounded-lg transition-colors text-secondary hover:text-on-surface"
                  disabled={isSendingPO}
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="p-6 space-y-6 overflow-y-auto max-h-[65vh]">
                {!sendingSuccess ? (
                  <form className="space-y-6" onSubmit={(e) => { e.preventDefault(); handleSendPO(); }}>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div className="space-y-1">
                        <div className="flex items-center justify-between">
                          <label className="text-[10px] font-black uppercase tracking-widest text-secondary">Company Mail (From)</label>
                          <span className="text-[9px] font-bold text-primary bg-primary/10 px-2 py-0.5 rounded-full">Active Sender</span>
                        </div>
                        <div className="relative group">
                          <Building className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-outline" />
                          <input 
                            type="email"
                            required
                            value={poSender}
                            onChange={(e) => setPoSender(e.target.value)}
                            placeholder="nani@tejasc.in"
                            className="w-full pl-10 pr-4 py-2.5 bg-surface border border-outline-variant rounded-xl text-xs font-bold outline-none focus:border-primary focus:ring-2 focus:ring-primary/10"
                          />
                        </div>
                      </div>

                      <div className="space-y-1">
                        <div className="flex items-center justify-between">
                          <label className="text-[10px] font-black uppercase tracking-widest text-secondary">Seller Mail (To)</label>
                          {isAuthenticSupplierEmail(poRecipient) ? (
                            <span className="text-[9px] font-bold text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded-full flex items-center gap-1">
                              <CheckCircle2 className="w-3 h-3" /> Verified Supplier Mail
                            </span>
                          ) : (
                            <span className="text-[9px] font-bold text-amber-600 dark:text-amber-400 bg-amber-500/10 px-2 py-0.5 rounded-full">
                              ⚠️ Enter Supplier Email
                            </span>
                          )}
                        </div>
                        <div className="relative group">
                          <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-outline" />
                          <input 
                            type="email"
                            required
                            value={poRecipient}
                            onChange={(e) => setPoRecipient(e.target.value)}
                            placeholder="e.g. saitejapbrm@gmail.com"
                            className={cn(
                              "w-full pl-10 pr-4 py-2.5 bg-surface border rounded-xl text-xs font-bold outline-none focus:ring-2",
                              !isAuthenticSupplierEmail(poRecipient)
                                ? "border-amber-500/60 focus:border-amber-500 focus:ring-amber-500/10"
                                : "border-outline-variant focus:border-primary focus:ring-primary/10"
                            )}
                          />
                        </div>
                        {!isAuthenticSupplierEmail(poRecipient) && (
                          <p className="text-[10px] text-amber-600 dark:text-amber-400 font-medium">
                            No verified email found for this supplier. Enter their authentic email to send this PO.
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="space-y-1">
                      <label className="text-[10px] font-black uppercase tracking-widest text-secondary">PO Subject Line</label>
                      <input 
                        type="text"
                        required
                        value={poSubject}
                        onChange={(e) => setPoSubject(e.target.value)}
                        placeholder="Subject"
                        className="w-full px-4 py-2.5 bg-surface border border-outline-variant rounded-xl text-xs font-bold outline-none focus:border-primary focus:ring-2 focus:ring-primary/10"
                      />
                    </div>

                    {/* Mail Delivery Confirmation Notice */}
                    <div className="flex items-center gap-2.5 p-3 bg-emerald-500/10 border border-emerald-500/25 rounded-xl text-xs">
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                      <span className="text-emerald-800 dark:text-emerald-200 font-medium">
                        A mail confirmation copy will automatically be sent to <strong className="font-bold underline">{poSender || 'nani@tejasc.in'}</strong> upon dispatch.
                      </span>
                    </div>

                    {/* High-Fidelity Official Mail Live Preview */}
                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <label className="text-[10px] font-black uppercase tracking-widest text-secondary">Formatted Email Content (Desktop Preview)</label>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={handlePrintPO}
                            className="flex items-center gap-1.5 px-3 py-1 bg-slate-800 hover:bg-slate-900 text-white rounded-lg text-[9px] font-black uppercase tracking-wider transition-all shadow-sm border border-slate-700 cursor-pointer"
                            title="Print Purchase Order formatted for A4 physical filing sheet"
                          >
                            <Printer className="w-3.5 h-3.5 text-white" />
                            Print A4 Sheet
                          </button>
                          <button
                            type="button"
                            onClick={handleCopyEmailHTML}
                            className="flex items-center gap-1.5 px-3 py-1 bg-primary/[0.06] hover:bg-primary/[0.12] rounded-lg text-[9px] font-black uppercase tracking-wider transition-all text-primary border border-primary/15"
                            title="Copy rich format email payload to clipboard"
                          >
                            {isMailCopied ? (
                              <>
                                <Check className="w-3.5 h-3.5 text-emerald-600" />
                                Copied Rich Mail!
                              </>
                            ) : (
                              <>
                                <Copy className="w-3.5 h-3.5 text-primary" />
                                Copy Rich Mail
                              </>
                            )}
                          </button>
                        </div>
                      </div>

                      {/* Desktop Email Sandbox Wrapper */}
                      <div className="border border-outline-variant bg-surface-container rounded-xl p-4 md:p-6 shadow-inner space-y-4">
                        {/* Email Envelope Header */}
                        <div className="bg-surface/85 backdrop-blur-sm p-3 rounded-lg border border-outline-variant/30 text-[10px] space-y-1 text-secondary font-bold">
                          <div><span className="text-outline uppercase text-[8px] tracking-widest mr-1">From:</span> <span className="text-on-surface">{poSender || 'nani@tejasc.in'}</span></div>
                          <div><span className="text-outline uppercase text-[8px] tracking-widest mr-1">To:</span> <span className="text-on-surface">{poRecipient}</span></div>
                          <div><span className="text-outline uppercase text-[8px] tracking-widest mr-1">Subject:</span> <span className="text-on-surface select-all">{poSubject}</span></div>
                        </div>

                        {/* Exact copy of user-supplied image inside email body */}
                        <div 
                          id="po-email-preview-container"
                          className="bg-white p-6 md:p-8 rounded-lg shadow-sm border border-[#b0b0b0] text-black text-left overflow-x-auto select-text"
                          style={{ fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif' }}
                        >
                          {/* Top row with Logo and Business details */}
                          <div className="flex items-center justify-between pb-4">
                            <div className="flex items-center gap-3.5">
                              {/* Blue TC logo box */}
                              <div className="w-12 h-12 bg-[#0084ff] flex items-center justify-center rounded-md text-white font-sans font-bold text-xl select-none shrink-0">
                                TC
                              </div>
                              <div className="text-left font-sans">
                                <h3 className="text-xl font-bold text-black leading-tight">Tejas Canvassing</h3>
                                <p className="text-sm text-[#333333] font-normal mt-0.5">Bangalore</p>
                              </div>
                            </div>
                            <div className="text-right font-sans">
                              <div className="text-xs font-black uppercase text-black tracking-wide">PURCHASE ORDER</div>
                              <div className="text-xs font-mono font-black text-blue-700 bg-blue-50 px-2 py-0.5 rounded border border-blue-200 mt-1 inline-block">
                                Grouped PO: {resolveGroupedPoNumber(poOrder)}
                              </div>
                              <div className="text-[10px] text-slate-500 font-bold mt-1">
                                Date: {formatPoDate(poOrder.date)}
                              </div>
                            </div>
                          </div>

                          {/* Horizontal divider */}
                          <hr className="border-0 border-t border-[#999999] my-4" />

                          {/* Salutation & Today's orders */}
                          <div className="mb-4 text-sm text-black space-y-3.5">
                            <div>Dear {supplierName.toUpperCase()},</div>
                            <div>Today's orders:</div>
                          </div>

                          {/* Pixel Perfect Tabular layout identical to the reference design */}
                          <div className="w-full my-4">
                            <table className="w-full border-collapse border border-[#b0b0b0] text-[13px] text-black">
                              <thead>
                                <tr className="bg-[#ebebeb] text-black font-bold border-b border-[#b0b0b0]">
                                  <th className="p-3 border border-[#b0b0b0] text-center font-bold" style={{ width: '14%' }}>Date</th>
                                  <th className="p-3 border border-[#b0b0b0] text-center font-bold" style={{ width: '42%' }}>Buyer</th>
                                  <th className="p-3 border border-[#b0b0b0] text-center font-bold" style={{ width: '14%' }}>Product</th>
                                  <th className="p-3 border border-[#b0b0b0] text-center font-bold" style={{ width: '10%' }}>Qty<br/>(quintals)</th>
                                  <th className="p-3 border border-[#b0b0b0] text-center font-bold" style={{ width: '10%' }}>Rate<br/>(per<br/>qtl.)</th>
                                  <th className="p-3 border border-[#b0b0b0] text-center font-bold" style={{ width: '10%' }}>Details</th>
                                </tr>
                              </thead>
                              <tbody>
                                {subOrders.map((sub: any, sIdx: number) => {
                                  const profile = resolveBuyerProfile(sub.buyer || poOrder.buyer || 'Authorized Merchant');
                                  const subQty = sub.qty !== undefined ? sub.qty : (sub.totalQty !== undefined ? sub.totalQty : 20.8);
                                  const subRate = sub.rate !== undefined ? sub.rate : 7950;
                                  const subProduct = (sub.product || poOrder.product || sub.items?.replace(/\(\d+.*$/, '') || "JMR KNM STEAM").toString().trim();
                                  const productWords = subProduct.replace(/<br\s*\/?>/gi, ' ').split(/[\s\n]+/);
                                  const loadingDays = sub.loadingDays !== undefined ? sub.loadingDays : 0;
                                  const unloadingPoint = sub.unloadingPoint || 'shop';
                                  const subDate = formatPoDate(sub.date || poOrder.date);
                                  const subOrderNo = resolveSubOrderNumber(sub, sIdx, poOrder?.supplier);

                                  return (
                                    <tr key={sIdx} className="align-top bg-white font-normal hover:bg-slate-50/50 transition-colors">
                                      <td className="p-3.5 border border-[#b0b0b0] text-black text-left">
                                        <div className="font-semibold text-black">{subDate}</div>
                                        {subOrderNo && (
                                          <div className="mt-2">
                                            <span className="inline-block px-2.5 py-1 rounded bg-[#eff6ff] border border-[#bfdbfe] text-[#1d4ed8] font-black font-mono text-xs tracking-wide shadow-2xs">
                                              {subOrderNo}
                                            </span>
                                          </div>
                                        )}
                                      </td>
                                      <td className="p-3.5 border border-[#b0b0b0] text-left space-y-1.5">
                                        <div className="font-bold text-black uppercase tracking-wide">{sub.buyer || 'Authorized Merchant'}</div>
                                        <div className="text-[11px] text-[#333333] leading-relaxed">{profile.address}</div>
                                        <div className="text-[11.5px] text-black space-y-0.5 pt-1">
                                          <div><span className="font-bold">GSTIN:</span> <span>{profile.gstin}</span></div>
                                          <div><span className="font-bold">Phone:</span> <span>{profile.phone}</span></div>
                                          <div><span className="font-bold">Email:</span> {profile.email ? <a href={`mailto:${profile.email}`} className="text-[#0070f3] hover:underline">{profile.email}</a> : null}</div>
                                        </div>
                                      </td>
                                      <td className="p-3.5 border border-[#b0b0b0] text-left text-black uppercase font-normal leading-tight">
                                        {productWords.map((word: string, wIdx: number) => (
                                          <div key={wIdx}>{word}</div>
                                        ))}
                                      </td>
                                      <td className="p-3.5 border border-[#b0b0b0] text-center font-normal text-black">
                                        {subQty}
                                      </td>
                                      <td className="p-3.5 border border-[#b0b0b0] text-center font-normal text-black">
                                        {subRate}
                                      </td>
                                      <td className="p-3.5 border border-[#b0b0b0] text-left text-black space-y-2 text-xs leading-normal bg-amber-50/20">
                                        <div>
                                          <strong className="font-bold text-[11px] block text-black">No of days for loading:</strong>
                                          <div className="flex items-center gap-1.5 mt-1">
                                            <input
                                              type="number"
                                              min="0"
                                              max="30"
                                              value={loadingDays}
                                              onChange={(e) => handleUpdatePoDetail(sIdx, 'loadingDays', parseInt(e.target.value) || 0)}
                                              className="w-16 px-2 py-1 text-xs font-bold border border-slate-400 rounded bg-white text-black outline-none focus:ring-2 focus:ring-primary font-mono shadow-2xs"
                                              title="Click to edit loading days"
                                            />
                                            <span className="text-[10px] text-slate-600 font-semibold">days</span>
                                          </div>
                                          <div className="flex gap-1 pt-1 flex-wrap">
                                            {[1, 2, 3, 5, 7].map((d) => (
                                              <button
                                                key={d}
                                                type="button"
                                                onClick={() => handleUpdatePoDetail(sIdx, 'loadingDays', d)}
                                                className={cn(
                                                  "text-[9px] px-1.5 py-0.5 rounded border transition-colors cursor-pointer",
                                                  loadingDays === d
                                                    ? "bg-amber-600 text-white border-amber-600 font-bold"
                                                    : "bg-white text-slate-700 border-slate-300 hover:bg-slate-100"
                                                )}
                                              >
                                                {d}d
                                              </button>
                                            ))}
                                          </div>
                                        </div>
                                        <div className="pt-1.5 border-t border-dashed border-slate-300 space-y-1">
                                          <strong className="font-bold text-[11px] block text-black">Unloading Point:</strong>
                                          <input
                                            type="text"
                                            value={unloadingPoint}
                                            onChange={(e) => handleUpdatePoDetail(sIdx, 'unloadingPoint', e.target.value)}
                                            placeholder="shop, godown..."
                                            className="w-full px-2 py-1 text-xs border border-slate-400 rounded bg-white text-black outline-none focus:ring-2 focus:ring-primary shadow-2xs font-medium"
                                            title="Click to edit unloading point"
                                          />
                                          <div className="flex gap-1 pt-0.5 flex-wrap">
                                            {['shop', 'godown', 'warehouse', 'APMC Yard'].map((pt) => (
                                              <button
                                                key={pt}
                                                type="button"
                                                onClick={() => handleUpdatePoDetail(sIdx, 'unloadingPoint', pt)}
                                                className={cn(
                                                  "text-[9px] px-1.5 py-0.5 rounded border transition-colors cursor-pointer",
                                                  (unloadingPoint || '').toLowerCase() === pt.toLowerCase()
                                                    ? "bg-amber-600 text-white border-amber-600 font-bold"
                                                    : "bg-white text-slate-700 border-slate-300 hover:bg-slate-100"
                                                )}
                                              >
                                                {pt}
                                              </button>
                                            ))}
                                          </div>
                                        </div>
                                        <div className="pt-1.5 border-t border-dashed border-slate-300 space-y-1">
                                          <div className="flex items-center justify-between text-[11px] font-bold text-black">
                                            <span>Remarks:</span>
                                            {sub.remarks ? <span className="text-[9px] font-medium text-amber-700 normal-case italic">included in PO</span> : null}
                                          </div>
                                          <input
                                            type="text"
                                            value={sub.remarks || ''}
                                            onChange={(e) => handleUpdatePoDetail(sIdx, 'remarks', e.target.value)}
                                            placeholder="e.g. 50kg bags, mill direct..."
                                            className="w-full px-2 py-1 text-xs font-semibold bg-white border border-amber-400 rounded text-amber-950 placeholder:text-amber-800/40 outline-none focus:ring-1 focus:ring-amber-500 shadow-inner"
                                            title="Click to edit remarks for this buyer"
                                          />
                                        </div>
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      </div>
                    </div>

                    {isSendingPO && (
                      <div className="bg-[#121214] text-emerald-400 p-4 rounded-xl border border-emerald-900/30 font-mono text-[10px] space-y-1.5 shadow-2xl h-44 overflow-y-auto">
                        <p className="text-gray-400 flex items-center gap-1">
                          <Terminal className="w-3.5 h-3.5 text-primary" /> SMTP Logs:
                        </p>
                        {poLogs.map((log, lIdx) => (
                          <div key={lIdx} className="leading-tight animate-fade-in opacity-95">
                            {log}
                          </div>
                        ))}
                        <div className="flex items-center gap-2 text-white italic pt-1 animate-pulse">
                          <span>■</span>
                          <span>Processing...</span>
                        </div>
                      </div>
                    )}
                  </form>
                ) : (
                  <div className="py-12 select-none flex flex-col items-center justify-center gap-4 text-center pb-8">
                    <div className="w-16 h-16 rounded-full bg-emerald-100 flex items-center justify-center text-emerald-600 shadow-lg shadow-emerald-100 dark:bg-emerald-950/30 dark:text-emerald-400">
                      <Check className="w-8 h-8" />
                    </div>
                    <div className="space-y-1.5 col-span-12">
                      <h4 className="font-black text-lg text-on-surface">Purchase Order &amp; Mail Confirmation Dispatched!</h4>
                      <p className="text-xs text-secondary max-w-md">
                        The purchase order was compiled and transmitted via SMTP to supplier <strong className="text-primary">{poRecipient}</strong> from <strong className="text-primary">{poSender || 'nani@tejasc.in'}</strong>.
                      </p>
                      <p className="text-xs text-emerald-700 dark:text-emerald-400 font-bold max-w-md">
                        ✓ Delivery confirmation copy routed to: {poSender || 'nani@tejasc.in'}
                      </p>
                    </div>
                    <div className="mt-4 w-full max-w-sm bg-surface-container rounded-xl p-3 border border-outline-variant flex items-center justify-between text-[10px] font-black uppercase text-secondary">
                      <span>Sender Mail:</span>
                      <span className="font-mono text-primary select-all">{poSender || 'nani@tejasc.in'}</span>
                    </div>
                  </div>
                )}
              </div>

              <div className="p-6 bg-surface-container border-t border-outline-variant shrink-0 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  {(() => {
                    const phoneVal = (poOrder?.phone || localStorage.getItem('userPhone') || '').replace(/[^0-9]/g, '');
                    const waDigits = phoneVal.length === 10 ? `91${phoneVal}` : phoneVal;
                    const totalVolume = subOrders.reduce((sum: number, s: any) => sum + (parseFloat(s.qty) || 0), 0);
                    const poWaText = encodeURIComponent(`Tejas Canvassing PO ${poOrder?.id}: Today's consolidated orders issued to ${supplierName}. Total Volume: ${totalVolume} QTLS.\nRecipient: ${poRecipient}`);
                    const poBodyText = encodeURIComponent(`DEAR ${supplierName.toUpperCase()},\n\nPlease find Purchase Order ${poOrder?.id} for ${totalVolume} QTLS compiled by Tejas Canvassing.\n\nItems:\n${subOrders.map((s: any) => `- ${s.buyer}: ${s.product || 'Rice'} (${s.qty} QTLS @ ₹${s.rate})`).join('\n')}\n\nTerms: Loading days: ${poOrder?.loadingDays || 5}`);
                    const currentSenderMail = poSender || 'nani@tejasc.in';
                    const gmailUrl = `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(poRecipient)}&cc=${encodeURIComponent(currentSenderMail)}&su=${encodeURIComponent(poSubject)}&body=${poBodyText}`;
                    const mailtoUrl = `mailto:${encodeURIComponent(poRecipient)}?cc=${encodeURIComponent(currentSenderMail)}&subject=${encodeURIComponent(poSubject)}&body=${poBodyText}`;

                    return (
                      <>
                        <a
                          href={`https://api.whatsapp.com/send?phone=${waDigits}&text=${poWaText}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="px-3.5 py-2.5 bg-emerald-600/10 hover:bg-emerald-600/20 text-emerald-700 dark:text-emerald-300 rounded-xl text-xs font-bold transition-all border border-emerald-500/30 flex items-center gap-1.5 no-underline"
                        >
                          <MessageSquare className="w-4 h-4 text-emerald-600" />
                          WhatsApp PO
                        </a>
                        <a
                          href={gmailUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="px-3.5 py-2.5 bg-rose-600/10 hover:bg-rose-600/20 text-rose-700 dark:text-rose-300 rounded-xl text-xs font-bold transition-all border border-rose-500/30 flex items-center gap-1.5 no-underline"
                        >
                          <Mail className="w-4 h-4 text-rose-600" />
                          Open Gmail
                        </a>
                        <a
                          href={mailtoUrl}
                          className="px-3.5 py-2.5 bg-blue-600/10 hover:bg-blue-600/20 text-blue-700 dark:text-blue-300 rounded-xl text-xs font-bold transition-all border border-blue-500/30 flex items-center gap-1.5 no-underline"
                        >
                          <ExternalLink className="w-4 h-4 text-blue-600" />
                          Default Mail
                        </a>
                      </>
                    );
                  })()}
                </div>

                {!sendingSuccess ? (
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={handlePrintPO}
                      className="px-4 py-2.5 bg-slate-800 hover:bg-slate-900 text-white rounded-xl text-xs font-black uppercase tracking-wider transition-all shadow-md flex items-center gap-2 cursor-pointer border border-slate-700"
                      title="Print A4 Purchase Order for filing"
                    >
                      <Printer className="w-4 h-4 text-white" />
                      Print A4 Sheet
                    </button>
                    <button
                      type="button"
                      onClick={() => setPoOrder(null)}
                      className="px-4 py-2.5 bg-surface hover:bg-surface-container rounded-xl text-xs font-black uppercase tracking-wider transition-all border border-outline-variant text-on-surface"
                      disabled={isSendingPO}
                    >
                      Cancel
                    </button>
                    {poRecipient && (
                      <a
                        href={`https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(poRecipient)}&cc=nani@tejasc.in&su=${encodeURIComponent(poSubject)}&body=${encodeURIComponent(`Official Purchase Order ${poOrder.id}\nSupplier: ${poOrder.supplier || 'Supplier'}\nTotal: ${poOrder.total || ''}\nRemarks: ${poOrder.remarks || 'Standard dispatch'}\n\nPlease confirm delivery.`)}`}
                        target="_blank"
                        rel="noreferrer"
                        className="px-4 py-2.5 bg-red-600 hover:bg-red-700 text-white rounded-xl text-xs font-black uppercase tracking-wider transition-all shadow-md flex items-center gap-1.5 cursor-pointer no-underline"
                        title="Open prefilled official PO draft in Gmail Web Compose"
                      >
                        <Mail className="w-4 h-4" />
                        Open in Gmail
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={handleSendPO}
                      className="px-5 py-2.5 bg-primary hover:bg-primary/95 text-white rounded-xl text-xs font-black uppercase tracking-wider transition-all shadow-md shadow-primary/15 flex items-center gap-2 cursor-pointer"
                      disabled={isSendingPO || !poRecipient}
                    >
                      {isSendingPO ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          Dispatching (SMTP & Phone)...
                        </>
                      ) : (
                        <>
                          <Send className="w-4 h-4" />
                          Dispatch Official PO
                        </>
                      )}
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-3 w-full sm:w-auto justify-end">
                    <button
                      type="button"
                      onClick={handlePrintPO}
                      className="px-4 py-2.5 bg-slate-800 hover:bg-slate-900 text-white rounded-xl text-xs font-black uppercase tracking-wider transition-all shadow-md flex items-center gap-2 cursor-pointer border border-slate-700"
                      title="Print A4 Purchase Order for filing"
                    >
                      <Printer className="w-4 h-4 text-white" />
                      Print A4 Sheet
                    </button>
                    <button
                      type="button"
                      onClick={() => setPoOrder(null)}
                      className="px-6 py-2.5 bg-primary hover:bg-primary/95 text-white rounded-xl text-xs font-black uppercase tracking-wider transition-all"
                    >
                      Done & Close
                    </button>
                  </div>
                )}
              </div>
            </motion.div>
          </div>
          );
        })()}
      </AnimatePresence>,
      document.body
    )}

      {/* MODAL 3: CONFIRM ARRIVED QUANTITY & RATE FOR EACH SUB-ORDER */}
      {typeof document !== 'undefined' && createPortal(
        <AnimatePresence>
          {arrivalConfirmOrder && (
            <div className="fixed inset-0 bg-black/60 backdrop-blur-md flex items-center justify-center z-[100] p-4">
            <motion.div 
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="bg-surface border border-outline-variant w-full max-w-xl rounded-2xl overflow-hidden shadow-2xl flex flex-col max-h-[90vh]"
            >
              <div className="p-6 border-b border-outline-variant flex items-center justify-between shrink-0">
                {(() => {
                  const isTargetingSub = Boolean(arrivalTargetSubId);
                  const targetSub = isTargetingSub && arrivalConfirmOrder.originalOrders 
                    ? arrivalConfirmOrder.originalOrders.find((s: any, idx: number) => {
                        const sid = s.id || s.supplierSubOrderNo || `sub-${idx}`;
                        return sid === arrivalTargetSubId || s.id === arrivalTargetSubId || s.supplierSubOrderNo === arrivalTargetSubId || `sub-${idx}` === arrivalTargetSubId || s.buyer === arrivalTargetSubId;
                      })
                    : null;

                  return (
                    <>
                      <div className="flex items-center gap-2 text-emerald-600">
                        <CheckCircle2 className="w-5 h-5" />
                        <div>
                          <h3 className="font-black text-lg">
                            {isTargetingSub ? `Sub-Order Arrival: ${targetSub?.buyer || 'Buyer'}` : 'Confirm Arrival Details'}
                          </h3>
                          {isTargetingSub && (
                            <span className="text-[10px] font-bold text-emerald-700 dark:text-emerald-400 bg-emerald-500/15 px-2 py-0.5 rounded-full inline-block mt-0.5 uppercase tracking-wider">
                              Individual Sub-Order Mode
                            </span>
                          )}
                        </div>
                      </div>
                      <button 
                        onClick={() => {
                          setArrivalConfirmOrder(null);
                          setArrivalTargetSubId(null);
                        }}
                        className="p-1 hover:bg-surface-container rounded-lg transition-colors text-secondary hover:text-on-surface cursor-pointer"
                      >
                        <X className="w-5 h-5" />
                      </button>
                    </>
                  );
                })()}
              </div>

              <div className="p-6 space-y-6 overflow-y-auto flex-1">
                <div className="space-y-4">
                  <div className="flex justify-between items-center pb-2 border-b border-outline-variant/30">
                    <span className="text-[10px] font-black uppercase tracking-widest text-secondary">
                      {arrivalTargetSubId ? "Target Sub-Order" : "Target Dispatch Item / Batch"}
                    </span>
                    <span className="text-xs font-mono font-bold text-primary">ID: {arrivalConfirmOrder.billNo || arrivalConfirmOrder.id}</span>
                  </div>

                  {/* Whole Vehicle L.H Section (Applied to entire order/truck or sub-order portion) */}
                  {(() => {
                    const isTargetingSub = Boolean(arrivalTargetSubId);
                    const targetSubIdx = isTargetingSub && arrivalConfirmOrder.originalOrders
                      ? resolveUniqueSubOrderIndex(arrivalConfirmOrder.originalOrders, arrivalTargetSubId!).index
                      : -1;
                    const targetSub = targetSubIdx !== -1 ? arrivalConfirmOrder.originalOrders[targetSubIdx] : null;
                    const targetSubKey = targetSub ? (getSubOrderStableKey(targetSub) || targetSub.id || targetSub.supplierSubOrderNo || getSubOrderCompositeKey(targetSub)) : '';
                    const isBatch = arrivalConfirmOrder.originalOrders && arrivalConfirmOrder.originalOrders.length > 0;
                    const totalVehicleArrivedQty = isTargetingSub && targetSub
                      ? (arrivalQuantities[targetSubKey] ?? arrivalQuantities[arrivalTargetSubId!] ?? (parseFloat(targetSub.qty) || parseFloat(targetSub.totalQty) || 0))
                      : (isBatch
                          ? arrivalConfirmOrder.originalOrders.reduce((sum: number, sub: any) => {
                              const subId = getSubOrderStableKey(sub) || sub.id || sub.supplierSubOrderNo || getSubOrderCompositeKey(sub);
                              const q = arrivalQuantities[subId] ?? (sub.id ? arrivalQuantities[sub.id] : undefined) ?? (parseFloat(sub.qty) || parseFloat(sub.totalQty) || 0);
                              return sum + q;
                            }, 0)
                          : (arrivalQuantities[arrivalConfirmOrder.id] !== undefined 
                              ? arrivalQuantities[arrivalConfirmOrder.id] 
                              : parseFloat(arrivalConfirmOrder.items?.match(/\d+(\.\d+)?/)?.[0] || arrivalConfirmOrder.totalQty || "10")));
                    const lhRateNum = parseFloat(vehicleLhRate) || 0;
                    const totalVehicleLhCalc = Math.round(totalVehicleArrivedQty * lhRateNum);

                    return (
                      <div className="p-4 bg-emerald-500/5 dark:bg-emerald-500/10 rounded-xl border border-emerald-500/30 space-y-3">
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1.5">
                          <div>
                            <span className="text-[10px] font-black uppercase tracking-widest text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5">
                              <Truck className="w-3.5 h-3.5" />
                              {isTargetingSub ? "Vehicle L.H (Loading / Hamali) • Sub-Order Portion" : "Vehicle L.H (Loading / Hamali) • Whole Order"}
                            </span>
                            <p className="text-[10px] text-secondary font-medium">
                              {isTargetingSub 
                                ? `Calculated on this sub-order (${totalVehicleArrivedQty.toFixed(2)} QTLS arrived)`
                                : `Applied once to the whole vehicle dispatch (${totalVehicleArrivedQty.toFixed(2)} QTLS total arrived)`}
                            </p>
                          </div>
                          {lhRateNum > 0 && (
                            <span className="text-xs font-mono font-bold text-emerald-600 dark:text-emerald-400">
                              Total Vehicle L.H: ₹{formatINR(totalVehicleLhCalc)}
                            </span>
                          )}
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
                          <div className="space-y-1">
                            <label className="text-[9px] font-black uppercase tracking-widest text-secondary flex items-center justify-between">
                              <span>L.H per Quintal (₹/QTL)</span>
                              <span className="font-mono text-secondary">₹{lhRateNum}/QTL</span>
                            </label>
                            <div className="relative">
                              <span className="absolute left-3 top-2 text-xs font-bold text-secondary">₹</span>
                              <input 
                                type="number"
                                step="any"
                                min="0"
                                value={vehicleLhRate}
                                onChange={(e) => setVehicleLhRate(e.target.value)}
                                placeholder="e.g. 15 or 20"
                                className="w-full pl-7 pr-3 py-2 bg-surface border border-outline-variant rounded-lg text-xs font-mono font-bold outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/10 text-on-surface"
                              />
                            </div>
                          </div>

                          <div className="space-y-1 sm:pt-4">
                            <label className={`w-full px-3 py-2 rounded-lg border flex items-center gap-2.5 cursor-pointer transition-all select-none ${
                              vehicleLhAccepted ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-800 dark:text-emerald-300' : 'bg-amber-500/15 border-amber-500/40 text-amber-800 dark:text-amber-300'
                            }`}>
                              <input 
                                type="checkbox"
                                checked={vehicleLhAccepted}
                                onChange={(e) => setVehicleLhAccepted(e.target.checked)}
                                className="w-4 h-4 text-emerald-600 rounded border-outline-variant focus:ring-emerald-500 cursor-pointer"
                              />
                              <div className="flex-1 min-w-0">
                                <p className="text-[10px] font-black uppercase tracking-wide truncate">
                                  {lhRateNum > 0 ? `Accept ₹${formatINR(totalVehicleLhCalc)} Vehicle L.H` : 'Accept (₹0 Vehicle L.H)'}
                                </p>
                                <p className="text-[9px] opacity-80 truncate">
                                  {lhRateNum > 0 ? `${totalVehicleArrivedQty.toFixed(2)} QTLS × ₹${lhRateNum}` : 'No L.H charged for this truck'}
                                </p>
                              </div>
                            </label>
                          </div>
                        </div>
                      </div>
                    );
                  })()}

                  <div className="space-y-4">
                    {(() => {
                      const isTargetingSub = Boolean(arrivalTargetSubId);
                      const resolvedTargetIdx = isTargetingSub && arrivalConfirmOrder.originalOrders
                        ? resolveUniqueSubOrderIndex(arrivalConfirmOrder.originalOrders, arrivalTargetSubId!).index
                        : -1;
                      const subOrdersToRender = (arrivalConfirmOrder.originalOrders && arrivalConfirmOrder.originalOrders.length > 0)
                        ? (isTargetingSub 
                            ? (resolvedTargetIdx !== -1 ? [arrivalConfirmOrder.originalOrders[resolvedTargetIdx]] : [])
                            : arrivalConfirmOrder.originalOrders)
                        : [];

                      if (subOrdersToRender.length > 0) {
                        return subOrdersToRender.map((sub: any, renderIdx: number) => {
                          const origIdx = arrivalConfirmOrder.originalOrders.indexOf(sub);
                          const sIdx = origIdx !== -1 ? origIdx : renderIdx;
                          const subId = getSubOrderStableKey(sub) || sub.id || sub.supplierSubOrderNo || getSubOrderCompositeKey(sub);
                          const origQty = parseFloat(sub.qty) || parseFloat(sub.totalQty) || 0;
                          const origRate = parseFloat(sub.rate) || parseFloat(arrivalConfirmOrder.rate) || 4200;
                          const subProduct = sub.product || "Premium Rice";
                          const currentQty = arrivalQuantities[subId]
                            ?? (sub.id ? arrivalQuantities[sub.id] : undefined)
                            ?? (sub.supplierSubOrderNo ? arrivalQuantities[sub.supplierSubOrderNo] : undefined)
                            ?? origQty;
                          const currentRate = arrivalRates[subId]
                            ?? (sub.id ? arrivalRates[sub.id] : undefined)
                            ?? (sub.supplierSubOrderNo ? arrivalRates[sub.supplierSubOrderNo] : undefined)
                            ?? origRate;
                          const lhRateNum = parseFloat(vehicleLhRate) || 0;
                          const subGross = Math.round(currentQty * currentRate);
                          const subTotalLh = Math.round(currentQty * lhRateNum);
                          const subNetAmt = Math.max(0, subGross - subTotalLh);
                          const subBillNo = arrivalSupplierBillNos[subId]
                            ?? (sub.id ? arrivalSupplierBillNos[sub.id] : undefined)
                            ?? (sub.supplierSubOrderNo ? arrivalSupplierBillNos[sub.supplierSubOrderNo] : undefined)
                            ?? '';

                          const subSupplier = sub.supplier || arrivalConfirmOrder.supplier || "Supplier";
                          const subOrderNo = sub.supplierSubOrderNo || resolveSubOrderNumber(sub, sIdx, subSupplier);
                          const isAlreadyArrived = Boolean(sub.isArrived === true || sub.status === 'Arrived');
                          const isIncluded = isTargetingSub || Boolean(
                            arrivalIncludedSubIds[subId]
                            ?? (sub.id ? arrivalIncludedSubIds[sub.id] : undefined)
                            ?? (sub.supplierSubOrderNo ? arrivalIncludedSubIds[sub.supplierSubOrderNo] : undefined)
                            ?? !isAlreadyArrived
                          );

                          return (
                            <div 
                              key={`${subId}-${sIdx}`} 
                              className={cn(
                                "p-4 rounded-xl border transition-all space-y-3 shadow-2xs",
                                isIncluded 
                                  ? 'bg-surface-container-low/40 dark:bg-neutral-900/40 border-outline-variant/30' 
                                  : 'bg-neutral-50 dark:bg-neutral-900/20 border-dashed border-outline-variant/40 opacity-60'
                              )}
                            >
                              <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2 pb-2 border-b border-outline-variant/20">
                                <div className="space-y-0.5">
                                  <div className="flex items-center gap-2">
                                    <span className="text-[10px] font-black font-mono text-primary bg-primary/10 border border-primary/25 px-1.5 py-0.5 rounded">
                                      {subOrderNo}
                                    </span>
                                    <h4 className="text-xs font-black text-on-surface uppercase tracking-tight">{sub.buyer}</h4>
                                  </div>
                                  <p className="text-[10px] text-secondary font-medium">{subProduct} • {subSupplier}</p>
                                </div>
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="text-[10px] font-mono font-bold bg-surface-container px-2.5 py-1 rounded-lg text-secondary border border-outline-variant/30">
                                    Original: {origQty} QTLS @ ₹{origRate}
                                  </span>
                                  {isAlreadyArrived ? (
                                    <span className="text-[10px] font-bold text-emerald-700 dark:text-emerald-400 bg-emerald-500/15 border border-emerald-500/30 px-2.5 py-1 rounded-lg inline-flex items-center gap-1">
                                      <CheckCircle2 className="w-3.5 h-3.5" />
                                      Already Arrived
                                    </span>
                                  ) : (!isTargetingSub && (
                                    <label className={cn(
                                      "flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[10px] font-black uppercase tracking-wider transition-all cursor-pointer select-none",
                                      isIncluded 
                                        ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-400" 
                                        : "bg-surface border-outline-variant/40 text-secondary"
                                    )}>
                                      <input 
                                        type="checkbox"
                                        checked={isIncluded}
                                        onChange={(e) => {
                                          const val = e.target.checked;
                                          setArrivalIncludedSubIds(prev => ({ 
                                            ...prev, 
                                            [subId]: val,
                                            ...(sub.id ? { [sub.id]: val } : {}),
                                            ...(sub.supplierSubOrderNo ? { [sub.supplierSubOrderNo]: val } : {})
                                          }));
                                        }}
                                        className="w-3.5 h-3.5 text-emerald-600 rounded border-outline-variant focus:ring-emerald-500 cursor-pointer"
                                      />
                                      <span>{isIncluded ? 'Arrive Sub-Order' : 'Skip (Later)'}</span>
                                    </label>
                                  ))}
                                </div>
                              </div>

                              {!isIncluded && (
                                <p className="text-[10px] text-amber-600 dark:text-amber-400 font-bold italic bg-amber-500/10 px-3 py-1.5 rounded-lg border border-amber-500/20">
                                  Skipped for this dispatch — will remain pending and will NOT be entered into Arrival Entry.
                                </p>
                              )}

                              {/* Clean 3-Column Input Grid */}
                              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                                {/* Arrived Qty */}
                                <div className="space-y-1">
                                  <label className="text-[9px] font-black uppercase tracking-widest text-secondary block">
                                    Arrived Qty (QTLS)
                                  </label>
                                  <input 
                                    type="number"
                                    step="any"
                                    min="0"
                                    max={origQty}
                                    value={currentQty}
                                    onChange={(e) => {
                                      const val = parseFloat(e.target.value);
                                      const finalVal = isNaN(val) ? 0 : val;
                                      setArrivalQuantities(prev => ({ 
                                        ...prev, 
                                        [subId]: finalVal,
                                        ...(sub.id ? { [sub.id]: finalVal } : {}),
                                        ...(sub.supplierSubOrderNo ? { [sub.supplierSubOrderNo]: finalVal } : {})
                                      }));
                                    }}
                                    className="w-full px-3 py-2 bg-surface border border-outline-variant rounded-lg text-xs font-mono font-bold outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/10 text-on-surface"
                                  />
                                  {currentQty < origQty && (
                                    <p className="text-[9px] font-black text-amber-600 uppercase tracking-wide">
                                      Pending: {(origQty - currentQty).toFixed(2)} QTLS
                                    </p>
                                  )}
                                </div>

                                {/* Settlement Rate */}
                                <div className="space-y-1">
                                  <label className="text-[9px] font-black uppercase tracking-widest text-secondary block">
                                    Settlement Rate (₹/QTL)
                                  </label>
                                  <input 
                                    type="number"
                                    step="any"
                                    min="0"
                                    value={currentRate}
                                    onChange={(e) => {
                                      const val = parseFloat(e.target.value);
                                      const finalVal = isNaN(val) ? 0 : val;
                                      setArrivalRates(prev => ({ 
                                        ...prev, 
                                        [subId]: finalVal,
                                        ...(sub.id ? { [sub.id]: finalVal } : {}),
                                        ...(sub.supplierSubOrderNo ? { [sub.supplierSubOrderNo]: finalVal } : {})
                                      }));
                                    }}
                                    className="w-full px-3 py-2 bg-surface border border-outline-variant rounded-lg text-xs font-mono font-bold outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/10 text-on-surface"
                                  />
                                </div>

                                {/* Supplier Bill No */}
                                <div className="space-y-1">
                                  <div className="flex items-center justify-between">
                                    <label className="text-[9px] font-black uppercase tracking-widest text-secondary">
                                      Bill No <span className="text-[8px] font-normal lowercase opacity-70">(optional)</span>
                                    </label>
                                    {sIdx === 0 && !isTargetingSub && arrivalConfirmOrder.originalOrders && arrivalConfirmOrder.originalOrders.length > 1 && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          const firstBill = arrivalSupplierBillNos[subId] || '';
                                          if (!firstBill.trim()) return;
                                          const updated: {[k: string]: string} = {};
                                          arrivalConfirmOrder.originalOrders.forEach((so: any) => {
                                            const id = getSubOrderStableKey(so) || so.id || so.supplierSubOrderNo;
                                            if (id) updated[id] = firstBill;
                                            if (so.id) updated[so.id] = firstBill;
                                            if (so.supplierSubOrderNo) updated[so.supplierSubOrderNo] = firstBill;
                                          });
                                          setArrivalSupplierBillNos(prev => ({ ...prev, ...updated }));
                                        }}
                                        className="text-[9px] font-bold text-primary hover:underline cursor-pointer"
                                        title="Copy this bill number to all other sub-orders in this batch"
                                      >
                                        Apply to all
                                      </button>
                                    )}
                                  </div>
                                  <input 
                                    type="text"
                                    value={subBillNo}
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      setArrivalSupplierBillNos(prev => ({ 
                                        ...prev, 
                                        [subId]: val,
                                        ...(sub.id ? { [sub.id]: val } : {}),
                                        ...(sub.supplierSubOrderNo ? { [sub.supplierSubOrderNo]: val } : {})
                                      }));
                                    }}
                                    placeholder="e.g. BIL-9842 (or blank)"
                                    className="w-full px-3 py-2 bg-surface border border-outline-variant rounded-lg text-xs font-mono font-bold outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/10 text-on-surface"
                                  />
                                </div>
                              </div>

                              {/* Sleek Horizontal Financial Strip */}
                              <div className="flex flex-wrap items-center justify-between gap-3 px-3 py-2 bg-surface-container/60 dark:bg-neutral-800/40 rounded-lg border border-outline-variant/30 text-xs">
                                <div className="flex items-center gap-4 text-[11px] text-secondary">
                                  <span>Gross: <strong className="font-mono text-on-surface">₹{formatINR(subGross)}</strong></span>
                                  {subTotalLh > 0 && (
                                    <span>L.H (@ ₹{lhRateNum}): <strong className="font-mono text-rose-600">-₹{formatINR(subTotalLh)}</strong></span>
                                  )}
                                  {subBillNo && (
                                    <span>Bill #: <strong className="font-mono text-primary">{subBillNo}</strong></span>
                                  )}
                                </div>
                                <div className="flex items-center gap-1.5 ml-auto">
                                  <span className="text-[10px] font-black uppercase tracking-wider text-secondary">Net Sub-order:</span>
                                  <span className="font-mono font-black text-sm text-emerald-600 dark:text-emerald-400">₹{formatINR(subNetAmt)}</span>
                                </div>
                              </div>
                            </div>
                          );
                      });
                    }

                    // Fallback for single order without sub-orders
                    const origQty = parseFloat(arrivalConfirmOrder.items?.match(/\d+(\.\d+)?/)?.[0] || arrivalConfirmOrder.totalQty || "10");
                    const origRate = parseFloat(arrivalConfirmOrder.rate) || 4200;
                    const currentQty = arrivalQuantities[arrivalConfirmOrder.id] !== undefined ? arrivalQuantities[arrivalConfirmOrder.id] : origQty;
                    const currentRate = arrivalRates[arrivalConfirmOrder.id] !== undefined ? arrivalRates[arrivalConfirmOrder.id] : origRate;
                    const lhRateNum = parseFloat(vehicleLhRate) || 0;
                    const gross = Math.round(currentQty * currentRate);
                    const totalLh = Math.round(currentQty * lhRateNum);
                    const netAmt = Math.max(0, gross - totalLh);
                    const singleBillNo = arrivalSupplierBillNos[arrivalConfirmOrder.id] || '';

                    return (
                      <div className="p-4 bg-surface-container-low/40 dark:bg-neutral-900/40 rounded-xl border border-outline-variant/30 space-y-3 shadow-2xs">
                        <div className="flex justify-between items-start pb-2 border-b border-outline-variant/20">
                          <div>
                            <h4 className="text-xs font-black text-on-surface uppercase tracking-tight">{arrivalConfirmOrder.buyer || "Standard Buyer"}</h4>
                            <p className="text-[10px] text-secondary font-medium">{arrivalConfirmOrder.product || "Premium Grains"}</p>
                          </div>
                          <span className="text-[10px] font-mono font-bold bg-surface-container px-2.5 py-1 rounded-lg text-secondary border border-outline-variant/30">
                            Original: {origQty} QTLS @ ₹{origRate}
                          </span>
                        </div>

                        {/* Clean 3-Column Input Grid */}
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                          {/* Arrived Qty */}
                          <div className="space-y-1">
                            <label className="text-[9px] font-black uppercase tracking-widest text-secondary block">Arrived Qty (QTLS)</label>
                            <input 
                              type="number"
                              step="any"
                              min="0"
                              max={origQty}
                              value={currentQty}
                              onChange={(e) => {
                                const val = parseFloat(e.target.value);
                                setArrivalQuantities(prev => ({ ...prev, [arrivalConfirmOrder.id]: isNaN(val) ? 0 : val }));
                              }}
                              className="w-full px-3 py-2 bg-surface border border-outline-variant rounded-lg text-xs font-mono font-bold outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/10 text-on-surface"
                            />
                            {currentQty < origQty && (
                              <p className="text-[9px] font-black text-amber-600 uppercase tracking-wide">
                                Pending: {(origQty - currentQty).toFixed(2)} QTLS
                              </p>
                            )}
                          </div>

                          {/* Settlement Rate */}
                          <div className="space-y-1">
                            <label className="text-[9px] font-black uppercase tracking-widest text-secondary block">Settlement Rate (₹/QTL)</label>
                            <input 
                              type="number"
                              step="any"
                              min="0"
                              value={currentRate}
                              onChange={(e) => {
                                const val = parseFloat(e.target.value);
                                setArrivalRates(prev => ({ ...prev, [arrivalConfirmOrder.id]: isNaN(val) ? 0 : val }));
                              }}
                              className="w-full px-3 py-2 bg-surface border border-outline-variant rounded-lg text-xs font-mono font-bold outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/10 text-on-surface"
                            />
                          </div>

                          {/* Actual Supplier Bill No */}
                          <div className="space-y-1">
                            <label className="text-[9px] font-black uppercase tracking-widest text-secondary block">
                              Bill No <span className="text-[8px] font-normal lowercase opacity-70">(optional)</span>
                            </label>
                            <input 
                              type="text"
                              value={arrivalSupplierBillNos[arrivalConfirmOrder.id] !== undefined ? arrivalSupplierBillNos[arrivalConfirmOrder.id] : ''}
                              onChange={(e) => {
                                const val = e.target.value;
                                setArrivalSupplierBillNos(prev => ({ ...prev, [arrivalConfirmOrder.id]: val }));
                              }}
                              placeholder="e.g. BIL-9842 (or blank)"
                              className="w-full px-3 py-2 bg-surface border border-outline-variant rounded-lg text-xs font-mono font-bold outline-none focus:border-emerald-600 focus:ring-2 focus:ring-emerald-600/10 text-on-surface"
                            />
                          </div>
                        </div>

                        {/* Sleek Horizontal Financial Strip */}
                        <div className="flex flex-wrap items-center justify-between gap-3 px-3 py-2 bg-surface-container/60 dark:bg-neutral-800/40 rounded-lg border border-outline-variant/30 text-xs">
                          <div className="flex items-center gap-4 text-[11px] text-secondary">
                            <span>Gross: <strong className="font-mono text-on-surface">₹{formatINR(gross)}</strong></span>
                            {totalLh > 0 && (
                              <span>L.H (@ ₹{lhRateNum}): <strong className="font-mono text-rose-600">-₹{formatINR(totalLh)}</strong></span>
                            )}
                            {singleBillNo && (
                              <span>Bill #: <strong className="font-mono text-primary">{singleBillNo}</strong></span>
                            )}
                          </div>
                          <div className="flex items-center gap-1.5 ml-auto">
                            <span className="text-[10px] font-black uppercase tracking-wider text-secondary">Net:</span>
                            <span className="font-mono font-black text-sm text-emerald-600 dark:text-emerald-400">₹{formatINR(netAmt)}</span>
                          </div>
                        </div>
                      </div>
                    );
                      })()}
                  </div>
                </div>
              </div>

              <div className="p-6 bg-surface-container border-t border-outline-variant shrink-0 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setArrivalConfirmOrder(null);
                    setArrivalTargetSubId(null);
                  }}
                  className="px-4 py-2.5 bg-surface hover:bg-surface-container rounded-xl text-xs font-black uppercase tracking-wider transition-all border border-outline-variant text-on-surface text-center cursor-pointer"
                >
                  Cancel
                </button>
                <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center">
                  <button
                    type="button"
                    onClick={async () => {
                      const orderId = arrivalConfirmOrder.id;
                      const lhRate = vehicleLhAccepted ? (parseFloat(vehicleLhRate) || 0) : 0;
                      await handleMarkAsArrived(
                        orderId, 
                        arrivalQuantities, 
                        arrivalRates, 
                        arrivalSupplierBillNos,
                        lhRate,
                        vehicleLhAccepted,
                        arrivalTargetSubId || undefined
                      );
                      setArrivalConfirmOrder(null);
                      setArrivalTargetSubId(null);
                    }}
                    className="px-4 py-2.5 rounded-xl text-xs font-black uppercase tracking-wider transition-all flex items-center justify-center gap-2 border bg-emerald-600/10 hover:bg-emerald-600/20 text-emerald-700 dark:text-emerald-400 border-emerald-600/20 cursor-pointer"
                  >
                    <Check className="w-4 h-4" />
                    Confirm & Stay
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      const orderId = arrivalConfirmOrder.id;
                      const lhRate = vehicleLhAccepted ? (parseFloat(vehicleLhRate) || 0) : 0;
                      await handleMarkAsArrived(
                        orderId, 
                        arrivalQuantities, 
                        arrivalRates, 
                        arrivalSupplierBillNos,
                        lhRate,
                        vehicleLhAccepted,
                        arrivalTargetSubId || undefined
                      );
                      const targetBill = (arrivalTargetSubId && (arrivalSupplierBillNos[arrivalTargetSubId] || ''))
                        ? arrivalSupplierBillNos[arrivalTargetSubId].trim()
                        : (Object.values(arrivalSupplierBillNos).find(b => b && b.trim()) || orderId || '').trim();
                      if (targetBill) {
                        sessionStorage.setItem('goto_arrival_bill', targetBill);
                      } else {
                        sessionStorage.removeItem('goto_arrival_bill');
                      }
                      setArrivalConfirmOrder(null);
                      setArrivalTargetSubId(null);
                      navigate('/arrival-entry');
                    }}
                    className="px-5 py-2.5 rounded-xl text-xs font-black uppercase tracking-wider transition-all shadow-md flex items-center justify-center gap-2 bg-emerald-600 hover:bg-emerald-700 text-white shadow-emerald-600/15 cursor-pointer"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    Confirm & Proceed to Arrival Entry
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>,
      document.body
    )}

      {/* MODAL 4: LIFTING TO (REDIRECT VEHICLE TO NEW SHOP) */}
      {typeof document !== 'undefined' && createPortal(
        <AnimatePresence>
          {liftingOrder && (
            <div className="fixed inset-0 bg-black/60 backdrop-blur-md flex items-center justify-center z-[100] p-4">
            <motion.div 
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="bg-surface border border-outline-variant w-full max-w-lg rounded-2xl overflow-hidden shadow-2xl flex flex-col max-h-[90vh]"
            >
              <div className="p-6 border-b border-outline-variant flex items-center justify-between shrink-0 bg-purple-500/5">
                <div className="flex items-center gap-2 text-purple-600 dark:text-purple-400">
                  <Truck className="w-5 h-5" />
                  <h3 className="font-black text-lg">Lifting / Redirect To New Shop</h3>
                </div>
                <button 
                  type="button"
                  onClick={() => setLiftingOrder(null)}
                  className="p-1 hover:bg-surface-container rounded-lg transition-colors text-secondary hover:text-on-surface"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="p-6 space-y-5 overflow-y-auto flex-1">
                <div className="bg-purple-500/10 border border-purple-500/20 p-4 rounded-xl space-y-1">
                  <p className="text-xs font-bold text-purple-900 dark:text-purple-300">
                    Customer Refusal / Vehicle Redirection Log
                  </p>
                  <p className="text-[11px] text-purple-700/80 dark:text-purple-300/80 leading-relaxed font-medium">
                    If the original customer (<strong>{liftingOrder.buyer || liftingOrder.partyName || 'Customer'}</strong>) denies taking delivery upon vehicle arrival, enter the replacement shop details below to lift and redirect the vehicle load.
                  </p>
                </div>

                <div className="space-y-4">
                  {liftingOrder.originalOrders && liftingOrder.originalOrders.length > 0 && (
                    <div className="space-y-2 p-3.5 bg-surface-container/60 rounded-xl border border-outline-variant">
                      <label className="text-[10px] font-black uppercase tracking-widest text-secondary block">
                        Lifting Scope / Order Selection
                      </label>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setLiftingScope('whole');
                            const allSubIds = liftingOrder.originalOrders.map((sub: any, idx: number) => sub.id || `sub-${idx}`);
                            setSelectedSubOrderIds(allSubIds);
                            const totalSubQty = liftingOrder.originalOrders.reduce((sum: number, sub: any) => sum + (parseFloat(sub.qty) || parseFloat(sub.totalQty) || 0), 0);
                            setLiftingQtls(String(totalSubQty));
                          }}
                          className={cn(
                            "flex-1 py-2 px-3 rounded-lg text-xs font-bold transition-all border text-center cursor-pointer",
                            liftingScope === 'whole'
                              ? "bg-purple-600 border-purple-600 text-white shadow-sm"
                              : "bg-surface border-outline-variant text-secondary hover:text-on-surface"
                          )}
                        >
                          Whole Order ({liftingOrder.originalOrders.length} Suborders)
                        </button>
                        <button
                          type="button"
                          onClick={() => setLiftingScope('suborders')}
                          className={cn(
                            "flex-1 py-2 px-3 rounded-lg text-xs font-bold transition-all border text-center cursor-pointer",
                            liftingScope === 'suborders'
                              ? "bg-purple-600 border-purple-600 text-white shadow-sm"
                              : "bg-surface border-outline-variant text-secondary hover:text-on-surface"
                          )}
                        >
                          Select Specific Sub-Orders
                        </button>
                      </div>

                      {liftingScope === 'suborders' && (
                        <div className="mt-3 space-y-2 pt-2 border-t border-outline-variant/60">
                          <div className="flex items-center justify-between text-[11px] font-bold">
                            <span className="text-secondary uppercase tracking-wider">
                              Select Sub-Orders to Lift ({selectedSubOrderIds.length} / {liftingOrder.originalOrders.length} selected)
                            </span>
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => {
                                  const allIds = liftingOrder.originalOrders.map((s: any, idx: number) => s.id || `sub-${idx}`);
                                  setSelectedSubOrderIds(allIds);
                                  const sumQty = liftingOrder.originalOrders.reduce((sum: number, sub: any) => sum + (parseFloat(sub.qty) || parseFloat(sub.totalQty) || 0), 0);
                                  setLiftingQtls(String(sumQty));
                                }}
                                className="text-purple-600 dark:text-purple-400 hover:underline text-[10px] font-black uppercase"
                              >
                                Select All
                              </button>
                              <span className="text-outline-variant">•</span>
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedSubOrderIds([]);
                                  setLiftingQtls("0");
                                }}
                                className="text-rose-500 hover:underline text-[10px] font-black uppercase"
                              >
                                Clear
                              </button>
                            </div>
                          </div>

                          <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                            {liftingOrder.originalOrders.map((sub: any, sIdx: number) => {
                              const subId = sub.id || `sub-${sIdx}`;
                              const isSelected = selectedSubOrderIds.includes(subId);
                              const qtyVal = parseFloat(sub.qty) || parseFloat(sub.totalQty) || 0;
                              const rateVal = parseFloat(sub.rate) || 4200;
                              const subSupplier = sub.supplier || liftingOrder.supplier || "Supplier";
                              const subOrderNo = sub.supplierSubOrderNo || resolveSubOrderNumber(sub, sIdx, subSupplier);

                              return (
                                <div
                                  key={subId}
                                  onClick={() => handleToggleSubOrderForLifting(subId)}
                                  className={cn(
                                    "p-2.5 rounded-xl border transition-all cursor-pointer flex items-center justify-between gap-3 text-xs",
                                    isSelected
                                      ? "bg-purple-500/10 border-purple-500/40 text-purple-900 dark:text-purple-200"
                                      : "bg-surface border-outline-variant/40 text-secondary hover:border-outline-variant"
                                  )}
                                >
                                  <div className="flex items-center gap-2.5 min-w-0">
                                    <input 
                                      type="checkbox"
                                      checked={isSelected}
                                      onChange={() => {}} // handled by parent div
                                      className="w-4 h-4 rounded text-purple-600 focus:ring-purple-500/20 shrink-0"
                                    />
                                    <div className="min-w-0">
                                      <div className="flex items-center gap-1.5">
                                        <span className="text-[9px] font-mono font-black text-purple-700 dark:text-purple-300 bg-purple-500/15 px-1.5 py-0.2 rounded border border-purple-500/20">
                                          {subOrderNo}
                                        </span>
                                        <p className="font-bold truncate text-on-surface">
                                          {sub.buyer || `Suborder #${sIdx + 1}`}
                                        </p>
                                      </div>
                                      <p className="text-[10px] text-secondary font-mono">
                                        {sub.product || 'Rice Product'}
                                      </p>
                                    </div>
                                  </div>
                                  <div className="text-right shrink-0 font-mono">
                                    <p className="font-black text-purple-700 dark:text-purple-300">
                                      {qtyVal} QTLS
                                    </p>
                                    <p className="text-[10px] text-secondary">
                                      @ ₹{rateVal}/QTL
                                    </p>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  <div className="space-y-1.5">
                    <label className="text-[10px] font-black uppercase tracking-widest text-secondary block">
                      Shop Name (New Destination) <span className="text-rose-500">*</span>
                    </label>
                    <input 
                      type="text"
                      value={liftingShopName}
                      onChange={(e) => setLiftingShopName(e.target.value)}
                      placeholder="e.g. M/S SRI LAKSHMI TRADERS & CO"
                      className="w-full px-3.5 py-2.5 bg-surface border border-outline-variant rounded-xl text-xs font-bold outline-none focus:border-purple-600 focus:ring-2 focus:ring-purple-600/10 text-on-surface"
                      required
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-1.5">
                      <label className="text-[10px] font-black uppercase tracking-widest text-secondary block">
                        New Bill No <span className="text-rose-500">*</span>
                      </label>
                      <input 
                        type="text"
                        value={liftingBillNo}
                        onChange={(e) => setLiftingBillNo(e.target.value)}
                        placeholder="e.g. LFT-98102"
                        className="w-full px-3.5 py-2.5 bg-surface border border-outline-variant rounded-xl text-xs font-mono font-bold outline-none focus:border-purple-600 focus:ring-2 focus:ring-purple-600/10 text-on-surface"
                        required
                      />
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-[10px] font-black uppercase tracking-widest text-secondary block">
                        Lifted Volume (QTLS) <span className="text-rose-500">*</span>
                      </label>
                      <input 
                        type="number"
                        step="any"
                        min="0"
                        value={liftingQtls}
                        onChange={(e) => setLiftingQtls(e.target.value)}
                        className="w-full px-3.5 py-2.5 bg-surface border border-outline-variant rounded-xl text-xs font-mono font-bold outline-none focus:border-purple-600 focus:ring-2 focus:ring-purple-600/10 text-on-surface"
                        required
                      />
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-[10px] font-black uppercase tracking-widest text-secondary block">
                      New Agreed Rate (₹/QTL) <span className="text-rose-500">*</span>
                    </label>
                    <input 
                      type="number"
                      step="any"
                      min="0"
                      value={liftingRate}
                      onChange={(e) => setLiftingRate(e.target.value)}
                      className="w-full px-3.5 py-2.5 bg-surface border border-outline-variant rounded-xl text-xs font-mono font-bold outline-none focus:border-purple-600 focus:ring-2 focus:ring-purple-600/10 text-on-surface"
                      required
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-[10px] font-black uppercase tracking-widest text-secondary block">
                      Notes / Redirection Reason
                    </label>
                    <textarea 
                      value={liftingNotes}
                      onChange={(e) => setLiftingNotes(e.target.value)}
                      rows={2}
                      placeholder="Reason for vehicle lifting/redirection..."
                      className="w-full px-3.5 py-2.5 bg-surface border border-outline-variant rounded-xl text-xs font-medium outline-none focus:border-purple-600 focus:ring-2 focus:ring-purple-600/10 text-on-surface resize-none"
                    />
                  </div>
                </div>
              </div>

              <div className="p-6 bg-surface-container border-t border-outline-variant shrink-0 flex items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => setLiftingOrder(null)}
                  className="px-4 py-2.5 bg-surface hover:bg-surface-container rounded-xl text-xs font-black uppercase tracking-wider transition-all border border-outline-variant text-on-surface text-center"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={!liftingShopName.trim() || isSavingLifting}
                  onClick={handleSaveLifting}
                  className="px-6 py-2.5 bg-purple-600 hover:bg-purple-700 disabled:opacity-50 text-white rounded-xl text-xs font-black uppercase tracking-wider transition-all shadow-md shadow-purple-600/15 flex items-center justify-center gap-2 cursor-pointer"
                >
                  {isSavingLifting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Saving...
                    </>
                  ) : (
                    <>
                      <Check className="w-4 h-4" />
                      Confirm Lifting & Redirect
                    </>
                  )}
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>,
      document.body
    )}

      {/* MODAL 5: A4 PURCHASE ORDER PRINT & FILING STUDIO */}
      {typeof document !== 'undefined' && createPortal(
        <AnimatePresence>
          {a4PreviewOrder && (
            <div className="fixed inset-0 bg-black/80 backdrop-blur-md flex items-center justify-center z-[100] p-2 sm:p-4 overflow-y-auto print:p-0 print:bg-white print:static">
              <style>{`
                @media print {
                  /* Hide everything across the main document */
                  body * {
                    visibility: hidden !important;
                  }
                  /* Expose ONLY the physical A4 document container and its elements */
                  #a4-printable-po-document,
                  #a4-printable-po-document * {
                    visibility: visible !important;
                  }
                  #a4-printable-po-document {
                    position: fixed !important;
                    left: 0 !important;
                    top: 0 !important;
                    width: 100% !important;
                    max-width: 100% !important;
                    min-height: 100% !important;
                    margin: 0 !important;
                    padding: 10mm !important;
                    border: none !important;
                    box-shadow: none !important;
                    background: #ffffff !important;
                    z-index: 9999999 !important;
                  }
                  @page {
                    size: A4 portrait;
                    margin: 0;
                  }
                }
              `}</style>
              <motion.div 
                initial={{ scale: 0.96, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                exit={{ scale: 0.96, opacity: 0 }}
                className="bg-[#1e293b] border border-slate-700 w-full max-w-5xl rounded-2xl overflow-hidden shadow-2xl flex flex-col max-h-[92vh] my-auto print:max-h-none print:border-none print:shadow-none print:w-full print:bg-white print:rounded-none"
              >
              {/* Modal Top Control Bar (Hidden on Print) */}
              <div className="p-4 bg-slate-900 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3 shrink-0 print:hidden text-white">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-blue-600 flex items-center justify-center text-white font-black shadow-md shadow-blue-600/30">
                    TC
                  </div>
                  <div>
                    <h3 className="font-black text-sm text-slate-100 flex items-center gap-2">
                      Purchase Order A4 Document
                      <span className="text-[10px] font-mono font-black px-2 py-0.5 rounded bg-blue-500/20 text-blue-400 border border-blue-500/30">
                        {resolveGroupedPoNumber(a4PreviewOrder)}
                      </span>
                    </h3>
                    <p className="text-[11px] text-slate-400">
                      Official trade ledger copy • Formatted for standard 210mm &times; 297mm A4 Paper &amp; PDF Filing
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleDirectPrintA4(a4PreviewOrder, a4PreviewSubOrders)}
                    className="px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white rounded-xl text-xs font-black uppercase tracking-wider transition-all flex items-center gap-2 shadow-lg shadow-blue-600/25 cursor-pointer"
                    title="Print directly to physical printer or Save as PDF (Ctrl+P)"
                  >
                    <Printer className="w-4 h-4" />
                    Print A4 (Ctrl+P)
                  </button>

                  <button
                    type="button"
                    onClick={() => handleDownloadPoPdf(a4PreviewOrder, a4PreviewSubOrders)}
                    className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-black uppercase tracking-wider transition-all flex items-center gap-2 shadow-lg shadow-emerald-600/25 cursor-pointer"
                    title="Generate and download high-resolution A4 PDF document"
                  >
                    <Download className="w-4 h-4" />
                    Download PDF
                  </button>

                  <button
                    type="button"
                    onClick={() => handleOpenStandaloneA4(a4PreviewOrder, a4PreviewSubOrders)}
                    className="px-3 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 border border-slate-700 cursor-pointer"
                    title="Open document in a dedicated standalone browser window"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    New Tab
                  </button>

                  <button
                    type="button"
                    onClick={() => setA4PreviewOrder(null)}
                    className="p-2 hover:bg-slate-800 rounded-xl text-slate-400 hover:text-white transition-colors cursor-pointer ml-1"
                    title="Close"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>
              </div>

              {/* Scrollable A4 Document View Canvas */}
              <div className="p-4 sm:p-8 bg-slate-800/80 overflow-y-auto flex-1 flex justify-center items-start print:p-0 print:bg-white print:overflow-visible">
                {/* Physical A4 Sheet Container */}
                <div 
                  id="a4-printable-po-document"
                  className="bg-white text-slate-900 w-full max-w-[210mm] min-h-[297mm] p-[14mm] rounded-lg shadow-2xl border border-slate-200 flex flex-col justify-between font-sans print:shadow-none print:border-none print:rounded-none print:p-0 print:m-0 print:max-w-full"
                >
                  <div>
                    {/* Header */}
                    <div className="flex items-center justify-between pb-4 mb-4 border-b-2 border-slate-900">
                      <div className="flex items-center gap-3.5">
                        <img
                          src="/logo.png"
                          alt="TC"
                          className="w-12 h-12 object-contain rounded-lg shadow-sm"
                        />
                        <div>
                          <h1 className="text-xl font-black text-slate-950 tracking-tight leading-tight">
                            Tejas Canvassing
                          </h1>
                          <p className="text-[11px] text-slate-600 font-semibold leading-tight">
                            Bangalore Grain Brokerage &amp; Supply Chain Logistics &bull; APMC Yard, Yeshwanthpur, Bangalore - 560022
                          </p>
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="text-sm font-black uppercase text-slate-950 tracking-wider">
                          PURCHASE ORDER
                        </div>
                        <div className="text-[11.5px] font-mono font-black text-blue-700 bg-blue-50 px-2 py-0.5 rounded border border-blue-200 mt-1 inline-block">
                          Grouped PO: {resolveGroupedPoNumber(a4PreviewOrder)}
                        </div>
                        <div className="text-[10px] text-slate-600 font-bold mt-1">
                          Date: {formatPoDate(a4PreviewOrder.date)}
                        </div>
                      </div>
                    </div>

                    {/* Salutation */}
                    <div className="mb-4">
                      <div className="text-xs font-black uppercase tracking-wide text-slate-950">
                        DEAR {sanitizeSupplierName(a4PreviewOrder.supplier || a4PreviewOrder.origin, 'DIRECT MILL').toUpperCase()},
                      </div>
                      <div className="text-[11px] text-slate-600 font-bold mt-0.5">
                        Today's consolidated orders issued under trade authorization:
                      </div>
                    </div>

                    {/* Table */}
                    <div className="overflow-x-auto mb-4">
                      <table className="w-full border-collapse border border-slate-800 text-[11px]">
                        <thead>
                          <tr className="bg-slate-100 text-slate-900 border-b border-slate-800">
                            <th className="p-2.5 border border-slate-800 text-left font-black uppercase w-[14%]">DATE</th>
                            <th className="p-2.5 border border-slate-800 text-left font-black uppercase w-[38%]">BUYER &amp; CONSIGNEE</th>
                            <th className="p-2.5 border border-slate-800 text-left font-black uppercase w-[16%]">PRODUCT</th>
                            <th className="p-2.5 border border-slate-800 text-right font-black uppercase w-[11%]">QTY (QTL)</th>
                            <th className="p-2.5 border border-slate-800 text-right font-black uppercase w-[11%]">RATE (₹)</th>
                            <th className="p-2.5 border border-slate-800 text-left font-black uppercase w-[10%]">LOGISTICS</th>
                          </tr>
                        </thead>
                        <tbody>
                          {a4PreviewSubOrders.map((sub: any, sIdx: number) => {
                            const buyerName = sub.buyer || a4PreviewOrder.buyer || 'Authorized Merchant';
                            const profile = resolveBuyerProfile(buyerName);
                            const subDate = formatPoDate(sub.date || a4PreviewOrder.date);
                            const subOrderNo = resolveSubOrderNumber(sub, sIdx, a4PreviewOrder?.supplier);
                            const product = (sub.product || a4PreviewOrder.product || 'KESHAR KALI').toUpperCase();
                            const qty = sub.qty !== undefined ? sub.qty : 80;
                            const rate = sub.rate !== undefined ? sub.rate : 8400;
                            const loadingDays = sub.loadingDays !== undefined ? sub.loadingDays : 0;
                            const unloadingPoint = sub.unloadingPoint || 'shop';

                            return (
                              <tr key={sIdx} className="border-b border-slate-800">
                                <td className="p-2.5 border border-slate-800 font-semibold align-top whitespace-nowrap">
                                  <div className="text-slate-900 font-bold">{subDate}</div>
                                  {subOrderNo && (
                                    <div className="mt-1.5">
                                      <span className="inline-block px-2 py-0.5 rounded bg-blue-50 border border-blue-200 text-blue-700 font-black font-mono text-[11px] tracking-wide shadow-2xs">
                                        {subOrderNo}
                                      </span>
                                    </div>
                                  )}
                                </td>
                                <td className="p-2.5 border border-slate-800 align-top">
                                  <div className="font-black text-slate-950 uppercase text-xs">
                                    {buyerName}
                                  </div>
                                  <div className="text-[10px] text-slate-600 leading-tight mt-0.5">
                                    {profile.address}
                                  </div>
                                  <div className="mt-1.5 pt-1 border-t border-dashed border-slate-300 text-[9.5px] text-slate-700 leading-tight">
                                    <div><strong>GSTIN:</strong> {profile.gstin}</div>
                                    <div className="mt-0.5"><strong>Phone:</strong> {profile.phone} &nbsp;|&nbsp; <strong>Email:</strong> {profile.email || 'N/A'}</div>
                                  </div>
                                </td>
                                <td className="p-2.5 border border-slate-800 font-black text-slate-950 uppercase align-top">
                                  {product}
                                </td>
                                <td className="p-2.5 border border-slate-800 text-right font-black font-mono text-slate-950 align-top text-xs">
                                  {qty}
                                </td>
                                <td className="p-2.5 border border-slate-800 text-right font-black font-mono text-slate-950 align-top text-xs">
                                  {rate}
                                </td>
                                <td className="p-2.5 border border-slate-800 text-left text-[10px] align-top">
                                  <div>Loading: <strong>{loadingDays}d</strong></div>
                                  <div className="text-[9.5px] text-slate-600 mt-0.5">Unload: <strong>{unloadingPoint}</strong></div>
                                  {sub.remarks && (
                                    <div className="mt-1.5 px-2 py-0.5 rounded bg-amber-50 border border-amber-300 border-l-[3px] border-l-amber-600 text-amber-950 font-medium text-[9px] leading-tight">
                                      <strong className="text-amber-900 uppercase text-[8px] tracking-wide">Remarks: </strong>
                                      <span className="font-bold text-slate-950">{sub.remarks}</span>
                                    </div>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                        <tfoot>
                          <tr className="bg-slate-50 font-black border-t-2 border-slate-800">
                            <td colSpan={3} className="p-2.5 border border-slate-800 text-right uppercase">
                              Total Volume (Quintals):
                            </td>
                            <td className="p-2.5 border border-slate-800 text-right font-mono text-xs text-blue-700">
                              {a4PreviewSubOrders.reduce((sum: number, s: any) => sum + (parseFloat(s.qty) || 0), 0)}
                            </td>
                            <td colSpan={2} className="p-2.5 border border-slate-800 text-left text-[10px] text-slate-500 font-normal italic">
                              Official consolidated procurement
                            </td>
                          </tr>
                        </tfoot>
                      </table>
                    </div>

                    {/* Protocol and Terms */}
                    <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-[10px] text-slate-700 leading-relaxed space-y-1">
                      <p className="font-bold text-slate-900 uppercase tracking-wide">
                        Terms &amp; Operational Instructions:
                      </p>
                      <ul className="list-disc pl-4 space-y-0.5 text-slate-600">
                        <li>Lorry loading must be completed within stipulated loading days.</li>
                        <li>Grain quality must strictly comply with agreed moisture and specification certificates.</li>
                        <li>Delivery challans and e-Way bills must explicitly mention buyer GSTIN credentials.</li>
                      </ul>
                    </div>
                  </div>

                  {/* Signatures */}
                  <div className="mt-8 pt-4 border-t border-slate-300">
                    <div className="text-[10px] max-w-xs">
                      <div className="h-12 flex items-end">
                        <span className="font-mono text-[9px] text-slate-400">[DIGITALLY STAMPED &amp; VERIFIED]</span>
                      </div>
                      <div className="border-t border-slate-800 pt-1 font-black uppercase text-slate-900">
                        Authorized Signatory (Tejas Canvassing)
                      </div>
                      <div className="text-[9px] text-slate-500">APMC Yard, Yeshwanthpur</div>
                    </div>
                  </div>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>,
      document.body
    )}

      {selectedOrderForTracking && (
        <Suspense fallback={null}>
          <EmailTrackingModal
            order={selectedOrderForTracking}
            onRetry={() => {
              setSelectedOrderForTracking(null);
              return handleRetryEmail(selectedOrderForTracking);
            }}
            isOpen={Boolean(selectedOrderForTracking)}
            onClose={() => setSelectedOrderForTracking(null)}
            onRefresh={fetchTrackingRecords}
          />
        </Suspense>
      )}

      {selectedOrderForPortalSync && (
        <Suspense fallback={null}>
          <SupplierPortalSyncModal
            order={selectedOrderForPortalSync}
            isOpen={Boolean(selectedOrderForPortalSync)}
            onClose={() => setSelectedOrderForPortalSync(null)}
            onSyncSuccess={() => {
              setCurrentPlacedOrders(prev => prev.map(o => o.id === selectedOrderForPortalSync.id ? { ...o, supplierPortalSynced: true } : o));
            }}
          />
        </Suspense>
      )}

      {selectedBuyerForLedger && (
        <Suspense fallback={null}>
          <BuyerLedgerModal
            buyerName={selectedBuyerForLedger}
            onClose={() => setSelectedBuyerForLedger(null)}
            initialTab="payments"
          />
        </Suspense>
      )}

      {/* Miller Attached Bill Viewer Modal */}
      {viewingMillerBill && viewingMillerBill.isOpen && typeof document !== 'undefined' && createPortal(
        <AnimatePresence>
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm">
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="bg-neutral-900 border border-neutral-800 rounded-3xl max-w-4xl w-full p-5 shadow-2xl space-y-3.5 flex flex-col max-h-[92vh]"
            >
              <div className="flex items-center justify-between pb-3 border-b border-neutral-800">
                <div className="space-y-0.5">
                  <span className="font-black text-sm text-white flex items-center gap-2">
                    <FileText className="w-4 h-4 text-emerald-400" />
                    {viewingMillerBill.title}
                  </span>
                  {viewingMillerBill.billNo && (
                    <p className="text-xs text-neutral-400 font-mono">
                      Invoice No: <span className="text-white font-bold">{viewingMillerBill.billNo}</span>
                    </p>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <a
                    href={viewingMillerBill.photoUrl}
                    download={`Mill-Invoice-${viewingMillerBill.billNo || 'document'}.jpg`}
                    className="p-2 rounded-xl bg-neutral-800 hover:bg-neutral-700 text-white cursor-pointer transition-colors"
                    title="Download Bill Image"
                  >
                    <Download className="w-4 h-4" />
                  </a>
                  <button
                    type="button"
                    onClick={() => setViewingMillerBill(null)}
                    className="p-2 rounded-xl bg-neutral-800 hover:bg-neutral-700 text-white cursor-pointer transition-colors"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div className="flex-1 overflow-auto rounded-2xl bg-black/50 p-4 flex items-center justify-center min-h-[350px]">
                <img
                  src={viewingMillerBill.photoUrl}
                  alt="Consignment Bill Document"
                  className="max-h-[72vh] object-contain rounded-xl shadow-2xl"
                />
              </div>
            </motion.div>
          </div>
        </AnimatePresence>,
        document.body
      )}

      {editingCorrectionOrder && (
        <Suspense fallback={null}>
          <EditPlacedOrderModal
            order={editingCorrectionOrder}
            trackingRecord={trackingRecordMap[editingCorrectionOrder.id]}
            isOpen={Boolean(editingCorrectionOrder)}
            onClose={() => setEditingCorrectionOrder(null)}
            onOrderUpdated={(updatedOrder: any) => {
              setEditingCorrectionOrder(updatedOrder);
              setCurrentPlacedOrders((prev) =>
                prev.map((o) =>
                  String(o.id || '').replace(/^#/, '') ===
                  String(updatedOrder.id || '').replace(/^#/, '')
                    ? updatedOrder
                    : o
                )
              );
            }}
            onSuccess={(plan: CorrectionPlan) => {
              setCurrentPlacedOrders((prev) =>
                prev.map((o) =>
                  String(o.id || '').replace(/^#/, '') === plan.parentOrderId
                    ? plan.mergedOrderData
                    : o
                )
              );
              setToastMessage(
                plan.actionType === 'BUYER_TRANSFERRED'
                  ? `Buyer transferred (${plan.subOrderId}) & Ledger synchronized.`
                  : `Order ${plan.poNumber} corrected & Ledger synchronized.`
              );
              setTimeout(() => setToastMessage(null), 5000);
            }}
          />
        </Suspense>
      )}

      {changeLogsOrder && (
        <Suspense fallback={null}>
          <PlacedOrderChangeLogsModal
            order={changeLogsOrder}
            isOpen={Boolean(changeLogsOrder)}
            onClose={() => setChangeLogsOrder(null)}
          />
        </Suspense>
      )}

      {renderDeleteAllModal()}
      {renderToast()}
    </div>
  );
}
