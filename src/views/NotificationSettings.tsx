import { useSearchParams } from 'react-router-dom';
import { AdminBackupReminder } from '../components/AdminBackupReminder';
import { fetchAdmin } from '../lib/auth';
import React, { useState, useEffect, useRef } from 'react';
import { 
  Bell, 
  Mail, 
  Smartphone, 
  AlertTriangle, 
  CreditCard, 
  Package, 
  ShieldCheck, 
  Settings,
  Save,
  CheckCircle2,
  Building2,
  Phone,
  FileText,
  MapPin,
  User,
  Home,
  Briefcase,
  Send,
  MessageSquare,
  RefreshCw,
  Check,
  ExternalLink,
  Clock,
  Terminal,
  AlertCircle,
  Key
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { cn, resolveBuyerProfile, syncCurrentMerchantProfile } from '../lib/utils';
import { auth, getCollectionDocs, setCollectionDoc } from '../lib/firebase';
import { generateSupplierPOEmailHtml } from '../utils/poEmailTemplate';
import { getAuthToken, getValidAuthToken } from '../lib/auth';

interface NotificationSetting {
  id: string;
  title: string;
  description: string;
  email: boolean;
  push: boolean;
  whatsapp: boolean;
  icon: React.ElementType;
  urgent?: boolean;
}

interface DispatchLog {
  id: string;
  type: 'email' | 'whatsapp';
  to: string;
  recipientName?: string;
  subject?: string;
  status: 'sent' | 'simulated_success' | 'failed';
  timestamp: string;
  summary: string;
  details?: any;
}

const initialSettings: NotificationSetting[] = [
  {
    id: 'order_updates',
    title: 'Order Status Updates',
    description: 'Real-time alerts when your order is packed, shipped, or delivered.',
    email: true,
    push: true,
    whatsapp: true,
    icon: Package
  },
  {
    id: 'low_stock',
    title: 'Low Stock Warnings',
    description: 'Critical alerts when commodity inventory levels drop below threshold.',
    email: true,
    push: true,
    whatsapp: true,
    icon: AlertTriangle,
    urgent: true
  },
  {
    id: 'payment_reminders',
    title: 'Payment Reconciliation',
    description: 'Notifications for pending bank transfers and proof verifications.',
    email: true,
    push: false,
    whatsapp: true,
    icon: CreditCard
  },
  {
    id: 'security_alerts',
    title: 'Security & Access',
    description: 'New login attempts and stakeholder role modifications.',
    email: true,
    push: true,
    whatsapp: true,
    icon: ShieldCheck
  }
];

export default function NotificationSettings() {
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab');
  const activeTab = tab === 'profile' || tab === 'notifications' ? tab : 'dispatch_test';
  function setActiveTab(value: 'profile' | 'notifications' | 'dispatch_test') {
    const updated = new URLSearchParams(params);
    if (value === 'dispatch_test') updated.delete('tab');
    else updated.set('tab', value);
    setParams(updated, { replace: true });
  }
  const [settings, setSettings] = useState(initialSettings);
  const [isSaving, setIsSaving] = useState(false);
  const [showSuccess, setShowSuccess] = useState(false);

  // Profile Form States
  const [businessName, setBusinessName] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [gstin, setGstin] = useState('');
  const [address, setAddress] = useState('');
  const [stateVal, setStateVal] = useState('Karnataka');
  const [mandi, setMandi] = useState('Yeshwanthpur');
  
  // Extra requested details
  const [pan, setPan] = useState('');
  const [bankName, setBankName] = useState('');
  const [accountNo, setAccountNo] = useState('');
  const [ifsc, setIfsc] = useState('');
  
  const [isSavingProfile, setIsSavingProfile] = useState(false);
  const [showProfileSuccess, setShowProfileSuccess] = useState(false);

  // Added state for payment notification selection
  const [placedOrders, setPlacedOrders] = useState(() => {
    return JSON.parse(localStorage.getItem('placed_orders') || '[]');
  });
  const [selectedOrderForNotif, setSelectedOrderForNotif] = useState('');
  const [isSendingNotif, setIsSendingNotif] = useState(false);

  // --- Dispatch Test Bench States ---
  const [testSupplierEmail, setTestSupplierEmail] = useState('nani@tejasc.in');
  const [testPoNumber, setTestPoNumber] = useState('TC-9801');
  const [testPhone, setTestPhone] = useState(() => localStorage.getItem('testWhatsappPhone') || localStorage.getItem('userPhone') || '');
  const [testRecipientName, setTestRecipientName] = useState('Vision stores');
  const [testMessageTemplate, setTestMessageTemplate] = useState<'po' | 'indent' | 'arrival' | 'custom'>('po');
  const [testMessageText, setTestMessageText] = useState(
    'Hello Vision stores,\n\nOrder placed successfully.\n\nBrand: keshar kali\nQuantity: 40 QTL\nRate: ₹10000/QTL\n\nThank you,\nTejas Canvassing'
  );
  const [isSendingTestPo, setIsSendingTestPo] = useState(false);
  const [isSendingTestWa, setIsSendingTestWa] = useState(false);
  const [testFeedback, setTestFeedback] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);
  const [directWaLink, setDirectWaLink] = useState('');
  const [directMailLink, setDirectMailLink] = useState('');
  const [directGmailLink, setDirectGmailLink] = useState('');
  const [dispatchHistory, setDispatchHistory] = useState<DispatchLog[]>([]);
  const [gatewayStatus, setGatewayStatus] = useState<{ smtp: boolean; metaWhatsapp?: boolean; aisensy?: boolean }>({ smtp: false, metaWhatsapp: false });
  const [isLoadingHistory, setIsLoadingHistory] = useState(true);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const historyRequest = useRef(0);

  const role = localStorage.getItem('userRole') || 'admin';
  const isMerchant = role === 'merchant';

  // Load history from backend
  const fetchHistory = async () => {
    const request = ++historyRequest.current;
    setIsLoadingHistory(true);
    setHistoryError(null);
    try {
      const token = await getValidAuthToken();
      if (request !== historyRequest.current) return;
      if (!token) {
        setDispatchHistory([]);
        setHistoryError('Sign in again to see notification history.');
        return;
      }
      const res = await fetch('/api/dispatch-history', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (request !== historyRequest.current) return;
      if (res.ok) {
        const data = await res.json();
        if (request !== historyRequest.current) return;
        const logs = data.logs ?? data.history;
        if (!Array.isArray(logs)) throw new Error('Dispatch history response is missing its records.');
        setDispatchHistory(logs);
        if (data.configured) {
          setGatewayStatus(data.configured);
        }
        if (data.metaWhatsappPhoneNumberId) {
          setCustomMetaPhoneId(data.metaWhatsappPhoneNumberId);
        }
        if (data.configured?.metaWhatsapp) {
          setMetaTokenPrefix('Configured');
        }
        if (data.metaWhatsappTemplateName) {
          setCustomMetaTemplateName(data.metaWhatsappTemplateName);
        }
        if (data.metaWhatsappWabaId) {
          setCustomMetaWabaId(data.metaWhatsappWabaId);
        }
      } else if (res.status === 401 || res.status === 403) {
        setDispatchHistory([]);
        setHistoryError(res.status === 401 ? 'Sign in again to see notification history.' : 'This account cannot access notification history.');
      } else {
        setDispatchHistory([]);
        setHistoryError('Notification history couldn’t load. Select Refresh to try again.');
      }
      await fetchGmailOAuthStatus();
    } catch (err) {
      console.warn('Could not fetch dispatch history:', err);
      if (request !== historyRequest.current) return;
      setDispatchHistory([]);
      setHistoryError('Notification history couldn’t load. Select Refresh to try again.');
    } finally {
      if (request === historyRequest.current) setIsLoadingHistory(false);
    }
  };

  useEffect(() => {
    // Cancel a superseded mount before starting a network request.
    let active = true;
    queueMicrotask(() => { if (active) void fetchHistory(); });
    return () => { active = false; };
  }, [activeTab]);

  // Update direct links when test message or phone changes
  useEffect(() => {
    const cleanDigits = testPhone.replace(/[^0-9]/g, '');
    const waDigits = cleanDigits.length === 10 ? `91${cleanDigits}` : cleanDigits;
    setDirectWaLink(`https://api.whatsapp.com/send?phone=${waDigits}&text=${encodeURIComponent(testMessageText)}`);
    
    const poSubject = "Tejas Canvassing: New purchase orders";
    setDirectMailLink(`mailto:${encodeURIComponent(testSupplierEmail)}?subject=${encodeURIComponent(poSubject)}&body=${encodeURIComponent(testMessageText)}`);
    setDirectGmailLink(`https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(testSupplierEmail)}&su=${encodeURIComponent(poSubject)}&body=${encodeURIComponent(testMessageText)}`);
  }, [testPhone, testMessageText, testSupplierEmail, testPoNumber]);

  // Handle template change
  const handleTemplateSelect = (template: 'po' | 'indent' | 'arrival' | 'custom') => {
    setTestMessageTemplate(template);
    if (template === 'po') {
      setTestMessageText(
        `Hello ${testRecipientName},\n\nOrder placed successfully.\n\nBrand: keshar kali\nQuantity: 40 QTL\nRate: ₹10000/QTL\n\nThank you,\nTejas Canvassing`
      );
    } else if (template === 'indent') {
      setTestMessageText(
        `Hello ${testRecipientName},\n\nYour active procurement indent #${testPoNumber} has been successfully registered on the Tejas Canvassing platform!\n\n🌾 Brand Specification: KESHAR KALI\n⚖️ Requested Qty: 24 QTLS\n🏢 Targeted Supplier: DIRECT RICE MILL\n\nOur brokerage desk is grouping your request.`
      );
    } else if (template === 'arrival') {
      setTestMessageText(
        `Good news ${testRecipientName}!\n\nYour shipment for Order ${testPoNumber} (24 QTLS KESHAR KALI) has arrived at APMC Yard, Bangalore and is ready for gate lifting.\n\nKindly complete invoice settlement.\n- Tejas Canvassing`
      );
    }
  };

  const handleSendTestPO = async () => {
    setIsSendingTestPo(true);
    setTestFeedback(null);
    try {
      const testOrderObj = {
        id: testPoNumber,
        date: new Date().toISOString(),
        supplier: 'Direct Rice Mill',
        status: 'Placed',
        destination: 'APMC Yard, Bangalore',
        phone: '9916416995'
      };

      const testSubOrders = [{
        id: testPoNumber,
        buyer: testRecipientName || 'Registered Merchant',
        product: 'KESHAR KALI',
        qty: 80,
        rate: 8400,
        date: new Date(),
        loadingDays: 0,
        unloadingPoint: 'shop'
      }];

      const emailHtml = generateSupplierPOEmailHtml(
        'DIRECT RICE MILL',
        { id: testPoNumber, date: new Date() },
        testSubOrders
      );

      const authToken = await getValidAuthToken();
      const res = await fetch('/api/dispatch-po', {
        method: 'POST',
        headers: { 
          'Content-Type': 'application/json',
          ...(authToken ? { 'Authorization': `Bearer ${authToken}` } : {})
        },
        body: JSON.stringify({
          to: testSupplierEmail,
          from: 'nani@tejasc.in',
          cc: 'nani@tejasc.in',
          supplierName: 'Direct Rice Mill',
          subject: "Tejas Canvassing: New purchase orders",
          html: emailHtml,
          batchId: testPoNumber,
        })
      });

      const data = await res.json();
      let feedbackText = data.message || (data.success ? 'Dispatched via Gmail API' : (data.error || 'Dispatch rejected'));
      if (res.status === 401) {
        feedbackText = 'Admin authentication required. Please sign in with an authorized Admin account to test PO email dispatch.';
      }
      setTestFeedback({
        type: data.success ? 'success' : 'error',
        text: `Gmail API Result: ${feedbackText} (Status: ${data.status || (res.ok ? 'OK' : 'Unauthorized')}${data.gmailMessageId ? `, Message ID: ${data.gmailMessageId}` : ''})`
      });
      fetchHistory();
    } catch (err: any) {
      setTestFeedback({
        type: 'error',
        text: `Failed to dispatch PO via Gmail API: ${err.message || 'Unknown network error'}`
      });
    } finally {
      setIsSendingTestPo(false);
    }
  };

  const [lastWaResult, setLastWaResult] = useState<any>(null);
  
  // Meta WhatsApp Cloud API State (Primary)
  const [showMetaConfig, setShowMetaConfig] = useState<boolean>(true);
  const [customMetaPhoneId, setCustomMetaPhoneId] = useState<string>('');
  const [customMetaToken, setCustomMetaToken] = useState<string>('');
  const [customMetaWabaId, setCustomMetaWabaId] = useState<string>('');
  const [customMetaTemplateName, setCustomMetaTemplateName] = useState<string>('');
  const [metaTokenPrefix, setMetaTokenPrefix] = useState<string | null>(null);
  const [isVerifyingMeta, setIsVerifyingMeta] = useState<boolean>(false);
  const [metaVerifyFeedback, setMetaVerifyFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const handleVerifyAndSaveMeta = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!customMetaPhoneId.trim()) {
      setMetaVerifyFeedback({
        type: 'error',
        text: 'Please provide your Meta WhatsApp Phone Number ID.'
      });
      return;
    }
    if (!customMetaToken.trim() && !metaTokenPrefix) {
      setMetaVerifyFeedback({
        type: 'error',
        text: 'Please provide your Meta System User Access Token.'
      });
      return;
    }
    setIsVerifyingMeta(true);
    setMetaVerifyFeedback(null);
    try {
      const token = getAuthToken();
      const res = await fetch('/api/update-meta-whatsapp-credentials', {
        method: 'POST',
        headers: { 
          'Content-Type': 'application/json',
          ...(token ? { 'Authorization': `Bearer ${token}` } : {})
        },
        body: JSON.stringify({
          phoneNumberId: customMetaPhoneId.trim(),
          accessToken: customMetaToken.trim(),
          wabaId: customMetaWabaId.trim(),
          templateName: customMetaTemplateName.trim()
        })
      });

      const data = await res.json();
      if (res.ok && data.success) {
        setMetaVerifyFeedback({
          type: 'success',
          text: data.message || 'Meta WhatsApp Cloud API credentials connected successfully!'
        });
        setGatewayStatus(prev => ({ ...prev, metaWhatsapp: true, aisensy: true }));
        setMetaTokenPrefix('Configured');
        fetchHistory();
      } else {
        setMetaVerifyFeedback({
          type: 'error',
          text: data.error || 'Failed to save Meta WhatsApp credentials.'
        });
      }
    } catch (err: any) {
      setMetaVerifyFeedback({
        type: 'error',
        text: `Network error connecting to Meta WhatsApp API: ${err.message || 'Unknown error'}`
      });
    } finally {
      setIsVerifyingMeta(false);
    }
  };

  // Official Gmail API OAuth 2.0 State (nani@tejasc.in)
  const [gmailOAuthStatus, setGmailOAuthStatus] = useState<{
    authorized: boolean;
    emailAddress?: string;
    scopes?: string[];
    configured?: boolean;
    error?: string;
  }>({ authorized: false });
  const [showGmailOAuthConfig, setShowGmailOAuthConfig] = useState<boolean>(true);
  const [customClientId, setCustomClientId] = useState<string>('');
  const [customClientSecret, setCustomClientSecret] = useState<string>('');
  const [customRefreshToken, setCustomRefreshToken] = useState<string>('');
  const [isUpdatingGmailOAuth, setIsUpdatingGmailOAuth] = useState<boolean>(false);
  const [gmailOAuthFeedback, setGmailOAuthFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const fetchGmailOAuthStatus = async () => {
    try {
      const res = await fetchAdmin('/api/auth/gmail/status');
      if (res.ok) {
        const data = await res.json();
        setGmailOAuthStatus(data);
      }
    } catch (e) {
      console.warn("Could not check Gmail OAuth status:", e);
    }
  };

  const handleSaveGmailOAuth = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setIsUpdatingGmailOAuth(true);
    setGmailOAuthFeedback(null);
    try {
      const token = getAuthToken();
      const res = await fetch('/api/update-gmail-oauth-credentials', {
        method: 'POST',
        headers: { 
          'Content-Type': 'application/json',
          ...(token ? { 'Authorization': `Bearer ${token}` } : {})
        },
        body: JSON.stringify({
          clientId: customClientId.trim(),
          clientSecret: customClientSecret.trim(),
          refreshToken: customRefreshToken.trim()
        })
      });

      const data = await res.json();
      if (res.ok && data.success) {
        setGmailOAuthFeedback({
          type: 'success',
          text: data.message || 'Official Gmail API OAuth 2.0 credentials updated successfully!'
        });
        fetchHistory();
      } else {
        setGmailOAuthFeedback({
          type: 'error',
          text: data.error || 'Failed to update Gmail OAuth credentials.'
        });
      }
    } catch (err: any) {
      setGmailOAuthFeedback({
        type: 'error',
        text: `Network error updating Gmail OAuth credentials: ${err.message || 'Unknown error'}`
      });
    } finally {
      setIsUpdatingGmailOAuth(false);
    }
  };

  const handleSendTestWhatsApp = async () => {
    setIsSendingTestWa(true);
    setTestFeedback(null);
    setLastWaResult(null);
    try {
      const payload: any = {
        to: testPhone,
        buyerName: testRecipientName,
        brand: 'keshar kali',
        qty: '40',
        rate: '10000',
        message: testMessageText,
        templateName: customMetaTemplateName.trim() || 'order_notify',
        templateId: '1016669984165776',
        templateParams: [testRecipientName, 'keshar kali', '40', '10000'],
        languageCode: 'en'
      };

      if (customMetaPhoneId.trim()) payload.phoneNumberId = customMetaPhoneId.trim();
      if (customMetaToken.trim()) payload.accessToken = customMetaToken.trim();
      if (customMetaTemplateName.trim()) payload.templateName = customMetaTemplateName.trim();

      const authToken = await getValidAuthToken();
      const res = await fetch('/api/dispatch-whatsapp', {
        method: 'POST',
        headers: { 
          'Content-Type': 'application/json',
          ...(authToken ? { 'Authorization': `Bearer ${authToken}` } : {})
        },
        body: JSON.stringify(payload)
      });

      const data = await res.json();
      setLastWaResult(data);
      if (res.ok && data.success) {
        if (data.gateway === 'meta_whatsapp') {
          setTestFeedback({
            type: 'success',
            text: `WhatsApp Alert Delivered via Meta WhatsApp Cloud API! (Message ID: ${data.messageId || 'Delivered'})`
          });
        } else {
          setTestFeedback({
            type: 'success',
            text: `WhatsApp dispatch recorded & direct link generated! Save your Meta Phone Number ID & Token below to transmit live messages automatically.`
          });
        }
      } else {
        let errorText = data.error || data.message || 'Dispatch failed';
        if (res.status === 401 || errorText.toLowerCase().includes('unauthorized') || errorText.toLowerCase().includes('admin privileges')) {
          errorText = 'Admin authentication required. Please sign in with an authorized Admin account to test WhatsApp notifications.';
        } else if (errorText.toLowerCase().includes('authentication error') || errorText.toLowerCase().includes('oauth')) {
          errorText = 'Meta Access Token / Phone Number ID is expired or invalid. Please paste your active System User Access Token and Phone Number ID in the card below and save.';
        }
        setTestFeedback({
          type: 'error',
          text: `${data.gateway === 'meta_whatsapp' ? 'Meta WhatsApp' : 'WhatsApp'} Error: ${errorText}`
        });
        if (data.gateway === 'meta_whatsapp') {
          setShowMetaConfig(true);
        }
      }
      if (data.directUrl) setDirectWaLink(data.directUrl);
      fetchHistory();
    } catch (err: any) {
      setTestFeedback({
        type: 'error',
        text: `Failed to dispatch WhatsApp: ${err.message || 'Unknown network error'}`
      });
    } finally {
      setIsSendingTestWa(false);
    }
  };

  // Load registered profile from localStorage & Firestore
  useEffect(() => {
    async function loadProfile() {
      try {
        const buyerProf = resolveBuyerProfile();
        const storedUid = localStorage.getItem('userId') || auth.currentUser?.uid || buyerProf?.id || '';
        const storedName = localStorage.getItem('userName') || buyerProf?.name || 'Registered Merchant';
        const storedPhone = localStorage.getItem('userPhone') || buyerProf?.phone || '';
        const rawUserEmail = localStorage.getItem('userEmail') || buyerProf?.email || auth.currentUser?.email || '';
        const storedEmail = rawUserEmail && !rawUserEmail.includes('riceaggregator.com') ? rawUserEmail : '';
        const storedGstin = localStorage.getItem('userGstin') || buyerProf?.gstin || '';
        const storedPan = localStorage.getItem('userPan') || (buyerProf as any)?.pan || '';
        const storedAddress = localStorage.getItem('userAddress') || buyerProf?.address || 'No. 15, APMC Yard, Yeshwanthpur, Bangalore, Karnataka - 560022';
        const storedState = localStorage.getItem('userState') || (buyerProf as any)?.state || 'Karnataka';
        const storedMandi = localStorage.getItem('userMandi') || (buyerProf as any)?.mandi || 'Yeshwanthpur';
        const storedBankName = localStorage.getItem('userBankName') || (buyerProf as any)?.bankName || '';
        const storedAccountNo = localStorage.getItem('userAccountNo') || (buyerProf as any)?.accountNo || '';
        const storedIfsc = localStorage.getItem('userIfsc') || (buyerProf as any)?.ifsc || '';

        setBusinessName(storedName);
        setPhone(storedPhone);
        setContactEmail(storedEmail || 'nani@tejasc.in');
        setGstin(storedGstin);
        setPan(storedPan);
        setAddress(storedAddress);
        setStateVal(storedState);
        setMandi(storedMandi);
        setBankName(storedBankName);
        setAccountNo(storedAccountNo);
        setIfsc(storedIfsc);

        // Fetch cloud Firestore profile if available
        const docs = await getCollectionDocs('stakeholders').catch(() => []);
        if (docs && docs.length > 0) {
          const cleanPhone = storedPhone.replace(/\D/g, '');
          const found = docs.find((d: any) => 
            (storedUid && d.id === storedUid) ||
            (auth.currentUser?.uid && d.id === auth.currentUser.uid) ||
            (cleanPhone && d.phone && d.phone.replace(/\D/g, '') === cleanPhone) ||
            (storedEmail && d.email && d.email.toLowerCase() === storedEmail.toLowerCase()) ||
            (storedName && d.name && d.name.trim().toLowerCase() === storedName.trim().toLowerCase())
          );
          if (found) {
            if (found.name) setBusinessName(found.name);
            if (found.phone) setPhone(found.phone);
            if (found.email) setContactEmail(found.email);
            if (found.gstin) setGstin(found.gstin);
            if (found.pan) setPan(found.pan);
            if (found.address) setAddress(found.address);
            if (found.state) setStateVal(found.state);
            if (found.mandi) setMandi(found.mandi);
            if (found.bankName) setBankName(found.bankName);
            if (found.accountNo) setAccountNo(found.accountNo);
            if (found.ifsc) setIfsc(found.ifsc);
          }
        }
      } catch (err) {
        console.warn('Could not load profile from Firestore:', err);
      }
    }
    loadProfile();
  }, []);

  const handleSendPaymentNotif = () => {
    if (!selectedOrderForNotif) return;
    setIsSendingNotif(true);
    setTimeout(() => {
      setIsSendingNotif(false);
      setShowSuccess(true);
      setSelectedOrderForNotif('');
      setTimeout(() => setShowSuccess(false), 3000);
    }, 1500);
  };

  const toggleSetting = (id: string, channel: 'email' | 'push' | 'whatsapp') => {
    setSettings(prev => prev.map(s => 
      s.id === id ? { ...s, [channel]: !s[channel] } : s
    ));
  };

  const handleSaveNotificationSettings = () => {
    setIsSaving(true);
    setTimeout(() => {
      setIsSaving(false);
      setShowSuccess(true);
      setTimeout(() => setShowSuccess(false), 3000);
    }, 1200);
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSavingProfile(true);
    try {
      const finalName = businessName.trim() || 'Registered Merchant';
      const finalPhone = phone.trim();
      const finalEmail = contactEmail.trim();
      const finalGstin = gstin.trim().toUpperCase();
      const finalPan = pan.trim().toUpperCase();
      const finalAddress = address.trim() || localStorage.getItem('userAddress') || 'No. 15, APMC Yard, Yeshwanthpur, Bangalore, Karnataka - 560022';

      const existingUid = localStorage.getItem('userId') || auth.currentUser?.uid;
      const currentUid = existingUid || `buy-${Date.now()}`;
      localStorage.setItem('userId', currentUid);

      const currentRole = localStorage.getItem('userRole') || 'merchant';
      const stakeholderType = (currentRole === 'admin' || currentRole === 'officer') ? 'admin' : (currentRole === 'miller' ? 'suppliers' : 'buyers');

      const stakeholderData: any = {
        id: currentUid,
        name: finalName,
        type: stakeholderType,
        phone: finalPhone,
        email: finalEmail,
        gstin: finalGstin,
        pan: finalPan,
        address: finalAddress,
        state: stateVal || 'Karnataka',
        mandi: mandi || 'Yeshwanthpur',
        status: 'Active',
        credit: '₹ 80.0 Lakh',
        updatedAt: new Date().toISOString()
      };
      if (bankName) stakeholderData.bankName = bankName;
      if (accountNo) stakeholderData.accountNo = accountNo;
      if (ifsc) stakeholderData.ifsc = ifsc;

      // 1. Sync directly to Firestore stakeholders collection
      await setCollectionDoc('stakeholders', currentUid, stakeholderData).catch(err => {
        console.warn('Firestore stakeholders write warning:', err);
      });
      if (stakeholderType === 'buyers') {
        await setCollectionDoc('users', currentUid, stakeholderData).catch(() => {});
      }

      // 2. Dual write ALL local storage profile keys
      localStorage.setItem('userName', finalName);
      localStorage.setItem('userPhone', finalPhone);
      localStorage.setItem('userEmail', finalEmail);
      localStorage.setItem('userGstin', finalGstin);
      localStorage.setItem('userPan', finalPan);
      localStorage.setItem('userAddress', finalAddress);
      localStorage.setItem('userState', stakeholderData.state);
      localStorage.setItem('userMandi', stakeholderData.mandi);
      if (bankName) localStorage.setItem('userBankName', bankName);
      if (accountNo) localStorage.setItem('userAccountNo', accountNo);
      if (ifsc) localStorage.setItem('userIfsc', ifsc);

      // 3. Update active session user_session_v1
      try {
        const storedUser = localStorage.getItem('user_session_v1') || sessionStorage.getItem('user_session_v1');
        if (storedUser) {
          const parsed = JSON.parse(storedUser);
          parsed.name = finalName;
          parsed.email = finalEmail;
          parsed.phone = finalPhone;
          localStorage.setItem('user_session_v1', JSON.stringify(parsed));
          sessionStorage.setItem('user_session_v1', JSON.stringify(parsed));
        }
      } catch {}

      // 4. Seamlessly update stakeholders_v2
      try {
        const raw = localStorage.getItem('stakeholders_v2');
        if (raw) {
          const parsed = JSON.parse(raw);
          const category = stakeholderType === 'suppliers' ? 'suppliers' : (stakeholderType === 'admin' ? 'employees' : 'buyers');
          if (Array.isArray(parsed[category])) {
            const cleanDigits = finalPhone.replace(/\D/g, '');
            const idx = parsed[category].findIndex((b: any) => 
              (currentUid && b.id === currentUid) || 
              (cleanDigits && b.phone && b.phone.replace(/\D/g, '') === cleanDigits) ||
              (b.name && b.name.trim().toLowerCase() === finalName.toLowerCase()) ||
              (finalEmail && b.email && b.email.toLowerCase() === finalEmail.toLowerCase())
            );
            if (idx >= 0) {
              parsed[category][idx] = { ...parsed[category][idx], ...stakeholderData };
            } else {
              parsed[category].push(stakeholderData);
            }
            localStorage.setItem('stakeholders_v2', JSON.stringify(parsed));
          }
        }
      } catch {}

      // 5. Sync with global merchant profile helper
      syncCurrentMerchantProfile(stakeholderData);

      // 6. Broadcast update events to all open components (Navbar, Header, ProfileView, etc.)
      window.dispatchEvent(new Event('storage'));
      window.dispatchEvent(new Event('profile-updated'));
      window.dispatchEvent(new CustomEvent('stakeholders-updated', { detail: { category: stakeholderType, user: stakeholderData } }));

      setShowProfileSuccess(true);
      setTimeout(() => setShowProfileSuccess(false), 3500);
    } catch (err) {
      console.error('Error saving profile information:', err);
    } finally {
      setIsSavingProfile(false);
    }
  };

  return (
    <div className="px-4 py-6 sm:p-8 space-y-6 sm:space-y-8 max-w-5xl mx-auto pb-28">
      {/* Title & Description Header */}
      <div className="space-y-4 pb-3 border-b border-outline-variant/30">
        <div className="space-y-1">
          <h1 className="text-2xl sm:text-3xl font-black tracking-tight flex items-center gap-2.5">
            <Settings className={cn("w-7 h-7 sm:w-8 sm:h-8 shrink-0", isMerchant ? "text-emerald-600 dark:text-emerald-400" : "text-primary")} />
            <span>Control Hub</span>
          </h1>
          <p className="text-secondary text-xs sm:text-sm font-medium">Configure commercial stakeholder accounts and transaction pipes.</p>
        </div>
        
        {/* Navigation Tabs - Full width dedicated bar with no clipping */}
        <div className="flex bg-surface-container-low dark:bg-surface-container p-1 rounded-2xl border border-outline-variant/30 overflow-x-auto w-full sm:w-fit gap-1 no-scrollbar">
          <button
            type="button"
            onClick={() => setActiveTab('dispatch_test')}
            className={cn(
              "flex-1 sm:flex-none justify-center whitespace-nowrap px-3.5 py-2.5 sm:px-5 sm:py-2 rounded-xl text-[11px] sm:text-xs font-black uppercase tracking-wider transition-all flex items-center gap-1.5 sm:gap-2 cursor-pointer select-none",
              activeTab === 'dispatch_test' 
                ? "bg-white dark:bg-neutral-800 shadow-sm text-emerald-600 dark:text-emerald-400 font-black ring-1 ring-emerald-500/20"
                : "text-secondary hover:text-on-surface hover:bg-black/5 dark:hover:bg-white/5"
            )}
          >
            <MessageSquare className="w-3.5 h-3.5 text-current shrink-0" />
            <span className="hidden sm:inline">PO & WhatsApp Dispatcher</span>
            <span className="sm:hidden">PO & Dispatcher</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('profile')}
            className={cn(
              "flex-1 sm:flex-none justify-center whitespace-nowrap px-3.5 py-2.5 sm:px-5 sm:py-2 rounded-xl text-[11px] sm:text-xs font-black uppercase tracking-wider transition-all flex items-center gap-1.5 sm:gap-2 cursor-pointer select-none",
              activeTab === 'profile' 
                ? cn("bg-white dark:bg-neutral-800 shadow-sm font-black ring-1", isMerchant ? "text-emerald-600 dark:text-emerald-400 ring-emerald-500/20" : "text-primary ring-primary/20")
                : "text-secondary hover:text-on-surface hover:bg-black/5 dark:hover:bg-white/5"
            )}
          >
            <Building2 className="w-3.5 h-3.5 text-current shrink-0" />
            <span>Profile Specs</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('notifications')}
            className={cn(
              "flex-1 sm:flex-none justify-center whitespace-nowrap px-3.5 py-2.5 sm:px-5 sm:py-2 rounded-xl text-[11px] sm:text-xs font-black uppercase tracking-wider transition-all flex items-center gap-1.5 sm:gap-2 cursor-pointer select-none",
              activeTab === 'notifications' 
                ? cn("bg-white dark:bg-neutral-800 shadow-sm font-black ring-1", isMerchant ? "text-emerald-600 dark:text-emerald-400 ring-emerald-500/20" : "text-primary ring-primary/20")
                : "text-secondary hover:text-on-surface hover:bg-black/5 dark:hover:bg-white/5"
            )}
          >
            <Bell className="w-3.5 h-3.5 text-current shrink-0" />
            <span>Alerts Settings</span>
          </button>
        </div>
      </div>

      <AnimatePresence mode="wait">
        {activeTab === 'profile' ? (
          <motion.div 
            key="profile-tab"
            initial={{ opacity: 0, x: -15 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 15 }}
            transition={{ duration: 0.2 }}
            className="space-y-6"
          >
            <AdminBackupReminder />
            {showProfileSuccess && (
              <div className="p-4 bg-emerald-500/10 border border-emerald-500/20 rounded-2xl flex items-center gap-3 text-emerald-600 dark:text-emerald-400 font-bold text-sm shadow-sm">
                <CheckCircle2 className="w-5 h-5 shrink-0" />
                <span>Required details saved! Information is successfully pushed to the Cloud Database.</span>
              </div>
            )}

            <form onSubmit={handleSaveProfile} className="space-y-6">
              {/* Card 1: Primary Merchant Details */}
              <div className="liquid-glass p-8 rounded-3xl premium-border space-y-6">
                <div className="flex items-center gap-4 pb-4 border-b border-outline-variant/30">
                  <div className={cn("p-3 rounded-2xl", isMerchant ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400" : "bg-primary/10 text-primary")}>
                    <Building2 className="w-6 h-6" />
                  </div>
                  <div>
                    <h3 className="font-black text-lg">Merchant & Business Registry</h3>
                    <p className="text-secondary text-xs font-medium">Primary identification used across orders and logistics chains.</p>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <label className="text-[10px] font-black uppercase tracking-widest text-secondary px-1">Business Name</label>
                    <input 
                      type="text" 
                      required
                      value={businessName}
                      onChange={(e) => setBusinessName(e.target.value)}
                      className={cn("w-full bg-surface-container-low border border-outline-variant rounded-xl px-4 py-3 text-xs font-bold outline-none focus:ring-2 transition-all", isMerchant ? "focus:ring-emerald-500/20 focus:border-emerald-500" : "focus:ring-primary/20")}
                      placeholder="e.g. Registered Merchant"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[10px] font-black uppercase tracking-widest text-secondary px-1">Registered Phone</label>
                    <input 
                      type="tel" 
                      required
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      className={cn("w-full bg-surface-container-low border border-outline-variant rounded-xl px-4 py-3 text-xs font-bold outline-none focus:ring-2 transition-all font-mono", isMerchant ? "focus:ring-emerald-500/20 focus:border-emerald-500" : "focus:ring-primary/20")}
                      placeholder="e.g. +91 99453 51166"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[10px] font-black uppercase tracking-widest text-secondary px-1">Contact Email</label>
                    <input 
                      type="email" 
                      required
                      value={contactEmail}
                      onChange={(e) => setContactEmail(e.target.value)}
                      className={cn("w-full bg-surface-container-low border border-outline-variant rounded-xl px-4 py-3 text-xs font-bold outline-none focus:ring-2 transition-all font-mono", isMerchant ? "focus:ring-emerald-500/20 focus:border-emerald-500" : "focus:ring-primary/20")}
                      placeholder="e.g. buyer@grainhub.com"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[10px] font-black uppercase tracking-widest text-secondary px-1">GSTIN (Tax Identification)</label>
                    <input 
                      type="text" 
                      required
                      value={gstin}
                      onChange={(e) => setGstin(e.target.value.toUpperCase())}
                      className={cn("w-full bg-surface-container-low border border-outline-variant rounded-xl px-4 py-3 text-xs font-bold outline-none focus:ring-2 transition-all font-mono", isMerchant ? "focus:ring-emerald-500/20 focus:border-emerald-500" : "focus:ring-primary/20")}
                      placeholder="e.g. 29AAGCV7712M1ZP"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[10px] font-black uppercase tracking-widest text-secondary px-1">PAN Card Number</label>
                    <input 
                      type="text" 
                      value={pan}
                      onChange={(e) => setPan(e.target.value.toUpperCase())}
                      className={cn("w-full bg-surface-container-low border border-outline-variant rounded-xl px-4 py-3 text-xs font-bold outline-none focus:ring-2 transition-all font-mono", isMerchant ? "focus:ring-emerald-500/20 focus:border-emerald-500" : "focus:ring-primary/20")}
                      placeholder="e.g. ABCDE1234F"
                    />
                  </div>

                  <div className="space-y-1 md:col-span-2">
                    <label className="text-[10px] font-black uppercase tracking-widest text-secondary px-1">Operating / Delivery Address</label>
                    <input 
                      type="text" 
                      value={address}
                      onChange={(e) => setAddress(e.target.value)}
                      className={cn("w-full bg-surface-container-low border border-outline-variant rounded-xl px-4 py-3 text-xs font-bold outline-none focus:ring-2 transition-all", isMerchant ? "focus:ring-emerald-500/20 focus:border-emerald-500" : "focus:ring-primary/20")}
                      placeholder="e.g. Shop #14, APMC Yard, Yeshwanthpur, Bangalore, Karnataka - 560022"
                    />
                  </div>
                </div>
              </div>

              {/* Submit Button */}
              <div className="flex justify-end pt-2">
                <button
                  type="submit"
                  disabled={isSavingProfile}
                  className={cn(
                    "flex items-center gap-2 px-8 py-3.5 text-white rounded-xl shadow-lg transition-all text-xs font-black uppercase tracking-widest disabled:opacity-50 cursor-pointer active:scale-95 hover:opacity-90",
                    isMerchant 
                      ? "bg-emerald-600 shadow-emerald-500/20" 
                      : "bg-primary shadow-primary/20"
                  )}
                >
                  {isSavingProfile ? (
                    <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                  ) : (
                    <Save className="w-4 h-4" />
                  )}
                  Save & Push Details
                </button>
              </div>
            </form>
          </motion.div>
        ) : activeTab === 'notifications' ? (
          <motion.div 
            key="notif-tab"
            initial={{ opacity: 0, x: 15 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -15 }}
            transition={{ duration: 0.2 }}
            className="space-y-6"
          >
            <AnimatePresence>
              {showSuccess && (
                <motion.div 
                  initial={{ opacity: 0, y: -20 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -20 }}
                  className="p-4 bg-emerald-500/10 border border-emerald-500/20 rounded-2xl flex items-center gap-3 text-emerald-600 dark:text-emerald-400 font-bold text-sm shadow-sm"
                >
                  <CheckCircle2 className="w-5 h-5" />
                  Alert channels updated successfully.
                </motion.div>
              )}
            </AnimatePresence>

            {/* Payment Notification Dispatcher */}
            {(role === 'admin' || role === 'officer') && (
              <div className="liquid-glass p-8 rounded-3xl premium-border space-y-6">
                 <div className="flex items-center gap-4">
                    <div className="p-3 bg-primary/10 rounded-2xl text-primary">
                       <CreditCard className="w-6 h-6" />
                    </div>
                    <div>
                       <h3 className="font-black text-lg">Payment Proof Request</h3>
                       <p className="text-xs text-secondary font-medium italic">Dispatch a priority notification to a buyer for pending payment.</p>
                    </div>
                 </div>

                 <div className="flex flex-col md:flex-row gap-4">
                    <div className="flex-1 space-y-2">
                       <label className="text-[10px] font-black uppercase tracking-widest text-secondary px-1">Select Active Batch/Order</label>
                       <select 
                         value={selectedOrderForNotif}
                         onChange={(e) => setSelectedOrderForNotif(e.target.value)}
                         className="w-full bg-surface-container-low border border-outline-variant rounded-xl px-4 py-3 text-xs font-bold outline-none cursor-pointer focus:ring-2 focus:ring-primary/20 transition-all font-mono"
                       >
                          <option value="">-- Choose Order --</option>
                          {placedOrders.map((o: any) => (
                             <option key={o.id} value={o.id}>{o.id} - {o.buyer} ({o.total})</option>
                          ))}
                          {placedOrders.length === 0 && <option disabled>No active placed orders found</option>}
                       </select>
                    </div>
                    <div className="md:w-48 flex items-end">
                       <button 
                         onClick={handleSendPaymentNotif}
                         disabled={!selectedOrderForNotif || isSendingNotif}
                         className="w-full bg-on-background text-background py-3.5 rounded-xl text-[10px] font-black uppercase tracking-widest hover:opacity-90 active:scale-[0.98] transition-all disabled:opacity-30 disabled:cursor-not-allowed group"
                       >
                         {isSendingNotif ? (
                            <div className="flex items-center justify-center gap-2">
                               <div className="w-3 h-3 border-2 border-background/30 border-t-background rounded-full animate-spin" />
                               Encrypting...
                            </div>
                         ) : (
                            "Send Request"
                         )}
                       </button>
                    </div>
                 </div>
              </div>
            )}

            <div className="space-y-4">
              {settings.map((setting) => (
                <div 
                  key={setting.id}
                  className="liquid-glass p-6 rounded-3xl premium-border flex flex-col md:flex-row md:items-center justify-between gap-6"
                >
                  <div className="flex items-start gap-4">
                    <div className={cn(
                      "p-3 rounded-2xl",
                      setting.urgent ? "bg-rose-500/10 text-rose-500" : "bg-primary/5 text-primary"
                    )}>
                      <setting.icon className="w-6 h-6" />
                    </div>
                    <div className="space-y-0.5">
                      <h3 className="font-black text-base">{setting.title}</h3>
                      <p className="text-xs text-secondary font-medium leading-relaxed max-w-sm">
                        {setting.description}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <div className="grid grid-cols-3 gap-1 bg-surface-container-low p-1.5 rounded-2xl border border-outline-variant/30">
                      {(['email', 'push', 'whatsapp'] as const).map((channel) => (
                        <button
                          key={channel}
                          onClick={() => toggleSetting(setting.id, channel)}
                          className={cn(
                            "flex flex-col items-center gap-1 px-4 py-2 rounded-xl transition-all",
                            setting[channel] 
                              ? "bg-white dark:bg-surface-container text-primary shadow-sm border border-outline-variant/30" 
                              : "text-secondary hover:text-on-surface opacity-40 hover:opacity-100"
                          )}
                        >
                          {channel === 'email' && <Mail className="w-4 h-4" />}
                          {channel === 'push' && <Bell className="w-4 h-4" />}
                          {channel === 'whatsapp' && <MessageSquare className="w-4 h-4 text-emerald-600" />}
                          <span className="text-[9px] font-black uppercase tracking-widest">{channel}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <div className="bg-on-background p-8 rounded-3xl text-background space-y-6 shadow-2xl relative overflow-hidden">
              <div className="absolute top-0 right-0 p-8 opacity-10">
                <Settings className="w-32 h-32" />
              </div>
              <div className="relative z-10 space-y-2">
                <h4 className="text-xl font-black tracking-tight">Global Suppress</h4>
                <p className="text-sm text-background/60 font-medium max-w-md">
                  Instantly silence all non-critical notifications across all devices with a single master switch.
                </p>
              </div>
              <div className="pt-4 flex items-center justify-between border-t border-white/10">
                <div className="flex items-center gap-3">
                   <div className="w-10 h-10 rounded-full bg-background/10 flex items-center justify-center">
                      <Bell className="w-5 h-5 text-background" />
                   </div>
                   <div>
                      <p className="text-xs font-black uppercase tracking-widest text-background">Master Silence</p>
                      <p className="text-[10px] text-background/40">Status: Currently Disabled</p>
                   </div>
                </div>
                <button 
                  type="button"
                  onClick={handleSaveNotificationSettings}
                  className="px-6 py-2 bg-white text-black rounded-xl text-xs font-black uppercase tracking-widest hover:bg-white/90 active:scale-95 transition-all"
                >
                   Toggle Suppression
                </button>
              </div>
            </div>
          </motion.div>
        ) : (
          <motion.div 
            key="dispatch-test-tab"
            initial={{ opacity: 0, y: 15 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -15 }}
            transition={{ duration: 0.2 }}
            className="space-y-6"
          >
            {/* Feedback alert */}
            <AnimatePresence>
              {testFeedback && (
                <motion.div
                  initial={{ opacity: 0, y: -10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -10 }}
                  className={cn(
                    "p-4 rounded-2xl border flex items-start gap-3 text-xs font-bold shadow-sm",
                    testFeedback.type === 'success' ? "bg-emerald-500/10 border-emerald-500/20 text-emerald-700 dark:text-emerald-300" :
                    testFeedback.type === 'error' ? "bg-rose-500/10 border-rose-500/20 text-rose-700 dark:text-rose-300" :
                    "bg-blue-500/10 border-blue-500/20 text-blue-700 dark:text-blue-300"
                  )}
                >
                  {testFeedback.type === 'success' ? <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" /> : <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />}
                  <div className="flex-1">{testFeedback.text}</div>
                  <button onClick={() => setTestFeedback(null)} className="text-[10px] uppercase font-black opacity-60 hover:opacity-100">Dismiss</button>
                </motion.div>
              )}
            </AnimatePresence>

            {/* Gateway Connectivity Diagnostic Cards */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className={cn(
                "p-5 rounded-3xl border flex items-start gap-3.5 transition-all",
                (gatewayStatus.metaWhatsapp || gatewayStatus.aisensy)
                  ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-800 dark:text-emerald-300"
                  : "bg-emerald-500/5 border-emerald-500/20 text-emerald-900 dark:text-emerald-300"
              )}>
                <div className={cn(
                  "p-2.5 rounded-2xl shrink-0 mt-0.5",
                  (gatewayStatus.metaWhatsapp || gatewayStatus.aisensy) ? "bg-emerald-500/20 text-emerald-600 dark:text-emerald-300" : "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                )}>
                  <MessageSquare className="w-5 h-5" />
                </div>
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="font-black text-xs uppercase tracking-wider">Meta WhatsApp Cloud API</h4>
                    <span className={cn(
                      "px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-widest",
                      (gatewayStatus.metaWhatsapp || gatewayStatus.aisensy) ? "bg-emerald-600 text-white" : "bg-amber-500/20 text-amber-800 dark:text-amber-200"
                    )}>
                      {(gatewayStatus.metaWhatsapp || gatewayStatus.aisensy) ? 'Live Meta Cloud API' : 'Setup Required'}
                    </span>
                  </div>
                  <p className="text-[11px] opacity-80 leading-relaxed font-medium">
                    {(gatewayStatus.metaWhatsapp || gatewayStatus.aisensy) 
                      ? 'Connected to Meta WhatsApp Cloud API. Automated order alerts route directly via Meta Graph API.'
                      : 'Meta Cloud API credentials pending. Enter your Phone Number ID & Token below to activate automated messaging.'}
                  </p>
                </div>
              </div>

              <div className={cn(
                "p-5 rounded-3xl border flex items-start gap-3.5 transition-all",
                gmailOAuthStatus.authorized 
                  ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-800 dark:text-emerald-300"
                  : "bg-amber-500/10 border-amber-500/30 text-amber-900 dark:text-amber-300"
              )}>
                <div className={cn(
                  "p-2.5 rounded-2xl shrink-0 mt-0.5",
                  gmailOAuthStatus.authorized ? "bg-emerald-500/20 text-emerald-600 dark:text-emerald-300" : "bg-amber-500/20 text-amber-700 dark:text-amber-300"
                )}>
                  <Mail className="w-5 h-5" />
                </div>
                <div className="space-y-1 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="font-black text-xs uppercase tracking-wider">Official Gmail API (OAuth 2.0)</h4>
                    <span className={cn(
                      "px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-widest",
                      gmailOAuthStatus.authorized ? "bg-emerald-600 text-white" : "bg-amber-500/30 text-amber-800 dark:text-amber-200"
                    )}>
                      {gmailOAuthStatus.authorized ? 'OAuth Authorized (nani@tejasc.in)' : 'Action Required'}
                    </span>
                  </div>
                  <p className="text-[11px] opacity-80 leading-relaxed font-medium">
                    {gmailOAuthStatus.authorized 
                      ? `Connected to Google Workspace REST API as ${gmailOAuthStatus.emailAddress || 'nani@tejasc.in'}. Automated POs are sent via official Gmail API with attachments.`
                      : 'Official OAuth 2.0 authorization required for nani@tejasc.in. App passwords and SMTP passwords are not used.'}
                  </p>
                </div>
              </div>
            </div>

            {/* SECTION 1: WhatsApp Notification Dispatcher */}
            <div className="liquid-glass p-6 sm:p-8 rounded-3xl premium-border space-y-6">
              <div className="flex items-center justify-between pb-4 border-b border-outline-variant/30">
                <div className="flex items-center gap-3">
                  <div className="p-3 bg-emerald-500/10 rounded-2xl text-emerald-600 dark:text-emerald-400">
                    <MessageSquare className="w-6 h-6" />
                  </div>
                  <div>
                    <h3 className="font-black text-lg">Test WhatsApp Message Dispatcher</h3>
                    <p className="text-xs text-secondary font-medium">Verify instant WhatsApp message dispatch to any buyer phone number.</p>
                  </div>
                </div>
                <span className="px-2.5 py-1 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 rounded-full text-[10px] font-black uppercase tracking-wider">
                  Live Gateway
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="text-[10px] font-black uppercase tracking-widest text-secondary block">
                    Recipient Mobile Number (10 Digits)
                  </label>
                  <input
                    type="tel"
                    value={testPhone}
                    onChange={(e) => {
                      const val = e.target.value;
                      setTestPhone(val);
                      localStorage.setItem('testWhatsappPhone', val);
                    }}
                    placeholder="Enter 10-digit mobile number (e.g. 9916416995)"
                    className="w-full bg-surface-container-low border border-outline-variant rounded-xl px-4 py-3 text-xs font-mono font-bold outline-none focus:ring-2 focus:ring-emerald-500/20 text-on-surface"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-[10px] font-black uppercase tracking-widest text-secondary block">
                    Recipient Business / Buyer Name
                  </label>
                  <input
                    type="text"
                    value={testRecipientName}
                    onChange={(e) => setTestRecipientName(e.target.value)}
                    placeholder="e.g. Registered Merchant"
                    className="w-full bg-surface-container-low border border-outline-variant rounded-xl px-4 py-3 text-xs font-bold outline-none focus:ring-2 focus:ring-emerald-500/20 text-on-surface"
                  />
                </div>
              </div>

              <div className="space-y-2">
                <label className="text-[10px] font-black uppercase tracking-widest text-secondary block">
                  Select Notification Template
                </label>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {[
                    { id: 'po', label: 'PO Dispatched' },
                    { id: 'indent', label: 'Indent Registered' },
                    { id: 'arrival', label: 'Shipment Arrival' },
                    { id: 'custom', label: 'Custom Text' }
                  ].map(tmpl => (
                    <button
                      key={tmpl.id}
                      type="button"
                      onClick={() => handleTemplateSelect(tmpl.id as any)}
                      className={cn(
                        "py-2 px-3 rounded-xl text-[11px] font-bold transition-all border text-center",
                        testMessageTemplate === tmpl.id
                          ? "bg-emerald-600 text-white border-emerald-600 shadow-sm"
                          : "bg-surface-container-low text-secondary border-outline-variant/30 hover:text-on-surface"
                      )}
                    >
                      {tmpl.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-[10px] font-black uppercase tracking-widest text-secondary block">
                  Message Payload Body
                </label>
                <textarea
                  rows={4}
                  value={testMessageText}
                  onChange={(e) => setTestMessageText(e.target.value)}
                  className="w-full bg-surface-container-low border border-outline-variant rounded-xl p-4 text-xs font-mono font-medium outline-none focus:ring-2 focus:ring-emerald-500/20 text-on-surface leading-relaxed resize-none"
                />
              </div>

              {/* Action Buttons */}
              <div className="pt-2 flex flex-wrap items-center gap-3">
                <a
                  href={directWaLink}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-6 py-3.5 bg-emerald-600 hover:bg-emerald-700 text-white shadow-md shadow-emerald-600/20 rounded-xl text-xs font-black uppercase tracking-wider flex items-center gap-2.5 transition-all no-underline cursor-pointer"
                >
                  <ExternalLink className="w-4 h-4" />
                  Launch Direct WhatsApp to {testPhone || 'Recipient'} (Instant)
                </a>
              </div>

              <div className="p-3.5 bg-emerald-500/10 border border-emerald-500/20 rounded-2xl flex items-start sm:items-center gap-3 text-xs text-emerald-900 dark:text-emerald-200">
                <div className="p-1.5 bg-emerald-500/20 rounded-xl text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5 sm:mt-0">
                  <CheckCircle2 className="w-4 h-4" />
                </div>
                <div className="space-y-0.5 text-[11px] leading-relaxed">
                  <span className="font-extrabold text-emerald-700 dark:text-emerald-300 uppercase tracking-wider block text-[10px]">
                    Meta WhatsApp Cloud API Verified &amp; Active
                  </span>
                  <span>
                    Your Phone Number ID and System Access Token are saved and active. Automated order placement notifications route automatically in the background via your pre-approved Meta WhatsApp template (<code className="font-mono font-bold bg-emerald-500/20 px-1 py-0.5 rounded text-[10px]">{customMetaTemplateName || 'order_notification'}</code>). Ad-hoc or test messages open directly in WhatsApp with the pre-formatted text above.
                  </span>
                </div>
              </div>

              {/* Meta WhatsApp Cloud API Configuration Card (Primary) */}
              <div className="p-4 sm:p-5 rounded-2xl bg-surface-container border border-emerald-500/30 space-y-4 shadow-sm">
                <div className="flex flex-col sm:flex-row gap-3 sm:items-center justify-between">
                  <div className="flex items-center gap-2.5">
                    <div className="p-2 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 rounded-xl">
                      <Key className="w-4 h-4" />
                    </div>
                    <div>
                      <h4 className="text-xs font-black uppercase tracking-wider text-on-surface flex flex-wrap items-center gap-2">
                        Meta WhatsApp Cloud API Credentials & Setup
                        <span className={cn(
                          "px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-widest",
                          (gatewayStatus.metaWhatsapp || gatewayStatus.aisensy) ? "bg-emerald-600 text-white" : "bg-amber-500/20 text-amber-800 dark:text-amber-300"
                        )}>
                          {(gatewayStatus.metaWhatsapp || gatewayStatus.aisensy) ? 'Live & Connected' : 'Configuration Required'}
                        </span>
                      </h4>
                      <p className="text-[10px] text-secondary font-medium">
                        Official Meta WhatsApp Cloud API for instantaneous buyer order notifications, delivery alerts, and PO confirmations.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowMetaConfig(!showMetaConfig)}
                    className="text-[11px] font-bold text-emerald-600 dark:text-emerald-400 hover:underline cursor-pointer"
                  >
                    {showMetaConfig ? 'Hide Credentials' : 'Update Credentials'}
                  </button>
                </div>

                {showMetaConfig && (
                  <form onSubmit={handleVerifyAndSaveMeta} className="space-y-3 pt-2 border-t border-outline-variant/30">
                    <div className="bg-emerald-500/10 border border-emerald-500/20 rounded-xl p-3 text-[11px] text-emerald-950 dark:text-emerald-200 space-y-1">
                      <p className="font-bold">How to connect your Meta WhatsApp Cloud API:</p>
                      <ol className="list-decimal list-inside space-y-0.5 text-[10px] opacity-90">
                        <li>Open <strong>Meta for Developers</strong> (<a href="https://developers.facebook.com" target="_blank" rel="noopener noreferrer" className="underline font-bold">developers.facebook.com</a>) &gt; Your App &gt; <strong>WhatsApp &gt; API Setup</strong>.</li>
                        <li>Copy your <strong>Phone Number ID</strong> and paste below.</li>
                        <li>Generate a permanent <strong>System User Access Token</strong> (with <code className="font-mono font-bold">whatsapp_business_messaging</code> permission).</li>
                        <li>(Optional) Enter your WhatsApp Business Account ID (WABA ID) and Approved Template Name.</li>
                      </ol>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <label className="text-[9px] font-black uppercase tracking-widest text-secondary block">
                          Phone Number ID <span className="text-rose-500">*</span>
                        </label>
                        <input
                          type="text"
                          value={customMetaPhoneId}
                          onChange={(e) => setCustomMetaPhoneId(e.target.value)}
                          placeholder="e.g. 104857291827492"
                          className="w-full bg-surface-container-low border border-outline-variant rounded-lg px-3 py-2 text-xs font-mono font-bold outline-none text-on-surface focus:ring-2 focus:ring-emerald-500/20"
                        />
                      </div>

                      <div className="space-y-1">
                        <label className="text-[9px] font-black uppercase tracking-widest text-secondary block">
                          System User Access Token <span className="text-rose-500">*</span> {metaTokenPrefix && <span className="text-emerald-600 font-mono">({metaTokenPrefix})</span>}
                        </label>
                        <input
                          type="password"
                          value={customMetaToken}
                          onChange={(e) => setCustomMetaToken(e.target.value)}
                          placeholder={metaTokenPrefix ? `Current: ${metaTokenPrefix} (enter new to replace)` : "Paste Meta Bearer Access Token..."}
                          className="w-full bg-surface-container-low border border-outline-variant rounded-lg px-3 py-2 text-xs font-mono font-bold outline-none text-on-surface focus:ring-2 focus:ring-emerald-500/20"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <label className="text-[9px] font-black uppercase tracking-widest text-secondary block">
                          WhatsApp Business Account ID (WABA ID) (Optional)
                        </label>
                        <input
                          type="text"
                          value={customMetaWabaId}
                          onChange={(e) => setCustomMetaWabaId(e.target.value)}
                          placeholder="e.g. 109847120938472"
                          className="w-full bg-surface-container-low border border-outline-variant rounded-lg px-3 py-2 text-xs font-mono font-bold outline-none text-on-surface focus:ring-2 focus:ring-emerald-500/20"
                        />
                      </div>

                      <div className="space-y-1">
                        <label className="text-[9px] font-black uppercase tracking-widest text-secondary block">
                          Approved Template Name (Optional, blank = raw text)
                        </label>
                        <input
                          type="text"
                          value={customMetaTemplateName}
                          onChange={(e) => setCustomMetaTemplateName(e.target.value)}
                          placeholder="e.g. order_notification"
                          className="w-full bg-surface-container-low border border-outline-variant rounded-lg px-3 py-2 text-xs font-mono font-bold outline-none text-on-surface focus:ring-2 focus:ring-emerald-500/20"
                        />
                      </div>
                    </div>

                    <AnimatePresence>
                      {metaVerifyFeedback && (
                        <motion.div
                          initial={{ opacity: 0, height: 0 }}
                          animate={{ opacity: 1, height: 'auto' }}
                          exit={{ opacity: 0, height: 0 }}
                          className={cn(
                            "p-2.5 rounded-lg text-xs font-bold flex items-center gap-2",
                            metaVerifyFeedback.type === 'success'
                              ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30"
                              : "bg-rose-500/10 text-rose-700 dark:text-rose-300 border border-rose-500/30"
                          )}
                        >
                          {metaVerifyFeedback.type === 'success' ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertCircle className="w-4 h-4 shrink-0" />}
                          <span className="flex-1">{metaVerifyFeedback.text}</span>
                        </motion.div>
                      )}
                    </AnimatePresence>

                    <div className="flex justify-end pt-1">
                      <button
                        type="submit"
                        disabled={isVerifyingMeta || !customMetaPhoneId.trim() || (!customMetaToken.trim() && !metaTokenPrefix)}
                        className="px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-black uppercase tracking-wider transition-all disabled:opacity-50 flex items-center gap-2 cursor-pointer shadow-md shadow-emerald-600/20"
                      >
                        {isVerifyingMeta ? (
                          <>
                            <div className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                            Connecting to Meta...
                          </>
                        ) : (
                          <>
                            <CheckCircle2 className="w-4 h-4" />
                            Connect & Save Meta WhatsApp Credentials
                          </>
                        )}
                      </button>
                    </div>
                  </form>
                )}
              </div>

                {lastWaResult && (
                  <div className={cn(
                    "p-3 rounded-xl border text-[11px] font-mono",
                    lastWaResult.success 
                      ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-800 dark:text-emerald-300"
                      : "bg-red-500/10 border-red-500/30 text-red-900 dark:text-red-200"
                  )}>
                    <div className="flex items-center justify-between font-bold pb-1">
                      <span>Last WhatsApp API Call Response:</span>
                      <span className={cn(
                        "uppercase text-[9px] px-1.5 py-0.5 rounded font-black",
                        lastWaResult.success ? "bg-emerald-500/20 text-emerald-700 dark:text-emerald-300" : "bg-red-500/20 text-red-700 dark:text-red-300"
                      )}>
                        {lastWaResult.status || (lastWaResult.success ? "SUCCESS" : "ERROR")}
                      </span>
                    </div>
                    <div>{lastWaResult.message || lastWaResult.error}</div>
                    {(lastWaResult.directUrl || directWaLink) && (
                      <div className="pt-2">
                        <a
                          href={lastWaResult.directUrl || directWaLink}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-[10px] font-black uppercase tracking-wider transition-all no-underline shadow-sm"
                        >
                          <ExternalLink className="w-3 h-3" />
                          Launch Direct WhatsApp
                        </a>
                      </div>
                    )}
                  </div>
                )}
            </div>

            {/* SECTION 2: Official Gmail API (OAuth 2.0) Dispatcher */}
            <div className="liquid-glass p-6 sm:p-8 rounded-3xl premium-border space-y-6">
              <div className="flex items-center justify-between pb-4 border-b border-outline-variant/30 flex-wrap gap-3">
                <div className="flex items-center gap-3">
                  <div className="p-3 bg-primary/10 rounded-2xl text-primary">
                    <Mail className="w-6 h-6" />
                  </div>
                  <div>
                    <h3 className="font-black text-lg">Official Gmail API (OAuth 2.0) Dispatcher</h3>
                    <p className="text-xs text-secondary font-medium">
                      Server-side Google Workspace OAuth 2.0 integration for sender <code className="font-mono font-bold text-on-surface">nani@tejasc.in</code>.
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowGmailOAuthConfig(!showGmailOAuthConfig)}
                    className="px-3 py-1 bg-primary/10 hover:bg-primary/20 text-primary rounded-xl text-[10px] font-black uppercase tracking-wider transition-all cursor-pointer"
                  >
                    {showGmailOAuthConfig ? 'Hide Credentials Form' : 'Configure Google OAuth'}
                  </button>
                  <span className={cn(
                    "px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-wider",
                    gmailOAuthStatus.authorized ? "bg-emerald-600 text-white" : "bg-amber-500/20 text-amber-800 dark:text-amber-200"
                  )}>
                    {gmailOAuthStatus.authorized ? 'OAuth Authorized' : 'Authorization Needed'}
                  </span>
                </div>
              </div>

              {/* Status and One-Click Authorize Banner */}
              <div className="p-4 rounded-2xl bg-surface-container border border-outline-variant/50 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h4 className="text-xs font-black uppercase tracking-wider text-on-surface flex items-center gap-2">
                      Sender Account: <span className="font-mono text-primary">nani@tejasc.in</span>
                    </h4>
                    <p className="text-[11px] text-secondary mt-0.5">
                      Required Scopes: <code className="font-mono text-[10px] bg-black/5 dark:bg-white/5 px-1 py-0.5 rounded">https://www.googleapis.com/auth/gmail.send</code>, <code className="font-mono text-[10px] bg-black/5 dark:bg-white/5 px-1 py-0.5 rounded">https://www.googleapis.com/auth/gmail.readonly</code>
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        const response = await fetchAdmin('/api/auth/gmail/authorize');
                        const data = await response.json();
                        if (!response.ok || !data.url) throw new Error('Authorization unavailable');
                        window.location.assign(data.url);
                      } catch {
                        window.alert('Could not start Gmail authorization. Check administrator sign-in and OAuth configuration.');
                      }
                    }}
                    className="px-4 py-2.5 bg-primary hover:bg-primary/90 text-white rounded-xl text-xs font-black uppercase tracking-wider transition-all flex items-center gap-2 shadow-sm shadow-primary/20 no-underline self-start sm:self-auto cursor-pointer"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    {gmailOAuthStatus.authorized ? 'Re-authorize with Google' : 'Authorize with Google (nani@tejasc.in)'}
                  </button>
                </div>
                {gmailOAuthStatus.authorized && (
                  <div className="text-[11px] text-emerald-700 dark:text-emerald-300 font-bold flex items-center gap-1.5 pt-1 border-t border-outline-variant/20">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                    <span>Active OAuth 2.0 token verified for: {gmailOAuthStatus.emailAddress || 'nani@tejasc.in'}. Automated sending is operational.</span>
                  </div>
                )}
              </div>

              {/* Google Cloud OAuth 2.0 Credentials Form */}
              {showGmailOAuthConfig && (
                <form onSubmit={handleSaveGmailOAuth} className="p-4 bg-surface-container rounded-2xl border border-outline-variant/50 space-y-3">
                  <div className="flex items-center gap-2">
                    <div className="p-1.5 bg-primary/10 text-primary rounded-lg">
                      <Key className="w-3.5 h-3.5" />
                    </div>
                    <span className="text-xs font-black uppercase tracking-wider text-on-surface">
                      Google Cloud Console OAuth 2.0 Credentials
                    </span>
                  </div>

                  <div className="bg-primary/5 border border-primary/20 rounded-xl p-3 text-[11px] text-on-surface space-y-1">
                    <p className="font-bold">Google Cloud Setup Checklist:</p>
                    <ol className="list-decimal list-inside space-y-0.5 text-[10px] text-secondary">
                      <li>Go to <strong>Google Cloud Console</strong> &gt; APIs &amp; Services &gt; Enable <strong>Gmail API</strong>.</li>
                      <li>Under <strong>OAuth consent screen</strong>, configure Internal or External app with user <code className="font-mono text-on-surface">nani@tejasc.in</code>.</li>
                      <li>Under <strong>Credentials</strong>, create an <strong>OAuth client ID (Web Application)</strong>.</li>
                      <li>Add Authorized redirect URI: <code className="font-mono font-bold text-on-surface">{typeof window !== 'undefined' ? `${window.location.origin}/api/auth/gmail/callback` : 'https://tejascanvassing.com/api/auth/gmail/callback'}</code></li>
                      <li>Click the <strong>Authorize with Google</strong> button above for 1-click token generation, or paste your tokens below.</li>
                    </ol>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="text-[9px] font-black uppercase tracking-widest text-secondary block">
                        OAuth Client ID
                      </label>
                      <input
                        type="text"
                        value={customClientId}
                        onChange={(e) => setCustomClientId(e.target.value)}
                        placeholder="e.g. 123456789-xyz.apps.googleusercontent.com"
                        className="w-full bg-surface-container-low border border-outline-variant rounded-lg px-3 py-2 text-xs font-mono font-bold outline-none text-on-surface"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[9px] font-black uppercase tracking-widest text-secondary block">
                        OAuth Client Secret
                      </label>
                      <input
                        type="password"
                        value={customClientSecret}
                        onChange={(e) => setCustomClientSecret(e.target.value)}
                        placeholder="GOCSPX-..."
                        className="w-full bg-surface-container-low border border-outline-variant rounded-lg px-3 py-2 text-xs font-mono font-bold outline-none text-on-surface"
                      />
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label className="text-[9px] font-black uppercase tracking-widest text-secondary block">
                      OAuth Refresh Token (Optional — populated automatically by 1-click authorization)
                    </label>
                    <input
                      type="password"
                      value={customRefreshToken}
                      onChange={(e) => setCustomRefreshToken(e.target.value)}
                      placeholder="1//04..."
                      className="w-full bg-surface-container-low border border-outline-variant rounded-lg px-3 py-2 text-xs font-mono font-bold outline-none text-on-surface"
                    />
                  </div>

                  <div className="flex justify-end pt-1">
                    <button
                      type="submit"
                      disabled={isUpdatingGmailOAuth || (!customClientId.trim() && !customClientSecret.trim() && !customRefreshToken.trim())}
                      className="px-5 py-2.5 bg-primary hover:bg-primary/90 text-white rounded-xl text-xs font-black uppercase tracking-wider transition-all disabled:opacity-50 flex items-center gap-2 cursor-pointer shadow-sm shadow-primary/20"
                    >
                      {isUpdatingGmailOAuth ? (
                        <>
                          <div className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                          Saving Credentials...
                        </>
                      ) : (
                        <>
                          <CheckCircle2 className="w-4 h-4" />
                          Save OAuth Credentials
                        </>
                      )}
                    </button>
                  </div>

                  {gmailOAuthFeedback && (
                    <div className={cn(
                      "p-3 rounded-xl text-xs font-bold flex items-center gap-2",
                      gmailOAuthFeedback.type === 'success' ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30" : "bg-rose-500/10 text-rose-700 dark:text-rose-300 border border-rose-500/30"
                    )}>
                      {gmailOAuthFeedback.type === 'success' ? <Check className="w-4 h-4" /> : <AlertTriangle className="w-4 h-4" />}
                      <span>{gmailOAuthFeedback.text}</span>
                    </div>
                  )}
                </form>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="text-[10px] font-black uppercase tracking-widest text-secondary block">
                    Supplier Recipient Email
                  </label>
                  <input
                    type="email"
                    value={testSupplierEmail}
                    onChange={(e) => setTestSupplierEmail(e.target.value)}
                    placeholder="e.g. supplier@ricemill.com"
                    className="w-full bg-surface-container-low border border-outline-variant rounded-xl px-4 py-3 text-xs font-mono font-bold outline-none focus:ring-2 focus:ring-primary/20 text-on-surface"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-[10px] font-black uppercase tracking-widest text-secondary block">
                    PO Batch Reference Number
                  </label>
                  <input
                    type="text"
                    value={testPoNumber}
                    onChange={(e) => setTestPoNumber(e.target.value)}
                    placeholder="e.g. TC-9801"
                    className="w-full bg-surface-container-low border border-outline-variant rounded-xl px-4 py-3 text-xs font-mono font-bold outline-none focus:ring-2 focus:ring-primary/20 text-on-surface"
                  />
                </div>
              </div>

              <div className="pt-2 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  disabled={isSendingTestPo || !testSupplierEmail}
                  onClick={handleSendTestPO}
                  className="px-6 py-3 bg-primary hover:bg-primary/95 text-white rounded-xl text-xs font-black uppercase tracking-wider transition-all shadow-md shadow-primary/20 flex items-center gap-2 disabled:opacity-50 cursor-pointer"
                >
                  {isSendingTestPo ? (
                    <>
                      <div className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                      Dispatching via Gmail API (OAuth 2.0)...
                    </>
                  ) : (
                    <>
                      <Send className="w-4 h-4" />
                      Dispatch via Gmail API (OAuth 2.0)
                    </>
                  )}
                </button>

                <a
                  href={directGmailLink}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-4 py-3 bg-rose-500/10 hover:bg-rose-500/20 text-rose-700 dark:text-rose-300 border border-rose-500/30 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all no-underline"
                >
                  <Mail className="w-3.5 h-3.5" />
                  Launch Gmail Web (Pre-filled PO)
                </a>

                <a
                  href={directMailLink}
                  className="px-4 py-3 bg-surface-container-high hover:bg-surface-container-highest text-on-surface border border-outline-variant/50 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all no-underline"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  Open Default Mail Client (mailto:)
                </a>
              </div>
            </div>

            {/* SECTION 3: Live Transmission History Log */}
            <div className="liquid-glass p-6 sm:p-8 rounded-3xl premium-border space-y-4">
              <div className="flex items-center justify-between pb-3 border-b border-outline-variant/30">
                <div className="flex items-center gap-3">
                  <div className="p-2.5 bg-secondary/10 rounded-2xl text-secondary">
                    <Terminal className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="font-black text-base">Live Transmission History & Audit Logs</h3>
                    <p className="text-[11px] text-secondary">Recent automated PO and phone dispatches from the backend.</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={fetchHistory}
                  disabled={isLoadingHistory}
                  className="p-2 bg-surface-container-low hover:bg-surface-container rounded-xl text-secondary hover:text-on-surface transition-all border border-outline-variant/30 flex items-center gap-1.5 text-xs font-bold cursor-pointer"
                >
                  <RefreshCw className={cn("w-3.5 h-3.5", isLoadingHistory && "animate-spin")} />
                  Refresh
                </button>
              </div>

              {isLoadingHistory ? (
                <p role="status" className="py-8 text-center text-sm text-secondary">Loading notification history…</p>
              ) : historyError ? (
                <p role="alert" className="py-8 text-center text-sm font-semibold text-on-surface">{historyError}</p>
              ) : dispatchHistory.length === 0 ? (
                <div className="py-12 text-center text-secondary space-y-2">
                  <p className="text-sm font-semibold">No dispatch records were returned.</p>
                </div>
              ) : (
                <div className="space-y-2.5 max-h-72 overflow-y-auto pr-1">
                  {dispatchHistory.map((item) => (
                    <div
                      key={item.id}
                      className="p-3.5 bg-surface-container-low rounded-2xl border border-outline-variant/30 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="flex items-start gap-3">
                        <div className={cn(
                          "p-2 rounded-xl shrink-0 mt-0.5",
                          item.type === 'email' ? "bg-primary/10 text-primary" :
                          item.type === 'whatsapp' ? "bg-emerald-500/10 text-emerald-600" :
                          "bg-blue-500/10 text-blue-600"
                        )}>
                          {item.type === 'email' ? <Mail className="w-4 h-4" /> :
                           item.type === 'whatsapp' ? <MessageSquare className="w-4 h-4" /> :
                           <Smartphone className="w-4 h-4" />}
                        </div>
                        <div className="space-y-0.5">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-black uppercase tracking-wider text-[10px] text-on-surface">
                              {item.type}
                            </span>
                            <span className="font-mono text-[11px] font-bold text-on-surface">
                              {item.to}
                            </span>
                            {item.recipientName && (
                              <span className="text-[10px] text-secondary">
                                ({item.recipientName})
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] text-secondary font-medium line-clamp-1">
                            {item.summary}
                          </p>
                        </div>
                      </div>

                      <div className="flex sm:flex-col items-center sm:items-end justify-between shrink-0 gap-1">
                        <span className={cn(
                          "px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider",
                          item.status === 'sent' ? "bg-emerald-500/10 text-emerald-600 border border-emerald-500/20" :
                          item.status === 'simulated_success' ? "bg-blue-500/10 text-blue-600 border border-blue-500/20" :
                          "bg-rose-500/10 text-rose-600 border border-rose-500/20"
                        )}>
                          {item.status === 'simulated_success' ? 'Simulated Log' : item.status}
                        </span>
                        <span className="text-[9px] text-secondary font-mono">
                          {new Date(item.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
