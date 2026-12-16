/**
 * Pure domain logic for auditing and planning historical Buyer ownership backfills
 * on `placed_orders` and `procurement_requests`.
 *
 * Security guarantees:
 * - Never infers account ownership using buyer name alone, phone similarity, or unverified email.
 * - Preserves existing verified immutable identifiers, financial totals, quantities, rates, suppliers,
 *   Ledger records, payment/arrival statuses, and TC-9643.
 * - Handles multi-buyer grouped POs by tracking sub-order `buyerId` independently and deriving
 *   parent `buyerIds[]` without accidentally marking multi-buyer POs with a single `buyerId`.
 */

export type OwnershipVerificationSource =
  | "EXISTING_SUBORDER_BUYER_ID"
  | "EXISTING_LEDGER_BUYER_ID"
  | "VERIFIED_AUTH_UID_OR_EMAIL"
  | "ADMIN_CONFIRMED_MAPPING"
  | "EXISTING_PARENT_BUYER_ID"
  | "NONE";

export type ManualReviewReasonCode =
  | "PROTECTED_ORDER"
  | "NAME_ONLY_UNVERIFIED"
  | "PHONE_SIMILARITY_ONLY_OR_DUPLICATE"
  | "UNVERIFIED_EMAIL_ONLY"
  | "NAME_PHONE_CONFLICT"
  | "NO_STAKEHOLDER_MATCH"
  | "NO_IMMUTABLE_AUTH_ACCOUNT"
  | "EXISTING_BUYER_ID_CONFLICT"
  | "CANDIDATE_DUAL_NAME_UNIQUE_PHONE_REQUIRES_CONFIRMATION";

export interface BuyerStakeholderRecord {
  id: string;
  name: string;
  phone?: string;
  email?: string;
  username?: string;
  password?: string;
  assignedPassword?: string;
  status?: string;
  disabled?: boolean;
  type?: string;
  authProvider?: string;
  firebaseUid?: string;
}

export interface FirebaseAuthBuyerIdentity {
  uid: string;
  email?: string;
  emailVerified: boolean;
  disabled?: boolean;
}

export interface BuyerLedgerLinkRecord {
  id: string;
  purchaseOrderNo?: string;
  subOrderId?: string;
  partyType?: string;
  partyName?: string;
  buyerId?: string;
}

export interface AdminConfirmedOwnershipMapping {
  targetType: "sub_order" | "procurement_request";
  orderId: string;
  subOrderId?: string;
  buyerId: string;
  confirmedBy?: string;
  note?: string;
}

export interface SubOrderOwnershipDecision {
  orderId: string;
  poNumber: string;
  subOrderId: string;
  subOrderIndex: number;
  buyerName: string;
  status: "ALREADY_VERIFIED" | "READY_TO_LINK" | "MANUAL_REVIEW_REQUIRED";
  verifiedBuyerId?: string;
  verificationSource: OwnershipVerificationSource;
  candidateBuyerId?: string;
  candidateBuyerName?: string;
  reasonCodes: ManualReviewReasonCode[];
}

export interface PlacedOrderOwnershipPlan {
  orderId: string;
  poNumber: string;
  isGroupedPo: boolean;
  protectedOrder: boolean;
  action: "NO_OP_PROTECTED" | "NO_OP_ALREADY_VERIFIED" | "UPDATE_OWNERSHIP" | "MANUAL_REVIEW_ONLY";
  existingRootBuyerIds: string[];
  existingRootBuyerId?: string;
  targetRootBuyerIds: string[];
  targetRootBuyerId?: string;
  targetRootUserId?: string;
  subOrderDecisions: SubOrderOwnershipDecision[];
  targetSubOrderUpdates: Array<{
    subOrderIndex: number;
    subOrderId: string;
    buyerId: string;
    verificationSource: OwnershipVerificationSource;
  }>;
  manualReviewCount: number;
  verifiedCount: number;
  previousSnapshot: {
    buyerId: string | null;
    userId: string | null;
    buyerIds: string[] | null;
    subOrderBuyerIds: Record<string, string | null>;
    ownershipMigrationVersion: number;
  };
}

