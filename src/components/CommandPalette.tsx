import React, { useState, useEffect, useLayoutEffect, useRef, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { 
  Search, 
  ShoppingCart, 
  Package, 
  Warehouse, 
  FileSpreadsheet, 
  CreditCard, 
  BookOpen, 
  BookOpenCheck,
  Calculator, 
  Users, 
  BarChart3, 
  ClipboardList, 
  Calendar,
  Bell, 
  Command, 
  CornerDownLeft, 
  X,
  FileText,
  BadgeAlert,
  Archive,
  ArrowRight
} from 'lucide-react';
import { cn, formatINR } from '../lib/utils';
import { getCollectionDocs } from '../lib/firebase';
import { getVerifiedUserRole } from '../lib/auth';

interface CommandPaletteProps {
  isOpen: boolean;
  setIsOpen: (open: boolean) => void;
}

interface CommandItem {
  id: string;
  category: 'Pages' | 'Customer Orders' | 'Placed Orders' | 'Products' | 'Inventory Arrivals';
  title: string;
  subtitle?: string;
  path: string;
  icon?: React.ComponentType<any>;
  metadata?: any;
}

export default function CommandPalette({ isOpen, setIsOpen }: CommandPaletteProps) {
  const navigate = useNavigate();
  const [search, setSearch] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [products, setProducts] = useState<any[]>([]);
  const [procurementOrders, setProcurementOrders] = useState<any[]>([]);
  const [placedOrders, setPlacedOrders] = useState<any[]>([]);
  const [arrivals, setArrivals] = useState<any[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [role, setRole] = useState<'admin' | 'employee' | 'merchant' | string>(() => getVerifiedUserRole() || 'merchant');

  useEffect(() => {
    const handleSyncRole = () => setRole(getVerifiedUserRole() || 'merchant');
    window.addEventListener('storage', handleSyncRole);
    window.addEventListener('role-changed', handleSyncRole);
    return () => {
      window.removeEventListener('storage', handleSyncRole);
      window.removeEventListener('role-changed', handleSyncRole);
    };
  }, []);

  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  // Load indexable data strictly partitioned by authenticated role
  const loadIndexableData = async () => {
    setIsLoading(true);
    try {
      // 1. Load Products for all roles
      const prdDocs = await getCollectionDocs('product_inventory').catch(() => []);
      const validPrds = (prdDocs || []).filter((p: any) => p && p.id && !String(p.id).startsWith('prod-'));
      setProducts(validPrds);

      if (role === 'merchant') {
        // Merchant strictly queries their own orders only; never corporate contracts or arrivals
        const currentUid = localStorage.getItem('userId') || '';
        const currentName = (localStorage.getItem('userName') || '').trim().toLowerCase();
        const cloudReqs = await getCollectionDocs('procurement_requests').catch(() => []);
        const localReqs = JSON.parse(localStorage.getItem('procurement_requests') || '[]');
        const myOrders = [...cloudReqs, ...localReqs].filter((o: any) => {
          if (!o || !o.id) return false;
          const bName = String(o.buyer || '').trim().toLowerCase();
          const bId = String(o.buyerId || o.userId || '').trim();
          return (currentUid && bId === currentUid) || (currentName && bName.includes(currentName));
        });
        const uniqueOrders = Array.from(new Map(myOrders.map(item => [item.id, item])).values());
        setProcurementOrders(uniqueOrders);
        setPlacedOrders([]);
        setArrivals([]);
      } else if (role === 'employee') {
        // Operations staff indexes products and arrival sheets; never corporate financial ledgers or placed orders
        const localArrivals = JSON.parse(localStorage.getItem('arrival_entry_data_v4') || '[]');
        setArrivals(localArrivals.filter((r: any) => r && (r.billNo || r.millerName || r.partyName)));
        setProcurementOrders([]);
        setPlacedOrders([]);
      } else {
        // Admin indexes full operational and corporate datasets
        const cloudReqs = await getCollectionDocs('procurement_requests').catch(() => []);
        const localReqs = JSON.parse(localStorage.getItem('procurement_requests') || '[]');
        const combinedReqs = [...cloudReqs, ...localReqs]
          .filter((o: any) => o && o.id && !String(o.id).startsWith('#ORD-99') && !String(o.id).startsWith('TC-0000'));
        setProcurementOrders(Array.from(new Map(combinedReqs.map(item => [item.id, item])).values()));

        const cloudPlaced = await getCollectionDocs('placed_orders').catch(() => []);
        const localPlaced = JSON.parse(localStorage.getItem('placed_orders') || '[]');
        const combinedPlaced = [...cloudPlaced, ...localPlaced]
          .filter((o: any) => o && o.id && o.id !== 'ORD-TC-1024' && !String(o.id).startsWith('#ORD-99') && !String(o.id).startsWith('TC-0000'));
        setPlacedOrders(Array.from(new Map(combinedPlaced.map(item => [item.id, item])).values()));

        const localArrivals = JSON.parse(localStorage.getItem('arrival_entry_data_v4') || '[]');
        setArrivals(localArrivals.filter((r: any) => r && (r.billNo || r.millerName || r.partyName)));
      }
    } catch (e) {
      console.error('Command Palette indexing failed. Proceeding with role cache.', e);
    } finally {
      setIsLoading(false);
    }
  };

  useLayoutEffect(() => {
    if (!isOpen || !dialogRef.current) return;
    const dialog = dialogRef.current;
    const opener = document.activeElement;
    dialog.showModal();
    inputRef.current?.focus();
    return () => {
      dialog.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, [isOpen]);

  useEffect(() => {
    if (isOpen) void loadIndexableData();
  }, [isOpen]);

  // Pre-compiled list of direct navigation links strictly partitioned by role
  const navigationShortcuts: CommandItem[] = useMemo(() => {
    if (role === 'merchant') {
      return [
        { id: 'nav-store', category: 'Pages', title: 'Product Catalog & Store', subtitle: 'Browse available rice varieties, bags, and live mill pricing', path: '/store', icon: ShoppingCart },
        { id: 'nav-my-orders', category: 'Pages', title: 'My Procurement Orders', subtitle: 'Track your placed orders, invoices, and dispatch delivery status', path: '/my-orders', icon: Package },
        { id: 'nav-bag', category: 'Pages', title: 'Shopping Bag', subtitle: 'Review selected grains, destination facilities, and checkout', path: '/bag', icon: ShoppingCart },
        { id: 'nav-brokerage', category: 'Pages', title: 'Brokerage Statements', subtitle: 'View commission breakdowns and transaction receipts', path: '/brokerage', icon: Calculator },
        { id: 'nav-profile', category: 'Pages', title: 'Commercial Profile & KYC', subtitle: 'Manage company billing coordinates and delivery facilities', path: '/profile', icon: Users }
      ];
    }

    if (role === 'employee') {
      return [
        { id: 'nav-inventory', category: 'Pages', title: 'Catalog & Inventory Stock', subtitle: 'Inspect grain products, stock replenishment, and arrival specs', path: '/inventory', icon: Warehouse },
        { id: 'nav-schedule', category: 'Pages', title: 'Operations Schedule & Tasks', subtitle: 'Field assignments, dispatch reminders, and daily duties', path: '/schedule', icon: Calendar },
        { id: 'nav-arrival-entry', category: 'Pages', title: 'Live Arrival Records Spreadsheet', subtitle: 'Log incoming mill trucks and warehouse weighbridge sheets', path: '/arrival-entry', icon: FileSpreadsheet }
      ];
    }

    // Default: Executive Admin Portal shortcuts
    return [
      { id: 'nav-dashboard', category: 'Pages', title: 'Sales Order Dashboard', subtitle: 'Pipeline requests, order placement & custom approvals', path: '/dashboard', icon: ShoppingCart },
      { id: 'nav-placed-orders', category: 'Pages', title: 'Placed Contracts & Shipments', subtitle: 'Logistics tracking, supplier maps and PO dispatches', path: '/placed-orders', icon: Package },
      { id: 'nav-inventory', category: 'Pages', title: 'Catalog & Inventory stock', subtitle: 'Modify grain products, prices, and replenishment flags', path: '/inventory', icon: Warehouse },
      { id: 'nav-arrival-entry', category: 'Pages', title: 'Live Arrival Records Spreadsheet', subtitle: 'Excel ledger grid for incoming mill billing accounts', path: '/arrival-entry', icon: FileSpreadsheet },
      { id: 'nav-payments', category: 'Pages', title: 'Aging & Overdue Payments', subtitle: 'Receive overdue billing trackers and automated alerts', path: '/payments', icon: CreditCard },
      { id: 'nav-ledger', category: 'Pages', title: 'Accounts Ledger', subtitle: 'Reconciliation tables, party transactions, and statements', path: '/ledger', icon: BookOpen },
      { id: 'nav-patti', category: 'Pages', title: 'Commercial Patti Calculation Ledger', subtitle: 'Run market fees, purchase weights and billing formulas', path: '/patti', icon: Calculator },
      { id: 'nav-patti-book', category: 'Pages', title: 'Patti Book (Cleared Vouchers)', subtitle: 'Review cleared payments, manual selection and 4-up A4 Patti PDF export', path: '/patti-book', icon: BookOpenCheck },
      { id: 'nav-users', category: 'Pages', title: 'Customer & Partner Directory', subtitle: 'Contact records for buyers, millers, employees and agents', path: '/users', icon: Users },
      { id: 'nav-analytics', category: 'Pages', title: 'Analytics Insights', subtitle: 'Data visualizations of sales distribution and price trackers', path: '/analytics', icon: BarChart3 },
      { id: 'nav-schedule', category: 'Pages', title: 'Work Schedule & Reminders', subtitle: 'Google Calendar style work schedule, reminders & staff tasks', path: '/schedule', icon: Calendar },
      { id: 'nav-settings', category: 'Pages', title: 'App Settings & Alerts', subtitle: 'Manage low-stock levels, text alerts, and notification lists', path: '/settings', icon: Bell }
    ];
  }, [role]);

  // Compile other types of content into searchable command items
  const indexedItems = useMemo(() => {
    const list: CommandItem[] = [...navigationShortcuts];

    // Map Customer/Procurement Orders
    procurementOrders.forEach(o => {
      list.push({
        id: `po-${o.id}`,
        category: 'Customer Orders',
        title: `${o.id} • ${o.buyer || 'Your Order'}`,
        subtitle: `Request for ${o.qty || 0} QTLs of ${o.product || 'Grain'} • Status: ${o.status || 'Pending'}`,
        path: role === 'merchant' ? '/my-orders' : '/dashboard',
        icon: FileText,
        metadata: { id: o.id, ...o }
      });
    });

    // Map Placed Orders / Contracts (Admin only)
    if (role === 'admin') {
      placedOrders.forEach(po => {
        const displayTotal = po.total || (po.netAmt ? `₹ ${formatINR(po.netAmt)}` : '');
        const locStr = (po.origin && po.destination) ? ` • ${po.origin} ➔ ${po.destination}` : '';
        list.push({
          id: `contract-${po.id}`,
          category: 'Placed Orders',
          title: `Contract ID: ${po.id}`,
          subtitle: `Grain: ${po.items || 'Rice Brand'} • Vol Total: ${displayTotal}${locStr} • ${po.status || 'Active'}`,
          path: po.id && !po.id.startsWith('TC-0') ? `/order/${po.id}` : '/placed-orders',
          icon: Package,
          metadata: { id: po.id, ...po }
        });
      });
    }

    // Map Catalog Products
    products.forEach(p => {
      list.push({
        id: `prd-${p.id}`,
        category: 'Products',
        title: `${p.name} (${p.id})`,
        subtitle: `Brand: ${p.brand || 'Unbranded'} • Base Price: ₹ ${formatINR(p.price || 0)}/QTL • Status: ${p.status || 'Active'}`,
        path: role === 'merchant' ? '/store' : '/inventory',
        icon: Archive,
        metadata: { id: p.id, ...p }
      });
    });

    // Map Live Ledger Arrivals (Staff and Admin only)
    if (role !== 'merchant') {
      arrivals.forEach((arr, idx) => {
        const desc = `${arr.qty ? arr.qty + ' QTLS' : ''} • Bill #${arr.billNo || 'N/A'} • Supplier: ${arr.millerName || 'Unassigned'}`;
        list.push({
          id: `arrival-row-${idx}`,
          category: 'Inventory Arrivals',
          title: `${arr.partyName || 'Unknown Buyer'} • Bill Ref: ${arr.billNo || '#' + idx}`,
          subtitle: desc + ` • Pending: ${arr.noOfDays ? arr.noOfDays + ' Days' : 'Not Settled'}`,
          path: '/arrival-entry',
          icon: FileSpreadsheet,
          metadata: { ...arr }
        });
      });
    }

    return list;
  }, [role, navigationShortcuts, products, procurementOrders, placedOrders, arrivals]);

  // Filter based on search input
  const filteredItems = useMemo(() => {
    if (!(search || '').trim()) return navigationShortcuts; // Show navigation routes when empty
    const q = (search || '').toLowerCase().trim();
    return indexedItems.filter(item => {
      const matchTitle = (item.title || '').toLowerCase().includes(q);
      const matchSubtitle = (item.subtitle || '').toLowerCase().includes(q);
      const matchCat = (item.category || '').toLowerCase().includes(q);
      const matchId = (item.id || '').toLowerCase().includes(q);
      return matchTitle || matchSubtitle || matchCat || matchId;
    });
  }, [search, indexedItems]);

  // Reset selected index when filtered list changes
  useEffect(() => {
    setSelectedIndex(0);
  }, [search]);

  // Handle clicking on an item
  const handleItemSelect = (item: CommandItem) => {
    setIsOpen(false);
    navigate(item.path);

    // If it's a specific order or catalog item, trigger a search filter or visual highlight on that page
    if (item.category === 'Products' && item.metadata?.name) {
      // Set localized query
      sessionStorage.setItem('goto_search_query', item.metadata.id);
      window.dispatchEvent(new Event('goto-search-event'));
    } else if (item.category === 'Customer Orders' && item.metadata?.id) {
      sessionStorage.setItem('goto_search_query', item.metadata.id);
      window.dispatchEvent(new Event('goto-search-event'));
    } else if (item.category === 'Inventory Arrivals' && item.metadata?.billNo) {
      sessionStorage.setItem('goto_arrival_bill', item.metadata.billNo);
      window.dispatchEvent(new Event('goto-arrival-event'));
    }
  };

  const groupedItems = useMemo(() => {
    const groups: Record<string, CommandItem[]> = {};
    filteredItems.forEach(item => (groups[item.category] ??= []).push(item));
    return groups;
  }, [filteredItems]);
  const orderedItems = useMemo(() => Object.values(groupedItems).flat(), [groupedItems]);
  const activeIndex = Math.min(selectedIndex, Math.max(0, orderedItems.length - 1));
  const activeOptionId = orderedItems.length ? 'workspace-search-option-' + activeIndex : undefined;

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (!orderedItems.length) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const direction = event.key === 'ArrowDown' ? 1 : -1;
      const next = (activeIndex + direction + orderedItems.length) % orderedItems.length;
      setSelectedIndex(next);
      document.getElementById('workspace-search-option-' + next)?.scrollIntoView({ block: 'nearest' });
    } else if (event.key === 'Enter') {
      event.preventDefault();
      handleItemSelect(orderedItems[activeIndex]);
    }
  };

  if (!isOpen) return null;
  return (
    <dialog
      ref={dialogRef}
      aria-label="Search workspace"
      className="fixed inset-0 m-0 h-full max-h-none w-full max-w-none items-start justify-center overflow-y-auto border-0 bg-transparent px-3 pt-8 backdrop:bg-neutral-950/70 backdrop:backdrop-blur-md open:flex sm:px-4 sm:pt-20"
      onCancel={event => {
        event.preventDefault();
        setIsOpen(false);
      }}
      onClick={event => {
        if (event.target === event.currentTarget) setIsOpen(false);
      }}
      onKeyDown={event => {
        if (event.key !== 'Tab') return;
        const first = inputRef.current;
        const last = closeRef.current;
        if (event.shiftKey ? document.activeElement === first : document.activeElement === last) {
          event.preventDefault();
          (event.shiftKey ? last : first)?.focus();
        }
      }}
    >
      <div className="flex max-h-[85dvh] w-full max-w-2xl flex-col overflow-hidden rounded-3xl border border-neutral-200 bg-white shadow-2xl dark:border-neutral-800 dark:bg-neutral-900">
        {/* Search Bar Input Header */}
        <div className="relative border-b border-neutral-100 dark:border-neutral-800 p-4 shrink-0 flex items-center justify-between">
          <div className="flex-1 flex items-center gap-3">
            <Search className="w-5 h-5 text-neutral-400 shrink-0" />
            <input
              ref={inputRef}
              type="text"
              role="combobox"
              aria-label="Search records and pages"
              aria-autocomplete="list"
              aria-controls={orderedItems.length ? "workspace-search-results" : undefined}
              aria-expanded={orderedItems.length > 0}
              aria-activedescendant={activeOptionId}
              onKeyDown={handleKeyDown}
              placeholder="Search records, grain brands, bill numbers or pages..."
              className="w-full rounded-md border-none bg-transparent py-2 text-base font-medium text-neutral-800 placeholder-neutral-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary dark:text-neutral-100 dark:placeholder-neutral-300"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <div className="flex items-center gap-2">
            <span className="text-[10px] bg-neutral-100 dark:bg-neutral-800 text-neutral-500 rounded-lg px-2 py-0.5 font-bold uppercase tracking-widest hidden sm:inline-block">
              ESC to close
            </span>
            <button
              ref={closeRef}
              type="button"
              aria-label="Close search"
              onClick={() => setIsOpen(false)}
              className="p-1 text-neutral-400 hover:text-neutral-600 dark:hover:text-neutral-200 rounded-full hover:bg-neutral-100 dark:hover:bg-neutral-800 transition-all"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Scrollable Results Area */}
        <div className="flex-1 max-h-[420px] overflow-y-auto p-2 scrollbar-thin">
          {isLoading && filteredItems.length === 0 ? (
            <div className="p-12 text-center text-sm text-neutral-400 flex flex-col items-center justify-center gap-3">
              <div className="w-6 h-6 rounded-full border-2 border-primary border-t-transparent animate-spin" />
              <span>Indexing logistics ledger...</span>
            </div>
          ) : filteredItems.length === 0 ? (
            <div className="p-12 text-center text-neutral-500 flex flex-col items-center justify-center gap-2">
              <BadgeAlert className="w-8 h-8 text-neutral-400 mb-1" />
              <p className="text-sm font-bold text-neutral-700 dark:text-neutral-300">No matches found for "{search}"</p>
              <p className="text-xs text-neutral-400 max-w-sm">No matched orders, items or ledger records. Try adjusting your query keywords.</p>
            </div>
          ) : (
            <div id="workspace-search-results" role="listbox" aria-label="Search results" className="space-y-4 py-2">
              {Object.keys(groupedItems).map((catName) => (
                <div key={catName} role="group" aria-label={catName} className="space-y-1">
                  {/* Section Category Title */}
                  <div className="flex items-center justify-between px-3 py-1.5">
                    <span className="text-[10px] font-black text-emerald-700 dark:text-emerald-400 pointer-events-none tracking-widest uppercase">
                      {catName}
                    </span>
                    <span className="text-[8px] text-neutral-400 dark:text-neutral-500 font-mono">
                      {groupedItems[catName].length} Result{groupedItems[catName].length > 1 ? 's' : ''}
                    </span>
                  </div>

                  {/* Section Items */}
                  <div className="space-y-0.5">
                    {groupedItems[catName].map((item) => {
                      // Find flat list active index for rendering backgrounds
                      const flatIndex = orderedItems.indexOf(item);
                      const isSelected = flatIndex === activeIndex;
                      const IconComponent = item.icon || FileText;

                      return (
                        <div
                          key={item.id}
                          id={'workspace-search-option-' + flatIndex}
                          role="option"
                          aria-selected={isSelected}
                          onClick={() => handleItemSelect(item)}
                          onMouseEnter={() => setSelectedIndex(flatIndex)}
                          className={cn(
                            "w-full flex items-center justify-between gap-4 px-3.5 py-2.5 rounded-xl transition-all cursor-pointer select-none text-left",
                            isSelected
                              ? "bg-primary text-white shadow-md shadow-primary/10 scale-[1.006]"
                              : "hover:bg-neutral-50 dark:hover:bg-neutral-800/60 text-neutral-800 dark:text-neutral-200"
                          )}
                        >
                          <div className="flex items-center gap-3.5 min-w-0">
                            <div className={cn(
                              "p-2 rounded-lg shrink-0 flex items-center justify-center transition-colors",
                              isSelected
                                ? "bg-white/20 text-white"
                                : "bg-neutral-100 dark:bg-neutral-800 text-neutral-500 dark:text-neutral-400"
                            )}>
                              <IconComponent className="w-4 h-4 shrink-0" />
                            </div>
                            <div className="min-w-0">
                              <h4 className="text-xs font-bold leading-normal truncate">
                                {item.title}
                              </h4>
                              {item.subtitle && (
                                <p className={cn(
                                  "text-[10px] leading-normal font-medium mt-0.5 truncate",
                                  isSelected ? "text-white/80" : "text-neutral-400 dark:text-neutral-500"
                                )}>
                                  {item.subtitle}
                                </p>
                              )}
                            </div>
                          </div>

                          <div className="shrink-0 flex items-center gap-1.5">
                            {isSelected ? (
                              <div className="flex items-center gap-1 text-[9px] font-black uppercase tracking-widest text-white animate-fade-in">
                                <span>Select</span>
                                <CornerDownLeft className="w-3 h-3" />
                              </div>
                            ) : (
                              <ArrowRight className="w-3.5 h-3.5 text-neutral-300 dark:text-neutral-700 transition-transform" />
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Custom Command Bar Footer Guide */}
        <div className="bg-neutral-50 dark:bg-neutral-900 border-t border-neutral-100 dark:border-neutral-800 p-3 shrink-0 flex items-center justify-between text-[10px] text-neutral-400 dark:text-neutral-500 select-none">
          <div className="hidden sm:flex items-center gap-4">
            <span className="flex items-center gap-1 font-medium select-none">
              <kbd className="bg-white dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 rounded px-1.5 py-0.5 font-mono shadow-xs">▲</kbd>
              <kbd className="bg-white dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 rounded px-1.5 py-0.5 font-mono shadow-xs">▼</kbd>
              Navigate
            </span>
            <span className="flex items-center gap-1 font-medium select-none">
              <kbd className="bg-white dark:bg-neutral-800 border border-neutral-200 dark:border-neutral-700 rounded px-1.5 py-0.5 font-mono shadow-xs">Enter</kbd>
              Open Page
            </span>
          </div>
          <div className="flex items-center gap-1">
            <Command className="w-3 h-3" />
            <span className="font-semibold tracking-wider uppercase">Procurement OS</span>
          </div>
        </div>
      </div>
    </dialog>
  );
}
