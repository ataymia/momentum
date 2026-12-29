import {manualConsolidationCandidate} from "./account-consolidation-review";
import {normalizePostalCode} from "./territory-engine";
import {commercialOrderCases,commercialOrderDate} from "./crm-account-lifecycle";
import type {Account,WorkspaceData} from "./types";

/**
 * C20: A shared billing parent is not a single selling location. Distinct
 * physical locations may earn their own acquisition milestones; duplicate
 * physical-location identities cannot receive a second automatic award.
 *
 * This is a conservative payroll HOLD, never a permanent clawback, mutation
 * of historical earnings, or an inference of legal common ownership.
 */
export type AcquisitionBonusHold={
  parentId:string;
  accountIds:[string,string];
  reason:"Duplicate physical address"|"Duplicate order identity"|"Unverified common building"|"Duplicate legal identity";
  evidence:string;
};

/** Canonicalize common address spelling while PRESERVING the suite/unit number.
 * Distinct shops in the same building must never be merged automatically.
 */
export function normalizedStreet(value:string){
  return value.toLowerCase()
    .replace(/\bwest\b/g,"w").replace(/\beast\b/g,"e")
    .replace(/\bnorth\b/g,"n").replace(/\bsouth\b/g,"s")
    .replace(/\bstreet\b/g,"st").replace(/\bavenue\b/g,"ave")
    .replace(/\broad\b/g,"rd").replace(/\bboulevard\b/g,"blvd")
    .replace(/\bdrive\b/g,"dr").replace(/\bparkway\b/g,"pkwy")
    .replace(/(?:#|\bsuite\b|\bste\b|\bunit\b)\s*([a-z0-9-]+)/g," unit $1")
    .replace(/[^a-z0-9]+/g," ").trim().replace(/\s+/g," ");
}

/** Forward policy: preserve existing awards and historical reviews. A verified
 * billing parent at the same building is one acquisition unit, including suites.
 * Never merge source account/order IDs. Distinct buildings remain separate. */
export const GROUPED_ACQUISITION_EFFECTIVE_DATE="2026-12-29";
export function acquisitionBuildingKey(account:Account){
  const zip=normalizePostalCode(account.postalCode);
  const street=normalizedStreet(account.streetAddress??"").replace(/\s+unit\s+.*$/,"");
  return zip&&street?zip.slice(0,5)+"|"+street:undefined;
}

export function acquisitionBonusGroups(data:WorkspaceData):Account[][]{
  const byBuilding=new Map<string,Account[]>();
  const firstDates=new Map<string,string>();
  for(const order of data.orders){
    const date=commercialOrderDate(order.placedAt);
    if(!date||!commercialOrderCases(order))continue;
    const prior=firstDates.get(order.accountId);
    if(!prior||date<prior)firstDates.set(order.accountId,date);
  }
  for(const a of data.accounts){
    const building=acquisitionBuildingKey(a);
    const key=a.customerId&&building?"building:"+a.customerId+"|"+building:"account:"+a.id;
    const group=byBuilding.get(key)??[];
    group.push(a);byBuilding.set(key,group);
  }
  return [...byBuilding.values()].flatMap(group=>
    group.some(a=>(firstDates.get(a.id)??"9999-12-31")<GROUPED_ACQUISITION_EFFECTIVE_DATE)
      ?group.map(a=>[a]):[group]);
}

export function acquisitionBonusConsolidationHolds(data:WorkspaceData):AcquisitionBonusHold[]{
  const parents=new Map<string,string[]>();
  for(const account of data.accounts){
    if(!account.customerId)continue;
    const ids=parents.get(account.customerId)??[];
    ids.push(account.id);
    parents.set(account.customerId,ids);
  }
  const holds:AcquisitionBonusHold[]=[];
  const groupByAccount=new Map<string,Account[]>();
  for(const group of acquisitionBonusGroups(data))for(const a of group)groupByAccount.set(a.id,group);
  const seen=new Set<string>();
  const append=(parentId:string,a:string,b:string,reason:AcquisitionBonusHold["reason"],evidence:string)=>{
    if(a===b&&reason!=="Duplicate order identity")return;
    if(reason==="Duplicate physical address"&&groupByAccount.get(a)?.length&&groupByAccount.get(a)===groupByAccount.get(b))return;
    const pair=[a,b].sort() as [string,string];
    const key=[parentId,...pair,reason].join("|");
    if(seen.has(key))return;
    seen.add(key);
    holds.push({parentId,accountIds:pair,reason,evidence});
  };
  for(const [parentId,accountIds] of parents){
    if(accountIds.length<2)continue;
    const proposed=manualConsolidationCandidate(data.accounts,accountIds);
    if(proposed)for(const [a,b] of proposed.sameAddressPairs){
      const location=data.accounts.find(account=>account.id===a);
      append(parentId,a,b,"Duplicate physical address",
        `${location?.streetAddress??"Address unverified"} · ${location?.postalCode??"ZIP unverified"}`);
    }
    const firstAtAddress=new Map<string,string>();
    for(const account of data.accounts){
      if(!accountIds.includes(account.id)||!account.streetAddress)continue;
      const zip=normalizePostalCode(account.postalCode);
      if(!zip)continue;
      const street=normalizedStreet(account.streetAddress);
      if(!street)continue;
      const key=zip+"|"+street;
      const prior=firstAtAddress.get(key);
      if(prior&&prior!==account.id)append(parentId,prior,account.id,"Duplicate physical address",account.streetAddress+" · "+zip);
      else if(!prior)firstAtAddress.set(key,account.id);
    }
    // Duplicate order identifiers across two locations of one billing parent
    // indicate possible repeated ingestion. Do not treat a cloned order as
    // proof of two different acquisition events.
    const firstByOrderId=new Map<string,string>();
    const firstByNumber=new Map<string,string>();
    for(const order of data.orders){
      if(!accountIds.includes(order.accountId)||!commercialOrderCases(order))continue;
      const id=order.id.trim();
      const number=order.number.trim().toLowerCase();
      const before=id?firstByOrderId.get(id):undefined;
      if(before&&before!==order.accountId)append(parentId,before,order.accountId,"Duplicate order identity","Order ID "+id);
      else if(id&&!before)firstByOrderId.set(id,order.accountId);
      const previous=number?firstByNumber.get(number):undefined;
      if(previous&&previous!==order.accountId)append(parentId,previous,order.accountId,"Duplicate order identity","Order number "+order.number);
      else if(number&&!previous)firstByNumber.set(number,order.accountId);
    }
  }
  // Across separately-created billing parents, a matching building is a review
  // signal, not proof of common ownership. Do not automatically combine tenants.
  const forwardOrderedAccounts=new Set(data.orders.filter(o=>commercialOrderCases(o)&&(commercialOrderDate(o.placedAt)??"")>=GROUPED_ACQUISITION_EFFECTIVE_DATE).map(o=>o.accountId));
  const buildings=new Map<string,Account[]>();
  const legalOwners=new Map<string,Account[]>();
  const parentById=new Map((data.customers??[]).map(c=>[c.id,c]));
  for(const account of data.accounts){
    const building=acquisitionBuildingKey(account);
    if(building){const list=buildings.get(building)??[];list.push(account);buildings.set(building,list);}
    const parent=parentById.get(account.customerId??"");
    for(const [kind,raw] of [["ein",parent?.ein],["tpt",parent?.azTptLicenseNumber]] as const){
      const value=raw?.replace(/[^a-z0-9]/gi,"").toLowerCase();
      if(!value||!/^\d{8,9}$/.test(value)||/^0+$/.test(value))continue;
      const key=kind+":"+value;const list=legalOwners.get(key)??[];
      list.push(account);legalOwners.set(key,list);
    }
  }
  for(const [building,accounts] of buildings)for(let i=0;i<accounts.length;i++)for(let j=i+1;j<accounts.length;j++){
    const a=accounts[i],b=accounts[j];
    if(groupByAccount.get(a.id)===groupByAccount.get(b.id))continue;
    // Legacy same-parent/same-suite conflicts already have their own review.
    if(a.customerId&&a.customerId===b.customerId){
      // A new location at a previously acquired building must not restart a bonus.
      const oldOrNew=forwardOrderedAccounts.has(a.id)||forwardOrderedAccounts.has(b.id);
      if(oldOrNew)append(a.customerId,a.id,b.id,"Unverified common building",building);
      continue;
    }
    append(a.customerId??b.customerId??"unlinked",a.id,b.id,"Unverified common building",building);
  }
  for(const accounts of legalOwners.values())for(let i=0;i<accounts.length;i++)for(let j=i+1;j<accounts.length;j++){
    const a=accounts[i],b=accounts[j];
    if(a.customerId!==b.customerId)append(a.customerId??b.customerId??"unlinked",a.id,b.id,"Duplicate legal identity","Matching tax identity across billing parents; verify ownership");
  }
  // The same sale cannot be acquisition evidence for two accounts, even if
  // they have different parents, or use different order IDs.
  const seenOrders=new Map<string,{accountId:string;orderId:string}>();
  for(const order of data.orders){
    if(!commercialOrderCases(order))continue;
    for(const key of ["id:"+order.id,order.number?"number:"+order.number.trim().toLowerCase():"",order.sourceIntakeId?"intake:"+order.sourceIntakeId:""].filter(Boolean)){
      const prior=seenOrders.get(key);
      if(prior&&(prior.accountId!==order.accountId||prior.orderId!==order.id)){
        if(!holds.some(h=>h.reason==="Duplicate order identity"&&h.accountIds.includes(prior.accountId)&&h.accountIds.includes(order.accountId)))append("cross-account",prior.accountId,order.accountId,"Duplicate order identity",key);
      }
      else if(!prior)seenOrders.set(key,{accountId:order.accountId,orderId:order.id});
    }
  }
  return holds.sort((a,b)=>a.parentId.localeCompare(b.parentId)||
    a.accountIds[0].localeCompare(b.accountIds[0])||a.accountIds[1].localeCompare(b.accountIds[1])||
    a.reason.localeCompare(b.reason));
}

export function acquisitionBonusHeldAccountIds(data:WorkspaceData):ReadonlySet<string>{
  const direct=new Set(acquisitionBonusConsolidationHolds(data).flatMap(hold=>hold.accountIds));
  for(const group of acquisitionBonusGroups(data))if(group.some(a=>direct.has(a.id)))for(const account of group)direct.add(account.id);
  return direct;
}