export interface ProcurementOwnershipPlan {
  procurementId: string;
  buyerName: string;
  action: "NO_OP_ALREADY_VERIFIED" | "UPDATE_OWNERSHIP" | "MANUAL_REVIEW_ONLY";
  existingBuyerId?: string;
  targetBuyerId?: string;
  verificationSource: OwnershipVerificationSource;
  candidateBuyerId?: string;
  candidateBuyerName?: string;
  reasonCodes: ManualReviewReasonCode[];
  previousSnapshot: {
    buyerId: string | null;
    userId: string | null;
    ownershipMigrationVersion: number;
  };
}

export interface HistoricalOwnershipAuditReport {
  summary: {
    placedOrdersTotal: number;
    singleBuyerPos: number;
    groupedPos: number;
    protectedPosSkipped: number;
    placedOrdersReadyToUpdate: number;
    placedOrdersAlreadyComplete: number;
    placedOrdersRequiringReview: number;
    subOrdersTotal: number;
    subOrdersAlreadyVerifiedImmutable: number;
    subOrdersReadyToLink: number;
    subOrdersRequiringManualReview: number;
    subOrdersHighConfidenceDualCandidate: number;
    procurementTotal: number;
    procurementAlreadyVerified: number;
    procurementReadyToLink: number;
    procurementRequiringManualReview: number;
    procurementHighConfidenceDualCandidate: number;
  };
  placedOrderPlans: PlacedOrderOwnershipPlan[];
  procurementPlans: ProcurementOwnershipPlan[];
  manualReviewQueue: Array<{
    collection: "placed_orders" | "procurement_requests";
    documentId: string;
    poNumber?: string;
    subOrderId?: string;
    buyerName: string;
    candidateBuyerId?: string;
    candidateBuyerName?: string;
    reasonCodes: ManualReviewReasonCode[];
  }>;
}

export const DEFAULT_PROTECTED_PO_IDS = new Set<string>(["TC-9643"]);

export function normStrictName(value: unknown): string {
  return String(value || "")
    .trim()
    .replace(/\s+/g, " ")
    .toUpperCase();
}

export function normTenDigitPhone(value: unknown): string {
  const digits = String(value || "").replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : "";
}

export function normExternalEmail(value: unknown): string {
  const raw = String(value || "").trim().toLowerCase();
  if (
    !raw ||
    raw.endsWith("@tejasc.in") ||
    raw.endsWith("@example.com") ||
    raw.includes("placeholder") ||
    raw === "n/a"
  ) {
    return "";
  }
  return raw;
}

export function isPositionalSubOrderId(subId: string): boolean {
  return /^sub-\d+$/i.test(subId.trim());
}

export function isStakeholderAccountDisabled(buyer?: BuyerStakeholderRecord | null): boolean {
  if (!buyer) return true;
  if (buyer.disabled === true) return true;
  const st = String(buyer.status || "").trim().toLowerCase();
  return ["disabled", "suspended", "revoked", "inactive", "rejected", "blocked"].includes(st);
}

function getEffectiveSubOrderId(sub: any, index: number): string {
  return String(sub?.subOrderId || sub?.id || `sub-${index}`).trim();
}

function sameStringArray(a: string[] | null | undefined, b: string[] | null | undefined): boolean {
  const normA = Array.from(new Set((a || []).map((x) => String(x).trim()).filter(Boolean))).sort();
  const normB = Array.from(new Set((b || []).map((x) => String(x).trim()).filter(Boolean))).sort();
  if (normA.length !== normB.length) return false;
  return normA.every((v, i) => v === normB[i]);
}

/**
 * Classifies and plans safe buyer ownership updates for historical orders without inferring
 * ownership from buyer names alone, phone similarity, or unverified emails.
 */
