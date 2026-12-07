"use client";

import { ReactNode, createContext, useContext, useEffect, useMemo, useState } from "react";
import { canManageUser } from "./access";
import { momentumStorage, useRemoteStorageSync } from "./persistence";
import {
  CRM_STORAGE_KEY,
  CrmContact,
  CrmInteraction,
  CrmState,
  Opportunity,
  OpportunityUpdate,
  ResponsibilityEvent,
  contactMatchesLocation,
  createCrmSeed,
  normalizeCrmState,
  normalizeOpportunityTransition,
  opportunityOwnerForLocation,
} from "./crm-engine";
import { isValidCalendarDateKey } from "./date-time";
import { isQuickVisitLocationId } from "./quick-visit";
import { isEmployeeOwnPhysicalTrip } from "./employee-admin";
import { useRuntimeMode } from "./runtime-mode";
import { useWorkspace } from "./workspace-context";
import { prospectOwnershipReleaseReason } from "./sales-field-engine";

const now = () => new Date().toISOString();
const uid = (prefix: string) => `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
const validDateKey = (value: string) => isValidCalendarDateKey(value);
const validTimestamp = (value: string) => !Number.isNaN(new Date(value).getTime());
const contactScopes = new Set<CrmContact["scope"]>(["Customer", "Location"]);
const decisionRoles = new Set<CrmContact["decisionRole"]>(["Decision maker", "Influencer", "Billing", "Operations", "Other"]);
const interactionTypes = new Set<CrmInteraction["type"]>(["Call", "Email", "Text", "Visit", "Sample", "Note"]);

type StoredInteraction = CrmInteraction & { quickVisitBusinessName?: string; sampleUnit?: "can" | "case" };
type NewContact = Omit<CrmContact, "id" | "createdAt" | "createdBy">;
type NewInteraction = Omit<StoredInteraction, "id" | "userId" | "occurredAt"> & { occurredAt?: string };
type NewOpportunity = Omit<Opportunity, "id" | "createdAt" | "createdBy" | "updatedAt">;
type NewResponsibility = Pick<ResponsibilityEvent, "locationId" | "fromUserId" | "toUserId" | "reason">;
type MutationResult = { ok: boolean; message?: string };
type CrmContextValue = {
  crm: CrmState;
  mapRatings: {locationId:string;userId:string;score:number;at:string}[];
  addContact: (input: NewContact) => string;
  updateContact: (id:string,patch:Partial<Pick<CrmContact,"name"|"role"|"email"|"phone"|"decisionRole"|"active">>)=>MutationResult;
  addInteraction: (input: NewInteraction) => string;
  addOpportunity: (input: NewOpportunity) => string;
  updateOpportunity: (id: string, patch: OpportunityUpdate) => MutationResult;
  recordResponsibility: (input: NewResponsibility) => string;
  resetCrm: () => void;
};

const CrmContext = createContext<CrmContextValue | null>(null);

export function CrmProvider({ children }: { children: ReactNode }) {
  const { data, scope, currentUser, releaseProspectOwnership } = useWorkspace();
  const runtime = useRuntimeMode();
  const read = () => {
    if (typeof window === "undefined") return createCrmSeed(data);
    try {
      return normalizeCrmState(JSON.parse(momentumStorage.getItem(CRM_STORAGE_KEY) ?? "null"), data);
    } catch {
      return createCrmSeed(data);
    }
  };
  const [state, setCrm] = useState<CrmState>(() => read());

  useEffect(() => {
    const handle = window.setTimeout(() => {
      setCrm((current) => {
        const normalized=normalizeCrmState(current,data);
        return JSON.stringify(normalized)===JSON.stringify(current)?current:normalized;
      });
    }, 0);
    return () => window.clearTimeout(handle);
  }, [data]);

  useEffect(() => {
    // Connected CRM writes are server-owned. Reading or normalizing a remote
    // snapshot must never publish browser-held CRM records back to Firestore.
    if (runtime.isDemo && momentumStorage.mode() === "local" && typeof window !== "undefined") {
      momentumStorage.setItem(CRM_STORAGE_KEY, JSON.stringify(state));
    }
  }, [runtime.isDemo, state]);
  useRemoteStorageSync(CRM_STORAGE_KEY, () => setCrm((current) => {
    const next=read();
    return JSON.stringify(next)===JSON.stringify(current)?current:next;
  }));
  useEffect(()=>{
    // Ownership changes require authenticated backend policy in connected mode.
    // Demo-only automatic release must not act on remote CRM read snapshots.
    if(!currentUser || !runtime.isDemo || momentumStorage.mode() !== "local")return;
    for(const account of data.accounts){
      const reason=prospectOwnershipReleaseReason(account,state.interactions);
      if(reason)releaseProspectOwnership(account.id,reason);
    }
  },[currentUser,data.accounts,state.interactions,releaseProspectOwnership,runtime.isDemo]);

  const locationIds = useMemo(() => new Set(scope.accounts.map((account) => account.id)), [scope.accounts]);
  const customerIds = useMemo(() => new Set(scope.accounts.map((account) => account.customerId).filter((id): id is string => Boolean(id))), [scope.accounts]);
  const salesRole = Boolean(currentUser && ["Administrator", "Sales Manager", "Sales Representative"].includes(currentUser.role));
  const locationInScope = (locationId: string | undefined) => Boolean(locationId && locationIds.has(locationId));
  const customerInScope = (customerId: string) => customerIds.has(customerId);

  const crm = useMemo<CrmState>(() => {
    if (currentUser?.role === "Administrator") return state;
    if (!salesRole) return { ...state, contacts: [], interactions: [], opportunities: [], responsibilityHistory: [] };
    return {
      ...state,
      contacts: state.contacts.filter((contact) => contact.locationId ? locationIds.has(contact.locationId) : customerIds.has(contact.customerId)),
      interactions: state.interactions.filter((interaction) => locationIds.has(interaction.locationId) || isEmployeeOwnPhysicalTrip(interaction, currentUser?.id ?? "") || (isQuickVisitLocationId(interaction.locationId) && canManageUser(data, currentUser, interaction.userId, true))),
      opportunities: state.opportunities.filter((opportunity) => locationIds.has(opportunity.locationId)),
      responsibilityHistory: state.responsibilityHistory.filter((event) => locationIds.has(event.locationId)),
    };
  }, [currentUser, customerIds, data, locationIds, salesRole, state]);

  const addContact = (input: NewContact) => {
    if (!runtime.isDemo || momentumStorage.mode() !== "local") return "";
    if (!salesRole || !currentUser || !contactScopes.has(input.scope) || !decisionRoles.has(input.decisionRole) || typeof input.primary !== "boolean" || typeof input.active !== "boolean" || !customerInScope(input.customerId) || !input.name.trim() || !input.role.trim()) return "";
    const location = input.locationId ? data.accounts.find((item) => item.id === input.locationId) : undefined;
    if (input.scope === "Location" && (!location || !locationInScope(location.id) || location.customerId !== input.customerId)) return "";
    if (input.scope === "Customer" && input.locationId) return "";
    const id = uid("contact");
    const record: CrmContact = { ...input, id, name: input.name.trim(), role: input.role.trim(), email: input.email?.trim() || undefined, phone: input.phone?.trim() || undefined, locationId: input.scope === "Location" ? input.locationId : undefined, createdAt: now(), createdBy: currentUser.id };
    setCrm((current) => ({
      ...current,
      contacts: [
        record,
        ...(input.primary
          ? current.contacts.map((item) => item.scope === record.scope && item.customerId === record.customerId && item.locationId === record.locationId ? { ...item, primary: false } : item)
          : current.contacts),
      ],
    }));
    return id;
  };


  const updateContact = (id:string, patch:Partial<Pick<CrmContact,"name"|"role"|"email"|"phone"|"decisionRole"|"active">>):MutationResult => {
    const existing=state.contacts.find(contact=>contact.id===id);
    if(!runtime.isDemo||momentumStorage.mode()!=="local"||!salesRole||!currentUser||!existing||existing.createdBy==="system"
      ||!(existing.locationId?locationInScope(existing.locationId):customerInScope(existing.customerId))){
      return {ok:false,message:"Contact is read-only or outside your authorized local-demo CRM scope."};
    }
    const name=(patch.name??existing.name).trim(),role=(patch.role??existing.role).trim();
    if(!name||name.length>160||!role||role.length>100||!decisionRoles.has(patch.decisionRole??existing.decisionRole)){
      return {ok:false,message:"Enter a valid contact name, title and decision role."};
    }
    const email=patch.email===undefined?existing.email:(patch.email.trim()||undefined);
    if(email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return {ok:false,message:"Invalid contact email."};
    const phone=patch.phone===undefined?existing.phone:(patch.phone.trim()||undefined);
    if(phone&&phone.length>60)return {ok:false,message:"Contact phone is too long."};
    const updated={...existing,...patch,name,role,email,phone};
    setCrm(current=>({...current,contacts:current.contacts.map(contact=>contact.id===id?updated:contact)}));
    return {ok:true};
  };

  const addInteraction = (input: NewInteraction) => {
    if (!runtime.isDemo || momentumStorage.mode() !== "local") return "";
    const quickVisit = isQuickVisitLocationId(input.locationId) && ["Visit", "Sample"].includes(input.type) && Boolean(input.quickVisitBusinessName?.trim());
    const crossAccountVisit = data.accounts.some(account => account.id === input.locationId) && Boolean(input.quickVisitBusinessName?.trim()) && ((input.type === "Visit" && input.physicalVisit === true) || input.type === "Sample");
    if (!salesRole || !currentUser || (!locationInScope(input.locationId) && !quickVisit && !crossAccountVisit) || !interactionTypes.has(input.type) || !input.summary.trim()) return "";
    if (input.contactId && (!locationInScope(input.locationId) || !contactMatchesLocation(state, input.contactId, input.locationId, data))) return "";
    if (input.sampleUnit && (input.type !== "Sample" || !["can", "case"].includes(input.sampleUnit))) return "";
    if (input.nextActionDate && !validDateKey(input.nextActionDate)) return "";
    const occurredAt = input.occurredAt ?? now();
    if (!validTimestamp(occurredAt)) return "";
    const id = uid("interaction");
    const record: StoredInteraction = {
      ...input,
      id,
      summary: input.summary.trim(),
      outcome: input.outcome?.trim() || undefined,
      nextAction: input.nextAction?.trim() || undefined,
      nextActionDate: input.nextActionDate || undefined,
      contactId: input.contactId || undefined,
      quickVisitBusinessName: input.quickVisitBusinessName?.trim() || undefined,
      sampleUnit: input.type === "Sample" ? input.sampleUnit : undefined,
      userId: currentUser.id,
      occurredAt,
    };
    setCrm((current) => ({ ...current, interactions: [record, ...current.interactions] }));
    return id;
  };

  const addOpportunity = (input: NewOpportunity) => {
    if (!runtime.isDemo || momentumStorage.mode() !== "local") return "";
    if (!salesRole || !currentUser || !locationInScope(input.locationId) || !customerInScope(input.customerId)) return "";
    const location = data.accounts.find((item) => item.id === input.locationId);
    if (!location || location.customerId !== input.customerId || input.stage === "Won" || input.stage === "Lost") return "";
    const ownerId = opportunityOwnerForLocation(data, input.locationId);
    if (!ownerId) return "";
    const id = uid("opportunity");
    const stamp = now();
    const initial: Opportunity = { ...input, id, name: input.name.trim(), ownerId, status: "Open", lossReason: undefined, createdAt: stamp, createdBy: currentUser.id, updatedAt: stamp };
    const normalized = normalizeOpportunityTransition(initial, {}, stamp);
    if (!normalized.ok || !normalized.opportunity) return "";
    setCrm((current) => ({ ...current, opportunities: [normalized.opportunity!, ...current.opportunities] }));
    return id;
  };

  const updateOpportunity = (id: string, patch: OpportunityUpdate): MutationResult => {
    if (!runtime.isDemo || momentumStorage.mode() !== "local") return { ok: false, message: "Connected CRM updates require server-authorized persistence." };
    const existing = state.opportunities.find((item) => item.id === id);
    if (!salesRole || !existing || !locationInScope(existing.locationId)) return { ok: false, message: "Opportunity is outside your CRM scope." };
    const normalized = normalizeOpportunityTransition(existing, patch);
    if (!normalized.ok || !normalized.opportunity) return { ok: false, message: normalized.message ?? "Opportunity update is invalid." };
    setCrm((current) => ({ ...current, opportunities: current.opportunities.map((item) => item.id === id ? normalized.opportunity! : item) }));
    return { ok: true };
  };

  const recordResponsibility = (input: NewResponsibility) => {
    if (!runtime.isDemo || momentumStorage.mode() !== "local") return "";
    if (!currentUser || !["Administrator", "Sales Manager"].includes(currentUser.role) || !locationInScope(input.locationId) || !input.reason.trim() || input.fromUserId === input.toUserId) return "";
    const location = data.accounts.find((item) => item.id === input.locationId);
    const target = data.users.find((user) => user.id === input.toUserId && ["Sales Representative", "Sales Manager"].includes(user.role));
    if (!location || !target || (input.fromUserId && location.ownerId !== input.fromUserId)) return "";
    const id = uid("responsibility");
    const record: ResponsibilityEvent = { id, locationId: input.locationId, fromUserId: input.fromUserId, toUserId: input.toUserId, effectiveAt: now(), reason: input.reason.trim(), changedBy: currentUser.id };
    setCrm((current) => ({ ...current, responsibilityHistory: [record, ...current.responsibilityHistory] }));
    return id;
  };

  const resetCrm = () => {
    if (runtime.isDemo && momentumStorage.mode() === "local" && currentUser?.role === "Administrator") setCrm(createCrmSeed(data));
  };
  const mapRatings=useMemo(()=>{
    if(!salesRole)return [];
    const latest=new Map<string,{locationId:string;userId:string;score:number;at:string}>();
    for(const v of state.interactions){
      if(v.type!=="Visit"||!v.physicalVisit||!Number.isInteger(v.prospectRating)||v.prospectRating!<1||v.prospectRating!>10)continue;
      const key=v.locationId+"|"+v.userId,prior=latest.get(key);
      if(!prior||v.occurredAt>prior.at)latest.set(key,{locationId:v.locationId,userId:v.userId,score:v.prospectRating!,at:v.occurredAt});
    }
    return [...latest.values()];
  },[salesRole,state.interactions]);
  const value: CrmContextValue = { crm,mapRatings, addContact, updateContact, addInteraction, addOpportunity, updateOpportunity, recordResponsibility, resetCrm };
  return <CrmContext.Provider value={value}>{children}</CrmContext.Provider>;
}

export function useCrm() {
  const value = useContext(CrmContext);
  if (!value) throw new Error("useCrm must be used inside CrmProvider");
  return value;
}
