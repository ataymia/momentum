"use client";

import { ReactNode, createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { accountIsVisible, canAdvanceFulfillment, canAssignScheduleUser, canManageSchedule, canReconcileOrderPayment, canReviewApproval, canTransferSalesResponsibility, getWorkspaceScope } from "./access";
import { appointmentConflict } from "./appointment-scheduling";
import { validateNewAccountContact } from "./account-creation";
import { hasCompleteDeliveryAddress } from "./account-address";
import { normalizeCommercialState } from "./commercial-state";
import { addCalendarDays, arizonaDateKey, isValidCalendarDateKey } from "./date-time";
import { findAccountDuplicate } from "./duplicate-engine";
import { activeFieldAppointmentForUser } from "./field-work-session";
import { momentumStorage, useRemoteStorageSync } from "./persistence";
import { evaluatePartnerPricing } from "./pricing-engine";
import { RETAIL_PROGRAM_POLICY } from "./retail-price-book";
import { useRuntimeModeValue } from "./runtime-mode-store";
import { isTerritoryDeviation, normalizePostalCode, territoryForPostalCode, territorySystemEnabled, validateTerritoryDraft, type TerritoryDraft } from "./territory-engine";
import { paidAccountRollupAfterPayment } from "./workspace-controls";
import { skuForProductName } from "./product-catalog";
import { productsEquivalent } from "./order-lines";
import { canCancelOrder, orderCancellationAccessMessage } from "./order-cancellation";
import {reviewLeadQualification,type LeadQualificationTarget} from "./lead-qualification";
import { reconcileApprovals, reconcileOrders } from "./order-approval-engine";
import type { Account, Activity, Appointment, AppointmentStatus, Approval, CustomerAccount, InventoryLot, Order, OrderStatus, PremiseType, PricingTier, SalesTerritory, WorkspaceData, WorkspaceUser } from "./types";
import { WorkspaceProvider as BaseWorkspaceProvider, useWorkspace as useBaseWorkspace } from "./workspace-context-v5";

export const COMMERCIAL_KEY = "momentum-commercial-controls-v1";
const WAREHOUSE_SESSION_KEY = "momentum-warehouse-session-v1";
const today = () => arizonaDateKey();
const now = () => new Date().toISOString();
const plusDays = (value: string, days: number) => addCalendarDays(value, days);
const uid = (prefix: string) => `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
const validTime = (value: string) => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
const isDemoIdentity = (user: WorkspaceUser) => user.email.toLowerCase().endsWith("@momentum.demo");

const warehouseUser: WorkspaceUser = {
  id: "usr-warehouse",
  name: "Warehouse Demo",
  firstName: "Warehouse",
  email: "warehouse@momentum.demo",
  initials: "WH",
  title: "Warehouse Coordinator",
  role: "Warehouse",
  team: "Operations",
  managerId: "usr-mia",
  accent: "#53657d",
};

const tropicalLot: InventoryLot = {
  id: "lot-demo-tropical",
  lotCode: "DEMO-TROP-01",
  product: "Golden Eagle Tropical · demo SKU",
  receivedAt: plusDays(today(), -20),
  bestBy: plusDays(today(), 330),
  onHand: 44,
  reserved: 0,
  available: 44,
  status: "Low stock",
  location: "Phoenix demo warehouse",
};

type CommercialAccountPatch = Partial<Pick<Account, "premiseType" | "businessType" | "categoryReviewDate" | "pricingTier" | "pricingUpdatedAt" | "pricingUpdatedBy" | "ownerId" | "accountManagerId" | "responsibilityStartedAt" | "lastActivity" | "nextAction" | "nextActionDate" | "stage" | "closerId" | "lifetimeCases" | "reorderCount" | "streetAddress" | "location" | "postalCode" | "deliveryAddressSameAsBusiness" | "deliveryStreetAddress" | "deliveryLocation" | "deliveryPostalCode" | "latitude" | "longitude" | "geocodePrecision" | "geocodeProvider" | "geocodedAt" | "geocodeFingerprint" | "geocodeStatus" | "territoryId" | "strategic" | "programPricingLabel" | "programPricePerCase" | "programPricingEffectiveDate" | "programPricingExpirationDate" | "programPricingStatus" | "programPricingOwnerId" | "lastMeaningfulBusinessAt">>;
type CommercialCustomerPatch = Partial<Pick<CustomerAccount,"name"|"billingContactName"|"billingEmail"|"billingPhone"|"ein"|"legalBusinessName"|"azTptLicenseNumber"|"taxDocumentType"|"accountsPayableContactName"|"accountsPayablePhone"|"accountsPayableEmail"|"az5000Number"|"taxExemptionStatus"|"creditStatus"|"paymentTerms"|"customPaymentTerms"|"onboardingPackageStatus"|"onboardingPackagePreparedAt"|"onboardingPackagePreparedBy"|"onboardingProviderStatus"|"notes">>;

/**
 * The only fields the territory/geocoding layer may write on a business location.
 *
 * Deliberately excludes ownership, stage, activity, and every attribution field: a geocode or a territory
 * result must never be able to rewrite sales credit or account history.
 */
export type AccountLocationPatch = Partial<Pick<Account, "latitude" | "longitude" | "geocodePrecision" | "geocodeProvider" | "geocodedAt" | "geocodeFingerprint" | "geocodeStatus" | "territoryId" | "strategic">>;
type CommercialState = {
  version: 1;
  accountPatches: Record<string, CommercialAccountPatch>;
  customerPatches: Record<string,CommercialCustomerPatch>;
  orders: Order[];
  appointments: Appointment[];
  approvals: Approval[];
  activities: Activity[];
  inventoryLots: InventoryLot[];
  territories: SalesTerritory[];
};

type EnhancedOrderLineInput={product:string;cases:number;inventoryAvailableAtOrder?:number;sourcePlacementId?:string};
type EnhancedOrderInput = { accountId: string; cases?: number; pricePerCase?: number; product?: string; inventoryAvailableAtOrder?: number; sourcePlacementId?: string; lines?:EnhancedOrderLineInput[] };
type OrderEditResult={ok:boolean;message?:string;status?:OrderStatus};
type CommercialAccountInput = { premiseType?: PremiseType; businessType?: string; categoryReviewDate?: string; pricingTier?: PricingTier; streetAddress?:string; location?:string; postalCode?: string; deliveryAddressSameAsBusiness?:boolean; deliveryStreetAddress?:string; deliveryLocation?:string; deliveryPostalCode?:string; programPricingLabel?:string; programPricePerCase?:number; programPricingEffectiveDate?:string; programPricingExpirationDate?:string; programPricingStatus?:Account["programPricingStatus"] };
type TerritoryInput = Omit<TerritoryDraft,"id"> & {id?:string};
type TerritoryMutationResult = {ok:boolean;message?:string;id?:string};
type BaseWorkspace = ReturnType<typeof useBaseWorkspace>;
type NewAccountInput = Parameters<BaseWorkspace["createAccount"]>[0];
type NewAppointmentInput = Parameters<BaseWorkspace["createAppointment"]>[0];
type AppointmentCloseout = Parameters<BaseWorkspace["completeAppointment"]>[1];
type EnhancedWorkspace = Omit<BaseWorkspace, "data" | "scope" | "currentUser" | "login" | "logout" | "toggleClock" | "switchUser" | "createAccount" | "createOrder" | "createAppointment" | "advanceAppointment" | "completeAppointment" | "reassignAppointment" | "moveAppointment" | "updatePlacement" | "correctTimeEntry" | "decideApproval" | "setOrderStatus" | "reconcileOrderPayment" | "resetDemo"> & {
  data: WorkspaceData;
  scope: ReturnType<typeof getWorkspaceScope>;
  currentUser: WorkspaceUser | null;
  login: BaseWorkspace["login"];
  logout: () => boolean;
  toggleClock: () => boolean;
  switchUser: (userId: string) => void;
  createAccount: (account: NewAccountInput, territoryExceptionReason?: string) => string | null;
  createOrder: (order: EnhancedOrderInput) => string | null;
  editOrder: (id:string, order:EnhancedOrderInput) => OrderEditResult;
  createAppointment: (appointment: NewAppointmentInput) => string | null;
  advanceAppointment: (id: string) => void;
  completeAppointment: (id: string, closeout: AppointmentCloseout) => boolean;
  reassignAppointment: (id: string, ownerId: string) => void;
  moveAppointment: (id: string, ownerId: string | undefined, date: string, startTime: string) => boolean;
  updatePlacement: BaseWorkspace["updatePlacement"];
  correctTimeEntry: BaseWorkspace["correctTimeEntry"];
  decideApproval: (id: string, decision: "Approved" | "Returned", reason?: string) => void;
  setOrderStatus: (id: string, status: OrderStatus) => void;
  reconcileOrderPayment: (id: string, status: "Open" | "Partially paid" | "Paid", paidAt?: string) => void;
  cancelOrder: (id: string, reason: string) => { ok: boolean; message?: string };
  updateAccountCommercial: (accountId: string, patch: CommercialAccountInput & Partial<Pick<Account,"programPricingLabel"|"programPricePerCase"|"programPricingEffectiveDate"|"programPricingExpirationDate"|"programPricingStatus">>) => boolean;
  updateCustomerCommercial:(customerId:string,patch:CommercialCustomerPatch)=>boolean;
  claimUnassignedProspect:(accountId:string)=>boolean;
  releaseProspectOwnership:(accountId:string,reason:string)=>boolean;
  /** Geocode and territory results only. Cannot touch ownership, stage, or any attribution field. */
  patchAccountLocation: (accountId: string, patch: AccountLocationPatch) => boolean;
  transferAccountResponsibility: (accountId: string, toUserId: string, reason: string) => boolean;
  qualifyLead: (accountId:string,nextStage:LeadQualificationTarget,reason:string)=>{ok:boolean;message?:string};
  saveTerritory:(input:TerritoryInput)=>TerritoryMutationResult;
  importInventoryLots: (lots: InventoryLot[]) => number;
  resetDemo: () => void;
};

const EnhancedWorkspaceContext = createContext<EnhancedWorkspace | null>(null);
const nextAppointment: Record<AppointmentStatus, AppointmentStatus> = { Scheduled: "Dispatched", Dispatched: "En route", "En route": "Arrived", Arrived: "Arrived", Completed: "Completed", "Needs follow-up": "Needs follow-up" };
const nextFulfillment: Partial<Record<OrderStatus, OrderStatus>> = { Approved: "Allocated", Allocated: "Out for delivery", "Out for delivery": "Delivered" };

function seedCommercial(data: WorkspaceData): CommercialState {
  const accountPatches: Record<string, CommercialAccountPatch> = {};
  for (const account of data.accounts) {
    accountPatches[account.id] = {
      premiseType: account.premiseType,
      businessType: account.businessType,
      categoryReviewDate: account.categoryReviewDate,
      pricingTier: account.pricingTier,
      postalCode: normalizePostalCode(account.postalCode) || undefined,
    };
  }
  return { version: 1, accountPatches, customerPatches:{}, orders: [], appointments: [], approvals: [], activities: [], inventoryLots: [], territories: data.territories??[] };
}

function readCommercial(data: WorkspaceData): CommercialState {
  if (typeof window === "undefined") return seedCommercial(data);
  try {
    const parsed = JSON.parse(momentumStorage.getItem(COMMERCIAL_KEY) ?? "null") as unknown;
    return normalizeCommercialState(parsed, data, today());
  } catch {
    return seedCommercial(data);
  }
}

function EnhancedWorkspaceProvider({ children }: { children: ReactNode }) {
  const base = useBaseWorkspace();
  const runtimeMode = useRuntimeModeValue();
  const demoMode = runtimeMode === "demo";
  const [commercial, setCommercial] = useState<CommercialState>(() => readCommercial(base.data));
  const [warehouseSession, setWarehouseSession] = useState(false);

  useEffect(() => {
    if (typeof window !== "undefined") {
      // The change is durably journaled; background cloud writes should coalesce.
      momentumStorage.setItem(COMMERCIAL_KEY, JSON.stringify(commercial));
    }
  }, [commercial]);

  useRemoteStorageSync(COMMERCIAL_KEY, () => setCommercial((current) => {
    const next=readCommercial(base.data);
    return JSON.stringify(next)===JSON.stringify(current)?current:next;
  }));

  useEffect(() => {
    const handle = window.setTimeout(() => setCommercial((state) => {
      const next=normalizeCommercialState(state, base.data, today());
      return JSON.stringify(next)===JSON.stringify(state)?state:next;
    }), 0);
    return () => window.clearTimeout(handle);
  }, [base.data]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!demoMode) window.localStorage.removeItem(WAREHOUSE_SESSION_KEY);
    const handle = window.setTimeout(() => setWarehouseSession(demoMode && window.localStorage.getItem(WAREHOUSE_SESSION_KEY) === "true"), 0);
    return () => window.clearTimeout(handle);
  }, [demoMode]);

  const data = useMemo<WorkspaceData>(() => {
    // Production identities come from the Firebase employee directory; demo fixtures (warehouse reviewer, demo SKU) never leak in.
    const productionUsers = base.data.users.filter((user) => !isDemoIdentity(user));
    const cleanBaseUsers = demoMode ? base.data.users : productionUsers;
    const users = demoMode && !cleanBaseUsers.some((user) => user.id === warehouseUser.id) ? [...cleanBaseUsers, warehouseUser] : cleanBaseUsers;
    const extraLots = commercial.inventoryLots;
    if (demoMode && !base.data.inventory.some((lot) => lot.id === tropicalLot.id) && !extraLots.some((lot) => lot.id === tropicalLot.id)) extraLots.push(tropicalLot);
    const extraLotIds = new Set(extraLots.map((lot) => lot.id));
    const inventory = [...extraLots, ...base.data.inventory.filter((lot) => !extraLotIds.has(lot.id))];
    // Geographic territory is a routing suggestion only. Never rewrite explicit account responsibility from ZIP.
    const customers=(base.data.customers??[]).map((customer)=>({...customer,...(commercial.customerPatches[customer.id]??{}),paymentTerms:(commercial.customerPatches[customer.id]?.paymentTerms??customer.paymentTerms??"COD")}));
    const accounts = base.data.accounts.map((account) => ({ ...account, ...(commercial.accountPatches[account.id] ?? {}) }));
    const salesRepIds = new Set(users.filter((user) => user.role === "Sales Representative").map((user) => user.id));
    // Orders and placements are refreshed together as staff update shared records.
    // Index the first placement per account once rather than scanning every placement per order.
    const placementProductByAccount = new Map<string,string>();
    for(const placement of base.data.placements)
      if(!placementProductByAccount.has(placement.accountId))placementProductByAccount.set(placement.accountId,placement.product);
    const baseOrders = base.data.orders.map((order) => ({
      ...order,
      product: order.product ?? placementProductByAccount.get(order.accountId) ?? base.data.inventory[0]?.product ?? "Golden Eagle",
      creditedRepId: order.creditedRepId ?? (salesRepIds.has(order.ownerId) ? order.ownerId : undefined),
    }));
    const appointmentIds = new Set(commercial.appointments.map((item) => item.id));
    const approvals = reconcileApprovals(commercial.approvals, base.data.approvals);
    const allOrders = reconcileOrders(commercial.orders, baseOrders, approvals);
    const qaIds=new Set(allOrders.filter(order=>order.testOnly).map(order=>order.id));
    const internalQaVisible=base.currentUser?.role==="Administrator";
    const orders=internalQaVisible?allOrders:allOrders.filter(order=>!order.testOnly);
    const visibleApprovals=internalQaVisible?approvals:approvals.filter(approval=>!approval.recordId||!qaIds.has(approval.recordId));
    return {
      ...base.data,
      users,
      customers,
      inventory,
      accounts,
      territories:commercial.territories,
      orders,
      appointments: [...commercial.appointments, ...base.data.appointments.filter((item) => !appointmentIds.has(item.id))],
      approvals:visibleApprovals,
      activities: [...commercial.activities, ...base.data.activities],
    };
  }, [base.data, base.currentUser?.role, commercial, demoMode]);

  const currentUser = useMemo(() => demoMode && warehouseSession ? data.users.find((user) => user.id === warehouseUser.id) ?? null : base.currentUser ? data.users.find((user) => user.id === base.currentUser?.id) ?? null : null, [base.currentUser, data.users, demoMode, warehouseSession]);
  const scope = useMemo(() => getWorkspaceScope(data, currentUser), [data, currentUser]);

  // The order document, not the approval document, is the cross-role delivery source of truth. If an older
  // queued/conflicted approval reached Firestore but left its order one step behind, an Administrator session
  // repairs that canonical status immediately. Delivery Drivers intentionally do not receive the full approval
  // ledger, so this prevents My Work from looking Approved while the delivery queue still sees Awaiting approval.
  useEffect(() => {
    if (demoMode || currentUser?.role !== "Administrator" || commercial.orders.length === 0) return;
    const approvals = reconcileApprovals(commercial.approvals, base.data.approvals);
    const repaired = reconcileOrders(commercial.orders, [], approvals);
    const statusById = new Map(repaired.map((order) => [order.id, order.status]));
    if (!commercial.orders.some((order) => statusById.get(order.id) !== order.status)) return;
    const handle = window.setTimeout(() => {
      setCommercial((state) => {
        const currentApprovals = reconcileApprovals(state.approvals, base.data.approvals);
        const canonical = new Map(reconcileOrders(state.orders, [], currentApprovals).map((order) => [order.id, order.status]));
        let changed = false;
        const orders = state.orders.map((order) => {
          const status = canonical.get(order.id);
          if (!status || status === order.status) return order;
          changed = true;
          return { ...order, status };
        });
        return changed ? { ...state, orders } : state;
      });
    }, 0);
    return () => window.clearTimeout(handle);
  }, [base.data.approvals, commercial.approvals, commercial.orders, currentUser?.role, demoMode]);

  const focusActiveFieldWork = (appointment: Appointment) => {
    if (typeof window !== "undefined") window.sessionStorage.setItem("momentum-focus-record", appointment.id);
    base.navigate("dispatch");
  };

  const territoryExceptionExists = (accountId: string, repId: string) => commercial.approvals.some((approval) => approval.type === "Territory exception" && approval.recordId === accountId && approval.requesterId === repId && approval.status !== "Returned");

  const requestTerritoryReason = (accountName: string, postalCode: string | undefined, repId: string, action: string, supplied?: string) => {
    const provided = supplied?.trim() ?? "";
    if (provided.length >= 5) return provided;
    if (typeof window === "undefined") return "";
    const territory = territoryForPostalCode(data, postalCode);
    const suggestedRep = territory?.ownerId ? data.users.find((user) => user.id === territory.ownerId) : undefined;
    const actualRep = data.users.find((user) => user.id === repId);
    const suggestion = territory ? `${territory.name}${suggestedRep ? ` (${suggestedRep.name})` : ""}` : "no configured territory";
    return window.prompt(`${accountName} is outside ${actualRep?.name ?? "this rep"}'s geographic suggestion. Suggested coverage: ${suggestion}.\n\nThis will not block the work, but Momentum requires a reason so the exception can be documented and reviewed.\n\nWhy is ${action} happening outside the suggestion?`)?.trim() ?? "";
  };

  const recordTerritoryException = (accountId: string, accountName: string, postalCode: string | undefined, repId: string, action: string, reason: string, status: Approval["status"]) => {
    const territory = territoryForPostalCode(data, postalCode);
    const suggestedRep = territory?.ownerId ? data.users.find((user) => user.id === territory.ownerId) : undefined;
    const actualRep = data.users.find((user) => user.id === repId);
    const actorName = currentUser?.name ?? "Momentum";
    const detail = `Action: ${action}. Geographic suggestion: ${territory?.name ?? "Outside configured coverage"}${suggestedRep ? ` · ${suggestedRep.name}` : ""}. Working rep: ${actualRep?.name ?? repId}. Reason: ${reason.trim()}.${status === "Approved" ? ` Validated by ${actorName}.` : " Manager validation required."}`;
    const approval: Approval = { id: uid("apr-territory"), type: "Territory exception", title: `Territory exception · ${accountName}`, detail, requestedBy: actualRep?.name ?? actorName, requesterId: repId, recordId: accountId, team: "Sales", submittedAt: now(), dueAt: new Date(Date.now() + 86400000).toISOString(), priority: "High", status };
    setCommercial((state) => {
      const existing = state.approvals.some((item) => item.type === "Territory exception" && item.recordId === accountId && item.requesterId === repId && item.status !== "Returned");
      if (existing) return state;
      return { ...state, approvals: [approval, ...state.approvals], activities: [{ id: uid("act-territory-exception"), accountId, type: "note", title: status === "Approved" ? "Territory exception documented" : "Territory exception submitted for review", detail, at: now(), userId: currentUser?.id ?? repId }, ...state.activities] };
    });
  };

  const documentTerritoryDeviation = (account: Pick<Account,"id"|"name"|"locationName"|"postalCode">, repId: string, action: string, suppliedReason?: string) => {
    const rep = data.users.find((user) => user.id === repId);
    if (!rep || rep.role !== "Sales Representative" || !territorySystemEnabled(data) || !isTerritoryDeviation(data, account.postalCode, repId)) return true;
    if (territoryExceptionExists(account.id, repId)) return true;
    const reason = requestTerritoryReason(account.locationName ?? account.name, account.postalCode, repId, action, suppliedReason);
    if (reason.length < 5) return false;
    recordTerritoryException(account.id, account.locationName ?? account.name, account.postalCode, repId, action, reason, currentUser?.role === "Sales Representative" ? "Pending" : "Approved");
    return true;
  };

  const login: BaseWorkspace["login"] = (email, password) => {
    if (!demoMode) return base.login(email, password);
    if (email.trim().toLowerCase() === warehouseUser.email && password === "admin") {
      base.logout();
      setWarehouseSession(true);
      window.localStorage.setItem(WAREHOUSE_SESSION_KEY, "true");
      return { ok: true };
    }
    setWarehouseSession(false);
    window.localStorage.removeItem(WAREHOUSE_SESSION_KEY);
    return base.login(email, password);
  };

  const logout = () => {
    if (currentUser?.role === "Sales Representative") {
      const active = activeFieldAppointmentForUser(data, currentUser.id);
      if (active) { focusActiveFieldWork(active); return false; }
    }
    setWarehouseSession(false);
    window.localStorage.removeItem(WAREHOUSE_SESSION_KEY);
    base.logout();
    return true;
  };

  const toggleClock = () => {
    if (!currentUser) return false;
    const openEntry = data.timeEntries.find((entry) => entry.userId === currentUser.id && !entry.clockOut);
    if (openEntry && currentUser.role === "Sales Representative") {
      const active = activeFieldAppointmentForUser(data, currentUser.id);
      if (active) { focusActiveFieldWork(active); return false; }
    }
    base.toggleClock();
    return true;
  };

  const switchUser = (userId: string) => {
    if (demoMode && userId === warehouseUser.id) {
      base.logout();
      setWarehouseSession(true);
      window.localStorage.setItem(WAREHOUSE_SESSION_KEY, "true");
      return;
    }
    setWarehouseSession(false);
    window.localStorage.removeItem(WAREHOUSE_SESSION_KEY);
    if (demoMode) base.switchUser(userId);
  };

  const createAccount = (account: NewAccountInput, territoryExceptionReason?: string) => {
    // Connected creation belongs to the server transaction, not browser arrays.
    if(!demoMode||momentumStorage.mode()!=="local")return null;
    if (!validateNewAccountContact(account).ok) return null;
    const postalCode=normalizePostalCode(account.postalCode);
    if(!postalCode)return null;
    const deliveryAddressSameAsBusiness=account.deliveryAddressSameAsBusiness!==false;
    const deliveryStreetAddress=deliveryAddressSameAsBusiness?undefined:account.deliveryStreetAddress?.trim();
    const deliveryLocation=deliveryAddressSameAsBusiness?undefined:account.deliveryLocation?.trim();
    const deliveryPostalCode=deliveryAddressSameAsBusiness?undefined:normalizePostalCode(account.deliveryPostalCode);
    if(!deliveryAddressSameAsBusiness&&(!deliveryStreetAddress||!deliveryLocation||!deliveryPostalCode))return null;
    let exceptionReason="";
    const repDeviation=currentUser?.role==="Sales Representative"&&territorySystemEnabled(data)&&isTerritoryDeviation(data,postalCode,currentUser.id);
    if(repDeviation){
      exceptionReason=requestTerritoryReason(account.name,postalCode,currentUser!.id,"creating this account",territoryExceptionReason);
      if(exceptionReason.length<5)return null;
    }
    if (findAccountDuplicate(data.accounts, account)) return null;
    const id = base.createAccount({...account,postalCode,deliveryAddressSameAsBusiness,deliveryStreetAddress,deliveryLocation,deliveryPostalCode});
    if (id) {
      setCommercial((state) => ({ ...state, accountPatches: { ...state.accountPatches, [id]: { premiseType: "Unclassified", businessType: account.channel.trim(), categoryReviewDate: plusDays(today(), 90),postalCode } } }));
      if(repDeviation&&currentUser)recordTerritoryException(id,account.name,postalCode,currentUser.id,"creating this account",exceptionReason,"Pending");
    }
    return id;
  };

  /** Geocode/territory results only. Never touches ownership, stage, or any attribution field. */
  const patchAccountLocation = (accountId: string, patch: AccountLocationPatch) => {
    if(!demoMode||momentumStorage.mode()!=="local")return false;
    if (!currentUser || currentUser.role === "Customer") return false;
    const account = data.accounts.find((item) => item.id === accountId);
    if (!account || !accountIsVisible(data, currentUser, account)) return false;
    if (patch.latitude !== undefined && (!Number.isFinite(patch.latitude) || Math.abs(patch.latitude) > 90)) return false;
    if (patch.longitude !== undefined && (!Number.isFinite(patch.longitude) || Math.abs(patch.longitude) > 180)) return false;
    setCommercial((state) => ({ ...state, accountPatches: { ...state.accountPatches, [accountId]: { ...state.accountPatches[accountId], ...patch } } }));
    return true;
  };

  const updateAccountCommercial = (accountId: string, patch: CommercialAccountInput) => {
    // Pricing and geographic changes need an authenticated, audited backend.
    if(!demoMode||momentumStorage.mode()!=="local")return false;
    if (!currentUser || !["Administrator", "Sales Manager", "Sales Representative"].includes(currentUser.role)) return false;
    const account = data.accounts.find((item) => item.id === accountId);
    if (!account || !accountIsVisible(data, currentUser, account)) return false;
    if (patch.categoryReviewDate !== undefined && patch.categoryReviewDate !== "" && !isValidCalendarDateKey(patch.categoryReviewDate)) return false;
    if (patch.businessType !== undefined && !patch.businessType.trim()) return false;
    const pricingChanged = patch.pricingTier !== undefined && patch.pricingTier !== account.pricingTier;
    if (pricingChanged && currentUser.role === "Sales Representative") return false;
    let postalCode: string|undefined;
    if(patch.postalCode!==undefined){
      postalCode=normalizePostalCode(patch.postalCode);
      if(!postalCode||currentUser.role==="Sales Representative")return false;
    }
    let deliveryPostalCode: string|undefined;
    if(patch.deliveryPostalCode!==undefined){
      deliveryPostalCode=normalizePostalCode(patch.deliveryPostalCode);
      if(!deliveryPostalCode)return false;
    }
    if(patch.streetAddress!==undefined&&!patch.streetAddress.trim())return false;
    if(patch.location!==undefined&&!patch.location.trim())return false;
    if(patch.deliveryAddressSameAsBusiness===false&&(!patch.deliveryStreetAddress?.trim()||!patch.deliveryLocation?.trim()||!deliveryPostalCode))return false;
    const programChanged="programPricePerCase" in patch||"programPricingEffectiveDate" in patch||"programPricingExpirationDate" in patch||"programPricingStatus" in patch||"programPricingLabel" in patch;
    if(programChanged&&currentUser.role==="Sales Representative")return false;
    if(patch.programPricePerCase!==undefined&&(!Number.isFinite(patch.programPricePerCase)||patch.programPricePerCase<=0))return false;
    if(patch.programPricingEffectiveDate&&!isValidCalendarDateKey(patch.programPricingEffectiveDate))return false;
    if(patch.programPricingExpirationDate&&!isValidCalendarDateKey(patch.programPricingExpirationDate))return false;
    if(patch.programPricingEffectiveDate&&patch.programPricingExpirationDate&&patch.programPricingExpirationDate<patch.programPricingEffectiveDate)return false;
    const cleanPatch = { ...patch, ...(patch.businessType !== undefined ? { businessType: patch.businessType.trim() } : {}), ...(patch.streetAddress!==undefined?{streetAddress:patch.streetAddress.trim()}:{}), ...(patch.location!==undefined?{location:patch.location.trim()}:{}), ...(patch.deliveryStreetAddress!==undefined?{deliveryStreetAddress:patch.deliveryStreetAddress.trim()}:{}), ...(patch.deliveryLocation!==undefined?{deliveryLocation:patch.deliveryLocation.trim()}:{}), ...(postalCode?{postalCode}:{}), ...(deliveryPostalCode?{deliveryPostalCode}:{}) } as CommercialAccountPatch;
    setCommercial((state) => ({
      ...state,
      accountPatches: {
        ...state.accountPatches,
        [accountId]: {
          ...(state.accountPatches[accountId] ?? {}),
          ...cleanPatch,
          ...(pricingChanged ? { pricingUpdatedAt: now(), pricingUpdatedBy: currentUser.id } : {}),
          ...(programChanged?{programPricingOwnerId:currentUser.id}:{})
        },
      },
      activities: [{ id: uid("act-commercial"), accountId, type: "note", title: postalCode&&postalCode!==account.postalCode?"Account geographic suggestion updated":pricingChanged ? "Pricing tier changed" : "Account classification updated", detail: postalCode&&postalCode!==account.postalCode?`ZIP code updated to ${postalCode}; suggested territory recalculated. Explicit account responsibility was not changed.`:pricingChanged ? `Pricing tier ${account.pricingTier ?? "Unassigned"} → ${patch.pricingTier}.` : "Commercial account fields updated.", at: now(), userId: currentUser.id }, ...state.activities],
    }));
    return true;
  };

  const updateCustomerCommercial=(customerId:string,patch:CommercialCustomerPatch)=>{
    // Client patches cannot be authoritative tax, credit or billing records.
    if(!demoMode||momentumStorage.mode()!=="local")return false;
    if(!currentUser)return false;
    const customer=(data.customers??[]).find((item)=>item.id===customerId);if(!customer)return false;
    const management=["Administrator","Sales Manager"].includes(currentUser.role);
    const repOwned=currentUser.role==="Sales Representative"&&data.accounts.some((account)=>account.customerId===customerId&&account.ownerId===currentUser.id);
    if(!management&&!repOwned)return false;
    let clean:CommercialCustomerPatch={...patch};
    if(repOwned&&!management){
      if(patch.paymentTerms&&patch.paymentTerms!=="COD")return false;
      if(patch.creditStatus&&patch.creditStatus!=="Credit Requested"&&patch.creditStatus!==customer.creditStatus)return false;
      if(patch.onboardingPackageStatus&&!(["Not started","Prepared"] as string[]).includes(patch.onboardingPackageStatus))return false;
      clean={
        billingContactName:patch.billingContactName,billingEmail:patch.billingEmail,billingPhone:patch.billingPhone,
        ein:patch.ein,legalBusinessName:patch.legalBusinessName,azTptLicenseNumber:patch.azTptLicenseNumber,taxDocumentType:patch.taxDocumentType,accountsPayableContactName:patch.accountsPayableContactName,accountsPayablePhone:patch.accountsPayablePhone,accountsPayableEmail:patch.accountsPayableEmail,
        az5000Number:patch.az5000Number,taxExemptionStatus:patch.taxExemptionStatus,notes:patch.notes,
        ...(patch.creditStatus==="Credit Requested"?{creditStatus:"Credit Requested" as const}:{}),
        ...(patch.onboardingPackageStatus?{onboardingPackageStatus:patch.onboardingPackageStatus}:{}),
      };
    }
    if(clean.paymentTerms==="Net 30"&&clean.creditStatus!=="Net 30 Approved"&&customer.creditStatus!=="Net 30 Approved")return false;
    if(clean.paymentTerms==="Custom"&&!clean.customPaymentTerms?.trim())return false;
    if(management&&!clean.paymentTerms)clean.paymentTerms=customer.paymentTerms??"COD";
    setCommercial((state)=>({...state,customerPatches:{...state.customerPatches,[customerId]:{...(state.customerPatches[customerId]??{}),...clean}},activities:[{id:uid("act-customer-commercial"),accountId:data.accounts.find((account)=>account.customerId===customerId)?.id,type:"note",title:management?"Customer commercial setup updated":"Customer onboarding information updated",detail:`${customer.name} setup updated by ${currentUser.name}.`,at:now(),userId:currentUser.id},...state.activities]}));
    window.setTimeout(()=>void momentumStorage.flush(),0);
    return true;
  };

  const claimUnassignedProspect=(accountId:string)=>{
    // Claiming changes assigned ownership. In connected mode it needs a trusted
    // server transaction and audit receipt, not a browser-authored patch.
    if(!demoMode || momentumStorage.mode()!=="local")return false;
    if(!currentUser||currentUser.role!=="Sales Representative")return false;const account=data.accounts.find((item)=>item.id===accountId);
    if(!account||!["Prospect","Qualified","Sampled"].includes(account.stage)||account.ownerId)return false;
    setCommercial((state)=>({...state,accountPatches:{...state.accountPatches,[accountId]:{...(state.accountPatches[accountId]??{}),ownerId:currentUser.id,accountManagerId:currentUser.id,responsibilityStartedAt:now(),lastActivity:`Prospect claimed by ${currentUser.name}`}},activities:[{id:uid("act-claim"),accountId,type:"note",title:"Unassigned prospect claimed",detail:`${currentUser.name} claimed the existing prospect record. No duplicate was created.`,at:now(),userId:currentUser.id},...state.activities]}));return true;
  };
  const releaseProspectOwnership=(accountId:string,reason:string)=>{
    // Do not automatically release live assignments from local CRM observations.
    if(!demoMode || momentumStorage.mode()!=="local")return false;
    if(!currentUser||reason.trim().length<3)return false;const account=data.accounts.find((item)=>item.id===accountId);
    if(!account||account.stage!=="Prospect"||!account.ownerId)return false;
    const allowed=currentUser.role==="Administrator"||currentUser.role==="Sales Manager"||account.ownerId===currentUser.id;if(!allowed)return false;
    setCommercial((state)=>({...state,accountPatches:{...state.accountPatches,[accountId]:{...(state.accountPatches[accountId]??{}),ownerId:"",accountManagerId:"",responsibilityStartedAt:now(),lastActivity:`Prospect released: ${reason.trim()}`}},activities:[{id:uid("act-release"),accountId,type:"note",title:"Prospect returned to unassigned pool",detail:reason.trim(),at:now(),userId:currentUser.id},...state.activities]}));return true;
  };

  const saveTerritory=(input:TerritoryInput):TerritoryMutationResult=>{
    if(!demoMode||momentumStorage.mode()!=="local")return{ok:false,message:"Connected territory changes need a trusted server workflow."};
    if(!currentUser||!["Administrator","Sales Manager"].includes(currentUser.role))return{ok:false,message:"Territory administration is restricted."};
    const existing=input.id?commercial.territories.find((territory)=>territory.id===input.id):undefined;
    if(input.id&&!existing)return{ok:false,message:"Territory not found."};
    if(input.ownerId&&currentUser.role==="Sales Manager"&&!canAssignScheduleUser(data,currentUser,input.ownerId))return{ok:false,message:"That sales representative is outside your management scope."};
    const validation=validateTerritoryDraft(data,{...input,id:existing?.id});
    if(!validation.ok)return{ok:false,message:validation.message};
    const stamp=now();
    const id=existing?.id??uid("territory");
    const record:SalesTerritory={id,name:input.name.trim(),ownerId:input.ownerId||undefined,postalCodes:validation.postalCodes,status:input.status,notes:input.notes?.trim()||undefined,createdAt:existing?.createdAt??stamp,createdBy:existing?.createdBy??currentUser.id,updatedAt:stamp,updatedBy:currentUser.id};
    setCommercial((state)=>({...state,territories:existing?state.territories.map((territory)=>territory.id===id?record:territory):[record,...state.territories]}));
    return{ok:true,id};
  };


  const qualifyLead=(accountId:string,nextStage:LeadQualificationTarget,reason:string):{ok:boolean;message?:string}=>{
    if(!demoMode||momentumStorage.mode()!=="local"||!currentUser)return{ok:false,message:"Lead editing is disabled for connected records."};
    const account=data.accounts.find(item=>item.id===accountId);
    if(!account||!accountIsVisible(data,currentUser,account))return{ok:false,message:"Lead outside your authorized workspace."};
    const review=reviewLeadQualification(currentUser.role,currentUser.id,account.ownerId,account.stage,nextStage,reason);
    if(!review.ok)return review;
    const timestamp=now();
    setCommercial(state=>({
      ...state,
      accountPatches:{...state.accountPatches,[accountId]:{...(state.accountPatches[accountId]??{}),stage:nextStage,lastActivity:"Lead qualified to "+nextStage}},
      activities:[{id:uid("act-lead-stage"),accountId,type:"note",title:"Lead qualification updated",detail:account.stage+" → "+nextStage+". "+reason.trim(),at:timestamp,userId:currentUser.id},...state.activities],
    }));
    return{ok:true};
  };

  const transferAccountResponsibility = (accountId: string, toUserId: string, reason: string) => {
    // Ownership and compensation attribution must never be browser-authored.
    if(!demoMode||momentumStorage.mode()!=="local")return false;
    if (!currentUser || !["Administrator", "Sales Manager"].includes(currentUser.role) || reason.trim().length < 3) return false;
    const account = data.accounts.find((item) => item.id === accountId);
    if (!account || !canTransferSalesResponsibility(data, currentUser, account, toUserId)) return false;
    const target = data.users.find((user) => user.id === toUserId)!;
    const from = data.users.find((user) => user.id === account.ownerId);
    setCommercial((state) => ({
      ...state,
      accountPatches: {
        ...state.accountPatches,
        [accountId]: {
          ...(state.accountPatches[accountId] ?? {}),
          ownerId: target.id,
          accountManagerId: target.id,
          responsibilityStartedAt: now(),
          lastActivity: `Responsibility transferred to ${target.name}`,
        },
      },
      activities: [{ id: uid("act-handoff"), accountId, type: "note", title: "Sales responsibility transferred", detail: `${from?.name ?? "Unassigned"} → ${target.name}. ${reason.trim()} Historical order attribution remains unchanged.`, at: now(), userId: currentUser.id }, ...state.activities],
    }));
    if(target.role==="Sales Representative"&&territorySystemEnabled(data)&&isTerritoryDeviation(data,account.postalCode,target.id))recordTerritoryException(account.id,account.locationName??account.name,account.postalCode,target.id,"manual account assignment",reason.trim(),"Approved");
    return true;
  };

  const createAppointment = (appointment: NewAppointmentInput) => {
    if (!currentUser || ["Customer", "Warehouse"].includes(currentUser.role)) return null;
    if (!isValidCalendarDateKey(appointment.date) || !validTime(appointment.startTime) || !Number.isInteger(appointment.duration) || appointment.duration < 1 || !appointment.objective.trim()) return null;
    const account = data.accounts.find((item) => item.id === appointment.accountId);
    if (!account || !accountIsVisible(data, currentUser, account)) return null;
    const ownerId = currentUser.role === "Sales Representative" ? currentUser.id : appointment.ownerId || undefined;
    if (ownerId && !canAssignScheduleUser(data, currentUser, ownerId)) return null;
    const owner = data.users.find((user) => user.id === ownerId);
    if(ownerId&&appointmentConflict(data.appointments,{ownerId,date:appointment.date,startTime:appointment.startTime,duration:appointment.duration}))return null;
    if(owner?.role==="Sales Representative"&&!documentTerritoryDeviation(account,owner.id,`scheduling ${appointment.type.toLowerCase()}`))return null;
    const id = uid("apt");
    const record: Appointment = { ...appointment, objective: appointment.objective.trim(), id, ownerId, customerId: account.customerId, status: "Scheduled", location: account.streetAddress || account.location, priority: appointment.priority ?? "Normal", tags: appointment.tags ?? [], assignedBy: ownerId ? currentUser.id : undefined, assignedAt: ownerId ? now() : undefined };
    setCommercial((state) => ({ ...state, appointments: [record, ...state.appointments], activities: [{ id: uid("act-appt"), accountId: account.id, type: "visit", title: `${appointment.type} scheduled`, detail: `${appointment.date} at ${appointment.startTime} · ${owner ? `assigned to ${owner.name}` : "left unassigned"}.`, at: now(), userId: currentUser.id }, ...state.activities] }));
    return id;
  };

  const advanceAppointment = (id: string) => {
    const enhanced = commercial.appointments.find((item) => item.id === id);
    if (!enhanced) {
      base.advanceAppointment(id);
      return;
    }
    if (!currentUser || !enhanced.ownerId || (enhanced.ownerId !== currentUser.id && !canManageSchedule(currentUser))) return;
    const status = nextAppointment[enhanced.status];
    if (status === enhanced.status) return;
    setCommercial((state) => ({ ...state, appointments: state.appointments.map((item) => item.id === id ? { ...item, status } : item), activities: [{ id: uid("act-appt"), accountId: enhanced.accountId, type: "visit", title: `${enhanced.type} · ${status}`, detail: `Work moved to ${status.toLowerCase()}.`, at: now(), userId: currentUser.id }, ...state.activities] }));
  };

  const completeAppointment = (id: string, closeout: AppointmentCloseout) => {
    if (closeout.nextActionDate && !isValidCalendarDateKey(closeout.nextActionDate)) return false;
    const enhanced = commercial.appointments.find((item) => item.id === id);
    if (!enhanced) return base.completeAppointment(id, closeout);
    if (!currentUser || !closeout.closeoutNote.trim() || enhanced.status !== "Arrived" || (enhanced.ownerId !== currentUser.id && !canManageSchedule(currentUser))) return false;
    setCommercial((state) => ({
      ...state,
      appointments: state.appointments.map((item) => item.id === id ? { ...item, status: "Completed", completedAt: now(), ...closeout, closeoutNote: closeout.closeoutNote.trim(), nextAction: closeout.nextAction.trim() } : item),
      accountPatches: {
        ...state.accountPatches,
        [enhanced.accountId]: {
          ...(state.accountPatches[enhanced.accountId] ?? {}),
          lastActivity: `${enhanced.type}: ${closeout.outcome}`,
          stage: closeout.outcome === "Order placed" ? "Opening order" : data.accounts.find((item) => item.id === enhanced.accountId)?.stage,
          ...(closeout.outcome === "Order placed" ? { closerId: enhanced.ownerId } : {}),
        },
      },
      activities: [{ id: uid("act-closeout"), accountId: enhanced.accountId, type: "visit", title: `${enhanced.type} completed · ${closeout.outcome}`, detail: closeout.closeoutNote.trim(), at: now(), userId: currentUser.id }, ...state.activities],
    }));
    return true;
  };

  const reassignAppointment = (id: string, ownerId: string) => {
    const enhanced = commercial.appointments.find((item) => item.id === id);
    if (!enhanced) {
      base.reassignAppointment(id, ownerId);
      return;
    }
    if (!currentUser || !canManageSchedule(currentUser) || enhanced.status !== "Scheduled") return;
    const account=data.accounts.find((item)=>item.id===enhanced.accountId);
    if (ownerId && (!account||!canAssignScheduleUser(data, currentUser, ownerId))) return;
    const owner = ownerId ? data.users.find((user) => user.id === ownerId) : undefined;
    if(ownerId&&appointmentConflict(data.appointments,{ownerId,date:enhanced.date,startTime:enhanced.startTime,duration:enhanced.duration,excludeId:enhanced.id}))return;
    if(account&&owner?.role==="Sales Representative"&&!documentTerritoryDeviation(account,owner.id,"reassigning this appointment"))return;
    const prior = data.users.find((user) => user.id === enhanced.ownerId);
    setCommercial((state) => ({ ...state, appointments: state.appointments.map((item) => item.id === id ? { ...item, ownerId: ownerId || undefined, assignedBy: ownerId ? currentUser.id : undefined, assignedAt: ownerId ? now() : undefined } : item), activities: [{ id: uid("act-assign"), accountId: enhanced.accountId, type: "note", title: ownerId ? "Appointment assigned" : "Appointment unassigned", detail: `${prior?.name ?? "Unassigned"} → ${owner?.name ?? "Holding area"}.`, at: now(), userId: currentUser.id }, ...state.activities] }));
  };

  const moveAppointment = (id: string, ownerId: string | undefined, date: string, startTime: string) => {
    if (!isValidCalendarDateKey(date) || !validTime(startTime)) return false;
    const enhanced = commercial.appointments.find((item) => item.id === id);
    if (!enhanced) return base.moveAppointment(id, ownerId, date, startTime);
    if (!currentUser || !canManageSchedule(currentUser) || enhanced.status !== "Scheduled") return false;
    const account=data.accounts.find((item)=>item.id===enhanced.accountId);
    if (ownerId && (!account||!canAssignScheduleUser(data, currentUser, ownerId))) return false;
    const owner=ownerId?data.users.find((user)=>user.id===ownerId):undefined;
    if(ownerId&&appointmentConflict(data.appointments,{ownerId,date,startTime,duration:enhanced.duration,excludeId:enhanced.id}))return false;
    if(account&&owner?.role==="Sales Representative"&&!documentTerritoryDeviation(account,owner.id,"moving this appointment"))return false;
    const before = `${enhanced.ownerId ?? "Unassigned"} · ${enhanced.date} ${enhanced.startTime}`;
    const after = `${ownerId ?? "Unassigned"} · ${date} ${startTime}`;
    setCommercial((state) => ({ ...state, appointments: state.appointments.map((item) => item.id === id ? { ...item, ownerId, date, startTime, assignedBy: ownerId ? currentUser.id : undefined, assignedAt: ownerId ? now() : undefined } : item), activities: [{ id: uid("act-move"), accountId: enhanced.accountId, type: "note", title: "Dispatch schedule changed", detail: `${before} → ${after}.`, at: now(), userId: currentUser.id }, ...state.activities] }));
    return true;
  };

  const updatePlacement: BaseWorkspace["updatePlacement"] = (id, observedStock, facings, cold, shelfPrice) => {
    if (!Number.isInteger(observedStock) || observedStock < 0 || !Number.isInteger(facings) || facings < 0 || !Number.isFinite(shelfPrice) || shelfPrice < 0) return;
    base.updatePlacement(id, observedStock, facings, cold, shelfPrice);
  };

  const correctTimeEntry: BaseWorkspace["correctTimeEntry"] = (id, values, reason) => {
    if (!Number.isFinite(values.breakMinutes) || values.breakMinutes < 0) return false;
    return base.correctTimeEntry(id, values, reason);
  };

  const createOrder = (input: EnhancedOrderInput) => {
    // In connected mode only the trusted, nonbinding intake endpoint may
    // accept buyer requests. A browser cannot create a priced/approved order.
    if(!demoMode||momentumStorage.mode()!=="local")return null;
    const {accountId}=input;
    if (!currentUser || !["Administrator", "Sales Manager", "Sales Representative", "Customer"].includes(currentUser.role)) return null;
    const account = data.accounts.find((item) => item.id === accountId);
    if (!account || !accountIsVisible(data, currentUser, account)) return null;
    if (!hasCompleteDeliveryAddress(account)) return null;
    if(currentUser.role==="Sales Representative"&&!documentTerritoryDeviation(account,currentUser.id,"placing an order"))return null;
    const pricing=evaluatePartnerPricing(data,accountId);
    const supplied=input.lines?.length?input.lines:[{product:input.product?.trim()||data.inventory[0]?.product||"Golden Eagle",cases:input.cases??0,inventoryAvailableAtOrder:input.inventoryAvailableAtOrder,sourcePlacementId:input.sourcePlacementId}];
    const selectedSkus=supplied.map((candidate)=>skuForProductName(candidate.product));
    if(selectedSkus.some((sku)=>!sku?.active))return null;
    const testOnly=selectedSkus.every((sku)=>sku?.testOnly===true);
    if(selectedSkus.some((sku)=>Boolean(sku?.testOnly)!==testOnly))return null;
    if(testOnly&&currentUser.role!=="Administrator")return null;
    const testSkuId=testOnly?selectedSkus[0]?.id:undefined;
    if(testOnly&&(selectedSkus.length!==1||!testSkuId))return null;
    const price=testOnly?0:pricing.currentPricePerCase;
    if(typeof price!=="number"||!Number.isFinite(price)||(!testOnly&&price<=0))return null;
    const grouped=new Map<string,EnhancedOrderLineInput>();
    for(const candidate of supplied){
      const sku=skuForProductName(candidate.product);
      if(!sku?.active)return null;
      const product=sku.description;const cases=Number(candidate.cases);
      if(!Number.isInteger(cases)||cases<1)return null;
      const key=product.toLowerCase();const existing=grouped.get(key);
      grouped.set(key,{product,cases:(existing?.cases??0)+cases,inventoryAvailableAtOrder:Math.min(existing?.inventoryAvailableAtOrder??Number.POSITIVE_INFINITY,typeof candidate.inventoryAvailableAtOrder==="number"&&Number.isFinite(candidate.inventoryAvailableAtOrder)&&candidate.inventoryAvailableAtOrder>=0?candidate.inventoryAvailableAtOrder:0),sourcePlacementId:candidate.sourcePlacementId??existing?.sourcePlacementId});
    }
    const lineInputs=[...grouped.values()];if(!lineInputs.length)return null;
    const id=uid("ord");const number=`GE-${Date.now().toString().slice(-9)}-${Math.floor(Math.random()*1000).toString().padStart(3,"0")}`;const creditedRepId=!testOnly&&currentUser.role==="Sales Representative"?currentUser.id:undefined;
    const priceBasis=testOnly?"INTERNAL QA - $0, NO REAL INVENTORY":pricing.effectiveTier?`Tier ${pricing.effectiveTier} · ${pricing.status}`:pricing.status;
    const lines=lineInputs.map((line,index)=>{
      const sourcePlacement=line.sourcePlacementId?data.placements.find((placement)=>placement.id===line.sourcePlacementId&&placement.accountId===accountId&&productsEquivalent(placement.product,line.product)):undefined;
      const available=Number.isFinite(line.inventoryAvailableAtOrder)?Number(line.inventoryAvailableAtOrder):0;
      return{id:`${id}-line-${index+1}`,product:line.product,cases:line.cases,pricePerCase:price,amount:line.cases*price,inventoryAvailableAtOrder:available,sourcePlacementId:sourcePlacement?.id,lowStockApprovalRequired:!testOnly&&available<50};
    });
    const cases=lines.reduce((sum,line)=>sum+line.cases,0);
    // A first qualified opening order requires 10 cases. Internal QA stock is excluded.
    if(!testOnly&&pricing.status==="Not started"&&cases<RETAIL_PROGRAM_POLICY.openingMinCases)return null;
    const amount=lines.reduce((sum,line)=>sum+line.amount,0);const lowStock=lines.some((line)=>line.lowStockApprovalRequired);const available=Math.min(...lines.map((line)=>line.inventoryAvailableAtOrder??0));
    const product=lines.length===1?lines[0].product:"Multiple products";
    const order:Order={id,number,accountId,cases,pricePerCase:price,amount,status:"Awaiting approval",placedAt:today(),ownerId:currentUser.id,creditedRepId,testOnly:testOnly||undefined,testSkuId,sourcePlacementId:lines.length===1?lines[0].sourcePlacementId:undefined,product,inventoryAvailableAtOrder:available,lowStockApprovalRequired:lowStock,priceBasis,paymentStatus:"Not invoiced",lines};
    const lineSummary=lines.map((line)=>`${line.cases} ${line.product}`).join(" · ");
    const approval:Approval={id:uid("apr"),type:lowStock?"Low stock sale":"Order",title:lowStock?`Low-stock approval · ${number}`:`Review order ${number}`,detail:`${lineSummary} · ${cases} total cases · ${account.locationName??account.name}`,requestedBy:currentUser.name,requesterId:currentUser.id,recordId:id,team:currentUser.role==="Customer"?"Sales":currentUser.team,submittedAt:now(),dueAt:new Date(Date.now()+86400000).toISOString(),priority:lowStock?"Urgent":"High",status:"Pending"};
    const nextCommercial:CommercialState={...commercial,orders:[order,...commercial.orders],approvals:[approval,...commercial.approvals],accountPatches:testOnly?commercial.accountPatches:{...commercial.accountPatches,[accountId]:{...(commercial.accountPatches[accountId]??{}),stage:"Opening order",lastActivity:`Order request ${number} submitted`}},activities:testOnly?commercial.activities:[{id:uid("act-order"),accountId,type:"order",title:lowStock?"Low-stock order submitted":"Order submitted",detail:`${number} · ${lineSummary} · ${cases} total cases · ${price.toFixed(2)}/case.`,at:now(),userId:currentUser.id},...commercial.activities]};
    // Persist immediately. The UI will not call this submitted until Firestore acknowledges this exact key.
    momentumStorage.setItem(COMMERCIAL_KEY,JSON.stringify(nextCommercial));
    setCommercial(nextCommercial);
    return id;
  };

  const editOrder=(id:string,input:EnhancedOrderInput):OrderEditResult=>{
    if(!demoMode||momentumStorage.mode()!=="local")return{ok:false,message:"Connected order amendments require an Administrator-authorized server workflow."};
    if(!currentUser)return{ok:false,message:"Sign in before editing an order."};
    const order=commercial.orders.find((item)=>item.id===id);
    if(!order)return{ok:false,message:"This order is not available in the shared order record."};
    if(!["Draft","Awaiting approval","Approved"].includes(order.status))return{ok:false,message:"This order can no longer be edited because fulfillment has started."};
    const ownOrder=order.ownerId===currentUser.id&&["Sales Representative","Sales Manager","Customer"].includes(currentUser.role);
    if(currentUser.role!=="Administrator"&&!ownOrder)return{ok:false,message:"Only an Administrator or the person who submitted this order can edit it before fulfillment."};
    if(input.accountId&&input.accountId!==order.accountId)return{ok:false,message:"Move the order by cancelling and recreating it. An existing order cannot be reassigned to a different account."};
    const account=data.accounts.find((item)=>item.id===order.accountId);
    if(!account||!accountIsVisible(data,currentUser,account))return{ok:false,message:"The linked account is outside your access scope."};
    const price=order.pricePerCase;
    if(!Number.isFinite(price)||(!order.testOnly&&price<=0)||(order.testOnly&&price!==0))return{ok:false,message:"The existing approved order price is invalid. Correct account pricing before editing."};
    const supplied=input.lines?.length?input.lines:[{product:input.product?.trim()||order.product||"Golden Eagle",cases:input.cases??order.cases,inventoryAvailableAtOrder:input.inventoryAvailableAtOrder,sourcePlacementId:input.sourcePlacementId}];
    const grouped=new Map<string,EnhancedOrderLineInput>();
    for(const candidate of supplied){
      const sku=skuForProductName(candidate.product);if(!sku?.active||Boolean(sku.testOnly)!==Boolean(order.testOnly)||(order.testOnly&&sku.id!==order.testSkuId))return{ok:false,message:"Edited order products must stay within their approved test or sellable catalog."};
      const product=sku.description;const cases=Number(candidate.cases);if(!Number.isInteger(cases)||cases<1)return{ok:false,message:"Every edited order line needs a whole-number case quantity of at least 1."};
      const key=product.toLowerCase();const existing=grouped.get(key);
      grouped.set(key,{product,cases:(existing?.cases??0)+cases,inventoryAvailableAtOrder:Math.min(existing?.inventoryAvailableAtOrder??Number.POSITIVE_INFINITY,typeof candidate.inventoryAvailableAtOrder==="number"&&Number.isFinite(candidate.inventoryAvailableAtOrder)&&candidate.inventoryAvailableAtOrder>=0?candidate.inventoryAvailableAtOrder:0),sourcePlacementId:candidate.sourcePlacementId??existing?.sourcePlacementId});
    }
    const lineInputs=[...grouped.values()];if(!lineInputs.length)return{ok:false,message:"Add at least one product line."};
    const lines=lineInputs.map((line,index)=>{const sourcePlacement=line.sourcePlacementId?data.placements.find((placement)=>placement.id===line.sourcePlacementId&&placement.accountId===order.accountId&&productsEquivalent(placement.product,line.product)):undefined;const available=Number.isFinite(line.inventoryAvailableAtOrder)?Number(line.inventoryAvailableAtOrder):0;return{id:`${id}-line-${index+1}`,product:line.product,cases:line.cases,pricePerCase:price,amount:line.cases*price,inventoryAvailableAtOrder:available,sourcePlacementId:sourcePlacement?.id,lowStockApprovalRequired:!order.testOnly&&available<50};});
    const cases=lines.reduce((sum,line)=>sum+line.cases,0);const amount=lines.reduce((sum,line)=>sum+line.amount,0);const lowStock=lines.some((line)=>line.lowStockApprovalRequired);const available=Math.min(...lines.map((line)=>line.inventoryAvailableAtOrder??0));const product=lines.length===1?lines[0].product:"Multiple products";const lineSummary=lines.map((line)=>`${line.cases} ${line.product}`).join(" · ");
    const stamp=now();const adminApprovedAmendment=currentUser.role==="Administrator"&&order.status==="Approved";const nextStatus:OrderStatus=adminApprovedAmendment?"Approved":"Awaiting approval";
    const revisedOrder:Order={...order,cases,amount,status:nextStatus,product,inventoryAvailableAtOrder:available,lowStockApprovalRequired:lowStock,sourcePlacementId:lines.length===1?lines[0].sourcePlacementId:undefined,lines};
    const approval:Approval={id:uid(adminApprovedAmendment?"apr-amend":"apr-resubmit"),type:lowStock?"Low stock sale":"Order",title:adminApprovedAmendment?`Order amendment approved · ${order.number}`:lowStock?`Low-stock approval · ${order.number}`:`Review order ${order.number}`,detail:`${lineSummary} · ${cases} total cases · ${account.locationName??account.name}`,requestedBy:currentUser.name,requesterId:currentUser.id,recordId:id,team:currentUser.role==="Customer"?"Sales":currentUser.team,submittedAt:stamp,dueAt:new Date(Date.now()+86400000).toISOString(),priority:lowStock?"Urgent":"High",status:adminApprovedAmendment?"Approved":"Pending",...(adminApprovedAmendment?{decidedBy:currentUser.id,decidedAt:stamp}:{})};
    const superseded=commercial.approvals.map((item)=>item.recordId===id&&["Order","Low stock sale"].includes(item.type)&&item.status==="Pending"?{...item,status:"Returned" as const,decidedBy:currentUser.id,decidedAt:stamp,returnReason:"Superseded by an edited order version."}:item);
    const action=adminApprovedAmendment?"Order amended after approval":order.status==="Draft"?"Returned order corrected and resubmitted":"Order edited and resubmitted";
    const nextCommercial:CommercialState={...commercial,orders:commercial.orders.map((item)=>item.id===id?revisedOrder:item),approvals:[approval,...superseded],accountPatches:order.testOnly?commercial.accountPatches:{...commercial.accountPatches,[order.accountId]:{...(commercial.accountPatches[order.accountId]??{}),lastActivity:`${order.number} edited by ${currentUser.name}`}},activities:order.testOnly?commercial.activities:[{id:uid("act-order-edit"),accountId:order.accountId,type:"order",title:action,detail:`${order.number} changed by ${currentUser.name}: ${lineSummary} · ${cases} total cases · ${price.toFixed(2)}/case.${adminApprovedAmendment?" Administrator amendment remains approved.":" Administrator approval is required before fulfillment."}`,at:stamp,userId:currentUser.id},...commercial.activities]};
    momentumStorage.setItem(COMMERCIAL_KEY,JSON.stringify(nextCommercial));setCommercial(nextCommercial);window.setTimeout(()=>void momentumStorage.flush(),0);return{ok:true,status:nextStatus};
  };

  const decideApproval = (id: string, decision: "Approved" | "Returned", providedReason?: string) => {
    if(!demoMode||momentumStorage.mode()!=="local")return;
    const approval = commercial.approvals.find((item) => item.id === id);
    if (!approval) {
      base.decideApproval(id, decision, providedReason);
      return;
    }
    if (!currentUser || approval.status !== "Pending" || !canReviewApproval(data, currentUser, approval)) return;
    if(approval.type==="Territory exception"){
      let returnReason="";
      if(decision==="Returned"){
        if(typeof window==="undefined")return;
        returnReason=providedReason!==undefined?providedReason.trim():(window.prompt("Why is this territory exception being returned? This note will be kept with the account history.")?.trim()??"");
        if(returnReason.length<3)return;
      }
      const accountId=approval.recordId;
      const decidedAt=now();
      const nextCommercial:CommercialState={...commercial,approvals:commercial.approvals.map((item)=>item.id===id?{...item,status:decision,decidedBy:currentUser.id,decidedAt,returnReason:returnReason||undefined}:item),activities:accountId?[{id:uid("act-territory-review"),accountId,type:"note",title:decision==="Approved"?"Territory exception validated":"Territory exception returned",detail:decision==="Approved"?`${approval.detail} Reviewed and approved by ${currentUser.name}.`:`${approval.detail} Returned by ${currentUser.name}: ${returnReason}`,at:decidedAt,userId:currentUser.id},...commercial.activities]:commercial.activities};
      momentumStorage.setItem(COMMERCIAL_KEY,JSON.stringify(nextCommercial));
      setCommercial(nextCommercial);
      void momentumStorage.flush();
      return;
    }
    let returnReason: string | undefined;
    if (decision === "Returned") {
      if (typeof window === "undefined") return;
      returnReason = providedReason!==undefined?providedReason.trim():window.prompt("What needs to be corrected before this order can be approved?")?.trim();
      if (!returnReason || returnReason.length < 3) return;
    }
    const decidedAt = now();
    const nextCommercial:CommercialState={
      ...commercial,
      approvals:commercial.approvals.map((item)=>item.id===id?{...item,status:decision,decidedBy:currentUser.id,decidedAt,returnReason}:item),
      orders:commercial.orders.map((order)=>order.id===approval.recordId?{...order,status:decision==="Approved"?"Approved":"Draft"}:order),
      activities:approval.recordId?[{id:uid("act-approval"),accountId:commercial.orders.find((order)=>order.id===approval.recordId)?.accountId,type:"order",title:decision==="Approved"?"Order approved":"Order returned for edits",detail:decision==="Approved"?`${approval.title} approved by ${currentUser.name}.`:`${approval.title} returned by ${currentUser.name}: ${returnReason}`,at:decidedAt,userId:currentUser.id},...commercial.activities]:commercial.activities,
    };
    momentumStorage.setItem(COMMERCIAL_KEY,JSON.stringify(nextCommercial));
    setCommercial(nextCommercial);
  };

  const setOrderStatus = (id: string, status: OrderStatus) => {
    if(!demoMode||momentumStorage.mode()!=="local")return;
    const order = commercial.orders.find((item) => item.id === id);
    if (!order) {
      base.setOrderStatus(id, status);
      return;
    }
    if (!currentUser || order.testOnly || !canAdvanceFulfillment(currentUser) || nextFulfillment[order.status] !== status) return;
    const nextCommercial:CommercialState={...commercial,orders:commercial.orders.map((item)=>item.id===id?{...item,status,paymentStatus:status==="Delivered"&&item.paymentStatus==="Not invoiced"?"Open":item.paymentStatus}:item)};
    momentumStorage.setItem(COMMERCIAL_KEY,JSON.stringify(nextCommercial));
    setCommercial(nextCommercial);
    void momentumStorage.flush();
  };

  const cancelOrder = (id: string, reason: string) => {
    if(!demoMode||momentumStorage.mode()!=="local")return{ok:false,message:"Connected order cancellation requires a trusted server decision and inventory reconciliation."};
    if (!currentUser) return { ok: false, message: "Sign in before cancelling an order." };
    const cleanReason = reason.trim();
    if (cleanReason.length < 3) return { ok: false, message: "Enter a cancellation reason." };
    const order = commercial.orders.find((item) => item.id === id);
    if (!order) return { ok: false, message: "Only shared commercial orders can be cancelled from this screen." };
    if (order.status === "Cancelled") return { ok: true };
    if (!canCancelOrder(currentUser, order)) return { ok: false, message: orderCancellationAccessMessage(currentUser, order) };
    if (["Partially paid", "Paid"].includes(order.paymentStatus)) return { ok: false, message: "This order has payment activity. Finance must resolve it before the order can be cancelled." };
    const stamp = now();
    const nextCommercial: CommercialState = {
      ...commercial,
      orders: commercial.orders.map((item) => item.id === id ? { ...item, status: "Cancelled", cancelledAt: stamp, cancelledBy: currentUser.id, cancellationReason: cleanReason } : item),
      approvals: commercial.approvals.map((item) => item.recordId === id && ["Order", "Low stock sale"].includes(item.type) && item.status === "Pending" ? { ...item, status: "Returned", decidedBy: currentUser.id, decidedAt: stamp, returnReason: `Order cancelled: ${cleanReason}` } : item),
      accountPatches: { ...commercial.accountPatches, [order.accountId]: { ...(commercial.accountPatches[order.accountId] ?? {}), lastActivity: `Order ${order.number} cancelled` } },
      activities: [{ id: uid("act-order-cancel"), accountId: order.accountId, type: "order", title: "Order cancelled", detail: `${order.number} cancelled by ${currentUser.name}: ${cleanReason}`, at: stamp, userId: currentUser.id }, ...commercial.activities],
    };
    momentumStorage.setItem(COMMERCIAL_KEY, JSON.stringify(nextCommercial));
    setCommercial(nextCommercial);
    void momentumStorage.flush();
    return { ok: true };
  };

  // Stable across navigation so Commerce does not re-reconcile every invoice on every click.
  const reconcileOrderPayment = useCallback((id: string, status: "Open" | "Partially paid" | "Paid", paidAt?: string) => {
    // Bank-collected revenue requires a verified payment source.
    if(!demoMode||momentumStorage.mode()!=="local")return;
    if (!canReconcileOrderPayment(currentUser)) return;
    if (status === "Paid" && paidAt !== undefined && !isValidCalendarDateKey(paidAt)) return;
    const order = commercial.orders.find((item) => item.id === id);
    if (!order) {
      base.reconcileOrderPayment(id, status, paidAt);
      return;
    }
    const becamePaid = status === "Paid" && order.paymentStatus !== "Paid";
    const lostPaid = order.paymentStatus === "Paid" && status !== "Paid";
    const paidStatusChanged = becamePaid || lostPaid;
    const rollup = paidStatusChanged ? paidAccountRollupAfterPayment(data, order.accountId, order.id, status) : undefined;
    const nextCommercial:CommercialState={
      ...commercial,
      orders:commercial.orders.map((item)=>item.id===id?{...item,paymentStatus:status,paidAt:status==="Paid"?paidAt??today():undefined}:item),
      accountPatches:paidStatusChanged&&rollup?{...commercial.accountPatches,[order.accountId]:{...(commercial.accountPatches[order.accountId]??{}),lastActivity:becamePaid?`Payment cleared for ${order.number}`:`Payment status changed for ${order.number}: ${status}`,lifetimeCases:rollup.lifetimeCases,reorderCount:rollup.reorderCount}}:commercial.accountPatches,
      activities:paidStatusChanged?[{id:uid(becamePaid?"act-paid":"act-payment-reversal"),accountId:order.accountId,type:"order",title:becamePaid?"Payment cleared":"Cleared payment reduced or reversed",detail:becamePaid?`${order.number} settled. Credit remains with ${order.creditedRepId?data.users.find((user)=>user.id===order.creditedRepId)?.name??"the creating rep":"the recorded order source"}.`:`${order.number} changed from Paid to ${status}. Paid-case totals, pricing eligibility, sales incentives, and downstream payroll must revalidate from the revised source state.`,at:now(),userId:currentUser!.id},...commercial.activities]:commercial.activities,
    };
    momentumStorage.setItem(COMMERCIAL_KEY,JSON.stringify(nextCommercial));
    setCommercial(nextCommercial);
    void momentumStorage.flush();
  }, [base.reconcileOrderPayment, commercial, currentUser, data]);

  const importInventoryLots = (lots: InventoryLot[]) => {
    // Quantity and lot provenance need a trusted warehouse receiving workflow.
    if(!demoMode||momentumStorage.mode()!=="local")return 0;
    if (!currentUser || !["Administrator", "Operations", "Warehouse"].includes(currentUser.role)) return 0;
    const lotIdentity=(product:string,code:string)=>JSON.stringify([(skuForProductName(product)?.description??product).trim().toLowerCase(),code.trim().toLowerCase()]);
    const existingCodes = new Set(data.inventory.map((lot) => lotIdentity(lot.product,lot.lotCode)));
    const seenCodes = new Set(existingCodes);
    const valid: InventoryLot[] = [];
    for (const lot of lots) {
      const code = lotIdentity(lot.product,lot.lotCode);
      const sku=skuForProductName(lot.product);
      if (!lot.lotCode.trim() || !sku?.active || !lot.location.trim() || !Number.isInteger(lot.onHand) || lot.onHand < 0 || !Number.isFinite(lot.reserved) || lot.reserved !== 0 || !["Available", "Quality hold", "Low stock"].includes(lot.status) || !isValidCalendarDateKey(lot.receivedAt) || !isValidCalendarDateKey(lot.bestBy) || seenCodes.has(code)) continue;
      seenCodes.add(code);
      valid.push({ ...lot, id: lot.id || uid("lot-import"), product: sku.description, location: lot.location.trim(), reserved: 0, available: lot.status === "Quality hold" ? 0 : lot.onHand });
    }
    if (!valid.length) return 0;
    setCommercial((state) => ({ ...state, inventoryLots: [...valid, ...state.inventoryLots] }));
    return valid.length;
  };

  const resetDemo = () => {
    if (!demoMode) return;
    base.resetDemo();
    setCommercial(seedCommercial(base.data));
    setWarehouseSession(false);
    if (typeof window !== "undefined") {
      momentumStorage.removeItem(COMMERCIAL_KEY);
      window.localStorage.removeItem(WAREHOUSE_SESSION_KEY);
    }
  };

  const value: EnhancedWorkspace = { ...base, data, scope, currentUser, login, logout, toggleClock, switchUser, createAccount, createOrder, editOrder, createAppointment, advanceAppointment, completeAppointment, reassignAppointment, moveAppointment, updatePlacement, correctTimeEntry, decideApproval, setOrderStatus, reconcileOrderPayment, cancelOrder, updateAccountCommercial, updateCustomerCommercial, claimUnassignedProspect, releaseProspectOwnership, patchAccountLocation, transferAccountResponsibility, qualifyLead, saveTerritory, importInventoryLots, resetDemo };
  return <EnhancedWorkspaceContext.Provider value={value}>{children}</EnhancedWorkspaceContext.Provider>;
}

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  return <BaseWorkspaceProvider><EnhancedWorkspaceProvider>{children}</EnhancedWorkspaceProvider></BaseWorkspaceProvider>;
}

export function useWorkspace() {
  const workspace = useContext(EnhancedWorkspaceContext);
  if (!workspace) throw new Error("useWorkspace must be used inside WorkspaceProvider");
  return workspace;
}