export function buildHistoricalBuyerOwnershipPlan(params: {
  placedOrders: any[];
  procurementRequests: any[];
  stakeholders: BuyerStakeholderRecord[];
  authUsers?: FirebaseAuthBuyerIdentity[];
  ledgers?: BuyerLedgerLinkRecord[];
  confirmedMappings?: AdminConfirmedOwnershipMapping[];
  protectedPoIds?: Iterable<string>;
}): HistoricalOwnershipAuditReport {
  const protectedSet = new Set<string>(
    Array.from(params.protectedPoIds || DEFAULT_PROTECTED_PO_IDS).map((s) =>
      String(s).trim().replace(/^#/, "").toUpperCase()
    )
  );

  const buyers = (params.stakeholders || []).filter(
    (s) => s && (!s.type || String(s.type).toLowerCase() === "buyers")
  );
  const buyerById = new Map<string, BuyerStakeholderRecord>();
  const buyersByName = new Map<string, BuyerStakeholderRecord[]>();
  const buyersByPhone = new Map<string, BuyerStakeholderRecord[]>();
  const buyersByExternalEmail = new Map<string, BuyerStakeholderRecord[]>();

  for (const b of buyers) {
    const id = String(b.id || "").trim();
    if (!id) continue;
    buyerById.set(id, b);

    const n = normStrictName(b.name);
    if (n) {
      const list = buyersByName.get(n) || [];
      list.push(b);
      buyersByName.set(n, list);
    }

    const ph = normTenDigitPhone(b.phone);
    if (ph) {
      const list = buyersByPhone.get(ph) || [];
      list.push(b);
      buyersByPhone.set(ph, list);
    }

    const em = normExternalEmail(b.email);
    if (em) {
      const list = buyersByExternalEmail.get(em) || [];
      list.push(b);
      buyersByExternalEmail.set(em, list);
    }
  }

  // Verified Firebase Auth identities indexed by UID and verified external email
  const authByUid = new Map<string, FirebaseAuthBuyerIdentity>();
  const authByVerifiedEmail = new Map<string, FirebaseAuthBuyerIdentity[]>();
  for (const u of params.authUsers || []) {
    if (!u || !u.uid || u.disabled) continue;
    authByUid.set(String(u.uid).trim(), u);
    const em = normExternalEmail(u.email);
    if (u.emailVerified === true && em) {
      const list = authByVerifiedEmail.get(em) || [];
      list.push(u);
      authByVerifiedEmail.set(em, list);
    }
  }

  // Non-positional Buyer Ledger records carrying explicit immutable buyerId
  const ledgerBuyerIdBySubId = new Map<string, { buyerId: string; conflict: boolean }>();
  for (const l of params.ledgers || []) {
    if (!l || l.partyType !== "Buyer") continue;
    const sid = String(l.subOrderId || "").trim();
    const bid = String(l.buyerId || "").trim();
    if (!sid || !bid || isPositionalSubOrderId(sid)) continue;
    const prev = ledgerBuyerIdBySubId.get(sid);
    if (prev && prev.buyerId !== bid) {
      ledgerBuyerIdBySubId.set(sid, { buyerId: "", conflict: true });
    } else if (!prev) {
      ledgerBuyerIdBySubId.set(sid, { buyerId: bid, conflict: false });
    }
  }

  // Explicit Admin confirmation tables (strictly keyed by unique subOrderId or procurementId)
  const confirmedSubMap = new Map<string, string>();
  const confirmedProcMap = new Map<string, string>();
  for (const m of params.confirmedMappings || []) {
    if (!m || !m.buyerId) continue;
    const targetBuyer = buyerById.get(String(m.buyerId).trim());
    if (!targetBuyer || isStakeholderAccountDisabled(targetBuyer)) continue;
    if (m.targetType === "sub_order" && m.subOrderId) {
      confirmedSubMap.set(`${String(m.orderId).trim()}::${String(m.subOrderId).trim()}`, targetBuyer.id);
    } else if (m.targetType === "procurement_request" && m.orderId) {
      confirmedProcMap.set(String(m.orderId).trim(), targetBuyer.id);
    }
  }

  // Also track procurement_requests indexed by ID so a verified procurement ID links 1-to-1 to its sub-order
  const procById = new Map<string, any>();
  for (const p of params.procurementRequests || []) {
    if (p && p.id) procById.set(String(p.id).trim(), p);
  }

  const manualReviewQueue: HistoricalOwnershipAuditReport["manualReviewQueue"] = [];
  const placedOrderPlans: PlacedOrderOwnershipPlan[] = [];
  const procurementPlans: ProcurementOwnershipPlan[] = [];

  let singleBuyerPos = 0;
  let groupedPos = 0;
  let protectedPosSkipped = 0;
  let placedOrdersReadyToUpdate = 0;
  let placedOrdersAlreadyComplete = 0;
  let placedOrdersRequiringReview = 0;
  let subOrdersTotal = 0;
  let subOrdersAlreadyVerifiedImmutable = 0;
  let subOrdersReadyToLink = 0;
  let subOrdersRequiringManualReview = 0;
  let subOrdersHighConfidenceDualCandidate = 0;

  let procurementAlreadyVerified = 0;
  let procurementReadyToLink = 0;
  let procurementRequiringManualReview = 0;
  let procurementHighConfidenceDualCandidate = 0;

  function resolveCandidateTriage(
    buyerName: string,
    phoneVal: unknown,
    emailVal: unknown
  ): {
    candidateBuyer?: BuyerStakeholderRecord;
    reasonCodes: ManualReviewReasonCode[];
    isHighConfidenceDual: boolean;
  } {
    const reasons: ManualReviewReasonCode[] = [];
    const nameList = buyersByName.get(normStrictName(buyerName)) || [];
    const phone = normTenDigitPhone(phoneVal);
    const phoneList = phone ? buyersByPhone.get(phone) || [] : [];
    const extEmail = normExternalEmail(emailVal);
    const rawEmail = String(emailVal || "").trim().toLowerCase();

    if (rawEmail && !extEmail) {
      reasons.push("UNVERIFIED_EMAIL_ONLY");
    } else if (extEmail) {
      reasons.push("UNVERIFIED_EMAIL_ONLY");
    }

    if (nameList.length !== 1) {
      reasons.push("NO_STAKEHOLDER_MATCH");
      return { reasonCodes: Array.from(new Set(reasons)), isHighConfidenceDual: false };
    }

    const nameBuyer = nameList[0];
    if (phone && phoneList.length === 1 && phoneList[0].id !== nameBuyer.id) {
      reasons.push("NAME_PHONE_CONFLICT");
      return { reasonCodes: Array.from(new Set(reasons)), isHighConfidenceDual: false };
    }

    if (phone && phoneList.length === 1 && phoneList[0].id === nameBuyer.id) {
      reasons.push("CANDIDATE_DUAL_NAME_UNIQUE_PHONE_REQUIRES_CONFIRMATION");
      if (!authByUid.has(nameBuyer.id)) {
        reasons.push("NO_IMMUTABLE_AUTH_ACCOUNT");
      }
      return {
        candidateBuyer: nameBuyer,
        reasonCodes: Array.from(new Set(reasons)),
        isHighConfidenceDual: true,
      };
    }

    reasons.push("NAME_ONLY_UNVERIFIED");
    if (phoneList.length > 1) {
      reasons.push("PHONE_SIMILARITY_ONLY_OR_DUPLICATE");
    }
    if (!authByUid.has(nameBuyer.id)) {
      reasons.push("NO_IMMUTABLE_AUTH_ACCOUNT");
    }
    return {
      candidateBuyer: nameBuyer,
      reasonCodes: Array.from(new Set(reasons)),
      isHighConfidenceDual: false,
    };
  }

  for (const po of params.placedOrders || []) {
    if (!po || !po.id) continue;
    const orderId = String(po.id).trim();
    const poNumber = String(po.poNumber || po.purchaseOrderNo || orderId).trim();
    const normPoKey = poNumber.replace(/^#/, "").toUpperCase();
    const isProtected = protectedSet.has(normPoKey) || protectedSet.has(orderId.replace(/^#/, "").toUpperCase());

    const subs = Array.isArray(po.originalOrders) ? po.originalOrders : [];
    const isGroupedPo = subs.length > 1 || Boolean(po.isGroupedBatch);
    if (isGroupedPo) groupedPos++;
    else singleBuyerPos++;

    const previousSubBuyerIds: Record<string, string | null> = {};
    subs.forEach((s: any, idx: number) => {
      previousSubBuyerIds[getEffectiveSubOrderId(s, idx)] = s?.buyerId ? String(s.buyerId).trim() : null;
    });

    const existingRootBuyerIds = Array.isArray(po.buyerIds)
      ? Array.from(new Set<string>(po.buyerIds.map((x: any) => String(x || "").trim()).filter(Boolean))).sort()
      : [];
    const existingRootBuyerId = po.buyerId ? String(po.buyerId).trim() : undefined;

    if (isProtected) {
      protectedPosSkipped++;
      const subDecisions: SubOrderOwnershipDecision[] = subs.map((s: any, idx: number) => {
        subOrdersTotal++;
        const sid = getEffectiveSubOrderId(s, idx);
        const existingBid = s?.buyerId ? String(s.buyerId).trim() : undefined;
        if (existingBid) subOrdersAlreadyVerifiedImmutable++;
        else subOrdersRequiringManualReview++;
        return {
          orderId,
          poNumber,
          subOrderId: sid,
          subOrderIndex: idx,
          buyerName: String(s?.buyer || po.buyer || "").trim(),
          status: existingBid ? "ALREADY_VERIFIED" : "MANUAL_REVIEW_REQUIRED",
          verifiedBuyerId: existingBid,
          verificationSource: existingBid ? "EXISTING_SUBORDER_BUYER_ID" : "NONE",
          reasonCodes: existingBid ? [] : ["PROTECTED_ORDER"],
        };
      });

      placedOrderPlans.push({
        orderId,
        poNumber,
        isGroupedPo,
        protectedOrder: true,
        action: "NO_OP_PROTECTED",
        existingRootBuyerIds,
        existingRootBuyerId,
        targetRootBuyerIds: existingRootBuyerIds,
        targetRootBuyerId: existingRootBuyerId,
        targetRootUserId: po.userId ? String(po.userId).trim() : undefined,
        subOrderDecisions: subDecisions,
        targetSubOrderUpdates: [],
        manualReviewCount: subDecisions.filter((d) => d.status === "MANUAL_REVIEW_REQUIRED").length,
        verifiedCount: subDecisions.filter((d) => d.status !== "MANUAL_REVIEW_REQUIRED").length,
        previousSnapshot: {
          buyerId: existingRootBuyerId || null,
          userId: po.userId ? String(po.userId).trim() : null,
          buyerIds: Array.isArray(po.buyerIds) ? [...po.buyerIds] : null,
          subOrderBuyerIds: previousSubBuyerIds,
          ownershipMigrationVersion: Number(po.ownershipMigrationVersion || 0),
        },
      });
      continue;
    }

    const subDecisions: SubOrderOwnershipDecision[] = [];
    const targetSubUpdates: PlacedOrderOwnershipPlan["targetSubOrderUpdates"] = [];
    const verifiedSubBuyerIds: string[] = [];
    let poNeedsReviewSubs = 0;

    // For single-sub-order POs only, root buyerId/userId (if already present) applies unambiguously
    const singleRootVerifiedId =
      !isGroupedPo && subs.length <= 1 ? String(po.buyerId || po.userId || "").trim() : "";

    subs.forEach((s: any, idx: number) => {
      subOrdersTotal++;
      const sid = getEffectiveSubOrderId(s, idx);
      const buyerName = String(s?.buyer || po.buyer || "").trim();

      const existingSubBuyerId = String(s?.buyerId || s?.userId || "").trim();
      const ledgerLink = ledgerBuyerIdBySubId.get(sid);
      const linkedProc = s?.id ? procById.get(String(s.id).trim()) : undefined;
      const linkedProcBuyerId = linkedProc ? String(linkedProc.buyerId || linkedProc.userId || "").trim() : "";

      // Check verified external email ONLY if Firebase Auth explicitly verified emailVerified === true
      const rawSubExtEmail = normExternalEmail(s?.buyerEmail || s?.email || (!isGroupedPo ? po.buyerEmail : ""));
      const verifiedAuthMatches = rawSubExtEmail ? authByVerifiedEmail.get(rawSubExtEmail) || [] : [];
      const uniqueAuthEmailMatch = verifiedAuthMatches.length === 1 ? verifiedAuthMatches[0] : undefined;
      const matchingStakeholdersForVerifiedEmail = uniqueAuthEmailMatch
        ? buyersByExternalEmail.get(rawSubExtEmail) || []
        : [];
      const verifiedEmailStakeholder =
        uniqueAuthEmailMatch &&
        (buyerById.get(uniqueAuthEmailMatch.uid) ||
          (matchingStakeholdersForVerifiedEmail.length === 1 ? matchingStakeholdersForVerifiedEmail[0] : undefined));

      const adminConfirmedBuyerId = confirmedSubMap.get(`${orderId}::${sid}`);

      // Detect conflicts between immutable signals
      const distinctImmutableSignals = new Set<string>();
      if (existingSubBuyerId) distinctImmutableSignals.add(existingSubBuyerId);
      if (ledgerLink && !ledgerLink.conflict && ledgerLink.buyerId) distinctImmutableSignals.add(ledgerLink.buyerId);
      if (linkedProcBuyerId) distinctImmutableSignals.add(linkedProcBuyerId);
      if (singleRootVerifiedId) distinctImmutableSignals.add(singleRootVerifiedId);
      if (uniqueAuthEmailMatch) {
        distinctImmutableSignals.add(
          verifiedEmailStakeholder ? verifiedEmailStakeholder.id : uniqueAuthEmailMatch.uid
        );
      }

      if (ledgerLink?.conflict || distinctImmutableSignals.size > 1) {
        poNeedsReviewSubs++;
        subOrdersRequiringManualReview++;
        subDecisions.push({
          orderId,
          poNumber,
          subOrderId: sid,
          subOrderIndex: idx,
          buyerName,
          status: "MANUAL_REVIEW_REQUIRED",
          verificationSource: "NONE",
          reasonCodes: ["EXISTING_BUYER_ID_CONFLICT"],
        });
        manualReviewQueue.push({
          collection: "placed_orders",
          documentId: orderId,
          poNumber,
          subOrderId: sid,
          buyerName,
          reasonCodes: ["EXISTING_BUYER_ID_CONFLICT"],
        });
        return;
      }

      let resolvedId = "";
      let source: OwnershipVerificationSource = "NONE";
      if (existingSubBuyerId) {
        resolvedId = existingSubBuyerId;
        source = "EXISTING_SUBORDER_BUYER_ID";
      } else if (ledgerLink?.buyerId) {
        resolvedId = ledgerLink.buyerId;
        source = "EXISTING_LEDGER_BUYER_ID";
      } else if (linkedProcBuyerId) {
        resolvedId = linkedProcBuyerId;
        source = "EXISTING_SUBORDER_BUYER_ID";
      } else if (singleRootVerifiedId) {
        resolvedId = singleRootVerifiedId;
        source = "EXISTING_PARENT_BUYER_ID";
      } else if (uniqueAuthEmailMatch && !uniqueAuthEmailMatch.disabled) {
        resolvedId = verifiedEmailStakeholder ? verifiedEmailStakeholder.id : uniqueAuthEmailMatch.uid;
        source = "VERIFIED_AUTH_UID_OR_EMAIL";
      } else if (adminConfirmedBuyerId) {
        resolvedId = adminConfirmedBuyerId;
        source = "ADMIN_CONFIRMED_MAPPING";
      }

      if (resolvedId) {
        verifiedSubBuyerIds.push(resolvedId);
        if (existingSubBuyerId) {
          subOrdersAlreadyVerifiedImmutable++;
          subDecisions.push({
            orderId,
            poNumber,
            subOrderId: sid,
            subOrderIndex: idx,
            buyerName,
            status: "ALREADY_VERIFIED",
            verifiedBuyerId: resolvedId,
            verificationSource: source,
            reasonCodes: [],
          });
        } else {
          subOrdersReadyToLink++;
          targetSubUpdates.push({
            subOrderIndex: idx,
            subOrderId: sid,
            buyerId: resolvedId,
            verificationSource: source,
          });
          subDecisions.push({
            orderId,
            poNumber,
            subOrderId: sid,
            subOrderIndex: idx,
            buyerName,
            status: "READY_TO_LINK",
            verifiedBuyerId: resolvedId,
            verificationSource: source,
            reasonCodes: [],
          });
        }
        return;
      }

      // Otherwise NOT verified via immutable identity -> Flag cleanly for explicit Admin review
      poNeedsReviewSubs++;
      subOrdersRequiringManualReview++;
      const triage = resolveCandidateTriage(
        buyerName,
        s?.phone || s?.buyerPhone,
        s?.buyerEmail || s?.email
      );
      if (triage.isHighConfidenceDual) subOrdersHighConfidenceDualCandidate++;

      subDecisions.push({
        orderId,
        poNumber,
        subOrderId: sid,
        subOrderIndex: idx,
        buyerName,
        status: "MANUAL_REVIEW_REQUIRED",
        verificationSource: "NONE",
        candidateBuyerId: triage.candidateBuyer?.id,
        candidateBuyerName: triage.candidateBuyer?.name,
        reasonCodes: triage.reasonCodes,
      });

      manualReviewQueue.push({
        collection: "placed_orders",
        documentId: orderId,
        poNumber,
        subOrderId: sid,
        buyerName,
        candidateBuyerId: triage.candidateBuyer?.id,
        candidateBuyerName: triage.candidateBuyer?.name,
        reasonCodes: triage.reasonCodes,
      });
    });

    const targetRootBuyerIds = Array.from(
      new Set<string>([...existingRootBuyerIds, ...verifiedSubBuyerIds])
    ).sort();
    const canAssignSingleRootBuyerId =
      poNeedsReviewSubs === 0 &&
      targetRootBuyerIds.length === 1 &&
      (!isGroupedPo || subs.length === 1);

    const targetRootBuyerId = canAssignSingleRootBuyerId
      ? targetRootBuyerIds[0]
      : existingRootBuyerId;
    const targetRootUserId = canAssignSingleRootBuyerId
      ? targetRootBuyerIds[0]
      : po.userId
        ? String(po.userId).trim()
        : undefined;

    const rootChanged =
      !sameStringArray(existingRootBuyerIds, targetRootBuyerIds) ||
      (targetRootBuyerId || null) !== (existingRootBuyerId || null) ||
      (targetRootUserId || null) !== (po.userId ? String(po.userId).trim() : null);

    const needsWrite = targetSubUpdates.length > 0 || (targetRootBuyerIds.length > 0 && rootChanged);

    let action: PlacedOrderOwnershipPlan["action"];
    if (needsWrite) {
      action = "UPDATE_OWNERSHIP";
      placedOrdersReadyToUpdate++;
    } else if (poNeedsReviewSubs === 0 && subs.length > 0 && targetRootBuyerIds.length > 0) {
      action = "NO_OP_ALREADY_VERIFIED";
      placedOrdersAlreadyComplete++;
    } else {
      action = "MANUAL_REVIEW_ONLY";
      placedOrdersRequiringReview++;
    }

    placedOrderPlans.push({
      orderId,
      poNumber,
      isGroupedPo,
      protectedOrder: false,
      action,
      existingRootBuyerIds,
      existingRootBuyerId,
      targetRootBuyerIds,
      targetRootBuyerId,
      targetRootUserId,
      subOrderDecisions: subDecisions,
      targetSubOrderUpdates: targetSubUpdates,
      manualReviewCount: poNeedsReviewSubs,
      verifiedCount: subs.length - poNeedsReviewSubs,
      previousSnapshot: {
        buyerId: existingRootBuyerId || null,
        userId: po.userId ? String(po.userId).trim() : null,
        buyerIds: Array.isArray(po.buyerIds) ? [...po.buyerIds] : null,
        subOrderBuyerIds: previousSubBuyerIds,
        ownershipMigrationVersion: Number(po.ownershipMigrationVersion || 0),
      },
    });
  }

  // Build sub-order verified lookup so procurement_requests linked to already-verified sub-orders inherit verified link
  const verifiedBuyerBySubId = new Map<string, string>();
  for (const plan of placedOrderPlans) {
    for (const d of plan.subOrderDecisions) {
      if (d.verifiedBuyerId && d.subOrderId) {
        verifiedBuyerBySubId.set(d.subOrderId, d.verifiedBuyerId);
      }
    }
  }

  for (const proc of params.procurementRequests || []) {
    if (!proc || !proc.id) continue;
    const procurementId = String(proc.id).trim();
    const buyerName = String(proc.buyer || "").trim();
    const existingBid = String(proc.buyerId || proc.userId || "").trim();

    if (existingBid) {
      procurementAlreadyVerified++;
      procurementPlans.push({
        procurementId,
        buyerName,
        action: "NO_OP_ALREADY_VERIFIED",
        existingBuyerId: existingBid,
        targetBuyerId: existingBid,
        verificationSource: "EXISTING_SUBORDER_BUYER_ID",
        reasonCodes: [],
        previousSnapshot: {
          buyerId: proc.buyerId ? String(proc.buyerId).trim() : null,
          userId: proc.userId ? String(proc.userId).trim() : null,
          ownershipMigrationVersion: Number(proc.ownershipMigrationVersion || 0),
        },
      });
      continue;
    }

    const rawProcExtEmail = normExternalEmail(proc.buyerEmail || proc.email);
    const verifiedAuthMatches = rawProcExtEmail ? authByVerifiedEmail.get(rawProcExtEmail) || [] : [];
    const uniqueAuthMatch = verifiedAuthMatches.length === 1 ? verifiedAuthMatches[0] : undefined;
    const verifiedEmailStakeholder =
      uniqueAuthMatch &&
      (buyerById.get(uniqueAuthMatch.uid) ||
        ((buyersByExternalEmail.get(rawProcExtEmail) || []).length === 1
          ? (buyersByExternalEmail.get(rawProcExtEmail) || [])[0]
          : undefined));

    const fromVerifiedSub = verifiedBuyerBySubId.get(procurementId);
    const fromAdminConfirm = confirmedProcMap.get(procurementId);

    let resolvedId = "";
    let source: OwnershipVerificationSource = "NONE";
    if (uniqueAuthMatch && !uniqueAuthMatch.disabled) {
      resolvedId = verifiedEmailStakeholder ? verifiedEmailStakeholder.id : uniqueAuthMatch.uid;
      source = "VERIFIED_AUTH_UID_OR_EMAIL";
    } else if (fromVerifiedSub) {
      resolvedId = fromVerifiedSub;
      source = "EXISTING_SUBORDER_BUYER_ID";
    } else if (fromAdminConfirm) {
      resolvedId = fromAdminConfirm;
      source = "ADMIN_CONFIRMED_MAPPING";
    }

    if (resolvedId) {
      procurementReadyToLink++;
      procurementPlans.push({
        procurementId,
        buyerName,
        action: "UPDATE_OWNERSHIP",
        targetBuyerId: resolvedId,
        verificationSource: source,
        reasonCodes: [],
        previousSnapshot: {
          buyerId: null,
          userId: null,
          ownershipMigrationVersion: Number(proc.ownershipMigrationVersion || 0),
        },
      });
      continue;
    }

    procurementRequiringManualReview++;
    const triage = resolveCandidateTriage(
      buyerName,
      proc.phone,
      proc.buyerEmail || proc.email
    );
    if (triage.isHighConfidenceDual) procurementHighConfidenceDualCandidate++;

    procurementPlans.push({
      procurementId,
      buyerName,
      action: "MANUAL_REVIEW_ONLY",
      verificationSource: "NONE",
      candidateBuyerId: triage.candidateBuyer?.id,
      candidateBuyerName: triage.candidateBuyer?.name,
      reasonCodes: triage.reasonCodes,
      previousSnapshot: {
        buyerId: null,
        userId: null,
        ownershipMigrationVersion: Number(proc.ownershipMigrationVersion || 0),
      },
    });

    manualReviewQueue.push({
      collection: "procurement_requests",
      documentId: procurementId,
      buyerName,
      candidateBuyerId: triage.candidateBuyer?.id,
      candidateBuyerName: triage.candidateBuyer?.name,
      reasonCodes: triage.reasonCodes,
    });
  }

  return {
    summary: {
      placedOrdersTotal: placedOrderPlans.length,
      singleBuyerPos,
      groupedPos,
      protectedPosSkipped,
      placedOrdersReadyToUpdate,
      placedOrdersAlreadyComplete,
      placedOrdersRequiringReview,
      subOrdersTotal,
      subOrdersAlreadyVerifiedImmutable,
      subOrdersReadyToLink,
      subOrdersRequiringManualReview,
      subOrdersHighConfidenceDualCandidate,
      procurementTotal: procurementPlans.length,
      procurementAlreadyVerified,
      procurementReadyToLink,
      procurementRequiringManualReview,
      procurementHighConfidenceDualCandidate,
    },
    placedOrderPlans,
    procurementPlans,
    manualReviewQueue,
  };
}
